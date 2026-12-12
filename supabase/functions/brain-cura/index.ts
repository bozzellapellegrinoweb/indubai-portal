/**
 * brain-cura — la pagina di revisione del cervello, lato server.
 *
 * Le tabelle brain_* non si toccano dal browser: hanno RLS accesa senza
 * nessuna policy e nessun grant a authenticated. Non e' una svista, e'
 * la regola — settecento appunti distillati, novantuno dei quali su casi
 * di clienti, non devono poter arrivare al browser di nessuno per sbaglio
 * o per una query costruita a mano con il proprio token.
 *
 * Quindi tutto passa di qui, con la chiave di servizio che non esce mai
 * dal server, e due filtri che stanno prima di ogni cosa:
 *
 *  1. puo_curare_brain() dice se la persona puo' entrare. Admin sempre,
 *     ogni altro ruolo secondo la matrice dei permessi;
 *  2. le voci 'solo_admin' le vede solo un admin, anche fra chi ha il
 *     permesso di curare. Il filtro e' qui, non nella pagina: nascondere
 *     una riga nell'interfaccia non e' una misura di sicurezza.
 *
 * Modificare una voce ne azzera il vettore (ci pensa un trigger) e il
 * cron lo ricalcola entro un minuto: una voce corretta ma cercata con il
 * vettore vecchio sarebbe peggio di una voce sbagliata.
 */

const URL_PROGETTO = Deno.env.get("SUPABASE_URL")!;
const CHIAVE_SERVIZIO = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
};

const servizio = {
  apikey: CHIAVE_SERVIZIO,
  Authorization: `Bearer ${CHIAVE_SERVIZIO}`,
  "Content-Type": "application/json",
};

/** Il gateway ha gia' verificato la firma (verify_jwt), qui si legge e basta. */
function utenteDelToken(token: string): string | null {
  const parti = token.split(".");
  if (parti.length !== 3) return null;
  try {
    const b64 = parti[1].replace(/-/g, "+").replace(/_/g, "/");
    const p = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "=")));
    return typeof p.sub === "string" && p.sub ? p.sub : null;
  } catch {
    return null;
  }
}

async function rpc(nome: string, args: Record<string, unknown>) {
  const r = await fetch(`${URL_PROGETTO}/rest/v1/rpc/${nome}`, {
    method: "POST",
    headers: servizio,
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${nome}: ${await r.text()}`);
  return await r.json();
}

async function rest(percorso: string, init?: RequestInit) {
  const r = await fetch(`${URL_PROGETTO}/rest/v1/${percorso}`, {
    ...init,
    headers: { ...servizio, ...(init?.headers ?? {}) },
  });
  if (!r.ok) throw new Error(await r.text());
  const testo = await r.text();
  return { dati: testo ? JSON.parse(testo) : null, intestazioni: r.headers };
}

/** Solo questi campi si possono cambiare dalla pagina. Gli altri — id,
 *  embedding, created_at, client_id — non sono roba da schermata. */
const CAMPI_MODIFICABILI = [
  "titolo", "domanda", "risposta", "argomento", "tipo",
  "visibilita", "rischio_alto", "fonte", "fonte_data", "tags",
];

const PAGINA = 40;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const rispondi = (d: unknown, s = 200) =>
    new Response(JSON.stringify(d), {
      status: s,
      headers: { ...CORS, "Content-Type": "application/json" },
    });

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const utente = utenteDelToken(token);
  if (!utente) return rispondi({ errore: "serve un accesso al portale" }, 401);

  let corpo: Record<string, unknown> = {};
  try {
    corpo = await req.json();
  } catch { /* lo prende il controllo sull'azione */ }

  // ── I due filtri, prima di tutto ───────────────────────────────────
  let puo = false;
  let ruolo = "";
  try {
    puo = await rpc("puo_curare_brain", { p_utente: utente }) === true;
    const { dati } = await rest(`profiles?id=eq.${utente}&select=role`);
    ruolo = String(dati?.[0]?.role ?? "");
  } catch (e) {
    console.error("controllo del permesso non riuscito", e);
    return rispondi({ errore: "non riesco a controllare il permesso" }, 500);
  }
  if (!puo) return rispondi({ errore: "questa pagina non e' per il tuo ruolo" }, 403);

  const eAdmin = ruolo === "admin";
  // Chi non e' admin non vede le voci riservate, nemmeno cercandole.
  const velo = eAdmin ? "" : "&visibilita=neq.solo_admin";

  const azione = String(corpo.azione ?? "");

  try {
    switch (azione) {
      // ── I numeri in cima ───────────────────────────────────────────
      case "conti": {
        const conti = await rpc("brain_conti", {});
        return rispondi({ conti, admin: eAdmin });
      }

      // ── L'elenco, con i filtri ─────────────────────────────────────
      case "elenco": {
        const f: string[] = [];
        const testo = String(corpo.testo ?? "").trim();
        if (testo) {
          // or= vuole le virgole dentro i valori protette: via le sue.
          const pulito = testo.replace(/[(),*]/g, " ").trim();
          if (pulito) {
            f.push(`or=(titolo.ilike.*${pulito}*,risposta.ilike.*${pulito}*,` +
                   `domanda.ilike.*${pulito}*,cliente_nome.ilike.*${pulito}*)`);
          }
        }
        for (const [chiave, campo] of [
          ["argomento", "argomento"], ["fonte", "fonte"],
          ["affidabilita", "affidabilita"], ["tipo", "tipo"],
          ["visibilita", "visibilita"],
        ] as const) {
          const v = String(corpo[chiave] ?? "").trim();
          if (v) f.push(`${campo}=eq.${encodeURIComponent(v)}`);
        }
        if (corpo.rischio === true) f.push("rischio_alto=is.true");
        if (corpo.attivo === true) f.push("attivo=is.true");
        if (corpo.attivo === false) f.push("attivo=is.false");

        const pagina = Math.max(0, Number(corpo.pagina ?? 0) | 0);
        const da = pagina * PAGINA;
        const colonne = "id,titolo,domanda,risposta,argomento,tipo,fonte,fonte_ref," +
          "fonte_data,affidabilita,rischio_alto,visibilita,cliente_nome,tags,attivo,updated_at";

        const { dati, intestazioni } = await rest(
          `brain_docs?select=${colonne}${velo}` +
            (f.length ? "&" + f.join("&") : "") +
            `&order=updated_at.desc&limit=${PAGINA}&offset=${da}`,
          { headers: { Prefer: "count=exact" } },
        );
        const totale = Number(intestazioni.get("content-range")?.split("/")?.[1] ?? "0");
        return rispondi({ voci: dati ?? [], totale, pagina, per_pagina: PAGINA });
      }

      // ── Salvare una correzione ─────────────────────────────────────
      case "salva": {
        const id = String(corpo.id ?? "");
        if (!id) return rispondi({ errore: "manca l'id" }, 400);
        const campi = (corpo.campi ?? {}) as Record<string, unknown>;
        const da_scrivere: Record<string, unknown> = {};
        for (const c of CAMPI_MODIFICABILI) {
          if (c in campi) da_scrivere[c] = campi[c];
        }
        // Solo un admin puo' rendere riservata una voce o toglierle il velo.
        if ("visibilita" in da_scrivere && !eAdmin) delete da_scrivere.visibilita;
        if (!Object.keys(da_scrivere).length) {
          return rispondi({ errore: "niente da cambiare" }, 400);
        }
        da_scrivere.updated_at = new Date().toISOString();

        const { dati } = await rest(`brain_docs?id=eq.${id}${velo}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(da_scrivere),
        });
        if (!dati?.length) return rispondi({ errore: "voce non trovata" }, 404);
        return rispondi({ voce: dati[0] });
      }

      // ── Verificata, da verificare, superata ────────────────────────
      case "stato": {
        const id = String(corpo.id ?? "");
        const a = String(corpo.a ?? "");
        if (!id) return rispondi({ errore: "manca l'id" }, 400);
        if (!["verificata", "da_verificare", "superata"].includes(a)) {
          return rispondi({ errore: "stato sconosciuto" }, 400);
        }
        // Una voce superata esce dal cervello: il bot non la deve piu'
        // citare. Una verificata ci entra, anche se era una bozza.
        const da_scrivere: Record<string, unknown> = {
          affidabilita: a,
          attivo: a !== "superata",
          updated_at: new Date().toISOString(),
        };
        const { dati } = await rest(`brain_docs?id=eq.${id}${velo}`, {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify(da_scrivere),
        });
        if (!dati?.length) return rispondi({ errore: "voce non trovata" }, 404);
        return rispondi({ voce: dati[0] });
      }

      // ── Le bozze nate dalle risposte di Pellegrino ─────────────────
      case "bozze": {
        const { dati } = await rest(
          "brain_escalations?select=id,nota,created_at,chiusa_il,task_id," +
            "doc:brain_docs(id,titolo,domanda,risposta,affidabilita,attivo,fonte_ref)," +
            "domanda:brain_queries(domanda,created_at)" +
            "&order=created_at.desc&limit=60",
        );
        return rispondi({ bozze: dati ?? [] });
      }

      // ── Le voci che dicono quasi la stessa cosa ────────────────────
      case "gemelle": {
        const soglia = Number(corpo.soglia ?? 0.14);
        // Il velo lo mette la funzione SQL, non questo file: cosi' il
        // testo di una voce riservata non esce nemmeno dal database per
        // un senior, invece di uscire e venire scartato qui.
        const coppie = await rpc("brain_contraddizioni", {
          p_soglia: Number.isFinite(soglia) ? soglia : 0.14,
          p_lim: 400,
          p_vede_riservate: eAdmin,
        });
        const solo = corpo.solo_discordi === true;
        const filtrate = (coppie as Record<string, unknown>[])
          .filter((c) => !solo || c.discorde === true)
          .slice(0, 120);
        return rispondi({ coppie: filtrate });
      }

      default:
        return rispondi({ errore: "azione sconosciuta" }, 400);
    }
  } catch (e) {
    console.error("brain-cura", azione, e);
    return rispondi({ errore: String((e as Error).message ?? e) }, 500);
  }
});
