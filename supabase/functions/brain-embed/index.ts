/**
 * brain-embed — calcola gli embedding delle voci del cervello.
 *
 * Perche' esiste una funzione invece di un trigger: gte-small gira nel
 * runtime delle edge function, non dentro Postgres. Un trigger SQL non puo'
 * calcolare un vettore. Quindi il lavoro e' diviso in due:
 *
 *   - il trigger sul database azzera l'embedding quando il testo di una voce
 *     cambia, cosi' la voce torna "da calcolare";
 *   - questa funzione, svegliata da pg_cron, riempie quelle vuote.
 *
 * Nel mezzo la ricerca continua a funzionare: brain_cerca unisce tre segnali
 * e quello vettoriale semplicemente non contribuisce finche' il vettore non
 * c'e'. Una voce appena scritta si trova lo stesso, per testo e trigrammi.
 *
 * Chi puo' chiamarla: solo chi conosce il token del cron, che il database
 * genera da se' e tiene in Vault. Non apre dati, fa partire un calcolo.
 */

const URL_PROGETTO = Deno.env.get("SUPABASE_URL")!;
const CHIAVE_SERVIZIO = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
};

const intestazioni = {
  apikey: CHIAVE_SERVIZIO,
  Authorization: `Bearer ${CHIAVE_SERVIZIO}`,
  "Content-Type": "application/json",
};

function risposta(dati: unknown, stato = 200) {
  return new Response(JSON.stringify(dati), {
    status: stato,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

async function tokenValido(token: string): Promise<boolean> {
  if (!token) return false;
  const r = await fetch(`${URL_PROGETTO}/rest/v1/rpc/brain_token_cron_valido`, {
    method: "POST",
    headers: intestazioni,
    body: JSON.stringify({ p_token: token }),
  });
  if (!r.ok) return false;
  return (await r.json()) === true;
}

// gte-small accetta 512 token. Taglio a 1500 caratteri, che ci sta dentro
// con margine: il titolo e la domanda vengono per primi perche' sono la
// parte che descrive la voce, la risposta riempie quel che resta.
function testoDaIncorporare(v: Record<string, unknown>): string {
  return [v.titolo, v.domanda, v.argomento, v.risposta]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1500);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let corpo: Record<string, unknown> = {};
  try {
    corpo = await req.json();
  } catch { /* corpo vuoto: lo gestisce il controllo del token */ }

  if (!(await tokenValido(String(corpo.token ?? "")))) {
    return risposta({ errore: "non autorizzato" }, 403);
  }

  // Un giro per volta, piccolo: l'edge function ha un tetto di tempo, e
  // meglio dieci giri da cinquanta che uno da seicento interrotto a meta'.
  const limite = Math.min(Math.max(Number(corpo.limite) || 50, 1), 200);

  const r = await fetch(
    `${URL_PROGETTO}/rest/v1/brain_docs` +
      `?embedding=is.null&attivo=is.true` +
      `&select=id,titolo,domanda,argomento,risposta&limit=${limite}`,
    { headers: intestazioni },
  );
  if (!r.ok) return risposta({ errore: `lettura fallita: ${await r.text()}` }, 500);

  const voci = (await r.json()) as Record<string, unknown>[];
  if (!voci.length) return risposta({ fatte: 0, rimaste: 0, nota: "niente da calcolare" });

  // deno-lint-ignore no-explicit-any
  const sessione = new (globalThis as any).Supabase.ai.Session("gte-small");

  let fatte = 0;
  const falliti: string[] = [];
  for (const v of voci) {
    try {
      const vettore: number[] = await sessione.run(testoDaIncorporare(v), {
        mean_pool: true,
        normalize: true,
      });
      const p = await fetch(`${URL_PROGETTO}/rest/v1/brain_docs?id=eq.${v.id}`, {
        method: "PATCH",
        headers: { ...intestazioni, Prefer: "return=minimal" },
        body: JSON.stringify({ embedding: `[${vettore.join(",")}]` }),
      });
      if (p.ok) fatte++;
      else falliti.push(String(v.id));
    } catch (e) {
      falliti.push(String(v.id));
      console.error("embedding fallito", v.id, e instanceof Error ? e.message : e);
    }
  }

  // Quante ne restano, cosi' chi guarda i log sa se il cron sta recuperando
  // o se si e' fermato.
  const c = await fetch(
    `${URL_PROGETTO}/rest/v1/brain_docs?embedding=is.null&attivo=is.true&select=id`,
    { headers: { ...intestazioni, Prefer: "count=exact", Range: "0-0" } },
  );
  const rimaste = Number(c.headers.get("content-range")?.split("/")?.[1] ?? "?");

  return risposta({ fatte, rimaste, falliti: falliti.length });
});
