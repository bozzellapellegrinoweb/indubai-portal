/**
 * I conti Zoho Books del portale: una sola implementazione, servita da due
 * indirizzi — `zoho-proxy` e `bright-service`. Erano due copie che si erano
 * separate, e la correzione sulla quota dei token Zoho era finita in quella
 * che quasi nessuno chiamava, mentre sei pagine su sette usavano l'altra.
 *
 * Chi puo' chiedere cosa lo decide _shared/zoho/guardia.ts, che si prova da
 * sola; chi sta chiamando lo riconosce _shared/zoho/chi.ts.
 */
import { decide } from '../_shared/zoho/guardia.ts';
import { riconosci } from '../_shared/zoho/chi.ts';

const ZOHO_CLIENT_ID = Deno.env.get("ZOHO_CLIENT_ID")!;
const ZOHO_CLIENT_SECRET = Deno.env.get("ZOHO_CLIENT_SECRET")!;
const ZOHO_REFRESH_TOKEN = Deno.env.get("ZOHO_REFRESH_TOKEN")!;
const ZOHO_API_BASE = "https://www.zohoapis.com/books/v3";
const SB_URL = "https://gvdoqcgkzbziqufahhxh.supabase.co";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Zoho consente 10 access token ogni 10 minuti per refresh token, poi
// risponde "Access Denied". Con la cache nella memoria dell'istanza ogni
// istanza nuova ne consumava uno, e questa funzione e' quella che il portale
// chiama di piu': la quota finiva senza che si capisse perche'. La cache sta
// quindi nel database, condivisa con le altre edge function.
let cachedToken: { token: string; expires: number } | null = null;

async function readSharedToken(): Promise<{ token: string; expires: number } | null> {
  try {
    const r = await fetch(SB_URL + "/rest/v1/zoho_token_cache?id=eq.zoho&select=access_token,expires_at", {
      headers: { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY },
    });
    const rows = await r.json();
    const row = rows?.[0];
    if (!row) return null;
    return { token: row.access_token, expires: new Date(row.expires_at).getTime() };
  } catch (_) { return null; }
}

async function writeSharedToken(token: string, expires: number) {
  try {
    await fetch(SB_URL + "/rest/v1/zoho_token_cache", {
      method: "POST",
      headers: {
        "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        id: "zoho", access_token: token,
        expires_at: new Date(expires).toISOString(), updated_at: new Date().toISOString(),
      }),
    });
  } catch (_) { /* la cache e' un'ottimizzazione: se non si scrive, si rifara' */ }
}

async function getAccessToken(): Promise<string> {
  const MARGINE = 120000;
  if (cachedToken && Date.now() < cachedToken.expires - MARGINE) {
    return cachedToken.token;
  }

  const shared = await readSharedToken();
  if (shared && Date.now() < shared.expires - MARGINE) {
    cachedToken = shared;
    return shared.token;
  }

  const res = await fetch("https://accounts.zoho.com/oauth/v2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: ZOHO_REFRESH_TOKEN,
      client_id: ZOHO_CLIENT_ID,
      client_secret: ZOHO_CLIENT_SECRET,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!data.access_token) {
    // Quota esaurita: se in cache c'e' ancora un token valido, meglio quello
    // che rispondere con un errore.
    if (shared && Date.now() < shared.expires) {
      cachedToken = shared;
      return shared.token;
    }
    throw new Error("Token refresh failed: " + (data.error || res.status));
  }
  const expires = Date.now() + Number(data.expires_in || 3600) * 1000;
  cachedToken = { token: data.access_token, expires };
  await writeSharedToken(data.access_token, expires);
  return data.access_token;
}

async function zohoGet(path: string, token: string) {
  const res = await fetch(ZOHO_API_BASE + path, {
    headers: { Authorization: "Zoho-oauthtoken " + token },
  });
  return res.json();
}

async function sbGet(path: string) {
  const res = await fetch(SB_URL + path, {
    headers: { "apikey": SB_KEY, "Authorization": "Bearer " + SB_KEY },
  });
  return res.json();
}

async function sbUpsert(table: string, data: any) {
  const res = await fetch(SB_URL + "/rest/v1/" + table, {
    method: "POST",
    headers: {
      "apikey": SB_KEY,
      "Authorization": "Bearer " + SB_KEY,
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates",
    },
    body: JSON.stringify(data),
  });
  return res;
}

async function fetchAllInvoices(orgId: string, dateStart: string, dateEnd: string, token: string) {
  let page = 1;
  let all: any[] = [];
  while (true) {
    const path = "/invoices?organization_id=" + orgId + "&date_start=" + dateStart + "&date_end=" + dateEnd + "&filter_by=Status.All&per_page=200&page=" + page;
    const res = await zohoGet(path, token);
    all = all.concat(res.invoices || []);
    if (!res.page_context || !res.page_context.has_more_page) break;
    page++;
  }
  return all;
}

function toAED(inv: any): number {
  const total = parseFloat(inv.total) || 0;
  const rate = parseFloat(inv.exchange_rate) || 1;
  return (inv.currency_code || "AED") === "AED" ? total : total * rate;
}

function toAEDBalance(inv: any): number {
  const bal = parseFloat(inv.balance) || 0;
  const rate = parseFloat(inv.exchange_rate) || 1;
  return (inv.currency_code || "AED") === "AED" ? bal : bal * rate;
}

async function calcSummary(org_id: string, token: string) {
  const today = new Date();
  const todayStr = today.toISOString().split("T")[0];
  const year = today.getFullYear();
  const yearStart = year + "-01-01";
  const prevYear = year - 1;
  const r12Start = new Date(today);
  r12Start.setMonth(r12Start.getMonth() - 12);
  const r12Str = r12Start.toISOString().split("T")[0];

  const r12Invoices = await fetchAllInvoices(org_id, r12Str, todayStr, token);
  const prevInvoices = await fetchAllInvoices(org_id, prevYear + "-01-01", prevYear + "-12-31", token);
  const yearInvoices = r12Invoices.filter(function(inv: any) { return inv.date >= yearStart; });

  let totalBilled = 0, totalPaid = 0, totalUnpaid = 0, countOverdue = 0;
  let lastInvoice: any = null;

  for (let i = 0; i < yearInvoices.length; i++) {
    const inv = yearInvoices[i];
    const total = parseFloat(inv.total) || 0;
    const bal = parseFloat(inv.balance) || 0;
    totalBilled += total; totalPaid += total - bal;
    if (inv.status === "overdue") { totalUnpaid += bal; countOverdue++; }
    else if (inv.status !== "paid" && inv.status !== "void") totalUnpaid += bal;
    if (!lastInvoice || inv.date > lastInvoice.date)
      lastInvoice = { number: inv.invoice_number, date: inv.date, total: total, status: inv.status, currency: inv.currency_code };
  }

  let rolling12AED = 0, totalBilledAED = 0, totalPaidAED = 0, totalUnpaidAED = 0, prevYearAED = 0;
  for (let i = 0; i < r12Invoices.length; i++) if (r12Invoices[i].status !== "void") rolling12AED += toAED(r12Invoices[i]);
  for (let i = 0; i < yearInvoices.length; i++) if (yearInvoices[i].status !== "void") {
    totalBilledAED += toAED(yearInvoices[i]);
    totalPaidAED += toAED(yearInvoices[i]) - toAEDBalance(yearInvoices[i]);
    totalUnpaidAED += toAEDBalance(yearInvoices[i]);
  }
  for (let i = 0; i < prevInvoices.length; i++) if (prevInvoices[i].status !== "void") prevYearAED += toAED(prevInvoices[i]);

  return {
    year: year, totalBilled: totalBilled, totalPaid: totalPaid, totalUnpaid: totalUnpaid,
    countInvoices: yearInvoices.length, countOverdue: countOverdue, lastInvoice: lastInvoice,
    orgCurrency: yearInvoices.length > 0 ? (yearInvoices[0].currency_code || "AED") : "AED",
    totalBilledAED: totalBilledAED, totalPaidAED: totalPaidAED, totalUnpaidAED: totalUnpaidAED,
    rolling12AED: rolling12AED, rolling12Start: r12Str,
    vatStatus: rolling12AED >= 375000 ? "exceeded" : rolling12AED >= 300000 ? "warning" : "ok",
    vatThreshold: 375000, vatWarnAt: 300000, prevYearAED: prevYearAED,
  };
}

export async function servi(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const action = body.action;

    // Prima di tutto: chi sta chiamando, e puo' chiedere questo?
    // Sta qui e non dopo anche per un motivo pratico: cosi' una chiamata che
    // non deve passare non consuma uno dei dieci token Zoho ogni dieci minuti.
    const chi = await riconosci(req);
    const esito = decide(chi, action, body.org_id);
    if (!esito.ok) {
      console.log('zoho: rifiutata', JSON.stringify({ chi: chi.tipo, action, errore: esito.errore }));
      return new Response(JSON.stringify({ error: esito.errore }), {
        status: esito.stato, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // Per un cliente questa NON e' l'organizzazione che ha chiesto: e' la sua.
    const org_id = esito.org_id;

    const token = await getAccessToken();

    if (action === "list_orgs") {
      const data = await zohoGet("/organizations", token);
      return new Response(JSON.stringify(data), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "client_summary" && org_id) {
      const summary = await calcSummary(org_id, token);
      return new Response(JSON.stringify(summary), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (action === "cron_sync") {
      const clients = await sbGet("/rest/v1/clients?zoho_org_id=not.is.null&is_active=eq.true&select=id,company_name,zoho_org_id");

      if (!Array.isArray(clients) || clients.length === 0) {
        return new Response(JSON.stringify({ synced: 0, errors: 0, clientsFound: Array.isArray(clients) ? 0 : clients }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let synced = 0, errors = 0;
      for (let i = 0; i < clients.length; i++) {
        const client = clients[i];
        try {
          const s = await calcSummary(client.zoho_org_id, token);
          await sbUpsert("zoho_snapshots", {
            client_id: client.id,
            updated_at: new Date().toISOString(),
            rolling12_aed: s.rolling12AED,
            total_billed_aed: s.totalBilledAED,
            total_unpaid_aed: s.totalUnpaidAED,
            vat_status: s.vatStatus,
            year: s.year,
            count_invoices: s.countInvoices,
            count_overdue: s.countOverdue,
            org_currency: s.orgCurrency,
          });

          // Also sync client_financials for client portal
          const allTimeInvoices = await fetchAllInvoices(client.zoho_org_id, "2000-01-01", new Date().toISOString().split("T")[0], token);
          let totalInvoicedAllTime = 0, totalCollectedAllTime = 0;
          for (let j = 0; j < allTimeInvoices.length; j++) {
            const inv = allTimeInvoices[j];
            if (inv.status === "void") continue;
            const total = toAED(inv);
            const bal = toAEDBalance(inv);
            totalInvoicedAllTime += total;
            totalCollectedAllTime += total - bal;
          }
          await sbUpsert("client_financials", {
            client_id: client.id,
            zoho_org_id: client.zoho_org_id,
            total_invoiced: Math.round(totalInvoicedAllTime),
            total_collected: Math.round(totalCollectedAllTime),
            total_outstanding: Math.round(s.totalUnpaidAED),
            invoiced_12m: Math.round(s.rolling12AED),
            invoice_count: s.countInvoices,
            currency: "AED",
            last_synced_at: new Date().toISOString(),
          });
          synced++;
        } catch (e) {
          errors++;
        }
      }

      return new Response(JSON.stringify({ synced: synced, errors: errors }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Get invoices for reconciliation ──────────────────────────
    if (action === "get_invoices" && org_id) {
      const dateStart = body.date_start || "2024-01-01";
      const dateEnd = body.date_end || new Date().toISOString().split("T")[0];
      const invoices = await fetchAllInvoices(org_id, dateStart, dateEnd, token);
      return new Response(JSON.stringify({ invoices }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Get expenses for reconciliation ───────────────────────────
    if (action === "get_expenses" && org_id) {
      const dateStart = body.date_start || "2024-01-01";
      const dateEnd = body.date_end || new Date().toISOString().split("T")[0];
      let page = 1;
      let all: any[] = [];
      while (true) {
        const path = "/expenses?organization_id=" + org_id + "&date_start=" + dateStart + "&date_end=" + dateEnd + "&per_page=200&page=" + page;
        const res = await zohoGet(path, token);
        all = all.concat(res.expenses || []);
        if (!res.page_context || !res.page_context.has_more_page) break;
        page++;
      }
      return new Response(JSON.stringify({ expenses: all }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Create expenses in Zoho Books (batch) ─────────────────────
    if (action === "create_expenses" && org_id) {
      const transactions = body.transactions;
      if (!transactions?.length) throw new Error("transactions array required");

      const results: any[] = [];
      for (const tx of transactions) {
        const expenseDate = tx.date; // YYYY-MM-DD
        const amount = tx.debit > 0 ? tx.debit : tx.credit;
        const expenseBody = {
          date: expenseDate,
          amount: Number(amount),
          description: tx.description || "Uncategorized bank transaction",
          reference_number: tx.reference || "",
          is_billable: false,
        };
        try {
          const r = await fetch(
            `${ZOHO_API_BASE}/expenses?organization_id=${org_id}`,
            {
              method: "POST",
              headers: { Authorization: "Zoho-oauthtoken " + token, "Content-Type": "application/json" },
              body: JSON.stringify(expenseBody),
            }
          );
          const data = await r.json();
          results.push({ ok: data.code === 0, id: data.expense?.expense_id, description: tx.description, error: data.code !== 0 ? data.message : undefined });
        } catch (e: any) {
          results.push({ ok: false, description: tx.description, error: e.message });
        }
      }
      const successCount = results.filter(r => r.ok).length;
      return new Response(JSON.stringify({ code: 0, message: `${successCount}/${transactions.length} expenses created`, results }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── Parse PDF bank statement via Claude Vision ──────────────
    if (action === "parse_pdf" && body.pdf_base64) {
      const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY");
      if (!ANTHROPIC_KEY) throw new Error("ANTHROPIC_API_KEY not configured");

      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ANTHROPIC_KEY,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "pdfs-2024-09-25",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5-20251001",
          max_tokens: 8000,
          messages: [{
            role: "user",
            content: [
              {
                type: "document",
                source: { type: "base64", media_type: "application/pdf", data: body.pdf_base64 },
              },
              {
                type: "text",
                text: `Extract ALL transactions from this bank statement PDF. Return ONLY a JSON object with this exact structure, no other text:
{
  "bank_name": "detected bank name",
  "currency": "AED or other",
  "account_number": "if visible",
  "period": "statement period",
  "transactions": [
    {
      "date": "YYYY-MM-DD",
      "description": "transaction description",
      "reference": "reference number if any",
      "debit": 0.00,
      "credit": 0.00,
      "balance": 0.00
    }
  ]
}

Rules:
- date MUST be in YYYY-MM-DD format
- debit and credit are numbers (0 if not applicable)
- Include ALL transactions, do not skip any
- Return valid JSON only, no markdown, no explanation`
              }
            ]
          }]
        }),
      });

      if (!r.ok) {
        const errBody = await r.text();
        return new Response(JSON.stringify({ error: "Anthropic API error: " + r.status, detail: errBody.substring(0, 300) }), {
          status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      const aiData = await r.json();
      const text = aiData?.content?.[0]?.text || "";

      if (!text) {
        return new Response(JSON.stringify({ error: "Empty AI response", aiResponse: JSON.stringify(aiData).substring(0, 500) }), {
          status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }

      // Extract JSON from response (handle potential markdown wrapping)
      let jsonStr = text;
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) jsonStr = jsonMatch[0];

      try {
        const parsed = JSON.parse(jsonStr);
        return new Response(JSON.stringify(parsed), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      } catch (pe) {
        return new Response(JSON.stringify({ error: "Failed to parse AI response", raw: text.substring(0, 500) }), {
          status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }

    return new Response(JSON.stringify({ error: "Unknown action" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
}
