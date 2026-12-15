/**
 * spese-inbox — i documenti di spesa arrivano per email, non a mano.
 *
 * Il cliente gira le ricevute dei portali (Meta, Google, Amazon, AWS) al suo
 * indirizzo su spese.indubai.it, oppure mette quell'indirizzo nel campo
 * "billing email" del fornitore una volta sola e non ci pensa piu'.
 * Cloudflare Email Routing consegna la mail all'Email Worker spese-mail, che
 * la passa qui grezza; qui si apre, si leggono gli allegati con Claude e si
 * crea la spesa in stato 'pending'.
 *
 * Il punto: la spesa finisce nella STESSA coda di expenses.html che lo staff
 * usa gia' per i caricamenti dall'app cliente. Nessuna schermata nuova,
 * nessun processo nuovo: cambia solo da dove arriva il documento.
 *
 * Niente provider di posta in mezzo, e nessun costo nuovo: Email Routing e'
 * gratuito e gira su un dominio che abbiamo gia'. Il worker fa solo da
 * portalettere perche' sul piano gratuito dei Workers la CPU e' contata e
 * aprire MIME e PDF la sfonderebbe; qui invece non lo e'.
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
 * verify_jwt = false: la chiama un Worker, che non ha un JWT Supabase. Al
 * posto del JWT c'e' MAIL_INBOX_TOKEN, confrontato a tempo costante. Senza
 * quel segreto la funzione rifiuta tutto: un endpoint pubblico che scrive in
 * contabilita' non puo' fidarsi di chi bussa.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import PostalMime from 'https://esm.sh/postal-mime@4.2.1';
import {
  TIPI_BUONI, allegatiUtili, base64Di, codiceDaIndirizzo, indirizzoNostro,
  sha256Hex, soloIndirizzo, ugualiACostante,
} from './logica.ts';

const SUPABASE_URL  = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY   = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const ANTHROPIC_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
const INBOX_TOKEN   = Deno.env.get('MAIL_INBOX_TOKEN') || '';

const MODELLO = 'claude-haiku-5-5';
const MAX_BYTE = 15 * 1024 * 1024;          // il tetto del bucket expense-receipts

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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
      headers: { 'Content-Type': 'application/json', 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELLO, max_tokens: 2000, messages: [{ role: 'user', content: [source, { type: 'text', text: prompt }] }] }),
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

// ── Il lavoro vero, dopo aver gia' risposto al worker ───────────────────────
async function lavora(sb: any, rigaId: string, utili: any[], cliente: any) {
  const spese: string[] = [];
  const problemi: string[] = [];

  for (const a of utili) {
    try {
      if (a.bytes.length > MAX_BYTE) throw new Error(`troppo grande (${Math.round(a.bytes.length / 1048576)} MB)`);
      const ext  = a.mime === 'application/pdf' ? 'pdf' : (a.mime.split('/')[1] || 'jpg');
      const path = `${cliente.id}/${crypto.randomUUID()}.${ext}`;
      const up = await sb.storage.from('expense-receipts').upload(path, a.bytes, { contentType: a.mime, upsert: false });
      if (up.error) throw new Error('storage: ' + up.error.message);

      const ai = await leggiRicevuta(base64Di(a.bytes), a.mime);
      const data = ai?.date && /^\d{4}-\d{2}-\d{2}$/.test(ai.date) ? ai.date : null;
      const taxInvoice = ai?.is_tax_invoice === true;
      const trn = (ai?.supplier_trn || '').toString().replace(/\D/g, '') || null;
      // IVA solo su tax invoice: niente IVA inventata, come in client-expense.
      const iva = (taxInvoice && ai && ai.vat_amount != null && !isNaN(Number(ai.vat_amount))) ? Number(ai.vat_amount) : 0;

      const ins = await sb.from('client_expenses').insert({
        client_id: cliente.id,
        zoho_org_id: cliente.zoho_org_id || null,
        storage_path: path,
        mime_type: a.mime,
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
        // cliente dall'app: e' arrivata per email.
        note: `Ricevuta per email (${a.filename})`,
        status: 'pending',
      }).select('id').single();
      if (ins.error) throw new Error('db: ' + ins.error.message);
      spese.push(ins.data.id);
    } catch (e) {
      problemi.push(`${a.filename}: ${(e as Error).message}`);
    }
  }

  await sb.from('expense_inbox').update({
    expense_ids: spese,
    status: spese.length ? 'lavorata' : 'errore',
    error_msg: problemi.length ? problemi.join(' | ').slice(0, 1000) : null,
  }).eq('id', rigaId);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  // Niente segreto configurato, niente ingresso: si chiude, non si apre.
  const presentato = req.headers.get('x-inbox-token') || '';
  if (!INBOX_TOKEN || !ugualiACostante(presentato, INBOX_TOKEN)) {
    return json({ ok: false, error: 'token_non_valido' }, 401);
  }

  const grezzo = new Uint8Array(await req.arrayBuffer());
  if (!grezzo.length) return json({ ok: false, error: 'corpo_vuoto' }, 400);

  let mail: any;
  try { mail = await new PostalMime().parse(grezzo.buffer); }
  catch (e) { return json({ ok: false, error: 'mime: ' + (e as Error).message }, 400); }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);

  // SOLO il destinatario dell'inviluppo SMTP, quello a cui la mail e' stata
  // consegnata davvero e che il worker ci passa. Le intestazioni To e Cc le
  // scrive chi manda, e con una regola catch-all chiunque potrebbe spedire a
  // un indirizzo qualsiasi del sottodominio mettendo pero' nel To il codice di
  // un cliente: la spesa finirebbe nei libri di quel cliente. L'inviluppo non
  // si puo' falsificare cosi', ed e' anche l'unico che vede un Ccn.
  const destinatari = [soloIndirizzo(req.headers.get('x-mail-to') || '')].filter(Boolean);
  const mittente = soloIndirizzo(req.headers.get('x-mail-from') || mail.from?.address || '');

  // La regola su Cloudflare e' un catch-all, quindi qui arriva anche cio' che
  // non abbiamo mai consegnato a nessuno. Lo si lascia cadere senza lasciare
  // traccia: una coda da smistare piena di spam non la guarda piu' nessuno,
  // e una coda che nessuno guarda e' peggio di non averla.
  if (!destinatari.some(indirizzoNostro)) {
    return json({ ok: true, ignorata: true });
  }

  const { client: cliente, reason, code } = await trovaCliente(sb, destinatari, mittente);
  const utili = allegatiUtili(mail);
  const meta = (mail.attachments || []).map((a: any) => ({
    filename: a.filename || null, content_type: a.mimeType || null, disposition: a.disposition || null,
  }));

  // L'identita' del messaggio e' Message-ID piu' destinatario: lo stesso
  // messaggio consegnato a due indirizzi sono due consegne, ma lo stesso
  // messaggio riprovato e' lo stesso. In contabilita' un documento contato
  // due volte fa piu' danno di uno mancante.
  const idMsg = (mail.messageId || '').toString().trim();
  const providerId = 'cf:' + (idMsg ? `${idMsg}|${destinatari[0] || ''}` : await sha256Hex(grezzo));

  const senzaAllegati = utili.length === 0;
  const ins = await sb.from('expense_inbox').insert({
    provider_id: providerId,
    to_address: destinatari[0] || null,
    inbound_code: code,
    from_address: mittente || 'sconosciuto',
    subject: (mail.subject || '').toString().slice(0, 500) || null,
    received_at: mail.date || new Date().toISOString(),
    client_id: cliente?.id || null,
    match_reason: reason,
    attachments: meta,
    status: (cliente && !senzaAllegati) ? 'lavorata' : 'da_smistare',
    error_msg: senzaAllegati
      ? (meta.length ? 'nessun allegato leggibile (ne sono arrivati ' + meta.length + ')'
                     : 'nessun allegato: la ricevuta e\' probabilmente nel corpo del messaggio')
      : null,
  }).select('id').single();

  if (ins.error) {
    // 23505 = provider_id gia' visto: l'abbiamo gia' lavorato, va bene cosi'.
    if ((ins.error as any).code === '23505') return json({ ok: true, gia_visto: true });
    return json({ ok: false, error: ins.error.message }, 500);
  }

  // Senza cliente, o senza allegati, non si tocca niente: il messaggio resta
  // in coda e lo smista una persona, che cosi' scrive anche la regola per la
  // prossima volta.
  if (!cliente || senzaAllegati) return json({ ok: true, in_coda: true, id: ins.data.id });

  // Il worker aspetta una risposta, non che leggiamo tre PDF: rispondiamo
  // subito e lavoriamo dopo. Se qualcosa si rompe la riga resta con status
  // 'errore', visibile nel portale, invece di far fallire la consegna.
  const lavoro = lavora(sb, ins.data.id, utili, cliente).catch(async (e) => {
    await sb.from('expense_inbox')
      .update({ status: 'errore', error_msg: (e as Error).message.slice(0, 1000) })
      .eq('id', ins.data.id);
  });
  // @ts-ignore EdgeRuntime esiste solo in produzione
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(lavoro);
  else await lavoro;

  return json({ ok: true, id: ins.data.id, cliente: cliente.company_name, come: reason, allegati: utili.length });
});
