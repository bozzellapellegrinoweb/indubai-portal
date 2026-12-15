// Prova delle parti di spese-inbox che non si possono sbagliare in silenzio.
//
// spese-inbox e' pubblica e scrive in contabilita': la guardia e' un confronto
// di token, e un confronto rotto si scopre o quando entra chiunque, o quando
// non entra piu' nessuno e la posta sparisce senza un errore. Poi c'e'
// l'attribuzione, che se sbaglia mette la spesa di un cliente nei libri di un
// altro, e il filtro degli allegati, che se sbaglia trasforma il logo nella
// firma del mittente in una spesa da scartare a mano.
//
// Gira sul codice vero: importa logica.ts, lo stesso file che importa index.ts.
//
//   node supabase/functions/spese-inbox/prova.mjs

import { allegatiUtili, codiceDaIndirizzo, indirizzoNostro, soloIndirizzo, ugualiACostante } from './logica.ts';

const casi = [];
const prova = (nome, atteso, ottenuto) =>
  casi.push([nome, JSON.stringify(atteso) === JSON.stringify(ottenuto), atteso, ottenuto]);

// ── la guardia ──
prova('token uguale', true, ugualiACostante('segreto-lungo-abbastanza', 'segreto-lungo-abbastanza'));
prova('token diverso', false, ugualiACostante('segreto-lungo-abbastanza', 'segreto-lungo-abbastanzb'));
prova('token vuoto', false, ugualiACostante('', 'segreto'));
prova('token piu lungo', false, ugualiACostante('segreto-piu-lungo', 'segreto'));
prova('prefisso del token', false, ugualiACostante('segr', 'segreto'));

// ── l'attribuzione ──
prova('codice valido', '7f3a9c', codiceDaIndirizzo('invoice-7f3a9c@spese.indubai.it'));
prova('codice maiuscolo', '7f3a9c', codiceDaIndirizzo('Invoice-7F3A9C@Spese.Indubai.IT'));
prova('indirizzo pubblico, nessun codice', null, codiceDaIndirizzo('invoice@spese.indubai.it'));
prova('altro indirizzo', null, codiceDaIndirizzo('info@spese.indubai.it'));
prova('niente plus-addressing', null, codiceDaIndirizzo('invoice+7f3a9c@spese.indubai.it'));
prova('codice non esadecimale', null, codiceDaIndirizzo('invoice-zzzz@spese.indubai.it'));
prova('indirizzo fra parentesi angolari', 'mario@cliente.com', soloIndirizzo('Mario Rossi <Mario@Cliente.com>'));
prova('indirizzo nudo', 'billing@facebookmail.com', soloIndirizzo(' Billing@FacebookMail.com '));

// ── il filtro del catch-all ──
prova('nostro: pubblico', true, indirizzoNostro('invoice@spese.indubai.it'));
prova('nostro: con codice', true, indirizzoNostro('invoice-7f3a9c@spese.indubai.it'));
prova('nostro: codice sbagliato passa lo stesso', true, indirizzoNostro('invoice-aaaa@spese.indubai.it'));
prova('non nostro: spam', false, indirizzoNostro('newsletter@spese.indubai.it'));
prova('non nostro: info', false, indirizzoNostro('info@spese.indubai.it'));
prova('non nostro: vuoto', false, indirizzoNostro(''));

// ── gli allegati ──
const finto = (filename, mimeType, kb, disposition) => ({
  filename, mimeType, disposition, content: new ArrayBuffer(kb * 1024),
});
const scelti = allegatiUtili({ attachments: [
  finto('fattura.pdf', 'application/pdf', 1),                  // un PDF resta sempre: nessuno lo allega per decorazione
  finto('logo.png', 'image/png', 4, 'inline'),                 // logo della firma: via
  finto('scontrino.jpg', 'image/jpeg', 300, 'attachment'),     // foto vera: resta
  finto('tracker.gif', 'image/gif', 1, 'inline'),              // pixel di tracciamento: via (il bucket i GIF non li accetta)
  finto('note.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 50),
] }).map((a) => a.filename);
prova('allegati scelti', ['fattura.pdf', 'scontrino.jpg'], scelti);

const tanti = Array.from({ length: 25 }, (_, i) => finto(`f${i}.pdf`, 'application/pdf', 1));
prova('mai piu di dieci', 10, allegatiUtili({ attachments: tanti }).length);
prova('nessun allegato', 0, allegatiUtili({}).length);
prova('heic fuori: Claude non lo legge', 0, allegatiUtili({ attachments: [finto('IMG_4312.heic', 'image/heic', 2000)] }).length);
prova('gif fuori: il bucket non lo accetta', 0, allegatiUtili({ attachments: [finto('grande.gif', 'image/gif', 2000)] }).length);

let fallite = 0;
for (const [nome, ok, atteso, ottenuto] of casi) {
  if (!ok) fallite++;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${nome}` + (ok ? '' : `: atteso ${JSON.stringify(atteso)}, ottenuto ${JSON.stringify(ottenuto)}`));
}
console.log(fallite ? `\n${fallite} casi falliti` : `\ntutti i ${casi.length} casi passati`);
process.exit(fallite ? 1 : 0);
