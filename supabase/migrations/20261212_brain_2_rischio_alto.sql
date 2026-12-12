-- Tutte le 633 voci nascono 'da_verificare', quindi quello stato non
-- distingue niente: se il bot avvisasse a ogni risposta, l'avviso
-- diventerebbe rumore e in tre giorni nessuno lo leggerebbe piu'.
-- Serve un secondo livello per le poche voci che, se sbagliate, costano:
-- soglie, cifre e scadenze fiscali.
alter table public.brain_docs
  add column if not exists rischio_alto boolean not null default false;

comment on column public.brain_docs.rischio_alto is
  'Voce che afferma una soglia, una cifra o una scadenza fiscale: il bot la cita con un avviso esplicito finche'' non e'' verificata';

-- I tre argomenti segnalati prima dell'apertura. Il quarto - il consiglio di
-- non dichiarare un ruolo diplomatico nel KYC bancario - non compare in
-- nessuna delle 633 voci: cercato "diplomat", PEP, carica pubblica,
-- consolato e ambasciata. Non c'e' niente da marcare.
update public.brain_docs set rischio_alto = true
 where attivo and (
      (coalesce(titolo,'')||' '||coalesce(domanda,'')||' '||coalesce(risposta,''))
        ~* '(3\s*milion|3\.000\.000|3,000,000).{0,80}(aed|free ?zone)|free ?zone.{0,80}(3\s*milion|3\.000\.000|3,000,000)'
   or (coalesce(titolo,'')||' '||coalesce(domanda,'')||' '||coalesce(risposta,''))
        ~* '\mTRC\M|tax residen(cy|ce) certificate'
   or (coalesce(titolo,'')||' '||coalesce(domanda,'')||' '||coalesce(risposta,''))
        ~* 'small business relief');

create index if not exists brain_docs_rischio_idx on public.brain_docs (rischio_alto) where rischio_alto;
