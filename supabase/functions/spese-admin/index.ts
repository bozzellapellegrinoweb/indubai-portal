/**
 * spese-admin — la parte di spese.indubai.it che si configura una volta sola.
 *
 * Esiste per un motivo preciso: la chiave Resend sta qui dentro, nei segreti
 * della funzione, e non deve uscirne. Chi configura il dominio di ricezione
 * chiede a questa funzione di parlare con Resend al posto suo, e si riprende
 * i record DNS da mettere in Cloudflare — mai la chiave.
 *
 * Azioni:
 *   stato             — che cosa sa Resend del dominio e dei webhook (segreti mascherati)
 *   crea_dominio      — aggiunge spese.indubai.it in sola ricezione e ritorna l'MX
 *   verifica_dominio  — chiede a Resend di ricontrollare il DNS
 *   crea_webhook      — crea il webhook su email.received e ritorna il segreto di firma
 *
 * Solo admin. verify_jwt resta true: senza un JWT valido non si entra, e
 * dentro si ricontrolla il ruolo, perche' un collaboratore autenticato non e'
 * un amministratore.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY') || '';
// Non la stessa chiave di send-email: quella e' ristretta al solo invio, e per
// creare il dominio di ricezione e il webhook serve una chiave a pieno accesso.
// Due chiavi separate, cosi' chi manda la posta non puo' anche riconfigurarla.
const RESEND_KEY   = Deno.env.get('RESEND_FULL_KEY') || '';

const DOMINIO = 'spese.indubai.it';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Content-Type': 'application/json',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

// Di un segreto si dice solo che c'e' e come comincia: serve a riconoscerlo,
// non a usarlo.
function maschera(s: string | null | undefined): string | null {
  if (!s) return null;
  return s.slice(0, 9) + '…' + s.slice(-4);
}

async function resend(path: string, init: RequestInit = {}) {
  if (!RESEND_KEY) throw new Error('RESEND_FULL_KEY non configurata: serve una chiave Resend a pieno accesso');
  const r = await fetch(`https://api.resend.com${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const testo = await r.text();
  let corpo: any = null;
  try { corpo = testo ? JSON.parse(testo) : null; } catch (_) { corpo = { raw: testo.slice(0, 500) }; }
  if (!r.ok) throw new Error(`resend ${r.status} ${path}: ${JSON.stringify(corpo).slice(0, 400)}`);
  return corpo;
}

// Il ruolo si legge dal token, non confrontando stringhe di chiavi: le chiavi
// si ruotano, e un confronto che fallisce in silenzio chiude fuori anche chi
// ha diritto di entrare. verify_jwt = true ha gia' verificato la firma qui
// sopra, quindi il payload e' attendibile.
function ruoloDalToken(jwt: string): string | null {
  try {
    const p = jwt.split('.')[1];
    const b64 = p.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p.length / 4) * 4, '=');
    return JSON.parse(atob(b64))?.role || null;
  } catch (_) {
    return null;
  }
}

async function chiAmministra(req: Request): Promise<boolean> {
  const auth = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!auth) return false;
  // La service role key e' l'amministrazione per definizione.
  if (auth === SERVICE_KEY || ruoloDalToken(auth) === 'service_role') return true;
  const sbUtente = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${auth}` } } });
  const { data: u } = await sbUtente.auth.getUser();
  if (!u?.user?.id) return false;
  const sb = createClient(SUPABASE_URL, SERVICE_KEY);
  const { data } = await sb.from('profiles').select('role').eq('id', u.user.id).limit(1);
  return data?.[0]?.role === 'admin';
}

async function trovaDominio() {
  const lista = await resend('/domains');
  const righe = Array.isArray(lista?.data) ? lista.data : [];
  const nostro = righe.find((d: any) => d.name === DOMINIO) || null;
  return { nostro, tutti: righe.map((d: any) => ({ id: d.id, name: d.name, status: d.status, region: d.region, capabilities: d.capabilities })) };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    if (!(await chiAmministra(req))) return json({ ok: false, error: 'solo_admin' }, 403);

    const body = await req.json().catch(() => ({}));
    const azione = (body.azione || 'stato').toString();

    if (azione === 'stato') {
      const { nostro, tutti } = await trovaDominio();
      let dettaglio: any = null;
      if (nostro) dettaglio = await resend(`/domains/${nostro.id}`);
      const wh = await resend('/webhooks').catch(() => null);
      return json({
        ok: true,
        dominio: dettaglio
          ? { id: dettaglio.id, name: dettaglio.name, status: dettaglio.status, region: dettaglio.region,
              capabilities: dettaglio.capabilities, records: dettaglio.records }
          : null,
        domini_in_account: tutti,
        webhooks: (wh?.data || []).map((w: any) => ({
          id: w.id, endpoint: w.endpoint, status: w.status, events: w.events,
          signing_secret: maschera(w.signing_secret),
        })),
      });
    }

    if (azione === 'crea_dominio') {
      const { nostro, tutti } = await trovaDominio();
      if (nostro) return json({ ok: false, error: 'esiste_gia', dominio: nostro });
      // La regione la prendiamo da indubai.it, che manda gia': due regioni
      // diverse per lo stesso dominio sono un problema che nessuno vuole
      // scoprire mesi dopo.
      const madre = tutti.find((d: any) => d.name === 'indubai.it');
      const creato = await resend('/domains', {
        method: 'POST',
        body: JSON.stringify({
          name: DOMINIO,
          region: body.region || madre?.region || 'eu-west-1',
          // Solo ricezione: da qui non parte posta, quindi niente SPF e DKIM
          // di invio da aggiungere, e niente reputazione da difendere.
          capabilities: { sending: 'disabled', receiving: 'enabled' },
        }),
      });
      return json({ ok: true, dominio: { id: creato.id, name: creato.name, status: creato.status, region: creato.region, capabilities: creato.capabilities }, records: creato.records });
    }

    if (azione === 'verifica_dominio') {
      const { nostro } = await trovaDominio();
      if (!nostro) return json({ ok: false, error: 'dominio_assente' }, 404);
      await resend(`/domains/${nostro.id}/verify`, { method: 'POST' });
      const dettaglio = await resend(`/domains/${nostro.id}`);
      return json({ ok: true, status: dettaglio.status, capabilities: dettaglio.capabilities, records: dettaglio.records });
    }

    if (azione === 'crea_webhook') {
      const endpoint = (body.endpoint || `${SUPABASE_URL}/functions/v1/spese-inbox`).toString();
      const esistenti = await resend('/webhooks').catch(() => null);
      const gia = (esistenti?.data || []).find((w: any) => w.endpoint === endpoint);
      if (gia) {
        const pieno = await resend(`/webhooks/${gia.id}`);
        return json({ ok: true, gia_esistente: true, id: pieno.id, signing_secret: pieno.signing_secret });
      }
      const creato = await resend('/webhooks', {
        method: 'POST',
        body: JSON.stringify({ endpoint, events: ['email.received'] }),
      });
      // Il segreto di firma esce da qui una volta sola, per finire nei segreti
      // della funzione spese-inbox come RESEND_WEBHOOK_SECRET. Non va salvato
      // altrove, e men che meno nel database.
      return json({ ok: true, id: creato.id, endpoint, signing_secret: creato.signing_secret });
    }

    return json({ ok: false, error: 'azione_sconosciuta' }, 400);
  } catch (e) {
    return json({ ok: false, error: (e as Error).message }, 400);
  }
});
