/**
 * spese-inbox — i documenti di spesa arrivano per email, non a mano.
 *
 * Il cliente gira le ricevute dei portali (Meta, Google, Amazon, AWS) al suo
 * indirizzo su spese.indubai.it, oppure mette quell'indirizzo nel campo
 * "billing email" del fornitore una volta sola e non ci pensa piu'. Resend
 * riceve, ci avvisa con un webhook, noi scarichiamo gli allegati, li leggiamo
 * con Claude e creiamo la spesa in stato 'pending'.
 *
 * Il punto: la spesa finisce nella STESSA coda di expenses.html che lo staff
 * usa gia' per i caricamenti dall'app cliente. Nessuna schermata nuova,
 * nessun processo nuovo: cambia solo da dove arriva il documento.
 *
 * Il problema difficile non e' leggere la ricevuta — quello lo fa gia'
 * client-expense. E' sapere DI CHI e', perche' Meta manda la stessa fattura
 * allo stesso modo per venti clienti diversi. Per questo l'attribuzione ha un
 * ordine, e l'AI non ne fa parte:
 *   1. il codice nell'indirizzo (invoice-7f3a9c@spese.indubai.it) — certo;
 *   2. il mittente, se qualcuno ha gia' scritto la regola smistando a mano;
 *   3. niente: il messaggio resta in coda e lo smista una persona, e quel
 *      click scrive la regola del punto 2.
 * Un'attribuzione sbagliata mette la spesa di un cliente nei libri di un
 * altro. Meglio una coda da smistare che un indovinello.
 *
 * verify_jwt = false: lo chiama Resend, che non ha un JWT Supabase. Al posto
 * del JWT c'e' la firma Standard Webhooks, verificata qui sotto. Senza il
 * segreto configurato la funzione rifiuta tutto: un endpoint pubblico che
 * scrive in contabilita' non puo' fidarsi di chi bussa.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL   = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY    = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const ANTHROPIC_KEY  = Deno.env.get('ANTHROPIC_API_KEY') || '';
// Scaricare gli allegati di una mail ricevuta e' lettura, non invio: la chiave
// di send-email e' ristretta al solo invio e qui non basta. Ripiega su quella
// finche' RESEND_FULL_KEY non c'e', cosi' la funzione non si rompe a meta'
// configurazione: fallira' con un errore leggibile nella riga della coda.
const RESEND_KEY     = Deno.env.get('RESEND_FULL_KEY') || Deno.env.get('RESEND_API_KEY') || '';
const WEBHOOK_SECRET = Deno.env.get('RESEND_WEBHOOK_SECRET') || '';

const MODELLO = 'claude-haiku-5-5';
const MAX_ALLEGATI = 10;
const MAX_BYTE = 18 * 1024 * 1024;          // oltre, Claude non lo legge comunque
const TIPI_BUONI = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// ── Firma Standard Webhooks ────────────────────────────────────────────────
// id.timestamp.payload firmati in HMAC-SHA256 con il segreto (base64, dopo il
// prefisso whsec_). L'header puo' contenere piu' firme separate da spazio,
// perche' durante una rotazione ne valgono due: ne basta una giusta.
async function firmaValida(raw: string, h: Headers): Promise<boolean> {
  if (!WEBHOOK_SECRET) return false;
  const id   = h.get('webhook-id')        || h.get('svix-id')        || '';
  const ts   = h.get('webhook-timestamp') || h.get('svix-timestamp') || '';
  const sigs = h.get('webhook-signature') || h.get('svix-signature') || '';
  if (!id || !ts || !sigs) return false;

  // Un messaggio vecchio e' un messaggio rigiocato: cinque minuti di finestra.
  const eta = Math.abs(Date.now() / 1000 - Number(ts));
  if (!isFinite(eta) || eta > 300) return false;

  const segreto = WEBHOOK_SECRET.startsWith('whsec_') ? WEBHOOK_SECRET.slice(6) : WEBHOOK_SECRET;
  let chiaveBytes: Uint8Array;
  try { chiaveBytes = Uint8Array.from(atob(segreto), (c) => c.charCodeAt(0)); }
  catch (_) { return false; }

  const chiave = await crypto.subtle.importKey('raw', chiaveBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const firma  = await crypto.subtle.sign('HMAC', chiave, new TextEncoder().encode(`${id}.${ts}.${raw}`));
  const atteso = btoa(String.fromCharCode(...new Uint8Array(firma)));

  return sigs.split(' ').some((p) => {
    const [ver, val] = p.split(',');
    return ver === 'v1' && val === atteso;
  });
}

// ── Lettura della ricevuta ─────────────────────────────────────────────────
// Stesso prompt di client-expense: le due strade devono produrre la stessa
// spesa, altrimenti chi approva non sa piu' cosa sta guardando.
async function leggiRicevuta(base64: string, mime: string) {
  if (!ANTHROPIC_KEY) return null;
  const isPdf = mime === 'application/pdf';
  const source = isPdf
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: TIPI_BUONI.includes(mime) ? mime : 'image/jpeg', data: base64 } };
  const prompt = `You are reading a single UAE expense receipt or tax invoice. Return ONLY a JSON object, no other text:
{
  "vendor": "actual merchant name",
  "date": "YYYY-MM-DD",
  "amount": 0.00,
  "currency": "AED/EUR/USD/...",
  "supplier_trn": "",
  "invoice_number": "",
  "subtotal": 0.00,
  "line_items": [{ "description": "", "amount": 0.00, "taxable": false }],
  "is_tax_invoice": false,
  "vat_amount": 0.00,
  "category_guess": ""
}
Rules:
- vendor = the actual shop/restaurant/business (trading name) where the purchase was made, usually the biggest name/logo at the top of the receipt. Do NOT use the payment processor, acquiring bank, POS/terminal descriptor or gateway (ignore names such as Merchant Services, ADCB, Mashreq, Network International, Payment Gateway, POS). If both a processor descriptor and a store name appear, always use the store name.
- amount = grand total actually paid (numbers only).
- date in YYYY-MM-DD; if unclear use empty string.
- subtotal = the net total before VAT exactly as printed (the "Subtotal" line). 0 if the document does not show one.
- line_items = one entry per product/service row printed on the document, in order, with "amount" = that row's NET line amount as printed. "taxable" = true only for the rows the VAT is charged on; false for rows that are exempt, zero-rated or out of scope (typical for UAE government fees, visa/ID charges and disbursements, where VAT applies only to the agency's own service fee). If the document shows no breakdown, return an empty array rather than guessing.
- invoice_number = the document number printed by the supplier (Invoice No, Tax Invoice No, Receipt No, Bill No). Keep it exactly as printed, letters and separators included. Empty string if none is printed.
- supplier_trn = the SUPPLIER's Tax Registration Number: a ~15-digit number, usually labelled TRN, Tax Reg. No, TRN No, or VATIN. Digits only. Empty string if none is printed.
- is_tax_invoice = true ONLY if BOTH are present: (a) a supplier TRN is printed, AND (b) VAT/tax is evidenced — either an explicit VAT/Tax line, or wording that the total is inclusive of VAT / 5%. The words "Tax Invoice" support this but the TRN is mandatory. A plain sales receipt / slip with no TRN is NOT a tax invoice.
- vat_amount:
  - If is_tax_invoice is false -> 0 (do NOT invent VAT).
  - If a VAT/tax amount is explicitly printed -> that number.
  - If it is a tax invoice stating the total is inclusive of 5% VAT but no separate line is shown -> amount * 5 / 105, rounded to 2 decimals.
- category_guess = a short, generic accounting expense category in English that best fits this purchase, chosen from common Zoho Books-style names, e.g.: "Meals and Entertainment", "Fuel/Mileage Expenses", "Travel Expense", "Automobile Expense", "Office Supplies", "Telephone Expense", "Internet Expense", "Rent Expense", "Repairs and Maintenance", "IT and Internet Expenses", "Advertising And Marketing", "Consultant Expense", "Bank Fees and Charges", "Printing and Stationery", "Postage", "Lodging", "Purchase", "Other Expenses". Pick the single closest; empty string only if truly impossible to tell.
- Return valid JSON only, no markdown.`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: MODELLO,
        max_tokens: 2000,
        messages: [{ role: 'user', content: [source, { type: 'text', text: prompt }] }],
      }),
    });
    if (!r.ok) return null;
    const d = await r.json();
    // Sui modelli recenti il ragionamento sta in un blocco a parte: il testo
    // non e' per forza il primo. brain-salute ha gia' pagato questo scotto.
    const text = (d?.content || []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n');
    const m = text.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : null;
  } catch (_) {
    return null;
  }
}

// ── Attribuzione ───────────────────────────────────────────────────────────
function codiceDaIndirizzo(addr: string): string | null {
  // invoice-7f3a9c@spese.indubai.it -> 7f3a9c
  const local = (addr || '').toLowerCase().split('@')[0] || '';
  const m = local.match(/^invoice-([a-f0-9]{4,32})$/);
  return m ? m[1] : null;
}

function soloIndirizzo(s: string): string {
  const m = (s || '').match(/<([^>]+)>/);
  return (m ? m[1] : s || '').trim().toLowerCase();
}

async function trovaCliente(sb: any, destinatari: string[], mittente: string) {
  for (const d of destinatari) {
    const code = codiceDaIndirizzo(d);
    if (!code) continue;
    const { data } = await sb.from('clients')
      .select('id, company_name, zoho_org_id').eq('inbound_code', code).limit(1);
    if (data?.[0]) return { client: data[0], reason: 'codice', code };
  }

  const dominio = '@' + (mittente.split('@')[1] || '');
  const { data: regole } = await sb.from('inbox_senders')
    .select('pattern, client_id').in('pattern', [mittente, dominio]);
  if (regole?.length) {
    // L'indirizzo intero batte il dominio: e' la regola piu' specifica.
    const scelta = regole.find((r: any) => r.pattern === mittente) || regole[0];
    const { data } = await sb.from('clients')
      .select('id, company_name, zoho_org_id').eq('id', scelta.client_id).limit(1);
    if (data?.[0]) return { client: data[0], reason: 'mittente', code: null };
  }

  return { client: null, reason: null, code: null };
}

// ── Allegati ───────────────────────────────────────────────────────────────
async function allegatiDi(emailId: string) {
  if (!RESEND_KEY) throw new Error('RESEND_FULL_KEY non configurata');
  const r = await fetch(`https://api.resend.com/emails/receiving/${emailId}/attachments`, {
    headers: { Authorization: `Bearer ${RESEND_KEY}` },
  });
  if (!r.ok) throw new Error(`resend allegati ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const d = await r.json();
  return Array.isArray(d?.data) ? d.data : [];
}

function base64Di(bytes: Uint8Array): string {
  // A pezzi: String.fromCharCode su un file intero sfonda lo stack.
  let s = '';
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) {
    s += String.fromCharCode(...bytes.subarray(i, i + passo));
  }
  return btoa(s);
}

// ── Il lavoro vero, dopo aver gia' risposto a Resend ───────────────────────
async function lavora(sb: any, rigaId: string, emailId: string, cliente: any) {
  const allegati = await allegatiDi(emailId);
  const meta = allegati.map((a: any) => ({
    id: a.id, filename: a.filename, content_type: a.content_type, size: a.size ?? null,
  }));

  const utili = allegati
    .filter((a: any) => TIPI_BUONI.includes((a.content_type || '').toLowerCase()))
    .slice(0, MAX_ALLEGATI);

  if (!utili.length) {
    await sb.from('expense_inbox').update({
      attachments: meta,
      status: 'da_smistare',
      error_msg: allegati.length
        ? 'nessun allegato leggibile (ne sono arrivati ' + allegati.length + ')'
        : 'nessun allegato: la ricevuta e\' probabilmente nel corpo del messaggio',
    }).eq('id', rigaId);
    return;
  }

  const spese: string[] = [];
  const problemi: string[] = [];

  for (const a of utili) {
    try {
      const dl = await fetch(a.download_url);
      if (!dl.ok) throw new Error(`download ${dl.status}`);
      const bytes = new Uint8Array(await dl.arrayBuffer());
      if (bytes.length > MAX_BYTE) throw new Error(`troppo grande (${Math.round(bytes.length / 1048576)} MB)`);

      const mime = (a.content_type || 'application/pdf').toLowerCase();
      const ext  = mime === 'application/pdf' ? 'pdf' : (mime.split('/')[1] || 'jpg');
      const path = `${cliente.id}/${crypto.randomUUID()}.${ext}`;
      const up = await sb.storage.from('expense-receipts').upload(path, bytes, { contentType: mime, upsert: false });
      if (up.error) throw new Error('storage: ' + up.error.message);

      const ai = await leggiRicevuta(base64Di(bytes), mime);
      const data = ai?.date && /^\d{4}-\d{2}-\d{2}$/.test(ai.date) ? ai.date : null;
      const taxInvoice = ai?.is_tax_invoice === true;
      const trn = (ai?.supplier_trn || '').toString().replace(/\D/g, '') || null;
      // IVA solo su tax invoice: niente IVA inventata, come in client-expense.
      const iva = (taxInvoice && ai && ai.vat_amount != null && !isNaN(Number(ai.vat_amount)))
        ? Number(ai.vat_amount) : 0;

      const ins = await sb.from('client_expenses').insert({
        client_id: cliente.id,
        zoho_org_id: cliente.zoho_org_id || null,
        storage_path: path,
        mime_type: mime,
        vendor: ai?.vendor || null,
        expense_date: data,
        amount: (ai && ai.amount != null && !isNaN(Number(ai.amount))) ? Number(ai.amount) : null,
        currency: ai?.currency || null,
        supplier_trn: trn,
        invoice_number: (ai?.invoice_number || '').toString().trim().slice(0, 60) || null,
        is_tax_invoice: taxInvoice,
        vat_amount: iva,
        ai_raw: ai || null,
        // Chi approva deve vedere subito che questa non l'ha caricata il
        // cliente dall'app: e' arrivata per email, e da chi.
        note: `Ricevuta per email (${a.filename || 'allegato'})`,
        status: 'pending',
      }).select('id').single();
      if (ins.error) throw new Error('db: ' + ins.error.message);
      spese.push(ins.data.id);
    } catch (e) {
      problemi.push(`${a.filename || a.id}: ${(e as Error).message}`);
    }
  }

  await sb.from('expense_inbox').update({
    attachments: meta,
    expense_ids: spese,
    status: spese.length ? 'lavorata' : 'errore',
    error_msg: problemi.length ? problemi.join(' | ').slice(0, 1000) : null,
  }).eq('id', rigaId);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  const raw = await req.text();
  if (!(await firmaValida(raw, req.headers))) {
    return json({ ok: false, error: 'firma_non_valida' }, 401);
  }

  let evento: any;
  try { evento = JSON.parse(raw); } catch (_) { return json({ ok: false, error: 'json' }, 400); }
  if (evento?.type !== 'email.received') return json({ ok: true, ignorato: evento?.type || null });

  const d = evento.data || {};
  const emailId = (d.email_id || '').toString();
  if (!emailId) return json({ ok: false, error: 'email_id_mancante' }, 400);

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);

  const destinatari = [...(d.to || []), ...(d.received_for || [])]
    .map((x: any) => soloIndirizzo(String(x))).filter(Boolean);
  const mittente = soloIndirizzo(String(d.from || ''));

  const { client: cliente, reason, code } = await trovaCliente(sb, destinatari, mittente);

  // L'inserimento e' la guardia contro i doppioni: provider_id e' unique, e un
  // webhook ripetuto non puo' creare la stessa spesa due volte. In
  // contabilita' un documento contato due volte fa piu' danno di uno mancante.
  const ins = await sb.from('expense_inbox').insert({
    provider_id: emailId,
    to_address: destinatari[0] || null,
    inbound_code: code,
    from_address: mittente || 'sconosciuto',
    subject: (d.subject || '').toString().slice(0, 500) || null,
    received_at: d.created_at || new Date().toISOString(),
    client_id: cliente?.id || null,
    match_reason: reason,
    status: cliente ? 'lavorata' : 'da_smistare',
  }).select('id').single();

  if (ins.error) {
    // 23505 = provider_id gia' visto: l'abbiamo gia' lavorato, va bene cosi'.
    if ((ins.error as any).code === '23505') return json({ ok: true, gia_visto: true });
    return json({ ok: false, error: ins.error.message }, 500);
  }

  if (!cliente) {
    // Senza cliente non si tocca niente: il messaggio resta in coda e lo
    // smista una persona, che cosi' scrive anche la regola per la prossima.
    return json({ ok: true, in_coda: true, id: ins.data.id });
  }

  // Resend aspetta una risposta, non che leggiamo tre PDF: rispondiamo subito
  // e lavoriamo dopo. Se qualcosa si rompe la riga resta con status 'errore',
  // visibile nel portale, invece di far scadere il webhook.
  const lavoro = lavora(sb, ins.data.id, emailId, cliente).catch(async (e) => {
    await sb.from('expense_inbox')
      .update({ status: 'errore', error_msg: (e as Error).message.slice(0, 1000) })
      .eq('id', ins.data.id);
  });
  // @ts-ignore EdgeRuntime esiste solo in produzione
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(lavoro);
  else await lavoro;

  return json({ ok: true, id: ins.data.id, cliente: cliente.company_name, come: reason });
});
