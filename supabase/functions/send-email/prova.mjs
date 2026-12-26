// Prova della guardia di send-email.
//
// send-email manda posta dal dominio dello studio. Prima accettava qualunque
// token non vuoto, quindi chiunque avesse la chiave pubblica — cioe' chiunque
// aprisse una pagina del portale — poteva scrivere a nome nostro a chiunque.
//
// Una guardia come questa sbaglia in due modi, e nessuno dei due da' errore:
// o lascia entrare tutti, e non se ne accorge nessuno finche' non arriva una
// segnalazione di phishing; o non lascia entrare piu' nessuno, e le email del
// portale smettono in silenzio — avvisi di task, ferie, scadenze VAT,
// benvenuto ai clienti.
//
// Gira sul codice vero: importa logica.ts, lo stesso file che importa index.ts.
//
//   node supabase/functions/send-email/prova.mjs

import {
  DESTINATARIO_PUBBLICO,
  decidiInvio,
  dichiarazioneDelToken,
  eInterno,
  ugualiACostante,
} from './logica.ts';

/** Un JWT finto, per leggerne il payload: la firma qui non conta, la verifica
 *  il gateway. Serve solo a provare che il payload si legge bene. */
const jwt = (payload) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64(payload) + '.firma';
};

const casi = [];
const prova = (nome, atteso, ottenuto) =>
  casi.push([nome, JSON.stringify(atteso) === JSON.stringify(ottenuto), atteso, ottenuto]);

// ── il confronto del segreto ──
prova('token uguale',        true,  ugualiACostante('segreto-lungo-abbastanza', 'segreto-lungo-abbastanza'));
prova('token diverso',       false, ugualiACostante('segreto-lungo-abbastanza', 'segreto-lungo-abbastanzb'));
prova('token vuoto',         false, ugualiACostante('', ''));
prova('prefisso del token',  false, ugualiACostante('segr', 'segreto'));
prova('token non stringa',   false, ugualiACostante(undefined, 'segreto'));

// ── chi e' di casa ──
prova('indirizzo dello studio', true,  eInterno('info@pellegrinobozzella.com'));
prova('indirizzo del portale',  true,  eInterno('noreply@indubai.it'));
prova('maiuscole',              true,  eInterno('Info@PellegrinoBozzella.com'));
prova('gmail non e di casa',    false, eInterno('tizio@gmail.com'));
prova('dominio che somiglia',   false, eInterno('tizio@indubai.it.example.com'));
prova('senza chiocciola',       false, eInterno('nonvale'));

// ── che cosa dichiara il token ──
prova('JWT di un utente', { ruolo: 'authenticated', utente: 'abc-123' },
  dichiarazioneDelToken(jwt({ role: 'authenticated', sub: 'abc-123' })));
prova('chiave pubblica (anon)', { ruolo: 'anon', utente: '' },
  dichiarazioneDelToken(jwt({ role: 'anon' })));
prova('chiave di servizio', { ruolo: 'service_role', utente: '' },
  dichiarazioneDelToken(jwt({ role: 'service_role' })));
prova('token a pezzi', { ruolo: '', utente: '' }, dichiarazioneDelToken('non.e.un.jwt.vero'));
prova('service_role si riconosce dal token', 'service_role',
  dichiarazioneDelToken(jwt({ role: 'service_role' })).ruolo);
prova('anon non e authenticated', false,
  dichiarazioneDelToken(jwt({ role: 'anon' })).ruolo === 'authenticated');
prova('token vuoto', { ruolo: '', utente: '' }, dichiarazioneDelToken(''));
prova('payload non JSON', { ruolo: '', utente: '' }, dichiarazioneDelToken('aaa.bbb.ccc'));

// ── i chiamanti di fiducia passano, e i destinatari restano quelli ──
for (const c of ['servizio', 'token', 'staff']) {
  const e = decidiInvio({ chiamante: c, evento: 'broadcast', destinatari: ['cliente@esempio.com'] });
  prova(c + ': passa', true, e.ok);
  prova(c + ': destinatario non toccato', ['cliente@esempio.com'], e.destinatari);
}
prova('staff senza destinatari', false,
  decidiInvio({ chiamante: 'staff', evento: 'broadcast', destinatari: [] }).ok);

// ── il cliente scrive solo a casa ──
prova('cliente verso lo studio', true,
  decidiInvio({ chiamante: 'cliente', evento: 'will_intake_submitted',
                destinatari: ['info@pellegrinobozzella.com'] }).ok);
prova('cliente verso fuori', false,
  decidiInvio({ chiamante: 'cliente', evento: 'will_intake_submitted',
                destinatari: ['vittima@esempio.com'] }).ok);
prova('cliente, uno dentro e uno fuori', false,
  decidiInvio({ chiamante: 'cliente', evento: 'will_intake_submitted',
                destinatari: ['info@pellegrinobozzella.com', 'vittima@esempio.com'] }).ok);

// ── l'anonimo: solo gli eventi pubblici, e il destinatario non lo sceglie lui ──
const pub = decidiInvio({ chiamante: 'anonimo', evento: 'will_onboarding_submitted',
                          destinatari: ['vittima@esempio.com'] });
prova('anonimo, evento pubblico: passa', true, pub.ok);
prova('anonimo: il destinatario glielo imponiamo', [DESTINATARIO_PUBBLICO], pub.destinatari);

prova('anonimo, broadcast: fermato', false,
  decidiInvio({ chiamante: 'anonimo', evento: 'broadcast',
                destinatari: ['cliente@esempio.com'] }).ok);
prova('anonimo, senza evento: fermato', false,
  decidiInvio({ chiamante: 'anonimo', evento: null, destinatari: ['tizio@esempio.com'] }).ok);
prova('anonimo, evento inventato: fermato', false,
  decidiInvio({ chiamante: 'anonimo', evento: 'will_onboarding_submitted_x',
                destinatari: ['tizio@esempio.com'] }).ok);

// Il caso che ha aperto tutto: la chiave pubblica, un oggetto qualsiasi e un
// destinatario qualsiasi. Prima partiva.
prova('la porta di prima: anonimo verso un estraneo', false,
  decidiInvio({ chiamante: 'anonimo', evento: 'manual',
                destinatari: ['chiunque@esempio.com'] }).ok);

// ── esito ──
let rotti = 0;
for (const [nome, ok, atteso, ottenuto] of casi) {
  if (!ok) {
    rotti++;
    console.log('  FALLITA  ' + nome + '\n    atteso:   ' + JSON.stringify(atteso) +
                '\n    ottenuto: ' + JSON.stringify(ottenuto));
  }
}
console.log(`${casi.length - rotti}/${casi.length} prove passate`);
if (rotti) process.exit(1);
