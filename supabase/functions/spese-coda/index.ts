/**
 * spese-coda — il banco dove una persona smista la posta che spese-inbox non
 * ha saputo attribuire.
 *
 * Una mail arriva senza codice nell'indirizzo e senza una regola sul mittente:
 * il documento c'e', il cliente no. Da qui lo si assegna, e quel gesto fa tre
 * cose in una volta:
 *   1. il file passa da `_coda/<riga>/` alla cartella del cliente;
 *   2. Claude lo legge e nasce la spesa in `client_expenses`, in attesa come
 *      tutte le altre: chi approva la trova in expenses.html, dove lavora gia';
 *   3. se si vuole, si scrive la regola sul mittente — e la volta dopo non
 *      arriva piu' in coda. La coda si svuota da sola man mano che si usa.
 *
 * Il permesso non e' un elenco di ruoli copiato qui dentro: la prima cosa che
 * si fa e' leggere la riga **con il token di chi chiama**. Se la policy
 * `staff smista expense_inbox` non gliela fa vedere, la riga per lui non
 * esiste e la risposta e' la stessa che per una riga inventata. Vale anche per
 * il cliente a cui si assegna: lo si cerca con lo stesso token, cosi' chi vede
 * solo i clienti che gli sono assegnati non puo' assegnare agli altri.
 *
 * Il lavoro vero (spostare il file, inserire la spesa) lo fa poi il
 * service_role, perche' il browser non deve poter scrivere in contabilita'
 * nemmeno volendo.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { leggiRicevuta } from '../_shared/spese/ricevuta.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY') || '';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

/**
 * Su un dominio di posta gratuita una regola per dominio e' una trappola:
 * "tutto quello che arriva da @gmail.com e' di questo cliente" attribuirebbe
 * a lui le ricevute di chiunque altro scriva da Gmail, in silenzio e per
 * sempre. Su questi domini si puo' scrivere solo la regola sull'indirizzo
 * esatto, che e' una persona sola.
 */
const POSTA_GRATUITA = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.it', 'hotmail.com', 'hotmail.it',
  'live.com', 'live.it', 'msn.com', 'yahoo.com', 'yahoo.it', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'libero.it', 'virgilio.it', 'tiscali.it', 'alice.it',
  'protonmail.com', 'proton.me', 'gmx.com', 'gmx.net', 'web.de', 'qq.com', '163.com',
];

function estensione(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  return m.split('/')[1] || 'jpg';
}

/**
 * La regola che scrive chi smista. `pattern` ha la stessa forma che cerca
 * trovaCliente() in spese-inbox: l'indirizzo intero, oppure `@dominio`.
 * L'ultima decisione di una persona vince su quella di prima — e' una persona
 * che la sta prendendo adesso, guardando il documento.
 */
async function scriviRegola(
  sb: any,
  tipo: string,
  riga: any,
  cliente: any,
  utenteId: string,
): Promise<{ pattern: string | null; avviso: string | null }> {
  if (tipo !== 'mittente' && tipo !== 'dominio') return { pattern: null, avviso: null };

  const indirizzo = (riga.from_address || '').toLowerCase();
  const dominio = (riga.from_domain || (indirizzo.includes('@') ? '@' + indirizzo.split('@')[1] : '')).toLowerCase();

  let pattern = tipo === 'dominio' ? dominio : indirizzo;
  let avviso: string | null = null;

  if (tipo === 'dominio') {
    const nudo = dominio.replace(/^@/, '');
    if (!nudo) return { pattern: null, avviso: 'dominio del mittente sconosciuto: regola non scritta' };
    if (POSTA_GRATUITA.includes(nudo)) {
      pattern = indirizzo;
      avviso = `${dominio} e' posta gratuita: scritta la regola sul solo indirizzo ${indirizzo}`;
    }
  }
  if (!pattern || !pattern.includes('@')) {
    return { pattern: null, avviso: 'mittente sconosciuto: regola non scritta' };
  }

  const { error } = await sb.from('inbox_senders').upsert({
    pattern,
    client_id: cliente.id,
    created_by: utenteId,
    note: `scritta smistando a mano una mail di ${riga.from_address}`,
  }, { onConflict: 'pattern' });
  if (error) return { pattern: null, avviso: 'regola non scritta: ' + error.message };
  return { pattern, avviso };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return json({ ok: false, error: 'non_autenticato' }, 401);

  let corpo: any;
  try { corpo = await req.json(); } catch (_) { return json({ ok: false, error: 'json_non_valido' }, 400); }
  const azione = String(corpo?.azione || '');
  const rigaId = String(corpo?.riga || '');
  if (!rigaId) return json({ ok: false, error: 'riga_mancante' }, 400);

  // Due clienti Supabase, due poteri diversi: uno e' chi ha premuto il tasto,
  // l'altro e' il portale. I controlli si fanno col primo.
  const comeUtente = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  const { data: chi } = await comeUtente.auth.getUser();
  const utenteId = chi?.user?.id;
  if (!utenteId) return json({ ok: false, error: 'non_autenticato' }, 401);

  // Il vero controllo dei permessi: se la policy non gli fa vedere la riga,
  // per lui non esiste, e la risposta e' identica a quella di un id inventato.
  const { data: righe, error: errRiga } = await comeUtente
    .from('expense_inbox').select('*').eq('id', rigaId).limit(1);
  if (errRiga) return json({ ok: false, error: errRiga.message }, 400);
  const riga = righe?.[0];
  if (!riga) return json({ ok: false, error: 'riga_non_trovata' }, 404);
  if (riga.status !== 'da_smistare') {
    return json({ ok: false, error: 'gia_chiusa', status: riga.status }, 409);
  }

  const inventario: any[] = Array.isArray(riga.attachments) ? riga.attachments.map((a: any) => ({ ...a })) : [];
  const conFile = inventario.filter((a) => a.path);

  // ── Scartare ─────────────────────────────────────────────────────────────
  // Il messaggio non e' una spesa (una newsletter, una ricevuta nel corpo del
  // testo, un doppione). I file messi da parte si cancellano: tenerli vuol
  // dire pagare per sempre lo storage di qualcosa che nessuno aprira' piu'.
  // La regola sul mittente si puo' scrivere lo stesso, ed e' il caso utile:
  // "da questo indirizzo non arrivano spese" non si puo' dire, ma "e' di
  // questo cliente" si', e la volta buona non torna in coda.
  if (azione === 'scarta') {
    if (conFile.length) {
      const { error } = await sb.storage.from('expense-receipts').remove(conFile.map((a) => a.path));
      if (error) return json({ ok: false, error: 'storage: ' + error.message }, 500);
    }
    const { error } = await sb.from('expense_inbox').update({
      status: 'scartata',
      assigned_by: utenteId,
      assigned_at: new Date().toISOString(),
      attachments: inventario.map((a) => { const { path: _p, ...resto } = a; return resto; }),
      error_msg: (corpo?.motivo ? String(corpo.motivo).slice(0, 300) : null),
    }).eq('id', rigaId);
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true, scartata: true, file_cancellati: conFile.length });
  }

  if (azione !== 'assegna') return json({ ok: false, error: 'azione_sconosciuta' }, 400);

  // ── Assegnare ────────────────────────────────────────────────────────────
  const clientId = String(corpo?.client_id || '');
  if (!clientId) return json({ ok: false, error: 'cliente_mancante' }, 400);
  if (!conFile.length) return json({ ok: false, error: 'nessun_documento_conservato' }, 400);

  // Anche il cliente si cerca col token di chi chiama: chi vede solo i propri
  // clienti non puo' assegnare una spesa a quelli degli altri.
  const { data: clienti } = await comeUtente
    .from('clients').select('id, company_name, zoho_org_id').eq('id', clientId).limit(1);
  const cliente = clienti?.[0];
  if (!cliente) return json({ ok: false, error: 'cliente_non_trovato' }, 404);

  const spese: string[] = [];
  const problemi: string[] = [];

  for (const a of conFile) {
    const vecchio = a.path;
    try {
      const dl = await sb.storage.from('expense-receipts').download(vecchio);
      if (dl.error || !dl.data) throw new Error('storage: ' + (dl.error?.message || 'file sparito'));
      const bytes = new Uint8Array(await dl.data.arrayBuffer());

      // Il file va nella cartella del cliente, come ogni altra ricevuta: chi
      // un domani guarda il bucket per cliente deve trovarcele tutte, non
      // solo quelle arrivate dall'app.
      const nuovo = `${cliente.id}/${crypto.randomUUID()}.${estensione(a.content_type)}`;
      const mv = await sb.storage.from('expense-receipts').move(vecchio, nuovo);
      if (mv.error) throw new Error('storage: ' + mv.error.message);
      a.path = nuovo;

      const ai = await leggiRicevuta(bytes, a.content_type || 'application/pdf');
      const data = ai?.date && /^\d{4}-\d{2}-\d{2}$/.test(ai.date) ? ai.date : null;
      const taxInvoice = ai?.is_tax_invoice === true;
      const trn = (ai?.supplier_trn || '').toString().replace(/\D/g, '') || null;
      const iva = (taxInvoice && ai && ai.vat_amount != null && !isNaN(Number(ai.vat_amount))) ? Number(ai.vat_amount) : 0;

      const ins = await sb.from('client_expenses').insert({
        client_id: cliente.id,
        zoho_org_id: cliente.zoho_org_id || null,
        storage_path: nuovo,
        mime_type: a.content_type || null,
        vendor: ai?.vendor || null,
        expense_date: data,
        amount: (ai && ai.amount != null && !isNaN(Number(ai.amount))) ? Number(ai.amount) : null,
        currency: ai?.currency || null,
        supplier_trn: trn,
        invoice_number: (ai?.invoice_number || '').toString().trim().slice(0, 60) || null,
        is_tax_invoice: taxInvoice,
        vat_amount: iva,
        ai_raw: ai || null,
        // Chi approva deve sapere che il cliente non l'ha scelto la macchina:
        // l'ha deciso una persona, e se ha sbagliato si vede da qui.
        note: `Ricevuta per email, smistata a mano (${a.filename || 'allegato'})`,
        status: 'pending',
      }).select('id').single();
      if (ins.error) throw new Error('db: ' + ins.error.message);
      spese.push(ins.data.id);
    } catch (e) {
      problemi.push(`${a.filename || 'allegato'}: ${(e as Error).message}`);
    }
  }

  if (!spese.length) {
    // Niente e' andato a buon fine: la riga resta in coda, cosi' si puo'
    // riprovare. Una riga chiusa senza spesa sarebbe un documento perso.
    await sb.from('expense_inbox').update({
      attachments: inventario,
      error_msg: problemi.join(' | ').slice(0, 1000),
    }).eq('id', rigaId);
    return json({ ok: false, error: 'nessuna_spesa_creata', dettagli: problemi }, 500);
  }

  const regola = await scriviRegola(sb, String(corpo?.regola || ''), riga, cliente, utenteId);

  const { error: errUp } = await sb.from('expense_inbox').update({
    client_id: cliente.id,
    match_reason: 'manuale',
    status: 'lavorata',
    assigned_by: utenteId,
    assigned_at: new Date().toISOString(),
    attachments: inventario,
    expense_ids: spese,
    error_msg: problemi.length ? problemi.join(' | ').slice(0, 1000) : null,
  }).eq('id', rigaId);
  if (errUp) return json({ ok: false, error: errUp.message, spese }, 500);

  return json({
    ok: true,
    cliente: cliente.company_name,
    spese,
    regola: regola.pattern,
    avvisi: [regola.avviso, ...problemi].filter(Boolean),
  });
});
