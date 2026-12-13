/**
 * brain-salute — dice se le dipendenze di Pellegrino Bot rispondono, e
 * misura come il modello spende i token di uscita.
 *
 * La seconda parte e' nata il 13 dicembre 2026, quando le risposte del
 * bot si tagliavano a meta' parola. Il motivo era che su sonnet 5.5 il
 * ragionamento e' acceso di suo, il suo testo torna vuoto, e i suoi
 * token consumano lo stesso max_tokens — che era 900. Qui si misura
 * quanto se ne va davvero, e si prova se i parametri per spegnerlo sono
 * accettati, PRIMA di toccare il bot che usano le persone.
 *
 * Questo e' il punto: una misura su quattro chiamate vere costa pochi
 * centesimi e dura un minuto, e ha chiuso in un colpo una caccia che era
 * gia' costata due diagnosi sbagliate.
 *
 * Attenzione: ogni chiamata consuma credito. Si lancia a mano, non da un
 * cron, con  select brain_prova_salute();  e l'esito arriva in
 * net._http_response. Non risponde a chi non conosce il token del cron,
 * che il database genera da se' e tiene in Vault.
 */

const URL_PROGETTO = Deno.env.get("SUPABASE_URL")!;
const CHIAVE_SERVIZIO = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CHIAVE_CLAUDE = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODELLO = "claude-sonnet-5-5";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
};

/** Una domanda vera, non "di' pronto": una domanda corta non fa pensare
 *  il modello, e misurerebbe un caso che non capita mai. */
const DOMANDA =
  "Spiega in non piu' di otto righe quali passaggi servono per rinnovare " +
  "una licenza di free zone a Dubai, e che cosa rallenta la pratica.";

async function prova(
  nome: string,
  extra: Record<string, unknown>,
  tetto: number,
) {
  const inizio = Date.now();
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": CHIAVE_CLAUDE,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: MODELLO,
      max_tokens: tetto,
      messages: [{ role: "user", content: DOMANDA }],
      ...extra,
    }),
  });
  const testo = await r.text();
  let d: Record<string, unknown> = {};
  try { d = JSON.parse(testo); } catch { /* lasciamo vuoto */ }

  if (!r.ok) {
    return {
      nome, tetto, accettato: false, stato_http: r.status,
      perche: testo.slice(0, 220),
      millisecondi: Date.now() - inizio,
    };
  }

  // deno-lint-ignore no-explicit-any
  const blocchi = (d.content ?? []) as any[];
  const visibile = blocchi.filter((b) => b.type === "text")
    .map((b) => String(b.text ?? "")).join("");
  const pensiero = blocchi.filter((b) => b.type === "thinking").length;
  // deno-lint-ignore no-explicit-any
  const uso = (d.usage ?? {}) as any;

  return {
    nome, tetto, accettato: true,
    stop_reason: d.stop_reason,
    token_uscita: uso.output_tokens,
    caratteri_visibili: visibile.length,
    blocchi_di_pensiero: pensiero,
    // Il numero che spiega tutto: quanti token se ne vanno senza che si
    // veda una lettera. A tre caratteri per token, grossolanamente.
    token_non_visibili: Math.max(0, (uso.output_tokens ?? 0) - Math.round(visibile.length / 3)),
    millisecondi: Date.now() - inizio,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const esito = (d: unknown, s = 200) =>
    new Response(JSON.stringify(d), {
      status: s,
      headers: { ...CORS, "Content-Type": "application/json" },
    });

  let corpo: Record<string, unknown> = {};
  try { corpo = await req.json(); } catch { /* lo prende il controllo sotto */ }

  const r = await fetch(`${URL_PROGETTO}/rest/v1/rpc/brain_token_cron_valido`, {
    method: "POST",
    headers: {
      apikey: CHIAVE_SERVIZIO,
      Authorization: `Bearer ${CHIAVE_SERVIZIO}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_token: String(corpo.token ?? "") }),
  });
  if (!r.ok || (await r.json()) !== true) return esito({ errore: "non autorizzato" }, 403);

  if (!CHIAVE_CLAUDE) return esito({ chiave: false, nota: "ANTHROPIC_API_KEY non presente" }, 200);

  // Quattro misure, una per ipotesi:
  //  1. com'era il bot fino al 13 dicembre, per vedere il guasto;
  //  2. lo stesso con un tetto largo, per vedere quanto spende davvero;
  //  3. ragionamento spento secondo la documentazione di sonnet 5.5;
  //  4. sforzo basso, che la documentazione consiglia per le chat.
  //
  // Esito del 13 dicembre 2026, in token di uscita / caratteri / secondi:
  //   come_era_il_bot     807 / 918 / 8,3      501 token invisibili
  //   tetto_largo         791 / 882 / 7,6      497 token invisibili
  //   senza_ragionamento  417 / 957 / 3,8       98 token invisibili
  //   sforzo_basso        439 / 1013 / 4,7     101 token invisibili
  const misure = [];
  misure.push(await prova("come_era_il_bot", {}, 900));
  misure.push(await prova("tetto_largo", {}, 8000));
  misure.push(await prova("senza_ragionamento", { thinking: { type: "between_tools" } }, 8000));
  misure.push(await prova("sforzo_basso", { output_config: { effort: "low" } }, 8000));

  return esito({ chiave: true, modello: MODELLO, misure });
});
