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

/**
 * Il dominio dello studio. Un indirizzo @indubai.it scritto nella scheda di un
 * cliente e' un collega che segue quella pratica, non il cliente: oggi
 * bianca@indubai.it sta nella scheda di due clienti diversi. Se Bianca inoltra
 * una ricevuta, non e' "la ricevuta di quei due clienti".
 */
export const DOMINIO_STUDIO = 'indubai.it';

/**
 * Il cliente ricavato dall'anagrafica: se a scrivere e' il cliente dal suo
 * indirizzo, di chi sia la spesa lo sappiamo gia', e' in scheda. Senza questo
 * passaggio la coda da smistare si riempie di mail a cui una persona deve
 * rispondere guardando la stessa email che il portale aveva davanti.
 *
 * Due casi in cui NON si attribuisce, e sono il motivo per cui questa
 * decisione sta qui invece che dentro la query:
 *
 * - l'indirizzo e' dello studio: vedi DOMINIO_STUDIO;
 * - lo stesso indirizzo sta nella scheda di piu' clienti. Scegliere "il primo"
 *   vorrebbe dire mettere una spesa nei libri sbagliati in silenzio, che e'
 *   l'unico errore di questa catena che non si vede: la coda, invece, si vede.
 *
 * `trovati` sono i clienti la cui email combacia ESATTAMENTE col mittente. Il
 * confronto esatto lo fa chi chiama, perche' ilike su PostgREST tratta `_`
 * come un carattere qualunque e mario_rossi@ pescherebbe anche marioxrossi@.
 */
export function clienteDaAnagrafica(
  mittente: string,
  trovati: { id: string; company_name?: string }[],
): { client: any | null; motivo: string | null } {
  const ind = (mittente || '').trim().toLowerCase();
  if (!ind.includes('@')) return { client: null, motivo: null };
  if (ind.split('@')[1] === DOMINIO_STUDIO) {
    return { client: null, motivo: `${ind} e' un indirizzo dello studio, non di un cliente` };
  }
  if (!trovati || trovati.length === 0) return { client: null, motivo: null };
  if (trovati.length > 1) {
    const nomi = trovati.map((c) => c.company_name || c.id).join(', ');
    return { client: null, motivo: `questo indirizzo e' in scheda a piu' clienti (${nomi})` };
  }
  return { client: trovati[0], motivo: null };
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
