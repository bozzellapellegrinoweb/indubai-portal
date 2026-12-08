-- Classificazione della coda, decisa sui dati invece che a mano.
--
-- La regola sul nome (FZCO, LLC, FZE, HOLDING, TRADING...) aveva gia' promosso
-- 165 clienti ad azienda. Restavano 44 nomi che quella prova non la passano.
-- Esaminati uno per uno: 37 sono nome e cognome di persone fisiche, comprese
-- le coppie unite da "E"/"ED", che sono pratiche intestate a due persone.
--
-- I 7 che restano non sono persone e vanno elencati per nome, perche' nessuna
-- regola automatica li avrebbe presi: due riguardano una LLC in costituzione a
-- Dubai, uno e' un marchio, due sono cartelle Drive importate per sbaglio come
-- clienti e due sono record di prova. Questi ultimi quattro andrebbero
-- cancellati: sono gia' disattivati, quindi non compaiono da nessuna parte, ma
-- restano a sporcare l'anagrafica.
--
-- Nota di metodo, per chi rifara' questo lavoro: il nome da solo non basta in
-- nessuna delle due direzioni. Ci sono aziende senza forma societaria nel nome
-- e almeno una pratica il cui nome sembra una ragione sociale ma e' intestata a
-- due persone fisiche: lo dicono le note del cliente, non il nome. Dove il nome
-- e' ambiguo si guarda il resto dell'anagrafica.
update public.clients set client_kind = 'business'
 where client_kind = 'unknown'
   and company_name in ('WeCanRace', 'WeCanRace - ADAMO', 'MEETINGHOMES - Antonio',
                        'CALL', 'DOCUMENTI DI STUDIO', 'PROVA APP', 'Prova Lead');

update public.clients set client_kind = 'individual'
 where client_kind = 'unknown';
