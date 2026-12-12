/**
 * "Chiedi a Pellegrino": la pagina, dalla domanda al voto.
 *
 * Diciannove controlli su una edge function finta che risponde in SSE.
 * Coprono il flusso intero — la domanda parte col token della persona,
 * il testo si ricompone pezzo per pezzo, le fonti si annunciano chiuse e
 * si aprono al tocco, il pollice scrive il voto, "Passa a Pellegrino"
 * crea la task con le voci consultate, e il filtro in uscita si vede.
 *
 * Due riguardano una regola che si perde facilmente. Le voci del Brain
 * sono tutte "da_verificare": settecentosette su settecentosette, perche'
 * nessuna e' ancora stata riletta. Un'etichetta su quelle compariva su
 * ogni fonte di ogni risposta, e un avviso sempre acceso smette di essere
 * un avviso. L'avviso sta solo sulle voci con rischio_alto, che sono le
 * soglie e le cifre fiscali: in questa prova una fonte e' segnata e
 * l'altra no, e l'etichetta deve essere una sola.
 *
 *   node tests/banco/prova-chiedi.mjs
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import http from 'http'; import fs from 'fs'; import path from 'path';
const BANCO = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(BANCO, '..', '..');
const srv=http.createServer((q,r)=>{const p=path.join(ROOT,decodeURIComponent(q.url.split('?')[0]));
 if(!p.startsWith(ROOT)||!fs.existsSync(p)||fs.statSync(p).isDirectory()){r.writeHead(404);return r.end();}
 r.writeHead(200,{'Content-Type':p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':'text/html'});
 r.end(fs.readFileSync(p));});
await new Promise(x=>srv.listen(0,x)); const base='http://127.0.0.1:'+srv.address().port;

function stub(scenario) { return `
  window.ENV_SUPABASE_URL = 'https://finto.supabase.co';
  window.ENV_SUPABASE_ANON_KEY = 'anon-finta';
  window.__patch = []; window.__insert = []; window.__toast = []; window.__rpc = [];
  const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  window.ui = { escapeHtml: esc, showToast:(m,t)=>window.__toast.push({m,t}), formatDate:d=>d };
  window.sb = {
    requireAuth: async()=>true,
    getSession: ()=>({ access_token: 'token-finto' }),
    getCurrentProfile: ()=>({ id:'u-chloe', role:'junior', full_name:'Chloe InDubai' }),
    db: {
      select: async (t,o)=> t==='profiles' ? [{ id:'u-pell', full_name:'Pellegrino Bozzella' }] : [],
      insert: async (t,row)=>{ window.__insert.push({t,row}); return [{id:'task-1'}]; },
      update: async (t,f,v,opt)=>{ window.__patch.push({t,f,v,opt}); return null; },
      rpc: async (nome,args)=>{ window.__rpc.push({nome,args}); return null; },
    },
  };
  const SCENARIO = ${JSON.stringify(scenario)};
  const vero = window.fetch;
  window.fetch = async (url, opt) => {
    if (!String(url).includes('pellegrino-bot')) return vero(url, opt);
    window.__chiamata = JSON.parse(opt.body);
    window.__intestazioni = opt.headers;
    let pezzi = SCENARIO.eventi.map(([n,d]) => 'event: '+n+'\\ndata: '+JSON.stringify(d)+'\\n\\n');
    /* Una connessione che cade non chiude l'ultimo blocco con la riga
       vuota. Il 12 dicembre 2026 due risposte vere su tre finivano a
       meta' parola — "Un conto personale con referen" — perche' il
       residuo veniva buttato invece di essere usato. */
    if (SCENARIO.troncato && pezzi.length) pezzi[pezzi.length-1] = pezzi[pezzi.length-1].replace(/\\n\\n$/, '');
    const flusso = new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        let i = 0;
        const avanti = () => {
          // "muto": il flusso resta aperto e non arriva mai niente. Serve
          // a guardare l'attesa, che altrimenti dura quanto un battito.
          if (i >= pezzi.length) { if (!SCENARIO.muto) c.close(); return; }
          c.enqueue(enc.encode(pezzi[i++]));
          setTimeout(avanti, 15);
        };
        avanti();
      }
    });
    return new Response(flusso, { status: SCENARIO.stato ?? 200,
      headers: { 'Content-Type': 'text/event-stream' } });
  };`; }

const FONTI = [
  { id:'f1', titolo:'Rinnovo licenza IFZA, tempi e costi', fonte:'gmail', fonte_data:'2026-10-02',
    affidabilita:'da_verificare', rischio_alto:true, cliente_nome:null },
  { id:'f2', titolo:'Procedura rinnovo passo per passo', fonte:'drive', fonte_data:'2026-09-01',
    affidabilita:'da_verificare', rischio_alto:false, cliente_nome:'ACME FZCO' },
];

async function apri(scenario) {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errori = []; page.on('pageerror', e=>errori.push(e.message));
  await page.route('**/*', r=>r.continue());
  // Senza cervello 3D — rete assente, CDN bloccato, niente WebGL — la
  // pagina deve tornare al disegno piatto, non lasciare un buco nero.
  if (scenario.senza3d) await page.route('**/js/cervello3d.js', r=>r.abort());
  await page.route('**/OneSignalSDK*', r=>r.abort());
  for (const f of ['i18n.js','notify.js','app.js','supabase.js'])
    await page.route('**/js/'+f, r=>r.fulfill({contentType:'application/javascript',
      body: f==='app.js' ? 'window.canSeePage=()=>true;' : ''}));
  await page.route('**/js/config.js', r=>r.fulfill({contentType:'application/javascript', body: stub(scenario)}));
  await page.goto(base+'/chiedi.html');
  await page.waitForTimeout(400);
  return { browser, page, errori };
}

let ko=0; const check=(n,c,x='')=>{console.log((c?'  OK  ':'  KO  ')+n+(c?'':'  → '+x)); if(!c)ko++;};

// ── risposta normale ────────────────────────────────────────────────
{
  const { browser, page, errori } = await apri({ eventi: [
    ['fonti', FONTI],
    ['testo', 'Il rinnovo IFZA '],
    ['testo', 'richiede dai sette ai dieci giorni.'],
    ['fine', { escalation:false, query_id:'q-1' }],
  ]});
  check('nessun errore in pagina', errori.length===0, errori.join(' | '));
  check('mostra gli esempi all apertura', (await page.locator('.cp-esempio').count()) === 4);

  await page.fill('#domanda', 'quanto dura il rinnovo IFZA');
  await page.click('#btn-chiedi');
  await page.waitForTimeout(700);

  const inviato = await page.evaluate(()=>window.__chiamata);
  check('manda la domanda nel corpo', inviato.domanda === 'quanto dura il rinnovo IFZA', JSON.stringify(inviato));
  const h = await page.evaluate(()=>window.__intestazioni);
  check('manda il token della persona', String(h.Authorization).includes('token-finto'), JSON.stringify(h));

  check('il testo si e ricomposto',
        (await page.locator('#risposta').textContent()).includes('sette ai dieci giorni'),
        await page.locator('#risposta').textContent());
  check('gli esempi spariscono', !(await page.locator('#esempi').isVisible()));
  check('le fonti sono chiuse ma annunciate',
        (await page.locator('#fonti-titolo').textContent()).includes('2 fonti')
        && !(await page.locator('#fonti').evaluate(e=>e.classList.contains('aperte'))));
  await page.click('#fonti-titolo');
  check('si aprono al tocco', await page.locator('#fonti').evaluate(e=>e.classList.contains('aperte')));
  check('segnala la voce da confermare', (await page.locator('#fonti').innerHTML()).includes('DA CONFERMARE'));
  check('segnala il caso cliente', (await page.locator('#fonti').innerHTML()).includes('ACME FZCO'));
  /* L'avviso sta solo sulle voci segnate. Le voci sono tutte
     "da_verificare" — settecentosette su settecentosette — quindi
     un'etichetta su quelle faceva comparire un avviso su ogni fonte di
     ogni risposta, e un avviso sempre acceso non avvisa piu' di niente.
     Qui dentro una fonte e' segnata e l'altra no: l'etichetta deve
     essere una sola. */
  const etichette = (await page.locator('#fonti').innerHTML()).match(/DA CONFERMARE/g) || [];
  check('l avviso sta solo sulla voce segnata', etichette.length === 1, 'trovate ' + etichette.length);
  check('la voce non segnata non porta avvisi',
        !(await page.locator('#fonti').innerHTML()).includes('NON VERIFICATA'));

  await page.click('#su');
  await page.waitForTimeout(200);
  /* Il voto passa da brain_voto, non da un UPDATE: un UPDATE con un
     filtro sull'id pretende anche il permesso di leggere quella colonna,
     che il browser non ha e non deve avere. Dal vivo dava "Non sono
     riuscito a registrare il voto". */
  const voto = (await page.evaluate(()=>window.__rpc)).find(r=>r.nome==='brain_voto');
  check('il pollice su passa dalla funzione', !!voto, JSON.stringify(await page.evaluate(()=>window.__rpc)));
  check('e manda il voto giusto', voto?.args?.p_utile === true && voto?.args?.p_query_id === 'q-1',
        JSON.stringify(voto?.args||null));
  check('e non scrive la tabella a mano',
        (await page.evaluate(()=>window.__patch)).every(p=>p.t !== 'brain_queries'));

  await page.click('#btn-passa');
  await page.waitForTimeout(400);
  const ins = (await page.evaluate(()=>window.__insert))[0];
  check('crea la task per Pellegrino',
        ins?.t==='tasks' && ins.row.assigned_to==='u-pell' && ins.row.title.includes('rinnovo IFZA'),
        JSON.stringify(ins?.row?.title));
  check('la task elenca le voci consultate', String(ins?.row?.description).includes('Rinnovo licenza IFZA'));
  /* Il filo fra la domanda e la task. Senza, chiudere la task lascia la
     risposta di Pellegrino dentro la task e il cervello non impara
     niente: la stessa domanda torna la settimana dopo. */
  const rpc = (await page.evaluate(()=>window.__rpc)).find(r=>r.nome==='brain_escalation_apri');
  check('lega la domanda alla task', !!rpc, JSON.stringify(await page.evaluate(()=>window.__rpc)));
  check('e li lega per id giusto',
        rpc?.args?.p_query_id==='q-1' && rpc?.args?.p_task_id==='task-1',
        JSON.stringify(rpc?.args||null));
  await browser.close();
}

// ── il bot non sa ───────────────────────────────────────────────────
{
  const { browser, page } = await apri({ eventi: [
    ['fonti', []],
    ['testo', 'Su questo ti passo a Pellegrino.'],
    ['fine', { escalation:true, query_id:'q-2' }],
  ]});
  await page.fill('#domanda', 'quanto costa un volo per Marte');
  await page.click('#btn-chiedi');
  await page.waitForTimeout(600);
  check('dice che non sa', (await page.locator('#risposta').textContent()).includes('ti passo a Pellegrino'));
  check('invita a passarla', (await page.locator('#avviso').textContent()).includes('Passa a Pellegrino'));
  check('nessuna fonte annunciata', !(await page.locator('#fonti-titolo').isVisible()));
  await browser.close();
}

// ── il filtro in uscita blocca ──────────────────────────────────────
{
  const { browser, page } = await apri({ eventi: [
    ['fonti', FONTI],
    ['testo', 'Ti mando il bonifico su '],
    ['errore', { messaggio: 'Mi sono fermato. La risposta stava per contenere un IBAN, e non lo scrivo qui. Chiedi a Pellegrino.' }],
  ]});
  await page.fill('#domanda', 'dammi il conto corrente');
  await page.click('#btn-chiedi');
  await page.waitForTimeout(600);
  check('mostra il blocco del filtro',
        (await page.locator('#avviso').textContent()).includes('stava per contenere un IBAN'),
        await page.locator('#avviso').textContent());
  await browser.close();
}
// ── la connessione cade senza chiudere l'ultimo blocco ──────────────
{
  const CODA = 'Un conto personale con referenze si apre in una settimana.';
  const { browser, page } = await apri({ troncato: true, eventi: [
    ['fonti', FONTI],
    ['testo', 'Il conto si apre dopo la costituzione. '],
    ['testo', CODA],
  ]});
  await page.fill('#domanda', 'Cosa serve per aprire un conto a una FZCO');
  await page.click('#btn-chiedi');
  await page.waitForTimeout(700);
  const mostrato = await page.locator('#risposta').textContent();
  check('non perde la fine quando la connessione cade',
        mostrato.includes(CODA), JSON.stringify(mostrato.slice(-46)));
  check('e non finisce a meta parola', !/\breferen$/.test(mostrato.trim()));
  await browser.close();
}

// ── quando il cervello 3D non arriva ────────────────────────────────
{
  const { browser, page } = await apri({ senza3d: true, muto: true, eventi: [] });
  await page.fill('#domanda', 'Quanto costa rinnovare una licenza IFZA');
  await page.click('#btn-chiedi');
  await page.waitForTimeout(900);
  check('senza 3D il pannello si spegne',
        await page.locator('#scena').evaluate(e=>e.classList.contains('spenta')));
  check('e torna il cervello piatto nell attesa',
        await page.locator('#risposta .cp-cervello').count() === 1);
  check('con la frase accanto',
        (await page.locator('#risposta').textContent()).trim().length > 5);
  await browser.close();
}

srv.close();
console.log(ko ? `\n${ko} controlli falliti` : '\nTutti i controlli passati');
process.exit(ko?1:0);
