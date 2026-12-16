/**
 * Quale regola sul mittente scrivere, smistando a mano una mail.
 *
 * Sta qui, separata dalla funzione che la salva, perche' e' la decisione che
 * si puo' sbagliare in silenzio: una regola scritta male non da' errore, fa
 * solo finire per mesi le spese di venti clienti nei libri di uno solo. Una
 * cosa cosi' si prova senza rete e senza database — e prova.mjs la prova.
 *
 * `pattern` ha la stessa forma che cerca trovaCliente() in spese-inbox:
 * l'indirizzo intero, oppure `@dominio`.
 */

/**
 * Sulla posta gratuita la regola per dominio e' una trappola: "tutto quello
 * che arriva da @gmail.com e' di questo cliente" attribuirebbe a lui le
 * ricevute di chiunque altro scriva da Gmail. Qui si puo' ricordare solo
 * l'indirizzo esatto, che e' una persona sola.
 */
export const POSTA_GRATUITA = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.it', 'hotmail.com', 'hotmail.it',
  'live.com', 'live.it', 'msn.com', 'yahoo.com', 'yahoo.it', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'libero.it', 'virgilio.it', 'tiscali.it', 'alice.it',
  'protonmail.com', 'proton.me', 'gmx.com', 'gmx.net', 'web.de', 'qq.com', '163.com',
];

export interface Regola {
  /** Cosa scrivere in inbox_senders.pattern. null = non scrivere niente. */
  pattern: string | null;
  /** Cosa dire a chi ha premuto il tasto, se e' stato fatto altro da quel che chiedeva. */
  avviso: string | null;
}

export function patternRegola(tipo: string, fromAddress: string, fromDomain?: string | null): Regola {
  if (tipo !== 'mittente' && tipo !== 'dominio') return { pattern: null, avviso: null };

  const indirizzo = (fromAddress || '').trim().toLowerCase();
  // `expense_inbox.from_domain` e' generata dal database come
  // lower(split_part(from_address,'@',2)): arriva SENZA chiocciola. I pattern
  // di inbox_senders invece ce l'hanno, perche' e' cosi' che li cerca
  // trovaCliente() in spese-inbox. Una chiocciola di differenza e la regola
  // per dominio non combacerebbe mai, senza che nessuno veda un errore.
  const nudo = ((fromDomain || (indirizzo.includes('@') ? indirizzo.split('@')[1] : '')) || '')
    .trim().toLowerCase().replace(/^@/, '');
  const dominio = nudo ? '@' + nudo : '';

  if (tipo === 'dominio') {
    if (!nudo) return { pattern: null, avviso: 'dominio del mittente sconosciuto: regola non scritta' };
    if (POSTA_GRATUITA.includes(nudo)) {
      if (!indirizzo.includes('@')) return { pattern: null, avviso: 'mittente sconosciuto: regola non scritta' };
      return { pattern: indirizzo, avviso: `${dominio} e' posta gratuita: ricordato il solo indirizzo ${indirizzo}` };
    }
    return { pattern: dominio, avviso: null };
  }

  if (!indirizzo.includes('@')) return { pattern: null, avviso: 'mittente sconosciuto: regola non scritta' };
  return { pattern: indirizzo, avviso: null };
}
