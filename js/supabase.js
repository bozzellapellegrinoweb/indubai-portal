// ============================================================
// InDubai Portal — Supabase Client
// ============================================================

// Check configuration
if (!window.ENV_SUPABASE_URL || window.ENV_SUPABASE_ANON_KEY === 'REPLACE_WITH_ANON_KEY') {
  document.addEventListener('DOMContentLoaded', () => {
    document.body.innerHTML = `
      <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#1a3a5c;font-family:Inter,sans-serif">
        <div style="background:white;border-radius:16px;padding:40px;max-width:500px;width:100%">
          <div style="font-size:28px;font-weight:900;color:#1a3a5c;margin-bottom:8px">InDubai Portal</div>
          <div style="color:#c9a84c;font-weight:700;margin-bottom:24px">⚙ Setup richiesto</div>
          <p style="color:#6b7a95;font-size:14px;margin-bottom:20px">
            Inserisci la <strong>Anon Key</strong> di Supabase nel file <code>js/config.js</code> su GitHub,
            oppure aggiungila come variabile d'ambiente <code>SUPABASE_ANON_KEY</code> su Vercel.
          </p>
          <div style="background:#f0f4f8;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;color:#1a3a5c">
            Supabase → Settings → API → anon public key
          </div>
        </div>
      </div>`;
  });
}

const SUPABASE_URL = window.ENV_SUPABASE_URL;
const SUPABASE_ANON_KEY = window.ENV_SUPABASE_ANON_KEY;

// ── Low-level fetch wrapper ──────────────────────────────────

async function sbFetch(path, options = {}, _retry = true) {
  const token = getSessionToken() || SUPABASE_ANON_KEY;
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    ...options,
    cache: 'no-store',
    headers: {
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Prefer': options.prefer || '',
      ...(options.headers || {}),
    },
  });

  // Auto-refresh on 401 (expired JWT)
  if (res.status === 401 && _retry) {
    const refreshed = await tryRefreshSession();
    if (refreshed) return sbFetch(path, options, false);
  }

  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (!res.ok) {
    console.error('Supabase error:', res.status, data);
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

async function tryRefreshSession() {
  try {
    const session = getSession();
    if (!session?.refresh_token) return false;
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'apikey': SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    setSession({ ...data, profile: session.profile });
    return true;
  } catch { return false; }
}

// ── Auth ─────────────────────────────────────────────────────

const AUTH_KEY = 'indubai_session';

function getSession() {
  try { return JSON.parse(localStorage.getItem(AUTH_KEY)); } catch { return null; }
}
function setSession(data) { localStorage.setItem(AUTH_KEY, JSON.stringify(data)); }
function clearSession() { localStorage.removeItem(AUTH_KEY); }
function getSessionToken() { return getSession()?.access_token || null; }
function getCurrentUser() { return getSession()?.user || null; }

async function signIn(email, password) {
  const data = await sbFetch('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setSession(data);

  // Load profile
  const profile = await sbFetch(`/rest/v1/profiles?id=eq.${data.user.id}&select=*`);
  if (profile?.[0]) {
    const session = getSession();
    session.profile = profile[0];
    setSession(session);
  }
  return data;
}

async function signOut() {
  try {
    await sbFetch('/auth/v1/logout', { method: 'POST' });
  } catch {}
  clearSession();
  window.location.href = '/login.html';
}

function requireAuth() {
  const session = getSession();
  if (!session?.access_token) {
    window.location.href = '/login.html';
    return null;
  }
  return session;
}

function getCurrentProfile() {
  return getSession()?.profile || null;
}

function isAdmin() {
  return getCurrentProfile()?.role === 'admin';
}

// ── Database helpers ─────────────────────────────────────────

const db = {

  // Generic select
  async select(table, { filter = '', columns = '*', order = '', limit = null } = {}) {
    let path = `/rest/v1/${table}?select=${columns}`;
    if (filter) path += `&${filter}`;
    if (order) path += `&order=${order}`;
    if (limit) path += `&limit=${limit}`;
    return sbFetch(path);
  },

  // PostgREST tronca a 1000 righe per richiesta e NON lo dice: la risposta e'
  // un 200 con meno dati. Finche' una tabella sta sotto le mille non si vede
  // niente, poi un giorno la supera e la pagina comincia a perdere righe in
  // silenzio. E' successo agli abbonamenti: le righe di dicembre create
  // dall'allineamento hanno portato il 2026 a 1083, e la griglia ha smesso di
  // rileggere i pagamenti segnati a mano.
  //
  // Qui si chiede una pagina per volta finche' ne torna una corta. Da usare
  // ovunque il numero di righe possa crescere con gli anni.
  async selectAll(table, { filter = '', columns = '*', order = '', pageSize = 1000 } = {}) {
    const tutte = [];
    for (let offset = 0; ; offset += pageSize) {
      const parti = [filter, `limit=${pageSize}`, `offset=${offset}`].filter(Boolean);
      const pagina = await this.select(table, { filter: parti.join('&'), columns, order });
      if (!pagina || !pagina.length) break;
      tutte.push(...pagina);
      if (pagina.length < pageSize) break;
    }
    return tutte;
  },

  // Insert one or many rows
  async insert(table, rows, { returning = true } = {}) {
    return sbFetch(`/rest/v1/${table}`, {
      method: 'POST',
      prefer: returning ? 'return=representation' : 'return=minimal',
      body: JSON.stringify(rows),
    });
  },

  // Update matching rows
  // returning:false quando chi scrive non ha il permesso di LEGGERE la riga.
  // PostgREST con return=representation fa un RETURNING, e il RETURNING ha
  // bisogno della SELECT: senza, l'aggiornamento riesce ma la risposta e' un
  // 42501 e sembra fallito. Succede su brain_queries, dove si puo' votare la
  // propria domanda ma non rileggerla.
  async update(table, filter, updates, { returning = true } = {}) {
    return sbFetch(`/rest/v1/${table}?${filter}`, {
      method: 'PATCH',
      prefer: returning ? 'return=representation' : 'return=minimal',
      body: JSON.stringify(updates),
    });
  },

  // Chiama una funzione del database. Serve dove una policy non basta: per
  // esempio cambiare UNA colonna di profiles senza aprire l'intera tabella,
  // che conterrebbe anche il ruolo.
  async rpc(nome, args = {}) {
    return sbFetch(`/rest/v1/rpc/${nome}`, {
      method: 'POST',
      body: JSON.stringify(args),
    });
  },

  // Delete matching rows
  async delete(table, filter) {
    return sbFetch(`/rest/v1/${table}?${filter}`, {
      method: 'DELETE',
      prefer: 'return=minimal',
    });
  },

  // Upsert (usa sbFetch per auto-refresh token su 401)
  async upsert(table, rows, onConflict = '') {
    let path = `/rest/v1/${table}`;
    if (onConflict) path += `?on_conflict=${onConflict}`;
    return sbFetch(path, {
      method: 'POST',
      prefer: 'return=representation, resolution=merge-duplicates',
      body: JSON.stringify(Array.isArray(rows) ? rows : [rows]),
    });
  },

  // ── Specific queries ────────────────────────────────────────

  // Profili dello staff interno: esclude clienti e ambassador, che hanno un
  // profilo perché accedono alle loro aree ma non sono persone a cui si
  // assegna una task o che si menzionano in bacheca.
  async getStaffProfiles({ columns = 'id,full_name,role', order = 'full_name.asc' } = {}) {
    return this.select('profiles', {
      filter: 'role=not.in.(client,ambassador)',
      columns, order,
    });
  },

  async getClients({ activeOnly = true, inBilancio = null } = {}) {
    let filter = '';
    if (activeOnly) filter += 'is_active=eq.true';
    if (inBilancio !== null) filter += (filter ? '&' : '') + `in_bilancio=eq.${inBilancio}`;
    return this.select('clients', { filter, order: 'company_name.asc' });
  },

  async getClient(id) {
    const rows = await this.select('clients', {
      filter: `id=eq.${id}`,
      columns: '*,onboarding_checklist(*),vat_register(*)'
    });
    return rows?.[0] || null;
  },

  async getDashboardKPIs() {
    const rows = await this.select('dashboard_current_month');
    return rows?.[0] || {};
  },

  async getBankStatements(year, month, { clientId = null } = {}) {
    let filter = `year=eq.${year}&month=eq.${month}`;
    if (clientId) filter += `&client_id=eq.${clientId}`;
    return this.select('bank_statements', { filter });
  },

  async getSubscriptionPayments(year, month) {
    return this.select('subscription_payments', {
      filter: `year=eq.${year}&month=eq.${month}`,
      columns: '*',
    });
  },

  async getVatRegister() {
    return this.select('vat_register', { columns: '*,clients(company_name,contact_name,is_active)' });
  },

  async getOnboarding(clientId) {
    const rows = await this.select('onboarding_checklist', { filter: `client_id=eq.${clientId}` });
    return rows?.[0] || null;
  },

  async updateOnboarding(clientId, updates) {
    return this.update('onboarding_checklist', `client_id=eq.${clientId}`, updates);
  },

  async upsertBankStatement(clientId, year, month, data) {
    const rows = await sbFetch(
      `/rest/v1/bank_statements?client_id=eq.${clientId}&year=eq.${year}&month=eq.${month}`,
      { method: 'PATCH', prefer: 'return=representation', body: JSON.stringify(data) }
    );
    if (rows && rows.length > 0) return rows;
    return sbFetch('/rest/v1/bank_statements',
      { method: 'POST', prefer: 'return=representation', body: JSON.stringify([{ client_id: clientId, year, month, ...data }]) }
    );
  },

  async upsertSubscriptionPayment(clientId, year, month, data) {
    const rows = await sbFetch(
      `/rest/v1/subscription_payments?client_id=eq.${clientId}&year=eq.${year}&month=eq.${month}`,
      { method: 'PATCH', prefer: 'return=representation', body: JSON.stringify(data) }
    );
    if (rows && rows.length > 0) return rows;
    return sbFetch('/rest/v1/subscription_payments',
      { method: 'POST', prefer: 'return=representation', body: JSON.stringify([{ client_id: clientId, year, month, ...data }]) }
    );
  },

  async uploadFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = reader.result.split(',')[1];
          const tok = getSession()?.access_token;
          const r = await fetch('/api/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
            body: JSON.stringify({ fileName: file.name, fileBase64: base64, contentType: file.type }),
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || 'Upload failed');
          resolve(data);
        } catch(e) { reject(e); }
      };
      reader.onerror = () => reject(new Error('File read failed'));
      reader.readAsDataURL(file);
    });
  },

  async log(action, clientId = null, details = null) {
    const user = getCurrentUser();
    return this.insert('activity_log', {
      user_id: user?.id || null,
      client_id: clientId,
      action,
      details,
    }, { returning: false }).catch(() => {}); // Non-blocking
  },
};

// ── Toast notifications ──────────────────────────────────────

function showToast(message, type = 'default', duration = 3500) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = { success: '✓', error: '✕', default: 'ℹ' };
  toast.innerHTML = `<span>${icons[type] || icons.default}</span> ${message}`;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(30px)';
    toast.style.transition = '0.2s';
    setTimeout(() => toast.remove(), 200);
  }, duration);
}

// ── Utilities ────────────────────────────────────────────────

const MONTHS = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];
const MONTHS_FULL = ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'];

function currentYearMonth() {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function formatDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatAED(n) {
  if (!n && n !== 0) return '—';
  return 'AED ' + Number(n).toLocaleString('it-IT');
}

function deadlineClass(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const today = new Date();
  const diffDays = Math.ceil((d - today) / 86400000);
  if (diffDays < 0) return 'deadline-overdue';
  if (diffDays <= 14) return 'deadline-soon';
  return 'deadline-ok';
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function partnerLabel(p) {
  const map = { noi: 'Noi', vat_consultant: 'VAT Consultant', affinitas: 'Affinitas', p_w: 'P&W', in_sospeso: 'In Sospeso', altro: 'Altro' };
  return map[p] || p || '—';
}

function statusBadge(status) {
  const map = {
    ok: ['badge-ok', '✓ OK'],
    failed: ['badge-fail', '✕ Failed'],
    no_tentativo: ['badge-warn', '⚠ No Tent.'],
    pending: ['badge-pending', '○ Pending'],
    manual: ['badge-info', '✎ Manuale'],
    annual: ['badge-info', '★ Annuale'],
  };
  const [cls, label] = map[status] || ['badge-pending', status || '—'];
  return `<span class="badge ${cls}">${label}</span>`;
}

function monthBadge(status) {
  if (!status) return `<span class="month-cell month-empty">·</span>`;
  const map = {
    ok: 'month-ok',
    failed: 'month-fail',
    no_tentativo: 'month-warn',
    pending: 'month-empty',
  };
  const symbols = { ok: '✓', failed: '✕', no_tentativo: '!', pending: '·' };
  const cls = map[status] || 'month-empty';
  return `<span class="month-cell ${cls}" title="${status}">${symbols[status] || '·'}</span>`;
}

// ── Export globals ───────────────────────────────────────────
window.sb = { db, signIn, signOut, requireAuth, getCurrentUser, getCurrentProfile, isAdmin, getSession };
window.ui = { showToast, MONTHS, MONTHS_FULL, currentYearMonth, formatDate, formatAED, deadlineClass, escapeHtml, partnerLabel, statusBadge, monthBadge };
