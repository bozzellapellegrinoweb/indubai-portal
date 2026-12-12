/**
 * La pagina Memoria: leggere e correggere quello che il bot sa.
 *
 * Tutto passa da brain-cura, perche' le tabelle brain_* non sono
 * raggiungibili dal browser. Qui la edge function e' finta e registra
 * ogni chiamata, cosi' si verifica che la pagina chieda le cose giuste e
 * mostri quello che torna.
 *
 * Tre cose che qui dentro si tengono ferme:
 *
 *  - il rifiuto si vede. Una pagina che non puoi aprire deve dirlo, non
 *    restare bianca: una schermata vuota sembra rotta e genera una
 *    chiamata a Pellegrino per un divieto che era voluto;
 *  - una bozza nata da una risposta non e' ancora nel cervello, e il
 *    tasto che ce la mette esiste solo finche' e' spenta;
 *  - "superata" e "verificata" partono come stati, non come modifiche
 *    del testo: sono due gesti diversi e si vedono separati.
 *
 *   node tests/banco/prova-brain.mjs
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

const VOCI = [
  { id: 'v1', titolo: 'Soglia dei tre milioni in free zone', risposta: 'Sopra i tre milioni di fatturato la qualifying income salta.',
    argomento: 'corporate tax', tipo: 'know_how', fonte: 'gmail', fonte_data: '2026-10-02',
    affidabilita: 'da_verificare', rischio_alto: true, visibilita: 'staff', cliente_nome: null, attivo: true },
  { id: 'v2', titolo: 'Come si apre un conto a una FZCO nuova', risposta: 'Serve la licenza, il passaporto dei soci e la visura.',
    argomento: 'banche', tipo: 'procedura', fonte: 'drive', fonte_data: '2026-09-14',
    affidabilita: 'verificata', rischio_alto: false, visibilita: 'staff', cliente_nome: null, attivo: true },
  { id: 'v3', titolo: 'Caso riservato', risposta: 'Dettagli di un cliente.',
    argomento: 'casi', tipo: 'caso_cliente', fonte: 'whatsapp', fonte_data: '2026-11-20',
    affidabilita: 'da_verificare', rischio_alto: false, visibilita: 'solo_admin',
    cliente_nome: 'ACME TRADING FZCO', attivo: true },
];

const NUMERI = { tutte: 707, attive: 706, verificate: 1, da_verificare: 706, superate: 0,
  rischio: 64, solo_admin: 91, senza_vettore: 1, bozze: 2, escalation_mute: 1,
  domande: 2, domande_7g: 2, pollici_giu: 0,
  argomenti: [{ argomento: 'corporate tax', n: 120 }, { argomento: 'banche', n: 40 }] };

const BOZZE = [
  { id: 'e1', nota: null, created_at: '2026-12-12', chiusa_il: '2026-12-12', task_id: 't1',
    doc: { id: 'd1', titolo: 'Quanti giorni per il TRC', risposta: 'Novanta giorni nell anno solare.',
           affidabilita: 'da_verificare', attivo: false, fonte_ref: 'task:t1' },
    domanda: { domanda: 'Quanti giorni per il TRC', created_at: '2026-12-11' } },
  { id: 'e2', nota: 'La risposta non e entrata nel cervello. La voce contiene un IBAN.',
    created_at: '2026-12-10', chiusa_il: '2026-12-10', task_id: 't2', doc: null,
    domanda: { domanda: 'Dove mando il bonifico', created_at: '2026-12-09' } },
];

const COPPIE = [
  { a_id: 'v1', a_titolo: 'Soglia tre milioni', a_risposta: 'Sopra i tre milioni.', a_fonte: 'gmail',
    a_data: '2026-10-02', a_aff: 'da_verificare', a_rischio: true,
    b_id: 'v9', b_titolo: 'Soglia free zone', b_risposta: 'La soglia e tre milioni di dirham.',
    b_fonte: 'blog', b_data: '2026-03-02', b_aff: 'da_verificare', b_rischio: true,
    distanza: 0.04, giorni: 214, discorde: true },
  { a_id: 'v2', a_titolo: 'Conto FZCO', a_risposta: 'Serve la licenza.', a_fonte: 'drive',
    a_data: '2026-09-14', a_aff: 'verificata', a_rischio: false,
    b_id: 'v8', b_titolo: 'Apertura conto', b_risposta: 'Serve la licenza e il passaporto.',
    b_fonte: 'drive', b_data: '2026-09-14', b_aff: 'verificata', b_rischio: false,
    distanza: 0.06, giorni: 0, discorde: false },
];

function stub({ admin = true, rifiuta = false } = {}) {
  return `
  window.ENV_SUPABASE_URL = 'https://finto.supabase.co';
  window.ENV_SUPABASE_ANON_KEY = 'anon-finta';
  window.__cure = []; window.__toast = [];
  const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  window.ui = { escapeHtml: esc, showToast:(m,t)=>window.__toast.push({m,t}),
                formatDate: d => { const [a,m,g] = String(d).split('-'); return g+'/'+m+'/'+a; } };
  window.sb = {
    requireAuth: async()=>true,
    getSession: ()=>({ access_token:'token-finto' }),
    getCurrentProfile: ()=>({ id:'u-pell', role:'${admin ? 'admin' : 'senior'}', full_name:'Pellegrino' }),
    isAdmin: ()=>${admin}, signOut: ()=>{},
    db: { select: async()=>[], insert: async()=>[{}], update: async()=>null, log: async()=>{} },
  };
  const VOCI = ${JSON.stringify(VOCI)};
  const NUMERI = ${JSON.stringify(NUMERI)};
  const BOZZE = ${JSON.stringify(BOZZE)};
  const COPPIE = ${JSON.stringify(COPPIE)};
  const ADMIN = ${admin};
  const RIFIUTA = ${rifiuta};
  const vero = window.fetch;
  window.fetch = async (url, opt) => {
    if (!String(url).includes('brain-cura')) return vero(url, opt);
    const corpo = JSON.parse(opt.body);
    window.__cure.push({ corpo, intestazioni: opt.headers });
    const dai = (d, s=200) => new Response(JSON.stringify(d), { status:s, headers:{'Content-Type':'application/json'} });
    if (RIFIUTA) return dai({ errore: "questa pagina non e' per il tuo ruolo" }, 403);
    switch (corpo.azione) {
      case 'conti':  return dai({ conti: NUMERI, admin: ADMIN });
      case 'elenco': {
        // Il velo lo mette il server: qui si imita, cosi' si verifica che
        // la pagina non inventi righe che il server non le ha dato.
        let v = ADMIN ? VOCI : VOCI.filter(x => x.visibilita !== 'solo_admin');
        if (corpo.affidabilita) v = v.filter(x => x.affidabilita === corpo.affidabilita);
        if (corpo.rischio === true) v = v.filter(x => x.rischio_alto);
        if (corpo.testo) v = v.filter(x => (x.titolo+x.risposta).toLowerCase().includes(corpo.testo.toLowerCase()));
        return dai({ voci: v, totale: v.length, pagina: corpo.pagina||0, per_pagina: 40 });
      }
      case 'salva':  return dai({ voce: { ...VOCI[0], ...corpo.campi, id: corpo.id } });
      case 'stato':  return dai({ voce: { ...VOCI[0], id: corpo.id, affidabilita: corpo.a,
                                          attivo: corpo.a !== 'superata' } });
      case 'bozze':  return dai({ bozze: BOZZE });
      case 'gemelle': return dai({ coppie: corpo.solo_discordi ? COPPIE.filter(c=>c.discorde) : COPPIE });
      default: return dai({ errore: 'azione sconosciuta' }, 400);
    }
  };`;
}

const esiti = [];
const check = (n, c, extra='') => esiti.push([c, n, extra]);

async function apri(b, opzioni) {
  const p = await b.newPage({ viewport: { width: 1280, height: 950 } });
  p.on('pageerror', e => { if (process.env.DBG) console.log('PAGEERROR:', e.message);
                           check('nessun errore in pagina', false, e.message); });
  if (process.env.DBG) p.on('console', m => console.log('CONSOLE:', m.type(), m.text().slice(0,200)));
  await p.route('**/*', r => r.continue());
  await p.route('**/OneSignalSDK*', r => r.abort());
  for (const f of ['i18n.js', 'notify.js'])
    await p.route('**/js/' + f, r => r.fulfill({ contentType: 'application/javascript', body: '' }));
  await p.route('**/js/supabase.js', r => r.fulfill({ contentType: 'application/javascript', body: stub(opzioni) }));
  await p.goto(base + '/brain.html');
  await p.waitForTimeout(600);
  return p;
}

const b = await chromium.launch();

// ── da admin ────────────────────────────────────────────────────────
{
  const p = await apri(b, { admin: true });
  check('nessun errore in pagina', true);

  const conti = await p.locator('.br-conto').count();
  check('mostra i numeri in cima', conti >= 5, 'contatori=' + conti);
  check('il numero da verificare e quello vero',
        (await p.locator('.br-conto[data-k="da_verificare"] .br-conto-n').textContent()).trim() === '706');
  check('da admin si vedono le riservate', await p.locator('.br-conto[data-k="solo_admin"]').count() === 1);

  const elenco = await p.locator('.br-voce').count();
  check('elenca le voci', elenco === 3, 'voci=' + elenco);
  check('segna quella con un numero', (await p.locator('#elenco').innerHTML()).includes('UN NUMERO'));
  check('segna quella verificata', (await p.locator('#elenco').innerHTML()).includes('VERIFICATA'));
  check('segna quella riservata', (await p.locator('#elenco').innerHTML()).includes('RISERVATA'));

  // ── aprire e correggere ───────────────────────────────────────────
  await p.locator('.br-voce[data-id="v1"] .br-tit').click();
  await p.waitForTimeout(150);
  check('aprendo compare il modulo', await p.locator('#m-risposta').isVisible());
  await p.fill('#m-risposta', 'Sopra i tre milioni di dirham la qualifying income salta.');
  await p.click('.br-voce[data-id="v1"] .br-az.si');
  await p.waitForTimeout(250);
  const salva = (await p.evaluate(() => window.__cure)).find(c => c.corpo.azione === 'salva');
  check('salva manda il testo corretto',
        salva?.corpo?.id === 'v1' && String(salva.corpo.campi.risposta).includes('dirham'),
        JSON.stringify(salva?.corpo?.campi?.risposta));
  check('salva manda il token della persona',
        String(salva?.intestazioni?.Authorization || '').includes('token-finto'));
  check('dopo il salvataggio il modulo si chiude', await p.locator('#m-risposta').count() === 0);
  check('e lo dice', (await p.evaluate(() => window.__toast)).some(t => t.t === 'success'));

  // ── i due gesti di stato ──────────────────────────────────────────
  await p.locator('.br-voce[data-id="v2"] .br-tit').click();
  await p.waitForTimeout(150);
  await p.locator('.br-voce[data-id="v2"] .br-az.no').click();
  await p.waitForTimeout(250);
  const sup = (await p.evaluate(() => window.__cure)).find(c => c.corpo.azione === 'stato');
  check('"non vale piu" manda superata', sup?.corpo?.a === 'superata', JSON.stringify(sup?.corpo));

  // ── le bozze ──────────────────────────────────────────────────────
  await p.click('.br-ling[data-vista="bozze"]');
  await p.waitForTimeout(350);
  const bozze = await p.locator('#vista-bozze').innerHTML();
  check('mostra la bozza nata da una risposta', bozze.includes('Quanti giorni per il TRC'));
  check('la bozza non e ancora nel cervello', bozze.includes('BOZZA'));
  check('e si puo mettere dentro', bozze.includes('Mettila nel cervello'));
  check('dice perche una risposta non e entrata', bozze.includes('contiene un IBAN'));
  check('per quella non offre di metterla dentro',
        (bozze.match(/Mettila nel cervello/g) || []).length === 1);

  // ── le gemelle ────────────────────────────────────────────────────
  await p.click('.br-ling[data-vista="gemelle"]');
  await p.waitForTimeout(400);
  const chiesta = (await p.evaluate(() => window.__cure)).filter(c => c.corpo.azione === 'gemelle').pop();
  check('di partenza chiede solo quelle con un numero', chiesta?.corpo?.solo_discordi === true);
  check('mostra una coppia', await p.locator('.br-coppia').count() === 1);
  check('la segna da guardare', (await p.locator('#gemelle').innerHTML()).includes('Da guardare'));
  check('dice quanto distano nel tempo', (await p.locator('#gemelle').innerHTML()).includes('214 giorni'));
  await p.click('#btn-discordi');
  await p.waitForTimeout(400);
  check('togliendo il filtro arrivano anche i doppioni', await p.locator('.br-coppia').count() === 2);

  if (process.env.SCATTI) {
    const dove = process.env.SCATTI;
    await p.click('.br-ling[data-vista="voci"]'); await p.waitForTimeout(250);
    await p.screenshot({ path: dove + '/brain-voci.png', fullPage: false });
    await p.click('.br-ling[data-vista="gemelle"]'); await p.waitForTimeout(400);
    await p.screenshot({ path: dove + '/brain-gemelle.png', fullPage: false });
    await p.click('.br-ling[data-vista="bozze"]'); await p.waitForTimeout(350);
    await p.screenshot({ path: dove + '/brain-bozze.png', fullPage: false });
  }

  await p.close();
}

// ── da senior: niente voci riservate ────────────────────────────────
{
  const p = await apri(b, { admin: false });
  check('da senior niente contatore delle riservate',
        await p.locator('.br-conto[data-k="solo_admin"]').count() === 0);
  check('da senior la voce riservata non compare',
        !(await p.locator('#elenco').innerHTML()).includes('RISERVATA'));
  check('ma le altre si', await p.locator('.br-voce').count() === 2);
  await p.close();
}

// ── a chi non spetta ────────────────────────────────────────────────
{
  const p = await apri(b, { admin: false, rifiuta: true });
  const testo = await p.locator('.br-wrap').textContent();
  check('il rifiuto si legge, la pagina non resta bianca',
        testo.includes("non e' per il tuo ruolo"), testo.trim().slice(0, 60));
  await p.close();
}

await b.close(); srv.close();
let rotti = 0;
for (const [c, n, x] of esiti) { if (!c) rotti++; console.log((c ? '  OK  ' : '  NO  ') + n + (x ? '   [' + x + ']' : '')); }
console.log(rotti ? `\n${rotti} controlli falliti` : '\nTutti i controlli passati');
process.exit(rotti ? 1 : 0);
