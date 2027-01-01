/**
 * Chi sta chiamando: la parte che deve guardare il database.
 *
 * La decisione su cosa puo' fare sta in guardia.ts ed e' pura. Qui c'e' solo
 * il riconoscimento, che per forza tocca la rete: dal token si ricava il
 * `sub`, e dal `sub` si guarda se e' uno del gruppo o un cliente — e, se e'
 * un cliente, **qual e' la sua** organizzazione Zoho. Quella non si chiede
 * mai al browser.
 *
 * Le letture usano la chiave di servizio perche' devono rispondere anche per
 * chi, dalle proprie regole RLS, quelle righe non le vedrebbe. Se la chiave
 * manca, ogni lettura fallisce e il chiamante resta `anonimo`: si chiude,
 * non si apre.
 */
import { type Chiamante, dichiarazioneDelToken, ugualiACostante } from './guardia.ts';

const SB_URL = Deno.env.get('SUPABASE_URL') || '';
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

/** Il sub arriva da un token che il gateway ha gia' verificato, ma finisce in
 *  un indirizzo: si accetta solo se ha la forma di un uuid. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sbGet(path: string): Promise<any> {
  if (!SB_URL || !SB_KEY) return null;
  try {
    const r = await fetch(SB_URL + path, {
      headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY },
    });
    if (!r.ok) {
      // Una lettura fallita non apre la porta: il chiamante resta `anonimo` e
      // si vede la richiesta rifiutata. Ma va detto nei log, perche' da fuori
      // un guasto momentaneo e un rifiuto legittimo si somigliano troppo.
      console.error('zoho/chi: lettura respinta', path, r.status);
      return null;
    }
    return await r.json();
  } catch (e) {
    console.error('zoho/chi: lettura fallita', path, (e as Error).message);
    return null;
  }
}

export async function riconosci(req: Request): Promise<Chiamante> {
  const grezzo = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!grezzo) return { tipo: 'anonimo' };

  // La chiave di servizio si riconosce in due modi: per confronto e dal ruolo
  // dichiarato nel token. Il secondo serve dopo una rotazione della chiave,
  // quando la copia nella variabile d'ambiente e' ancora quella vecchia.
  if (SB_KEY && ugualiACostante(grezzo, SB_KEY)) return { tipo: 'servizio' };
  const dich = dichiarazioneDelToken(grezzo);
  if (dich?.role === 'service_role') return { tipo: 'servizio' };

  // Tutto il resto — compresa la chiave pubblica, che e' un JWT valido con
  // ruolo `anon` e sta scritta in ogni pagina — non e' nessuno.
  if (dich?.role !== 'authenticated' || !dich.sub || !UUID.test(dich.sub)) {
    return { tipo: 'anonimo' };
  }

  const profili = await sbGet(`/rest/v1/profiles?id=eq.${dich.sub}&select=role`);
  const ruolo: string | null = Array.isArray(profili) && profili[0]?.role ? profili[0].role : null;
  if (!ruolo) return { tipo: 'anonimo' };

  // Stessa riga di is_portal_staff() in Postgres: chi non e' cliente ne'
  // ambassador e' del gruppo. Tenerle uguali e' il punto.
  if (ruolo !== 'client' && ruolo !== 'ambassador') {
    return { tipo: 'staff', id: dich.sub };
  }

  const legami = await sbGet(`/rest/v1/client_users?user_id=eq.${dich.sub}&select=client_id`);
  const clientId = Array.isArray(legami) && legami[0]?.client_id ? legami[0].client_id : null;
  if (!clientId || !UUID.test(clientId)) return { tipo: 'cliente', id: dich.sub, org: null };

  const clienti = await sbGet(`/rest/v1/clients?id=eq.${clientId}&select=zoho_org_id`);
  const org = Array.isArray(clienti) && clienti[0]?.zoho_org_id ? String(clienti[0].zoho_org_id) : null;
  return { tipo: 'cliente', id: dich.sub, org };
}
