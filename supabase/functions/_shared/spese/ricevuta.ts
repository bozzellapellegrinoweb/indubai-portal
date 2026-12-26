/**
 * Leggere una ricevuta UAE con Claude: una volta sola, per tutte le strade.
 *
 * Lo stesso documento puo' entrare dall'app del cliente (client-expense), per
 * email (spese-inbox) o da una mano che lo smista (spese-coda). Chi approva in
 * expenses.html vede una coda sola, e deve poter confrontare due spese senza
 * chiedersi da dove sono entrate: se il prompt o il modello divergono, due
 * documenti identici producono due letture diverse e quella domanda diventa
 * legittima.
 *
 * Per questo il prompt e il modello stanno qui, e non in una copia per
 * funzione. client-expense ha ancora la sua, piu' vecchia: va portata qui
 * anche quella, ma e' un rilascio a parte perche' tocca la strada che i
 * clienti usano ogni giorno.
 */

/** I tipi di immagine che Claude sa leggere. Un PDF prende un'altra strada. */
const IMMAGINI = ['image/jpeg', 'image/png', 'image/webp'];

/** Il modello e' uno per tutte le strade: vedi sopra. */
export const MODELLO_RICEVUTE = 'claude-haiku-5-5';

function base64Di(bytes: Uint8Array): string {
  // A pezzi: String.fromCharCode su un file intero sfonda lo stack.
  let s = '';
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) s += String.fromCharCode(...bytes.subarray(i, i + passo));
  return btoa(s);
}

/**
 * Prende il file com'e', non gia' convertito: il base64 serve solo all'API di
 * Claude e nessun chiamante deve saperlo. Torna l'oggetto letto, oppure null
 * se non si e' potuto leggere — e null vuol dire "lo compila una persona",
 * mai "non c'e' nessuna spesa".
 */
export async function leggiRicevuta(bytes: Uint8Array, mime: string) {
  const base64 = base64Di(bytes);
  const ANTHROPIC_KEY = Deno.env.get('ANTHROPIC_API_KEY') || '';
  if (!ANTHROPIC_KEY) return null;
  const isPdf = mime === 'application/pdf';
  const source = isPdf
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: IMMAGINI.includes(mime) ? mime : 'image/jpeg', data: base64 } };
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
      body: JSON.stringify({ model: MODELLO_RICEVUTE, max_tokens: 2000, messages: [{ role: 'user', content: [source, { type: 'text', text: prompt }] }] }),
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
