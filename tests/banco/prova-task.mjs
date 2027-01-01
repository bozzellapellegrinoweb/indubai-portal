/**
 * La sezione Task, con dentro una giornata vera.
 *
 * Al 31 dicembre 2026 il portale aveva 248 task: 93 a Pellegrino, 87 a
 * Mercedes, 34 a Bianca, 26 a Martina, 5 non assegnate. Bianca ne aveva
 * tredici in ritardo e Pellegrino otto, e non c'era modo di saperlo
 * dalla pagina: i filtri erano un `currentFilter` solo, quindi "le task
 * di Bianca in ritardo" era una domanda che non si poteva porre — si
 * sceglieva la persona **oppure** lo stato, e la persona nemmeno, perche'
 * un filtro per assegnatario non esisteva. Su telefono la colonna dei
 * filtri diventava dieci bottoni impilati e la prima task cominciava a
 * meta' schermo.
 *
 * Questa prova tiene fermo il contratto nuovo:
 *
 *   - i filtri si combinano: persona + stato + scadenza insieme;
 *   - ogni pastiglia dice quante ne ha quella persona, e quante in
 *     ritardo, e i conteggi seguono gli altri filtri invece di restare
 *     un totale che non c'entra con quello che si sta guardando;
 *   - la fascia sta in una banda sia a 1440 sia a 390, e la prima task
 *     resta sopra la piega;
 *   - i link degli avvisi (?id=) aprono la task, anche se e' gia' fatta
 *     e quindi fuori dall'elenco "da fare";
 *   - ?client= filtra l'elenco, non solo il modulo della task nuova.
 *
 *   node tests/banco/prova-task.mjs
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import http from 'http'; import fs from 'fs'; import path from 'path';
const BANCO = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BANCO, '..', '..');

const srv = http.createServer((q, r) => {
  const p = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    r.writeHead(404); return r.end();
  }
  r.writeHead(200, { 'Content-Type':
    p.endsWith('.js') ? 'application/javascript' : p.endsWith('.css') ? 'text/css' : 'text/html' });
  r.end(fs.readFileSync(p));
});
await new Promise(x => srv.listen(0, x));
const base = 'http://127.0.0.1:' + srv.address().port;

// ── I dati: la distribuzione vera, non una a caso ──────────────────────────
const giorno = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const PERSONE = [
  { id: 'u-pell', full_name: 'Pellegrino Bozzella', role: 'admin' },
  { id: 'u-merc', full_name: 'Mercedes Ruiz',      role: 'senior' },
  { id: 'u-bian', full_name: 'Bianca Rossi',       role: 'junior' },
  { id: 'u-mart', full_name: 'Martina Conti',      role: 'junior' },
  { id: 'u-chlo', full_name: 'Chloe Martin',       role: 'junior' },
  { id: 'u-gius', full_name: 'Giuseppe Verdi',     role: 'collaborator' },
];
const CLIENTI = [
  { id: 'c-acme', company_name: 'ACME TRADING FZCO' },
  { id: 'c-beta', company_name: 'BETA CONSULTING DMCC' },
];
// quante, in ritardo, in corso, fatte — come il portale al 31 dicembre
const QUOTE = [
  ['u-pell', 93, 8, 2, 77],
  ['u-merc', 87, 2, 11, 74],
  ['u-bian', 34, 13, 5, 16],
  ['u-mart', 26, 1, 1, 20],
  ['u-chlo', 1, 0, 0, 0],
  ['u-gius', 2, 0, 0, 1],
  [null, 5, 1, 0, 2],
];
const CATEGORIE = ['generale','vat','corporate_tax','onboarding','estratti','pagamenti','altro'];
const TASKS = [];
let n = 0;
for (const [chi, quante, ritardo, corso, fatte] of QUOTE) {
  for (let i = 0; i < quante; i++) {
    n++;
    const status = i < fatte ? 'completed'
                 : i < fatte + corso ? 'in_progress' : 'open';
    // le in ritardo si contano sulle aperte/in corso: una fatta non e' in ritardo
    const tardi = status !== 'completed' && i >= fatte + corso && i < fatte + corso + ritardo;
    TASKS.push({
      id: 't' + n,
      title: `Task numero ${n} — ${CATEGORIE[n % CATEGORIE.length]} da sistemare`,
      description: 'Descrizione della task numero ' + n,
      status, priority: ['urgent','high','normal','low'][n % 4],
      category: CATEGORIE[n % CATEGORIE.length],
      due_date: tardi ? giorno(-(1 + (n % 30))) : (n % 3 === 0 ? giorno(2 + (n % 20)) : null),
      created_at: giorno(-(n % 90)) + 'T09:00:00Z',
      client_id: n % 5 === 0 ? CLIENTI[n % 2].id : null,
      notify_client: false, created_by: 'u-pell', assigned_to: chi,
      clients: n % 5 === 0 ? { company_name: CLIENTI[n % 2].company_name } : null,
      created_profile: { full_name: 'Pellegrino Bozzella' },
      assigned_profile: chi ? { full_name: PERSONE.find(p => p.id === chi).full_name } : null,
      task_partecipanti: [],
    });
  }
}
// Tre task di Mercedes, ancora da fare, le segue anche Bianca: e' il caso
// che conta, perche' Bianca non ne e' l'assegnataria e prima non esisteva
// nessun modo di dire che la riguardano.
const SEGUITE = TASKS.filter(t => t.assigned_to === 'u-merc' && t.status !== 'completed').slice(0, 3);
SEGUITE.forEach(t => { t.task_partecipanti = [{ user_id: 'u-bian' }]; });

const atteso = (f) => TASKS.filter(f).length;
const coinvoltoT = (t, id) => t.assigned_to === id
  || (t.task_partecipanti || []).some(p => p.user_id === id);
const oggi = new Date().toISOString().slice(0, 10);
const attivaT  = t => t.status !== 'completed' && t.status !== 'cancelled';
const ritardoT = t => attivaT(t) && t.due_date && t.due_date < oggi;

function stub() { return `
  window.ENV_SUPABASE_URL = 'https://finto.supabase.co';
  window.ENV_SUPABASE_ANON_KEY = 'anon-finta';
  window.__insert = []; window.__patch = []; window.__toast = []; window.__push = [];
  window.__delete = [];
  window.canSeePage = () => true;
  const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  window.ui = {
    escapeHtml: esc,
    showToast: (m,t) => window.__toast.push({m,t}),
    formatDate: d => String(d).slice(0,10).split('-').reverse().join('/'),
    deadlineClass: d => d < new Date().toISOString().slice(0,10) ? 'deadline-late' : '',
  };
  window.pushNotify = (a) => window.__push.push(a);
  const TASKS = ${JSON.stringify(TASKS)};
  const PERSONE = ${JSON.stringify(PERSONE)};
  const CLIENTI = ${JSON.stringify(CLIENTI)};
  window.sb = {
    requireAuth: async () => true,
    getCurrentProfile: () => ({ id:'u-pell', role:'admin', full_name:'Pellegrino Bozzella' }),
    getSession: () => ({ access_token: 'finto' }),
    db: {
      getStaffProfiles: async () => PERSONE,
      select: async (t) => t === 'tasks' ? TASKS : t === 'clients' ? CLIENTI : [],
      insert: async (t,row) => { window.__insert.push({t,row}); return [{id:'nuova'}]; },
      update: async (t,f,v) => { window.__patch.push({t,f,v}); return null; },
      delete: async (t,f) => { window.__delete.push({t,f}); return null; },
      uploadFile: async () => ({ path: 'finto' }),
    },
  };`; }

let falliti = 0;
const ok = (c, t, nota) => { console.log(`  ${c ? 'ok ' : 'KO '} ${t}${nota ? '  — ' + nota : ''}`); if (!c) falliti++; };

async function apri(browser, { larghezza, altezza, query = '' }) {
  const page = await browser.newPage({ viewport: { width: larghezza, height: altezza },
                                       deviceScaleFactor: 1, timezoneId: 'Asia/Dubai' });
  const errori = [];
  page.on('pageerror', e => errori.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errori.push('console: ' + m.text()); });
  await page.addInitScript(stub());
  // I file veri di /js riassegnano window.sb e window.ui, e requireAuth()
  // manderebbe la prova a /login.html. Qui li si spegne: il banco prova la
  // pagina, non il portale intero.
  await page.route('**/js/*.js', r => r.fulfill({
    contentType: 'application/javascript', body: '/* spento dal banco */' }));
  await page.goto(base + '/tasks.html' + query, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('.t-card').length > 0
                                || document.querySelector('.t-empty'), { timeout: 8000 });
  return { page, errori };
}

const leggi = (page) => page.evaluate(() => {
  const q = s => document.querySelector(s);
  const alt = s => { const e = q(s); return e ? Math.round(e.getBoundingClientRect().height) : 0; };
  const carte = [...document.querySelectorAll('.t-card')];
  const pastiglie = [...document.querySelectorAll('.t-pers')].map(b => ({
    chiave: b.dataset.p,
    nome: b.querySelector('span:nth-of-type(1)')?.textContent.trim(),
    testo: b.textContent.replace(/\s+/g, ' ').trim(),
    n: +(b.querySelector('.n')?.textContent || 0),
    tardi: +(b.querySelector('.tardi')?.textContent || 0),
    accesa: b.classList.contains('on'),
  }));
  return {
    quante: carte.length,
    nomi: carte.map(c => [...c.querySelectorAll('.tc-meta span')]
      .map(s => s.textContent.trim()).join(' | ')),
    inRitardo: carte.filter(c => c.textContent.includes('In ritardo')).length,
    pastiglie,
    quanteDice: q('#t-quante')?.textContent.replace(/\s+/g,' ').trim(),
    statoAcceso: q('.t-stato.on')?.dataset.s,
    azzeraSiVede: q('#t-azzera') ? getComputedStyle(q('#t-azzera')).display !== 'none' : false,
    barraAlta: alt('.t-barra'),
    barraFigli: [...document.querySelector('.t-barra').children]
      .map(c => c.className.split(' ')[0] + ':' + Math.round(c.getBoundingClientRect().height)).join(' '),
    primaCartaY: carte.length ? Math.round(carte[0].getBoundingClientRect().top) : -1,
    scorreLato: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    finestra: window.innerHeight,
    personeScorrono: (() => { const e = q('.t-persone');
      return e ? e.scrollWidth > e.clientWidth + 2 : false; })(),
    personeAltezza: alt('.t-persone'),
    ricercaFont: q('#task-search') ? parseFloat(getComputedStyle(q('#task-search')).fontSize) : 0,
    dettaglioAperto: !!q('.td-title'),
    affidaA: (() => { const e = [...document.querySelectorAll('.td-chi .riga')]
        .find(r => r.querySelector('.et')?.textContent.trim() === 'Affidata a');
      const sel = e?.querySelector('select');
      return sel ? sel.options[sel.selectedIndex]?.text.trim() : null; })(),
    partecipanti: [...document.querySelectorAll('#td-part .tp-chip .nm')]
      .map(c => c.textContent.trim()),
    carteConPartecipanti: [...document.querySelectorAll('.t-card .tc-part')].length,
    titoloDettaglio: q('.td-title')?.textContent.trim() || null,
  };
});

const browser = await chromium.launch({ args: ['--no-sandbox','--disable-setuid-sandbox'] });
console.log('\nLA SEZIONE TASK — ' + TASKS.length + ' task, la giornata del 31 dicembre\n');

// ── 1. Scrivania: la fascia, i conteggi, la piega ──────────────────────────
{
  const { page, errori } = await apri(browser, { larghezza: 1440, altezza: 900 });
  const m = await leggi(page);
  console.log('A SCRIVANIA (1440x900)');
  ok(errori.length === 0, 'la pagina non va in errore', errori.join(' / ') || 'nessuno');
  ok(m.statoAcceso === 'attive', 'si apre sulle task da fare', m.statoAcceso);
  ok(m.quante === atteso(attivaT), 'mostra tutte e sole le attive',
     `${m.quante} su ${atteso(attivaT)}`);
  ok(m.barraAlta <= 200, 'la fascia dei filtri sta in una banda', m.barraAlta + 'px');
  ok(m.primaCartaY < m.finestra, 'la prima task sta sopra la piega',
     m.primaCartaY + 'px su ' + m.finestra);
  ok(m.scorreLato === 0, 'niente scorrimento laterale', m.scorreLato + 'px');
  ok(!m.azzeraSiVede, 'senza filtri non c e niente da azzerare');

  // Le pastiglie: una per chi ha qualcosa, con il numero e il ritardo.
  const bianca = m.pastiglie.find(p => p.chiave === 'u-bian');
  const pell   = m.pastiglie.find(p => p.chiave === 'me');
  ok(!!bianca, 'Bianca ha la sua pastiglia', bianca && bianca.testo);
  ok(bianca && bianca.n === atteso(t => coinvoltoT(t, 'u-bian') && attivaT(t)),
     'e dice in quante e dentro', bianca && String(bianca.n));
  ok(bianca && bianca.tardi === atteso(t => coinvoltoT(t, 'u-bian') && ritardoT(t)),
     'e quante in ritardo, in rosso', bianca && String(bianca.tardi));
  ok(pell && pell.n === atteso(t => coinvoltoT(t, 'u-pell') && attivaT(t)),
     'la mia pastiglia si chiama Io', pell && pell.testo);
  ok(m.pastiglie.some(p => p.chiave === 'nessuno'),
     'e le non assegnate si trovano', String(atteso(t => !t.assigned_to && attivaT(t))));
  ok(m.pastiglie.every(p => p.n > 0 || p.accesa),
     'nessuna pastiglia a zero', m.pastiglie.map(p => p.chiave + ':' + p.n).join(' '));

  // ── La domanda che prima non si poteva porre ──
  await page.click('.t-pers[data-p="u-bian"]');
  await page.selectOption('#f-scadenza', 'scadute');
  await page.waitForTimeout(150);
  const b = await leggi(page);
  const attesoBianca = atteso(t => coinvoltoT(t, 'u-bian') && ritardoT(t));
  ok(b.quante === attesoBianca, 'le task di Bianca in ritardo: i filtri si sommano',
     `${b.quante} su ${attesoBianca}`);
  ok(b.nomi.every(r => r.includes('Bianca Rossi')), 'e sono tutte sue');  // nessuna delle seguite e in ritardo
  ok(b.inRitardo === b.quante, 'e tutte segnate in ritardo', `${b.inRitardo}/${b.quante}`);
  ok(b.azzeraSiVede, 'con i filtri accesi compare Azzera filtri');
  await page.screenshot({ path: '/tmp/claude-0/s/002387614462/scratchpad/task-scrivania-bianca.png' });

  // I conteggi seguono gli altri filtri: con "in ritardo" acceso, la
  // pastiglia di Mercedes deve dire le sue due, non le sue ottantasette.
  const merc = b.pastiglie.find(p => p.chiave === 'u-merc');
  ok(merc && merc.n === atteso(t => coinvoltoT(t, 'u-merc') && ritardoT(t)),
     'i numeri delle pastiglie seguono gli altri filtri', merc && merc.testo);

  await page.click('#t-azzera');
  await page.waitForTimeout(150);
  const z = await leggi(page);
  ok(z.quante === atteso(attivaT) && z.statoAcceso === 'attive' && !z.azzeraSiVede,
     'Azzera filtri rimette tutto com era', String(z.quante));

  // Le fatte: il filtro di stato cambia anche che cosa contano le pastiglie.
  await page.click('.t-stato[data-s="completed"]');
  await page.waitForTimeout(150);
  const f = await leggi(page);
  ok(f.quante === atteso(t => t.status === 'completed'), 'le task fatte si vedono',
     `${f.quante} su ${atteso(t => t.status === 'completed')}`);
  ok(f.pastiglie.find(p => p.chiave === 'u-bian')?.n
       === atteso(t => coinvoltoT(t, 'u-bian') && t.status === 'completed'),
     'e le pastiglie contano quelle');
  ok(f.pastiglie.every(p => p.tardi === 0), 'fra le fatte nessuna e in ritardo');

  await page.screenshot({ path: '/tmp/claude-0/s/002387614462/scratchpad/task-scrivania.png',
                          fullPage: false });
  await page.close();
}

// ── 2. I link degli avvisi ────────────────────────────────────────────────
{
  const fatta = TASKS.find(t => t.status === 'completed');
  const { page, errori } = await apri(browser, { larghezza: 1440, altezza: 900,
                                                 query: '?id=' + fatta.id });
  await page.waitForTimeout(300);
  const m = await leggi(page);
  console.log('\nI LINK DEGLI AVVISI');
  ok(errori.length === 0, 'la pagina non va in errore', errori.join(' / ') || 'nessuno');
  ok(m.dettaglioAperto, 'il link ?id= apre la task, non l elenco');
  ok(m.titoloDettaglio === fatta.title, 'ed e proprio quella', m.titoloDettaglio);
  ok(m.statoAcceso === 'tutte', 'una task gia fatta si apre lo stesso', m.statoAcceso);
  await page.close();
}
{
  const { page } = await apri(browser, { larghezza: 1440, altezza: 900,
                                         query: '?client=c-acme' });
  const m = await leggi(page);
  const attesoCli = atteso(t => t.client_id === 'c-acme' && attivaT(t));
  ok(m.quante === attesoCli, '?client= filtra l elenco, non solo il modulo',
     `${m.quante} su ${attesoCli}`);
  ok(m.nomi.every(r => r.includes('ACME')), 'e sono tutte di quel cliente');
  await page.close();
}
{
  const { page } = await apri(browser, { larghezza: 1440, altezza: 900,
                                         query: '?filter=mine' });
  const m = await leggi(page);
  ok(m.quante === atteso(t => t.assigned_to === 'u-pell' && attivaT(t)),
     'i vecchi link ?filter=mine continuano a funzionare', String(m.quante));
  ok(m.pastiglie.find(p => p.chiave === 'me')?.accesa, 'e si vede quale filtro e acceso');
  await page.close();
}

// ── 3. Affidarla a un altro, e chi la segue ───────────────────────────────
{
  const laSeguita = SEGUITE[0];
  const { page, errori } = await apri(browser, { larghezza: 1440, altezza: 900 });
  console.log('\nCHI C E SOPRA UNA TASK');
  ok(errori.length === 0, 'la pagina non va in errore', errori.join(' / ') || 'nessuno');

  // il filtro per persona comprende le task che uno segue soltanto
  await page.click('.t-pers[data-p="u-bian"]');
  await page.waitForTimeout(150);
  const b = await leggi(page);
  const attesoB = atteso(t => coinvoltoT(t, 'u-bian') && attivaT(t));
  ok(b.quante === attesoB, 'le task di Bianca comprendono quelle che segue soltanto',
     `${b.quante} su ${attesoB} (sue ${atteso(t => t.assigned_to === 'u-bian' && attivaT(t))} + seguite ${SEGUITE.length})`);
  ok(b.nomi.some(r => r.includes('Mercedes Ruiz')),
     'e fra queste c e una task di Mercedes');
  ok(b.carteConPartecipanti >= SEGUITE.length,
     'le schede dicono chi altro c e sopra', String(b.carteConPartecipanti));

  // il pannello: chi l ha creata, a chi e affidata, chi la segue
  await page.click('.t-pers[data-p="tutti"]');
  await page.waitForTimeout(120);
  await page.evaluate(id => openTask(id), laSeguita.id);
  await page.waitForTimeout(350);
  const d = await leggi(page);
  ok(d.affidaA === 'Mercedes Ruiz', 'il pannello dice a chi e affidata, in una tendina', d.affidaA);
  ok(d.partecipanti.join(' | ') === 'Bianca Rossi', 'e chi la segue', d.partecipanti.join(' | ') || 'nessuno');
  await page.screenshot({ path: '/tmp/claude-0/s/002387614462/scratchpad/task-partecipanti.png' });

  // aggiungere qualcuno
  await page.selectOption('#td-part select', 'u-mart');
  await page.waitForTimeout(250);
  const a = await leggi(page);
  ok(a.partecipanti.includes('Martina Conti'), 'si aggiunge un partecipante',
     a.partecipanti.join(' | '));
  const scritte = await page.evaluate(() => window.__insert.filter(x => x.t === 'task_partecipanti'));
  ok(scritte.length === 1 && scritte[0].row.user_id === 'u-mart' && scritte[0].row.task_id === laSeguita.id,
     'e la riga finisce nel database', JSON.stringify(scritte[0]?.row || null));

  // affidarla a un altro: chi la teneva resta a guardare
  await page.selectOption('.td-chi select', 'u-chlo');
  await page.waitForTimeout(300);
  const r = await leggi(page);
  const patch = await page.evaluate(() => window.__patch.filter(x => x.t === 'tasks'));
  ok(patch.some(x => x.v.assigned_to === 'u-chlo'), 'si affida a un altro dal pannello',
     JSON.stringify(patch[patch.length - 1]?.v || null));
  ok(r.affidaA === 'Chloe Martin', 'e il pannello lo dice subito', r.affidaA);
  ok(r.partecipanti.includes('Mercedes Ruiz'),
     'chi la teneva prima resta fra i partecipanti', r.partecipanti.join(' | '));
  const avvisata = await page.evaluate(() => window.__push.some(p => p.user_id === 'u-chlo'));
  ok(avvisata, 'e chi la prende viene avvisato');

  // toglierne uno
  await page.click('#td-part .tp-chip .x');
  await page.waitForTimeout(250);
  const tolto = await page.evaluate(() => window.__delete.filter(x => x.t === 'task_partecipanti'));
  ok(tolto.length === 1, 'un partecipante si toglie', JSON.stringify(tolto[0]?.f || null));
  await page.close();
}

// ── 4. Telefono ───────────────────────────────────────────────────────────
{
  const { page, errori } = await apri(browser, { larghezza: 390, altezza: 844 });
  const m = await leggi(page);
  console.log('\nSU UN TELEFONO (390x844)');
  ok(errori.length === 0, 'la pagina non va in errore', errori.join(' / ') || 'nessuno');
  ok(m.scorreLato === 0, 'la pagina non scorre di lato', m.scorreLato + 'px');
  ok(m.barraAlta <= 230, 'la fascia non si mangia lo schermo',
     m.barraAlta + 'px  [' + m.barraFigli + ']');
  ok(m.primaCartaY < m.finestra * 0.55,
     'la prima task sta nella meta alta dello schermo',
     m.primaCartaY + 'px su ' + m.finestra);
  ok(m.personeScorrono, 'le persone scorrono di lato invece di impilarsi');
  ok(m.personeAltezza <= 48, 'e restano su una riga sola', m.personeAltezza + 'px');
  ok(m.ricercaFont >= 16, 'la ricerca non fa ingrandire la pagina a iOS',
     m.ricercaFont + 'px');

  await page.click('.t-pers[data-p="u-bian"]');
  await page.waitForTimeout(150);
  const b = await leggi(page);
  ok(b.quante === atteso(t => coinvoltoT(t, 'u-bian') && attivaT(t)),
     'anche da telefono si filtra per persona', String(b.quante));
  ok(b.scorreLato === 0, 'e dopo il filtro non scorre di lato');
  await page.screenshot({ path: '/tmp/claude-0/s/002387614462/scratchpad/task-telefono.png' });

  // Il dettaglio da telefono e' un foglio che sale dal basso.
  await page.click('.t-card');
  await page.waitForTimeout(500);
  const sheet = await page.evaluate(() => {
    const s = document.getElementById('task-sheet');
    const r = s.getBoundingClientRect();
    return { aperto: s.classList.contains('open'), dentro: r.top < window.innerHeight,
             titolo: s.querySelector('.td-title')?.textContent.trim() || null };
  });
  ok(sheet.aperto && sheet.dentro, 'il dettaglio sale dal basso', JSON.stringify(sheet.aperto));
  ok(!!sheet.titolo, 'e mostra la task', sheet.titolo);
  await page.screenshot({ path: '/tmp/claude-0/s/002387614462/scratchpad/task-telefono-foglio.png' });
  await page.close();
}

await browser.close();
srv.close();
console.log(falliti ? `\n${falliti} controlli falliti\n` : '\nTutto a posto\n');
process.exit(falliti ? 1 : 0);
