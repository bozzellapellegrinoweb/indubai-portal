// Prova della guardia dei conti Zoho Books.
//
// Gira sul codice vero: importa guardia.ts, lo stesso file che importano
// zoho-proxy e bright-service.
//
//   node supabase/functions/_shared/zoho/prova.mjs

import {
  AZIONI,
  decide,
  dichiarazioneDelToken,
  ugualiACostante,
} from './guardia.ts';

const jwt = (payload) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64(payload) + '.firma';
};

let passate = 0, fallite = 0;
function ok(cond, titolo, dettaglio) {
  if (cond) { passate++; console.log('  ok  ' + titolo); }
  else { fallite++; console.log('  KO  ' + titolo + (dettaglio ? '  — ' + dettaglio : '')); }
}

const SERVIZIO = { tipo: 'servizio' };
const STAFF    = { tipo: 'staff', id: 'u-staff' };
const CLIENTE  = { tipo: 'cliente', id: 'u-cli', org: 'org-sua' };
const SENZA    = { tipo: 'cliente', id: 'u-cli', org: null };
const ANONIMO  = { tipo: 'anonimo' };

console.log('\nIL TOKEN SI LEGGE, E NON SI INVENTA');
ok(dichiarazioneDelToken(jwt({ role: 'authenticated', sub: 'abc' }))?.role === 'authenticated',
   'legge il ruolo dichiarato');
ok(dichiarazioneDelToken(jwt({ role: 'authenticated', sub: 'abc' }))?.sub === 'abc',
   'e chi dice di essere');
ok(dichiarazioneDelToken(jwt({ role: 'service_role' }))?.sub === null,
   'un token senza sub non se lo inventa');
ok(dichiarazioneDelToken(null) === null, 'niente token, niente dichiarazione');
ok(dichiarazioneDelToken('') === null, 'token vuoto');
ok(dichiarazioneDelToken('non.e.unjwt') === null, 'tre pezzi che non sono base64');
ok(dichiarazioneDelToken('soloUnPezzo') === null, 'un pezzo solo');
ok(dichiarazioneDelToken(jwt({ role: 42, sub: {} }))?.role === null,
   'un ruolo che non e una stringa non passa per un ruolo');

console.log('\nIL CONFRONTO DELLA CHIAVE');
ok(ugualiACostante('abc', 'abc'), 'due chiavi uguali');
ok(!ugualiACostante('abc', 'abd'), 'due chiavi diverse');
ok(!ugualiACostante('abc', 'abcd'), 'lunghezze diverse');
ok(!ugualiACostante('', 'a'), 'una vuota');

console.log('\nCHI NON E NESSUNO NON ENTRA');
for (const azione of AZIONI) {
  const e = decide(ANONIMO, azione, 'org-qualunque');
  ok(e.ok === false && e.stato === 403 && e.errore === 'serve_un_accesso',
     'anonimo: ' + azione + ' rifiutata', JSON.stringify(e));
}

console.log('\nLO STAFF E IL SERVIZIO FANNO TUTTO');
for (const azione of AZIONI) {
  ok(decide(STAFF, azione, 'org-x').ok === true, 'staff: ' + azione);
}
ok(decide(SERVIZIO, 'cron_sync', null).ok === true, 'il servizio fa girare il cron');
ok(decide(STAFF, 'list_orgs', null).org_id === null,
   'senza org_id lo staff resta senza org_id');
ok(decide(STAFF, 'get_invoices', 'org-x').org_id === 'org-x',
   'e con org_id passa quello che ha chiesto');

console.log('\nIL CLIENTE VEDE I PROPRI CONTI, E SOLO QUELLI');
ok(decide(CLIENTE, 'client_summary', 'org-sua').ok === true,
   'il cliente chiede il proprio riepilogo');
const furbo = decide(CLIENTE, 'client_summary', 'org-DI-UN-ALTRO');
ok(furbo.ok === true && furbo.org_id === 'org-sua',
   'e se ne chiede un altro, gli si danno lo stesso i suoi',
   JSON.stringify(furbo));
for (const azione of AZIONI.filter(a => a !== 'client_summary')) {
  const e = decide(CLIENTE, azione, 'org-sua');
  ok(e.ok === false && e.stato === 403 && e.errore === 'solo_i_propri_conti',
     'cliente: ' + azione + ' rifiutata', JSON.stringify(e));
}
const senza = decide(SENZA, 'client_summary', 'org-di-un-altro');
ok(senza.ok === false && senza.stato === 404 && senza.errore === 'nessun_account_zoho',
   'un cliente senza Zoho non eredita quello di nessuno', JSON.stringify(senza));

console.log('\nLE AZIONI CHE NON ESISTONO');
for (const chi of [SERVIZIO, STAFF, CLIENTE, ANONIMO]) {
  const e = decide(chi, 'svuota_il_conto', 'org-x');
  ok(e.ok === false && e.stato === 400, chi.tipo + ': azione inventata rifiutata',
     JSON.stringify(e));
}
ok(decide(ANONIMO, 'svuota_il_conto', null).ok === false,
   'e nessuno entra da una porta che non c e');

console.log('\n' + (fallite === 0
  ? passate + '/' + passate + ' prove passate'
  : fallite + ' prove fallite su ' + (passate + fallite)));
process.exit(fallite === 0 ? 0 : 1);
