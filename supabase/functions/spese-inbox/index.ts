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
  allegatiUtili, clienteDaAnagrafica, codiceDaIndirizzo, indirizzoNostro,
  sha256Hex, soloIndirizzo, ugualiACostante,
} from './logica.ts';
import { leggiRicevuta } from '../_shared/spese/ricevuta.ts';

const SUPABASE_URL  = Deno.env.get('SUPABASE_URL') || '';
const SERVICE_KEY   = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const INBOX_TOKEN   = Deno.env.get('MAIL_INBOX_TOKEN') || '';

const MAX_BYTE = 15 * 1024 * 1024;          // il tetto del bucket expense-receipts
const PREFISSO_CODA = '_coda';              // dove aspettano i documenti senza cliente
const CODA_MAX = 300;                       // oltre, non si conservano piu' allegati

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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

  // 3) L'email in anagrafica. Una regola su inbox_senders e' una decisione che
  //    qualcuno ha preso smistando; questa no, e' un dato che abbiamo gia'. Sta
  //    dopo le regole proprio per questo: se una persona ha deciso altrimenti,
  //    la sua decisione vale piu' della scheda.
  const ind = soloIndirizzo(mittente);
  if (ind.includes('@')) {
    const { data: candidati } = await sb.from('clients')
      .select('id, company_name, zoho_org_id, email').ilike('email', ind).limit(20);
    const esatti = (candidati || []).filter(
      (c: any) => String(c.email || '').trim().toLowerCase() === ind);
    const { client: daScheda } = clienteDaAnagrafica(ind, esatti);
    if (daScheda) return { client: daScheda, reason: 'anagrafica', code: null };
  }

  return { client: null, reason: null, code: null };
}

// ── Quando il cliente non si sa ───────────────────────────────────────
/**
 * Il documento di cui non sappiamo ancora il cliente non si butta: si mette da
 * parte sotto `_coda/<riga>/`, nello stesso bucket delle altre ricevute, e il
 * percorso si scrive sulla riga del suo allegato.
 *
 * Senza questo passaggio la coda da smistare sarebbe un elenco di nomi di file
 * senza i file: chi smista leggerebbe "invoice.pdf" da Meta e non avrebbe modo
 * di sapere di chi e' ne' di quanto, cioe' dovrebbe comunque andare a cercare
 * la mail. Il punto della coda e' che il documento ci sia gia'.
 *
 * Il tetto non e' prudenza astratta: `invoice@spese.indubai.it` lo conosce
 * chiunque lo riceva, e senza un limite basta ripetere l'invio per riempire il
 * bucket un PDF alla volta. Oltre il tetto la riga resta in coda, con scritto
 * perche' il file non c'e'.
 */
async function parcheggia(sb: any, rigaId: string, utili: any[], meta: any[]) {
  const { count } = await sb.from('expense_inbox')
    .select('id', { count: 'exact', head: true }).eq('status', 'da_smistare');
  if ((count || 0) > CODA_MAX) {
    await sb.from('expense_inbox').update({
      error_msg: `coda piena (${count} messaggi da smistare): allegati non conservati`,
    }).eq('id', rigaId);
    return;
  }

  const inventario = meta.map((m: any) => ({ ...m }));
  const problemi: string[] = [];

  for (const a of utili) {
    try {
      if (a.bytes.length > MAX_BYTE) throw new Error(`troppo grande (${Math.round(a.bytes.length / 1048576)} MB)`);
      const ext  = a.mime === 'application/pdf' ? 'pdf' : (a.mime.split('/')[1] || 'jpg');
      const path = `${PREFISSO_CODA}/${rigaId}/${crypto.randomUUID()}.${ext}`;
      const up = await sb.storage.from('expense-receipts').upload(path, a.bytes, { contentType: a.mime, upsert: false });
      if (up.error) throw new Error('storage: ' + up.error.message);
      if (inventario[a.indice]) {
        inventario[a.indice].path = path;
        inventario[a.indice].bytes = a.bytes.length;
        // Si legge anche senza sapere di chi e'. Costa una chiamata, e fa la
        // differenza fra una coda che dice "invoice.pdf, 1077 byte" e una che
        // dice "AL MANARA TRADING, 400 AED, 14/12": chi smista non deve aprire
        // niente, e il nome del fornitore e' quello che permette di suggerire
        // il cliente. Un errore qui non ferma il parcheggio: il file e' gia'
        // salvo, e senza lettura la tessera mostra solo meno roba.
        try {
          inventario[a.indice].letto = await leggiRicevuta(a.bytes, a.mime);
        } catch (_) { /* si smista lo stesso, a mano */ }
      }
    } catch (e) {
      problemi.push(`${a.filename}: ${(e as Error).message}`);
    }
  }

  await sb.from('expense_inbox').update({
    attachments: inventario,
    error_msg: problemi.length ? problemi.join(' | ').slice(0, 1000) : null,
  }).eq('id', rigaId);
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

      const ai = await leggiRicevuta(a.bytes, a.mime);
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
    // from_domain NON si scrive: e' una colonna generata
    // (lower(split_part(from_address,'@',2))), e scriverla fa fallire tutta
    // la insert. Il dominio arriva quindi senza la chiocciola, e chi lo usa
    // per una regola deve rimettercela: lo fa patternRegola().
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

  // Senza cliente il messaggio resta in coda e lo smista una persona, che cosi'
  // scrive anche la regola per la prossima volta. Il documento pero' si
  // conserva subito: e' l'unica copia che abbiamo, la mail non la teniamo.
  if (!cliente || senzaAllegati) {
    if (senzaAllegati) return json({ ok: true, in_coda: true, id: ins.data.id });
    const messa = parcheggia(sb, ins.data.id, utili, meta).catch(async (e) => {
      await sb.from('expense_inbox')
        .update({ error_msg: 'allegati non conservati: ' + (e as Error).message.slice(0, 900) })
        .eq('id', ins.data.id);
    });
    // @ts-ignore EdgeRuntime esiste solo in produzione
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(messa);
    else await messa;
    return json({ ok: true, in_coda: true, id: ins.data.id, da_smistare: utili.length });
  }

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
