import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { decidiInvio, dichiarazioneDelToken, ugualiACostante, type Chiamante } from './logica.ts';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';
const SUPABASE_URL   = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY    = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const FROM_EMAIL     = 'InDubai Portal <noreply@indubai.it>';
const PORTAL_URL     = 'https://portal.indubai.it';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Content-Type': 'application/json',
};

function wrapTemplate(content: string): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:Inter,Arial,sans-serif;background:#f0f2f5;margin:0;padding:24px">
  <div style="max-width:580px;margin:0 auto;background:white;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08)">
    <div style="background:#1a2744;padding:24px 32px;text-align:center">
      <p style="color:#c9a84c;margin:0 0 4px;font-size:13px;letter-spacing:2px;text-transform:uppercase">INDUBAI</p>
      <p style="color:white;margin:0;font-size:16px;font-weight:500">Portal Notifiche</p>
    </div>
    <div style="padding:32px">
      ${content}
    </div>
    <div style="background:#f8f9fb;padding:16px 32px;text-align:center;border-top:1px solid #e8eaf0">
      <p style="margin:0;font-size:12px;color:#9ca3af">
        InDubai Portal &mdash; Non rispondere a questa email.<br>
        <a href="${PORTAL_URL}" style="color:#1a2744;text-decoration:none">Accedi al portale</a>
      </p>
    </div>
  </div>
</body></html>`;
}

/**
 * Chi sta chiamando. Il token non basta che ci sia: va verificato.
 *
 * Prima qui c'era `if (!token) throw`, e bastava. La chiave pubblica del
 * progetto e' un JWT valido, quindi passava il gateway e passava di qui:
 * chiunque aprisse una pagina del portale poteva mandare posta dal nostro
 * dominio a chiunque. Vedi logica.ts e prova.mjs.
 */
async function chiChiama(token: string, tokenNelCorpo: string, sbAdmin: any): Promise<Chiamante> {
  if (SERVICE_KEY && ugualiACostante(token, SERVICE_KEY)) return 'servizio';

  // Segreto condiviso per i trigger del database, verificato dal database
  // stesso: il valore sta nel Vault, qui non arriva mai.
  if (tokenNelCorpo) {
    try {
      const { data } = await sbAdmin.rpc('token_email_valido', { p_token: tokenNelCorpo });
      if (data === true) return 'token';
    } catch (_) { /* RPC assente o errore: non e' un via libera */ }
  }

  // La firma l'ha gia' verificata il gateway (verify_jwt = true): qui basta
  // leggere che cosa dichiara il token.
  const dichiarato = dichiarazioneDelToken(token);
  if (dichiarato.ruolo === 'service_role') return 'servizio';
  // JWT di un utente.
  if (dichiarato.ruolo === 'authenticated' && dichiarato.utente) {
    try {
      const { data: prof } = await sbAdmin
        .from('profiles').select('role').eq('id', dichiarato.utente).maybeSingle();
      const ruolo = String(prof?.role || '');
      if (ruolo && ruolo !== 'client' && ruolo !== 'ambassador') return 'staff';
    } catch (_) { /* profilo non leggibile: resta il caso piu' stretto */ }
    // Un cliente, un ambassador, o un profilo che non si legge: puo' avvisare
    // lo studio, non scrivere a terzi dal nostro dominio.
    return 'cliente';
  }

  return 'anonimo';
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const sbAdmin = createClient(SUPABASE_URL, SERVICE_KEY);
  let evento = 'manual';

  try {
    if (!RESEND_API_KEY) throw new Error('RESEND_API_KEY non configurata');

    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace('Bearer ', '').trim();

    const body = await req.json();
    let { to, subject, html, event_type, entity_id, entity_type, user_id } = body;
    const tokenNelCorpo = String(body?.token || '');
    evento = event_type || 'manual';

    // Se viene passato user_id invece di to, recupera email dall'auth
    if (!to && user_id) {
      const { data: { user } } = await sbAdmin.auth.admin.getUserById(user_id);
      if (!user?.email) throw new Error('Utente non trovato: ' + user_id);
      to = user.email;
    }

    if (!to || !subject || !html) throw new Error('to, subject e html sono obbligatori');

    const chiesti = Array.isArray(to) ? to : [to];
    const chiamante = await chiChiama(token, tokenNelCorpo, sbAdmin);
    const esito = decidiInvio({ chiamante, evento: event_type, destinatari: chiesti });

    if (!esito.ok) {
      console.warn('send-email rifiutata:', chiamante, evento, esito.motivo);
      for (const email of chiesti) {
        try {
          await sbAdmin.from('email_log').insert({
            recipient_email: email,
            subject,
            event_type: evento,
            entity_id: entity_id || null,
            entity_type: entity_type || null,
            status: 'rifiutata',
          });
        } catch (_) { /* log non bloccante */ }
      }
      return new Response(JSON.stringify({ ok: false, error: esito.motivo }),
                          { status: 403, headers: CORS });
    }

    const recipients = esito.destinatari;
    const htmlWrapped = wrapTemplate(html);

    // Invia via Resend
    const resendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: FROM_EMAIL, to: recipients, subject, html: htmlWrapped }),
    });

    const resendData = await resendRes.json();
    const resend_id: string | null = resendData?.id || null;
    const status = resendRes.ok ? 'sent' : 'failed';

    // Log per ogni destinatario
    for (const email of recipients) {
      try {
        await sbAdmin.from('email_log').insert({
          recipient_email: email,
          subject,
          event_type: evento,
          entity_id: entity_id || null,
          entity_type: entity_type || null,
          status,
          resend_id,
        });
      } catch (_) { /* log non bloccante */ }
    }

    if (!resendRes.ok) {
      console.error('Resend error:', JSON.stringify(resendData));
      return new Response(JSON.stringify({ ok: false, error: resendData?.message || 'Resend error' }), { status: 400, headers: CORS });
    }

    return new Response(JSON.stringify({ ok: true, resend_id, recipients: recipients.length }), { headers: CORS });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 400, headers: CORS });
  }
});
