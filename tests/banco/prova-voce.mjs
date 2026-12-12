/**
 * La voce che legge la risposta di "Chiedi a Pellegrino".
 *
 * La legge l'apparecchio, non un servizio a pagamento: una risposta del
 * Brain e' lunga duemila caratteri, e pagarla a caratteri a ogni domanda
 * per un servizio interno non ha senso.
 *
 * Tre cose che si rompono da sole e che qui si tengono ferme:
 *
 *  - un solo blocco lungo si spegne dopo una quindicina di secondi su
 *    Chrome, quindi il testo si taglia alle frasi (170 caratteri al
 *    massimo) e i pezzi vanno in coda;
 *  - la voce resta accesa uscendo dalla pagina, quindi una nuova domanda
 *    e l'uscita la zittiscono;
 *  - chi non ha la sintesi vocale non deve vedere un tasto che non fa
 *    niente, e chi ce l'ha senza voci installate deve sentirselo dire.
 *
 * La trappola di questa prova: window.speechSynthesis e' in sola lettura.
 * Assegnarla non fa niente e resta quella vera del browser, che senza
 * schermo non ha voci — i controlli passerebbero a vuoto, su un elenco
 * vuoto. Va sostituita con Object.defineProperty.
 *
 *   node tests/banco/prova-voce.mjs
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

const LUNGA = "Il rinnovo IFZA lo apri trenta giorni prima della scadenza, non dopo.\n\n"
 + "Serve la licenza in scadenza, il passaporto dei soci e l'Emirates ID se gia' c'e'. Di solito ci vogliono dai sette ai dieci giorni lavorativi, ma se il pagamento parte di giovedi' slitta al lunedi' perche' il venerdi' loro non lavorano, e questo allunga tutto di parecchio quando capita a ridosso della scadenza.\n\n"
 + "Se sfori la scadenza ti arriva una multa che cresce ogni mese.";

function stubPagina(){ return `
 window.ENV_SUPABASE_URL='https://f.supabase.co';window.ENV_SUPABASE_ANON_KEY='a';
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 window.ui={escapeHtml:esc,showToast:()=>{},formatDate:d=>d,MONTHS:[],currentYearMonth:()=>({year:2026,month:12})};
 window.sb={requireAuth:async()=>true,getSession:()=>({access_token:'t'}),
  getCurrentProfile:()=>({id:'u',role:'junior',full_name:'Chloe'}),isAdmin:()=>false,signOut:()=>{},
  db:{select:async()=>[],insert:async()=>[{}],update:async()=>null,log:async()=>{}}};
 const vero=window.fetch; window.fetch=async(u,o)=>{ if(!String(u).includes('pellegrino-bot')) return vero(u,o);
  const ev=[['fonti',[]],['testo',${JSON.stringify(LUNGA)}],['fine',{escalation:false,query_id:'q'}]];
  const pezzi=ev.map(([n,d])=>'event: '+n+'\\ndata: '+JSON.stringify(d)+'\\n\\n');
  return new Response(new ReadableStream({start(c){const e=new TextEncoder();pezzi.forEach(p=>c.enqueue(e.encode(p)));c.close();}}),
   {status:200,headers:{'Content-Type':'text/event-stream'}});};`; }

// sintesi vocale finta: registra tutto e finisce subito ogni pezzo
const finta = (voci) => `
 window.__detti=[]; window.__annullata=0;
 class U { constructor(t){ this.text=t; this.onend=null; this.onerror=null; } }
 window.SpeechSynthesisUtterance = U;
 // speechSynthesis e' una proprieta' in sola lettura: assegnarla non fa
 // niente e in headless resterebbe quella vera, che non ha voci.
 const finto = {
   getVoices: () => (${voci}),
   speak: (u) => { window.__detti.push({testo:u.text, lingua:u.lang, voce:u.voice&&u.voice.name});
                   setTimeout(()=>u.onend&&u.onend(), 5); },
   cancel: () => { window.__annullata++; },
   onvoiceschanged: null };
 Object.defineProperty(window,'speechSynthesis',{get:()=>finto,configurable:true});`;
const VOCE_OK = finta(`[{name:'Alice', lang:'it-IT', localService:true},
                        {name:'Daniel', lang:'en-GB', localService:true}]`);
const VOCE_SENZA = finta('[]');
const VOCE_ASSENTE = `delete window.speechSynthesis; delete window.SpeechSynthesisUtterance;
 Object.defineProperty(window,'speechSynthesis',{get:()=>undefined,configurable:true});`;

const esiti=[];
const ok=(n,c,extra='')=>esiti.push([c,n,extra]);

async function apri(b, sintesi) {
  const p = await b.newPage({ viewport:{width:1280,height:900} });
  p.on('pageerror', e=>ok('nessun errore di pagina', false, e.message));
  await p.addInitScript(sintesi);
  await p.route('**/*', r=>r.continue());
  await p.route('**/OneSignalSDK*', r=>r.abort());
  for (const f of ['i18n.js','notify.js']) await p.route('**/js/'+f, r=>r.fulfill({contentType:'application/javascript',body:''}));
  await p.route('**/js/supabase.js', r=>r.fulfill({contentType:'application/javascript',body:stubPagina()}));
  await p.goto(base+'/chiedi.html'); await p.waitForTimeout(400);
  return p;
}
async function chiedi(p){ await p.fill('#domanda','Quanto tempo serve per rinnovare IFZA');
  await p.click('#btn-chiedi'); await p.waitForTimeout(700); }

const b = await chromium.launch();

// 1) caso normale
{
  const p = await apri(b, VOCE_OK); await chiedi(p);
  ok('il tasto Ascolta c\'e\'', await p.locator('#btn-voce').isVisible());
  await p.click('#btn-voce'); await p.waitForTimeout(250);
  const d = await p.evaluate(()=>window.__detti);
  ok('ha letto qualcosa', d.length>0, 'pezzi='+d.length);
  ok('taglia in pezzi corti', d.every(x=>x.testo.length<=170), 'max='+Math.max(...d.map(x=>x.testo.length)));
  ok('sceglie la voce italiana', d.every(x=>x.voce==='Alice'&&x.lingua==='it-IT'));
  const unito = d.map(x=>x.testo).join(' ');
  ok('legge tutta la risposta', unito.includes('trenta giorni') && unito.includes('cresce ogni mese'));
  ok('non legge i tag HTML', !unito.includes('<') && !unito.includes('cp-'));
  await p.waitForTimeout(400);
  ok('a fine lettura torna "Ascolta"', (await p.locator('#btn-voce').textContent()).trim()==='Ascolta');
  await p.close();
}
// 2) ferma a meta'
{
  const p = await apri(b, VOCE_OK); await chiedi(p);
  await p.evaluate(()=>{ window.speechSynthesis.speak=(u)=>{window.__detti.push({testo:u.text});}; });
  await p.click('#btn-voce'); await p.waitForTimeout(120);
  ok('mentre legge dice "Ferma"', (await p.locator('#btn-voce').textContent()).trim()==='Ferma');
  ok('mentre legge si accende', await p.locator('#btn-voce').evaluate(e=>e.classList.contains('parla')));
  await p.click('#btn-voce'); await p.waitForTimeout(120);
  ok('il secondo tocco zittisce', (await p.evaluate(()=>window.__annullata))>0);
  ok('e torna "Ascolta"', (await p.locator('#btn-voce').textContent()).trim()==='Ascolta');
  await p.close();
}
// 3) una nuova domanda zittisce la precedente
{
  const p = await apri(b, VOCE_OK); await chiedi(p);
  await p.evaluate(()=>{ window.speechSynthesis.speak=(u)=>{window.__detti.push({testo:u.text});}; });
  await p.click('#btn-voce'); await p.waitForTimeout(120);
  const prima = await p.evaluate(()=>window.__annullata);
  await chiedi(p);
  ok('la nuova domanda zittisce', (await p.evaluate(()=>window.__annullata))>prima);
  await p.close();
}
// 4) apparecchio senza voci
{
  const p = await apri(b, VOCE_SENZA); await chiedi(p);
  await p.click('#btn-voce'); await p.waitForTimeout(200);
  const avv = (await p.locator('#avviso').textContent()||'');
  ok('senza voci lo dice invece di tacere', avv.includes('non ha voci'), avv.trim().slice(0,60));
  ok('senza voci non prova a parlare', (await p.evaluate(()=>window.__detti.length))===0);
  await p.close();
}
// 5) browser senza sintesi vocale
{
  const p = await apri(b, VOCE_ASSENTE); await chiedi(p);
  ok('senza sintesi il tasto sparisce dal DOM', (await p.locator('#btn-voce').count())===0);
  ok('e le altre azioni restano', await p.locator('#su').isVisible());
  await p.close();
}
await b.close(); srv.close();
let rotti=0;
for (const [c,n,x] of esiti){ if(!c) rotti++; console.log((c?'  OK  ':'  NO  ')+n+(x?'   ['+x+']':'')); }
console.log(rotti? `\n${rotti} controlli falliti` : '\nTutti i controlli passati');
process.exit(rotti?1:0);
