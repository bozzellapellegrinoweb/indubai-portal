// Prova della verifica di firma di spese-inbox.
//
// spese-inbox e' pubblica e scrive in contabilita': l'unica cosa che la
// protegge e' firmaValida(). Una guardia che rifiuta tutto, firme buone
// comprese, si scopre solo quando la posta non arriva piu' e nessuno sa
// perche'. Qui si verifica il caso positivo, non solo quello negativo.
//
// Le firme le produce standardwebhooks, la stessa libreria che usa l'SDK di
// Resend, e il codice sotto esame e' estratto dal sorgente vero: se qualcuno
// cambia firmaValida, questa prova cambia con lui.
//
//   npm i standardwebhooks
//   node supabase/functions/spese-inbox/prova-firma.mjs
import { Webhook } from 'standardwebhooks';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const m = src.match(/async function firmaValida[\s\S]*?\n\}\n/);
if (!m) throw new Error('firmaValida non trovata nel sorgente');
const codice = m[0]
  .replace(/: Promise<boolean>/g, '')
  .replace(/: string/g, '').replace(/: Headers/g, '').replace(/\(raw, h\)/, '(raw, h)')
  .replace(/raw, h: Headers/, 'raw, h')
  .replace(/let chiaveBytes: Uint8Array;/, 'let chiaveBytes;')
  .replace(/\(c\) => c\.charCodeAt\(0\)/g, '(c) => c.charCodeAt(0)')
  .replace(/\(p\) =>/g, '(p) =>');

const SEGRETO = 'whsec_' + Buffer.from('un-segreto-di-prova-lungo-abbastanza').toString('base64');
const fn = new Function('WEBHOOK_SECRET', `return ${codice.replace('async function firmaValida', 'async function firmaValida')}; `);
// eslint-disable-next-line
const firmaValida = new Function('WEBHOOK_SECRET', codice + '\nreturn firmaValida;')(SEGRETO);

const payload = JSON.stringify({ type: 'email.received', data: { email_id: 'abc-123' } });
const id = 'msg_prova';
const ora = new Date();
const wh = new Webhook(SEGRETO.slice(6));
const firma = wh.sign(id, ora, payload);   // "v1,<base64>"

const headersOk = new Headers({
  'webhook-id': id,
  'webhook-timestamp': String(Math.floor(ora.getTime() / 1000)),
  'webhook-signature': firma,
});

const casi = [
  ['firma giusta', headersOk, true],
  ['firma sbagliata', new Headers({ ...Object.fromEntries(headersOk), 'webhook-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }), false],
  ['payload manomesso', headersOk, false, payload.replace('abc-123', 'abc-124')],
  ['header mancanti', new Headers({}), false],
  ['timestamp vecchio', new Headers({ ...Object.fromEntries(headersOk), 'webhook-timestamp': String(Math.floor(ora.getTime() / 1000) - 3600) }), false],
  ['alias svix-*', new Headers({ 'svix-id': id, 'svix-timestamp': String(Math.floor(ora.getTime() / 1000)), 'svix-signature': firma }), true],
];

let fallite = 0;
for (const [nome, h, atteso, corpo] of casi) {
  const esito = await firmaValida(corpo ?? payload, h);
  const ok = esito === atteso;
  if (!ok) fallite++;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${nome}: atteso ${atteso}, ottenuto ${esito}`);
}
console.log(fallite ? `\n${fallite} casi falliti` : '\ntutti i casi passati');
process.exit(fallite ? 1 : 0);
