-- Ricerca ibrida per Pellegrino Bot: testo italiano, trigrammi ed embedding,
-- uniti con reciprocal rank fusion (k = 60).
--
-- Il filtro dei permessi sta QUI, non nel prompt: un modello a cui si chiede
-- di non guardare una voce l'ha comunque letta, e basta una domanda scritta
-- bene per fargliela ripetere. Cio' che l'utente non puo' vedere non deve
-- nemmeno uscire dal database.
--
-- Chi segue un cliente = clients.assigned_to, che e' il legame che il
-- portale usa davvero. E' piu' stretto della sola visibilita' dei clienti
-- (chi ha clients_scope = 'all' vede tutte le schede ma non tutti i casi):
-- un caso cliente e' il racconto di una pratica, non l'anagrafica.
--
-- Verificato sulla stessa domanda: admin 9 casi cliente, una senior con 63
-- clienti assegnati 1 (il suo), una junior senza clienti 0.
drop function if exists public.brain_cerca(uuid, text, extensions.vector, int);

create function public.brain_cerca(
  p_utente    uuid,
  p_domanda   text,
  p_embedding extensions.vector(384) default null,
  p_lim       int default 8)
 returns table(id uuid, tipo text, titolo text, domanda text, risposta text,
               argomento text, fonte text, fonte_ref text, fonte_data date,
               affidabilita text, rischio_alto boolean, cliente_nome text, punteggio real)
 language sql stable security definer set search_path to 'public', 'extensions'
as $function$
  with chi as (
    select p.id, p.role::text as ruolo from profiles p where p.id = p_utente
  ),
  visibili as (
    select d.*
      from brain_docs d, chi
     where d.attivo
       and d.affidabilita <> 'superata'
       and chi.ruolo not in ('client', 'ambassador')
       and (
            chi.ruolo = 'admin'
         or d.visibilita = 'staff'
         or (d.visibilita = 'cliente_assegnato'
             and exists (select 1 from clients c
                          where c.id = d.client_id and c.assigned_to = chi.id))
       )
  ),
  testo as (
    select id, row_number() over (
             order by ts_rank_cd(ricerca, websearch_to_tsquery('italian', p_domanda)) desc) as pos
      from visibili
     where p_domanda is not null and ricerca @@ websearch_to_tsquery('italian', p_domanda)
     limit 50
  ),
  trigrammi as (
    select id, row_number() over (order by similarity(titolo, p_domanda) desc) as pos
      from visibili
     where p_domanda is not null and similarity(titolo, p_domanda) > 0.15
     limit 50
  ),
  vettore as (
    select id, row_number() over (order by embedding <=> p_embedding) as pos
      from visibili
     where p_embedding is not null and embedding is not null
     limit 50
  ),
  fusione as (
    select id, sum(1.0 / (60 + pos)) as punteggio
      from (select * from testo
            union all select * from trigrammi
            union all select * from vettore) tutte
     group by id
  )
  select v.id, v.tipo, v.titolo, v.domanda, v.risposta, v.argomento, v.fonte,
         v.fonte_ref, v.fonte_data, v.affidabilita, v.rischio_alto, v.cliente_nome,
         f.punteggio::real
    from fusione f join visibili v on v.id = f.id
   order by f.punteggio desc
   limit greatest(1, least(p_lim, 25));
$function$;

-- Solo il server. Il browser non tocca mai le tabelle brain_*, e questa
-- funzione prende l'utente come parametro: se fosse chiamabile da chiunque,
-- basterebbe passare l'id di un altro per leggere i suoi casi cliente.
revoke all on function public.brain_cerca(uuid, text, extensions.vector, int) from public, anon, authenticated;
grant execute on function public.brain_cerca(uuid, text, extensions.vector, int) to service_role;
