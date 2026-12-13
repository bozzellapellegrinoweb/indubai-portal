-- Il riferimento alla fonte in tre formati diversi.
--
-- Il 13 dicembre 2026 cinque agenti hanno letto Gmail e Drive insieme.
-- Ognuno scriveva fonte_ref a modo suo: l'id di Gmail nudo
-- (193921606a33e87f), la forma con prefisso (gmail:thread:193921...), e
-- per Drive l'id nudo contro drive:<id>.
--
-- Non e' un problema estetico. Il primo gesto di ogni agente e'
-- "guarda cosa c'e' gia' e non rileggerlo": con tre formati quella
-- query ne vede uno solo, e il prossimo giro di importazione rilegge
-- roba gia' letta e scrive doppioni. Un agente se n'e' accorto da solo
-- e ha dovuto rifare la query; gli altri no.
--
-- Qui si uniforma quello che c'e', e si mette un trigger perche' non
-- serva piu' che ogni agente si ricordi la convenzione: la convenzione
-- la applica il database. Una regola che sta solo in un documento e'
-- una regola che prima o poi qualcuno non legge.

-- ── Quello che c'e' gia' ─────────────────────────────────────────────
update brain_docs
   set fonte_ref = 'gmail:thread:' || fonte_ref
 where fonte = 'gmail'
   and fonte_ref ~ '^[0-9a-f]{10,24}$';

update brain_docs
   set fonte_ref = 'drive:' || fonte_ref
 where fonte = 'drive'
   and fonte_ref is not null
   and fonte_ref !~ '^drive:'
   and fonte_ref ~ '^[A-Za-z0-9_-]{20,}$';

-- ── Perche' non succeda piu' ────────────────────────────────────────
-- I riferimenti testuali (gmail.com:ifza:<oggetto>:<data>) restano come
-- sono: non sono id, non si possono convertire, e chi cerca un doppione
-- su quelli deve cercare per sottostringa. E' scritto qui perche' si
-- sappia che e' una scelta e non una dimenticanza.
create or replace function public.brain_docs_normalizza_ref()
returns trigger
language plpgsql
as $$
begin
  if new.fonte_ref is null then return new; end if;

  if new.fonte = 'gmail' and new.fonte_ref ~ '^[0-9a-f]{10,24}$' then
    new.fonte_ref := 'gmail:thread:' || new.fonte_ref;
  elsif new.fonte = 'drive'
        and new.fonte_ref !~ '^drive:'
        and new.fonte_ref ~ '^[A-Za-z0-9_-]{20,}$' then
    new.fonte_ref := 'drive:' || new.fonte_ref;
  end if;

  return new;
end $$;

-- Il nome conta: i trigger di Postgres girano in ordine alfabetico e
-- brain_docs_guard_segreti deve vedere il testo definitivo. 'a' viene
-- prima di 'g', quindi questo normalizza e poi il guard controlla.
drop trigger if exists trg_brain_a_normalizza_ref on public.brain_docs;
create trigger trg_brain_a_normalizza_ref
  before insert or update of fonte_ref on public.brain_docs
  for each row execute function public.brain_docs_normalizza_ref();
