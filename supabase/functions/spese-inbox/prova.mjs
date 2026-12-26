// Prova delle parti della posta spese che non si possono sbagliare in silenzio.
//
// spese-inbox e' pubblica e scrive in contabilita': la guardia e' un confronto
// di token, e un confronto rotto si scopre o quando entra chiunque, o quando
// non entra piu' nessuno e la posta sparisce senza un errore. Poi c'e'
// l'attribuzione, che se sbaglia mette la spesa di un cliente nei libri di un
// altro, e il filtro degli allegati, che se sbaglia trasforma il logo nella
// firma del mittente in una spesa da scartare a mano.
//
// E infine la regola sul mittente che si scrive smistando a mano: quella non
// da' mai errore quando e' sbagliata, manda solo per mesi le spese di venti
// clienti nei libri di uno solo.
//
// Gira sul codice vero: importa logica.ts, lo stesso file che importa index.ts.
//
//   node supabase/functions/spese-inbox/prova.mjs

import { allegatiUtili, clienteDaAnagrafica, codiceDaIndirizzo, indirizzoNostro, soloIndirizzo, ugualiACostante } from './logica.ts';
import { patternRegola } from '../_shared/spese/regole.ts';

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

// L'indice e' quello dell'elenco ORIGINALE, non di questo: scartato il logo
// della firma, le posizioni non coincidono piu'. Chi mette da parte i file
// scrive il percorso su `attachments[indice]`, cioe' l'inventario di tutto
// quello che e' arrivato: sbagliando indice, il PDF della fattura risulterebbe
// salvato sulla riga del logo, e nella coda da smistare comparirebbe un
// allegato senza file accanto a un logo che si puo' aprire.
const indici = allegatiUtili({ attachments: [
  finto('fattura.pdf', 'application/pdf', 1),
  finto('logo.png', 'image/png', 4, 'inline'),
  finto('scontrino.jpg', 'image/jpeg', 300, 'attachment'),
] }).map((a) => a.indice);
prova('l\'indice resta quello di partenza', [0, 2], indici);

const tanti = Array.from({ length: 25 }, (_, i) => finto(`f${i}.pdf`, 'application/pdf', 1));
prova('mai piu di dieci', 10, allegatiUtili({ attachments: tanti }).length);
prova('nessun allegato', 0, allegatiUtili({}).length);
prova('heic fuori: Claude non lo legge', 0, allegatiUtili({ attachments: [finto('IMG_4312.heic', 'image/heic', 2000)] }).length);
prova('gif fuori: il bucket non lo accetta', 0, allegatiUtili({ attachments: [finto('grande.gif', 'image/gif', 2000)] }).length);

// ── la regola sul mittente (spese-coda) ──
const reg = (tipo, da, dominio) => patternRegola(tipo, da, dominio).pattern;
prova('niente scelto, niente scritto', null, reg('', 'conti@cliente.ae', '@cliente.ae'));
prova('ricorda il mittente', 'conti@cliente.ae', reg('mittente', 'conti@cliente.ae', '@cliente.ae'));
prova('ricorda il dominio', '@cliente.ae', reg('dominio', 'conti@cliente.ae', '@cliente.ae'));
prova('dominio ricavato se manca', '@cliente.ae', reg('dominio', 'conti@cliente.ae', null));
prova('maiuscole appiattite', 'conti@cliente.ae', reg('mittente', 'Conti@Cliente.AE', null));
// Il caso che conta: su Gmail il dominio non si puo' ricordare, o le ricevute
// di chiunque scriva da Gmail finirebbero addosso a questo cliente.
prova('gmail: ripiega sull\'indirizzo', 'mario@gmail.com', reg('dominio', 'mario@gmail.com', '@gmail.com'));
prova('gmail: e lo dice', true, /posta gratuita/.test(patternRegola('dominio', 'mario@gmail.com', '@gmail.com').avviso || ''));
prova('libero: ripiega anche lui', 'mario@libero.it', reg('dominio', 'mario@libero.it', '@libero.it'));
// Il dominio come lo da' il database: generato da
// lower(split_part(from_address,'@',2)), quindi SENZA chiocciola. I pattern di
// inbox_senders ce l'hanno. Una chiocciola di differenza e la regola per
// dominio non combacerebbe mai, in silenzio.
prova('dominio nudo dal database', '@cliente.ae', reg('dominio', 'conti@cliente.ae', 'cliente.ae'));
prova('gmail nudo: ripiega lo stesso', 'mario@gmail.com', reg('dominio', 'mario@gmail.com', 'gmail.com'));
prova('mittente sconosciuto: niente regola', null, reg('mittente', '', null));
prova('dominio sconosciuto: niente regola', null, reg('dominio', '', null));

let fallite = 0;
// ── Il cliente ricavato dall'anagrafica ───────────────────────────────────
// Due casi devono dire di no, e sono il punto di tutta la funzione: dire di si'
// li' vuol dire mettere una spesa nei libri di un altro, in silenzio.
const ana = (da, trovati) => clienteDaAnagrafica(da, trovati)?.client?.id ?? null;
const UNO = { id: 'c1', company_name: 'Alfa FZCO' };
const DUE = { id: 'c2', company_name: 'Beta LLC' };

prova("l'email in scheda attribuisce", 'c1', ana('mario@alfa.ae', [UNO]));
prova('gmail in scheda vale lo stesso', 'c1', ana('mario@gmail.com', [UNO]));
prova('due clienti con lo stesso indirizzo: nessuno', null, ana('conti@studio.it', [UNO, DUE]));
prova('indirizzo dello studio: mai', null, ana('bianca@indubai.it', [UNO]));
prova('indirizzo dello studio anche se solo', null, ana('bianca@indubai.it', [DUE]));
prova('nessun cliente con quell\'email', null, ana('ignoto@qualcosa.ae', []));
prova('mittente senza chiocciola', null, ana('sconosciuto', [UNO]));
prova('maiuscole e spazi non contano', 'c1', ana('  Mario@Alfa.AE  ', [UNO]));
prova('il motivo dice perche\' non si attribuisce',
  true, /piu. clienti/.test(clienteDaAnagrafica('conti@studio.it', [UNO, DUE]).motivo || ''));
prova('senza clienti non c\'e\' niente da spiegare',
  null, clienteDaAnagrafica('ignoto@qualcosa.ae', []).motivo);

for (const [nome, ok, atteso, ottenuto] of casi) {
  if (!ok) fallite++;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${nome}` + (ok ? '' : `: atteso ${JSON.stringify(atteso)}, ottenuto ${JSON.stringify(ottenuto)}`));
}
console.log(fallite ? `\n${fallite} casi falliti` : `\ntutti i ${casi.length} casi passati`);
process.exit(fallite ? 1 : 0);
