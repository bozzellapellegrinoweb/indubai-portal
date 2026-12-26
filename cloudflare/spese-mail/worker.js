/**
 * spese-mail — l'Email Worker che sta in ascolto su spese.indubai.it.
 *
 * Cloudflare consegna qui le mail del sottodominio e questo le passa, grezze,
 * alla edge function spese-inbox, che le apre e ne ricava le spese. Il worker
 * non apre niente: sul piano gratuito un handler che si mette a spacchettare
 * MIME e PDF sfonda il limite di CPU e la mail si perde con un EXCEEDED_CPU
 * nei log. Qui dentro ci sta solo il minimo: leggi, inoltra, e se non riesci
 * fallisci in modo che il mittente riprovi.
 *
 * Non c'e' nessun provider di posta in mezzo e non costa niente: Email
 * Routing e' gratuito e questo worker sta nel piano gratuito dei Workers.
 */

const MAX_BYTE = 20 * 1024 * 1024;   // Email Routing rifiuta gia' oltre 25 MiB

export default {
  async email(message, env) {
    const token = env.INBOX_TOKEN;
    const url   = env.INBOX_URL;
    if (!token || !url) {
      // Senza configurazione non si butta via la posta: si rifiuta in modo
      // temporaneo, cosi' il mittente riprova quando sara' a posto.
      throw new Error('spese-mail: INBOX_TOKEN o INBOX_URL mancanti');
    }

    const grezzo = new Uint8Array(await new Response(message.raw).arrayBuffer());
    if (grezzo.length > MAX_BYTE) {
      message.setReject('Messaggio troppo grande: invia la ricevuta come allegato singolo');
      return;
    }

    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'message/rfc822',
        'x-inbox-token': token,
        // Il destinatario vero lo sa solo il worker: nell'inviluppo SMTP c'e'
        // l'indirizzo a cui la mail e' stata consegnata davvero, che nelle
        // intestazioni puo' non comparire (inoltri, liste, Bcc).
        'x-mail-to': message.to || '',
        'x-mail-from': message.from || '',
      },
      body: grezzo,
    });

    if (!r.ok) {
      // Errore qui = fallimento temporaneo per chi ha mandato: la mail resta
      // nella sua coda e torna. Meglio un ritardo che una ricevuta persa.
      const testo = await r.text().catch(() => '');
      throw new Error(`spese-inbox ha risposto ${r.status}: ${testo.slice(0, 200)}`);
    }
  },
};
