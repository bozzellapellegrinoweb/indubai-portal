// Chi puo' far partire un'email dal portale, e verso chi.
//
// Prima: chiunque. send-email controllava solo che il token non fosse vuoto,
// non che fosse valido. Con la chiave pubblica del progetto — che sta nel
// codice di ogni pagina, in chiaro, ed e' pubblica per costruzione — si
// poteva mandare posta da noreply@indubai.it a qualunque indirizzo, con
// qualunque testo. Non serviva nemmeno un account.
//
// Qui la decisione sta in una funzione pura, con la sua prova, perche' una
// guardia sbagliata non da' errore: o entra chiunque, e non si vede, o non
// entra piu' nessuno, e le email del portale smettono in silenzio.

/** Domini di casa. Un cliente puo' scrivere qui dentro, non altrove. */
export const DOMINI_INTERNI = ['pellegrinobozzella.com', 'indubai.it'];

/**
 * Gli eventi che una pagina pubblica puo' far partire senza nessun accesso.
 * La raccolta dati del Testamento si apre da un link, senza login: il cliente
 * compila e lo studio deve saperlo. Il destinatario pero' non lo sceglie chi
 * chiama: lo impone questo file.
 */
export const EVENTI_PUBBLICI = ['will_onboarding_submitted', 'will_intake_submitted'];

/** Dove finiscono gli avvisi delle pagine pubbliche, qualunque cosa chiedano. */
export const DESTINATARIO_PUBBLICO = 'info@pellegrinobozzella.com';

export type Chiamante = 'servizio' | 'token' | 'staff' | 'cliente' | 'anonimo';

export type Esito = {
  ok: boolean;
  destinatari: string[];
  motivo: string;
};

/** Confronto a tempo costante: un `===` su un segreto si misura. */
export function ugualiACostante(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function eInterno(indirizzo: string): boolean {
  const dominio = String(indirizzo || '').toLowerCase().split('@')[1] || '';
  return DOMINI_INTERNI.includes(dominio);
}

/**
 * Che cosa dichiara il token, senza verificarne la firma.
 *
 * La firma la verifica gia' il gateway, perche' questa funzione sta con
 * `verify_jwt = true`: un JWT con `role: authenticated` e una firma falsa
 * viene respinto con 401 prima di arrivare qui — provato. Quindi quello che
 * arriva e' firmato dal progetto, e leggere il payload basta.
 *
 * Si legge invece di chiedere a `auth.getUser` perche' quella e' una chiamata
 * di rete: se fallisce per un momento, un utente vero diventerebbe anonimo e
 * le email del portale smetterebbero senza un errore.
 *
 * Se `verify_jwt` passasse a false, questa lettura non varrebbe piu' niente:
 * per questo send-email e' scritta per nome in supabase/config.toml.
 *
 * Vale anche per `service_role`: un token di servizio firmato dal progetto e'
 * la chiave di servizio, qualunque copia sia. Riconoscerla da qui, e non solo
 * confrontandola con la variabile d'ambiente, evita che una rotazione o una
 * copia vecchia su Vercel fermi in silenzio gli invii del server — benvenuto
 * ai clienti, ambassador, ferie, report dei dipendenti.
 */
export function dichiarazioneDelToken(token: string): { ruolo: string; utente: string } {
  try {
    const parti = String(token || '').split('.');
    if (parti.length !== 3) return { ruolo: '', utente: '' };
    const grezzo = parti[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(grezzo + '='.repeat((4 - grezzo.length % 4) % 4)));
    return { ruolo: String(payload?.role || ''), utente: String(payload?.sub || '') };
  } catch (_) {
    return { ruolo: '', utente: '' };
  }
}

/**
 * La decisione, dati i fatti che index.ts ha gia' raccolto.
 *
 * - servizio: chiave service role. E' il server che parla al server.
 * - token:    segreto condiviso nel corpo, per i trigger del database.
 * - staff:    JWT valido di un profilo interno.
 * - cliente:  JWT valido di un cliente o ambassador. Puo' avvisare lo studio,
 *             non puo' scrivere a terzi dal nostro dominio.
 * - anonimo:  nessun accesso valido. Solo gli eventi delle pagine pubbliche,
 *             e il destinatario glielo imponiamo noi.
 */
export function decidiInvio(fatti: {
  chiamante: Chiamante;
  evento?: string | null;
  destinatari: string[];
}): Esito {
  const { chiamante, destinatari } = fatti;
  const evento = fatti.evento || '';
  const puliti = (destinatari || []).map(d => String(d || '').trim()).filter(Boolean);

  if (chiamante === 'servizio' || chiamante === 'token' || chiamante === 'staff') {
    if (!puliti.length) return { ok: false, destinatari: [], motivo: 'nessun destinatario' };
    return { ok: true, destinatari: puliti, motivo: 'chiamante di fiducia: ' + chiamante };
  }

  if (chiamante === 'cliente') {
    if (!puliti.length) return { ok: false, destinatari: [], motivo: 'nessun destinatario' };
    const fuori = puliti.filter(d => !eInterno(d));
    if (fuori.length) {
      return {
        ok: false,
        destinatari: [],
        motivo: "un cliente puo' scrivere solo agli indirizzi di casa",
      };
    }
    return { ok: true, destinatari: puliti, motivo: 'cliente verso casa' };
  }

  // anonimo
  if (!EVENTI_PUBBLICI.includes(evento)) {
    return {
      ok: false,
      destinatari: [],
      motivo: 'senza accesso valido si possono far partire solo ' + EVENTI_PUBBLICI.join(' e '),
    };
  }
  return {
    ok: true,
    destinatari: [DESTINATARIO_PUBBLICO],
    motivo: 'pagina pubblica, destinatario imposto',
  };
}
