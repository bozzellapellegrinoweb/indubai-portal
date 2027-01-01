/**
 * La guardia dei conti Zoho Books: chi puo' chiedere cosa, e per chi.
 *
 * Fino al 1 gennaio 2027 non c'era. `zoho-proxy` e `bright-service` avevano
 * verify_jwt = false e dentro non guardavano nessuno: rispondevano a chiunque,
 * senza token — provato con una chiamata a mani vuote, che tornava 500 sul
 * corpo malformato invece di 401. Fra le azioni ci sono `list_orgs`, che
 * elenca tutte le organizzazioni Zoho senza bisogno di sapere niente, e poi
 * `get_invoices` e `get_expenses` per ognuna. La dashboard del portale clienti
 * passava la chiave pubblica e l'`org_id` preso dalla pagina: bastava
 * cambiarlo nel browser per chiedere i conti di un altro.
 *
 * Come per `send-email`, la decisione sta qui, pura, e si prova da sola:
 * una guardia sbaglia in due modi e nessuno dei due da' errore. O entra
 * chiunque, e non se ne accorge nessuno. O non entra piu' nessuno, e le
 * pagine dei conti smettono di funzionare in silenzio.
 *
 *   node supabase/functions/_shared/zoho/prova.mjs
 */

export const AZIONI = [
  'list_orgs',
  'client_summary',
  'cron_sync',
  'get_invoices',
  'get_expenses',
  'create_expenses',
  'parse_pdf',
] as const;
export type Azione = (typeof AZIONI)[number];

/** Le azioni che un cliente del portale puo' chiedere: una sola, e solo sui
 *  propri conti. Tutto il resto e' roba dello studio. */
export const AZIONI_DEL_CLIENTE: readonly string[] = ['client_summary'];

export type Chiamante =
  | { tipo: 'servizio' }
  | { tipo: 'staff'; id: string }
  | { tipo: 'cliente'; id: string; org: string | null }
  | { tipo: 'anonimo' };

export type Esito =
  | { ok: true; org_id: string | null }
  | { ok: false; stato: number; errore: string };

/**
 * Legge il payload di un JWT senza verificarne la firma.
 *
 * Si puo' fare solo perche' la firma la verifica il gateway: con
 * verify_jwt = true un token contraffatto viene respinto con 401 prima di
 * arrivare qui. Per questo `zoho-proxy` e `bright-service` sono scritte per
 * nome in supabase/config.toml — con false, chiunque potrebbe dichiararsi
 * `authenticated` con il `sub` di un altro, e questa guardia non varrebbe
 * niente.
 *
 * Non si chiede a `auth.getUser`, per la stessa ragione di send-email: e'
 * una chiamata di rete in piu', e se fallisse un momento uno del gruppo
 * diventerebbe anonimo e i conti sparirebbero senza un errore.
 */
export function dichiarazioneDelToken(
  jwt: string | null | undefined,
): { role: string | null; sub: string | null } | null {
  if (!jwt) return null;
  const pezzi = jwt.split('.');
  if (pezzi.length !== 3) return null;
  try {
    const p = pezzi[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(p.padEnd(Math.ceil(p.length / 4) * 4, '=')));
    if (!payload || typeof payload !== 'object') return null;
    return {
      role: typeof payload.role === 'string' ? payload.role : null,
      sub: typeof payload.sub === 'string' ? payload.sub : null,
    };
  } catch (_) {
    return null;
  }
}

/** Confronto che non si ferma al primo carattere diverso. */
export function ugualiACostante(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * La decisione.
 *
 * Il punto che conta: per un cliente l'organizzazione **non** e' quella che
 * ha chiesto, e' la sua. `orgChiesto` viene dal browser, quindi non e' un
 * dato, e' una proposta.
 */
export function decide(
  chi: Chiamante,
  azione: string,
  orgChiesto: string | null | undefined,
): Esito {
  if (!AZIONI.includes(azione as Azione)) {
    return { ok: false, stato: 400, errore: 'azione_sconosciuta' };
  }

  if (chi.tipo === 'anonimo') {
    // La chiave pubblica del progetto e' un JWT valido e sta scritta in ogni
    // pagina: «ha un token» non vuol dire «e' qualcuno».
    return { ok: false, stato: 403, errore: 'serve_un_accesso' };
  }

  if (chi.tipo === 'servizio' || chi.tipo === 'staff') {
    return { ok: true, org_id: orgChiesto ?? null };
  }

  if (!AZIONI_DEL_CLIENTE.includes(azione)) {
    return { ok: false, stato: 403, errore: 'solo_i_propri_conti' };
  }
  if (!chi.org) {
    return { ok: false, stato: 404, errore: 'nessun_account_zoho' };
  }
  return { ok: true, org_id: chi.org };
}
