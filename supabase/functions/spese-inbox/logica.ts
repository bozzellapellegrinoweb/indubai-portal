/**
 * Le parti di spese-inbox che si possono provare senza una mail vera: la
 * guardia, l'attribuzione e il filtro degli allegati. Stanno qui, e non dentro
 * index.ts, perche' prova.mjs le importa da questo file: una prova che gira
 * sul codice vero invece che su una copia riscritta a mano.
 */

// Gli stessi tipi che accetta il bucket expense-receipts, meno quelli che
// Claude non sa leggere: un file che passa di qui e poi viene rifiutato dallo
// storage diventa una riga in errore da guardare a mano, cioe' esattamente il
// lavoro che si voleva togliere di mezzo. image/heic resta fuori di proposito
// (il bucket lo accetta, Claude no): una foto HEIC finisce in coda con scritto
// che non c'era niente di leggibile, invece di fallire a meta' strada.
export const TIPI_BUONI = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
export const MAX_ALLEGATI = 10;
export const MIN_BYTE_IMMAGINE = 20 * 1024;   // sotto, e' il logo di una firma

/**
 * Confronto a tempo costante. Un confronto normale si ferma al primo
 * carattere diverso, e da quanto ci mette si indovina il segreto un carattere
 * alla volta.
 */
export function ugualiACostante(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function sha256Hex(dati: Uint8Array | string): Promise<string> {
  const bytes = typeof dati === 'string' ? new TextEncoder().encode(dati) : dati;
  const h = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** invoice-7f3a9c@spese.indubai.it -> 7f3a9c */
export function codiceDaIndirizzo(addr: string): string | null {
  const local = (addr || '').toLowerCase().split('@')[0] || '';
  const m = local.match(/^invoice-([a-f0-9]{4,32})$/);
  return m ? m[1] : null;
}

/**
 * Un indirizzo che abbiamo davvero consegnato noi, cioe' `invoice@` o
 * `invoice-<codice>@`. Serve perche' la regola su Cloudflare e' un catch-all:
 * qualunque cosa@spese.indubai.it arriva qui, spam compreso. Senza questo
 * filtro la coda da smistare si riempirebbe di posta che non ci riguarda.
 * Un codice sbagliato passa lo stesso (combacia con `invoice-<esadecimale>`)
 * e finisce in coda, che e' giusto: un cliente che sbaglia a copiare deve
 * trovare la sua ricevuta da qualche parte, non vederla sparire.
 */
export function indirizzoNostro(addr: string): boolean {
  const local = (addr || '').toLowerCase().split('@')[0] || '';
  return local === 'invoice' || /^invoice-[a-f0-9]{4,32}$/.test(local);
}

export function soloIndirizzo(s: string): string {
  const m = (s || '').match(/<([^>]+)>/);
  return (m ? m[1] : s || '').trim().toLowerCase();
}

export interface Allegato {
  /** La posizione nell'elenco di cio' che e' arrivato davvero, non in questo. */
  indice: number;
  filename: string;
  mime: string;
  disposition: string | null;
  bytes: Uint8Array;
}

/**
 * Gli allegati che vale la pena leggere. Le immagini piccole sono quasi
 * sempre il logo nella firma del mittente o un pixel di tracciamento: darle
 * in pasto a Claude costa e produce spese fantasma da scartare a mano. Un PDF
 * invece resta sempre, anche minuscolo: nessuno allega un PDF per decorazione.
 *
 * Ogni allegato si porta dietro il suo `indice` nell'elenco originale, perche'
 * chi lo mette da parte deve poter scrivere il percorso del file sulla riga
 * giusta di `expense_inbox.attachments`, che e' l'inventario di tutto cio' che
 * e' arrivato: scartato il logo della firma, le posizioni non coincidono piu'.
 */
export function allegatiUtili(mail: { attachments?: unknown[] }): Allegato[] {
  return (mail.attachments || [])
    .map((x: any, i: number) => ({
      indice: i,
      filename: x.filename || 'allegato',
      mime: (x.mimeType || '').toLowerCase(),
      disposition: x.disposition || null,
      bytes: x.content instanceof ArrayBuffer ? new Uint8Array(x.content) : new Uint8Array(x.content?.buffer || []),
    }))
    .filter((a: Allegato) => {
      if (!TIPI_BUONI.includes(a.mime)) return false;
      if (a.mime === 'application/pdf') return true;
      return a.bytes.length >= MIN_BYTE_IMMAGINE;
    })
    .slice(0, MAX_ALLEGATI);
}
