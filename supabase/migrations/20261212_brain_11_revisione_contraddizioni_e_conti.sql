-- Le voci che dicono quasi la stessa cosa, e i numeri della pagina.
--
-- Una contraddizione vera non si trova a macchina: due voci possono dire
-- numeri diversi con le stesse parole. Quello che si puo' fare, e che
-- serve, e' mettere vicine le coppie che parlano della stessa cosa,
-- perche' e' li' che una contraddizione si nasconde.
--
-- Due cose misurate prima di scegliere, su 707 voci:
--
--  1. le coppie quasi gemelle sono 566. Sono appunti distillati:
--     ripetersi e' normale, non e' un errore. La prima versione di
--     "discorde" (affidabilita diversa, oppure rischio diverso, oppure
--     date lontane piu' di 120 giorni) veniva vera su 200 coppie su 200,
--     cioe' sempre — lo stesso difetto dell'etichetta NON VERIFICATA, un
--     segnale sempre acceso che non segnala piu' niente. Vale la pena
--     guardare una coppia quando c'e' di mezzo un numero: sono 81;
--  2. il parametro p_vede_riservate non e' un lusso. Senza, un senior —
--     che puo' curare il cervello ma non vede le 91 voci solo_admin — se
--     le sarebbe viste comparire nelle coppie, titolo e testo per
--     intero. Il filtro sta dentro la query, cosi' quei testi non escono
--     dal database, invece di uscire e venire scartati dopo.
create or replace function public.brain_contraddizioni(
  p_soglia          float   default 0.14,
  p_lim             int     default 40,
  p_vede_riservate  boolean default false
)
returns table (
  a_id uuid, a_titolo text, a_risposta text, a_fonte text, a_data date,
  a_aff text, a_rischio boolean,
  b_id uuid, b_titolo text, b_risposta text, b_fonte text, b_data date,
  b_aff text, b_rischio boolean,
  distanza float, giorni int, discorde boolean
)
language sql
stable
security definer
set search_path to 'public', 'extensions'
as $$
  with visibili as (
    select * from brain_docs
     where attivo and embedding is not null
       and (p_vede_riservate or visibilita <> 'solo_admin')
  ),
  vicini as (
    select d.id as a_id, v.id as b_id, (d.embedding <=> v.embedding)::float as dist
      from visibili d
      cross join lateral (
        select x.id, x.embedding
          from visibili x
         where x.id <> d.id
         order by d.embedding <=> x.embedding
         limit 1
      ) v
  ),
  coppie as (
    select least(a_id, b_id) as p, greatest(a_id, b_id) as q, min(dist) as dist
      from vicini
     where dist <= p_soglia
     group by 1, 2
  )
  select a.id, a.titolo, a.risposta, a.fonte, a.fonte_data, a.affidabilita, a.rischio_alto,
         b.id, b.titolo, b.risposta, b.fonte, b.fonte_data, b.affidabilita, b.rischio_alto,
         c.dist,
         abs(coalesce(a.fonte_data, current_date) - coalesce(b.fonte_data, current_date))::int,
         (a.affidabilita <> b.affidabilita or a.rischio_alto or b.rischio_alto)
    from coppie c
    join visibili a on a.id = c.p
    join visibili b on b.id = c.q
   order by (a.affidabilita <> b.affidabilita or a.rischio_alto or b.rischio_alto) desc,
            (a.rischio_alto and b.rischio_alto) desc,
            abs(coalesce(a.fonte_data, current_date) - coalesce(b.fonte_data, current_date)) desc,
            c.dist asc
   limit p_lim;
$$;

comment on function public.brain_contraddizioni(float, int, boolean) is
  'Coppie di voci che dicono quasi la stessa cosa. "discorde" e'' vero quando c''e'' di mezzo un numero o quando l''affidabilita differisce: 81 coppie su 566, non tutte.';

revoke all on function public.brain_contraddizioni(float, int, boolean) from public, anon, authenticated;
grant execute on function public.brain_contraddizioni(float, int, boolean) to service_role;

-- I numeri in cima alla pagina. Una query sola: la pagina non deve farne
-- otto per disegnare un'intestazione.
create or replace function public.brain_conti()
returns json
language sql
stable
security definer
set search_path to 'public', 'extensions'
as $$
  select json_build_object(
    'tutte',          (select count(*) from brain_docs),
    'attive',         (select count(*) from brain_docs where attivo),
    'verificate',     (select count(*) from brain_docs where affidabilita = 'verificata'),
    'da_verificare',  (select count(*) from brain_docs where affidabilita = 'da_verificare'),
    'superate',       (select count(*) from brain_docs where affidabilita = 'superata'),
    'rischio',        (select count(*) from brain_docs where rischio_alto and attivo),
    'solo_admin',     (select count(*) from brain_docs where visibilita = 'solo_admin'),
    'senza_vettore',  (select count(*) from brain_docs where embedding is null and attivo),
    'bozze',          (select count(*) from brain_docs d
                        join brain_escalations e on e.doc_id = d.id
                       where not d.attivo),
    'escalation_mute',(select count(*) from brain_escalations
                       where doc_id is null and chiusa_il is not null),
    'domande',        (select count(*) from brain_queries),
    'domande_7g',     (select count(*) from brain_queries where created_at > now() - interval '7 days'),
    'pollici_giu',    (select count(*) from brain_queries where utile = false),
    'argomenti',      (select coalesce(json_agg(x), '[]'::json) from (
                         select argomento, count(*) as n
                           from brain_docs where attivo and argomento is not null
                          group by argomento order by count(*) desc
                       ) x)
  );
$$;

revoke all on function public.brain_conti() from public, anon, authenticated;
grant execute on function public.brain_conti() to service_role;
