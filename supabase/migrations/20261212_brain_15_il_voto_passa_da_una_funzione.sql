-- Il pollice su e il pollice giu' non si registravano: "Non sono
-- riuscito a registrare il voto", e il voto si perdeva.
--
-- Il browser faceva un UPDATE diretto con un filtro sull'id, e aveva il
-- permesso di scrivere la colonna 'utile'. Non bastava, per un motivo
-- che non si vede: in Postgres un UPDATE ... WHERE id = ... legge la
-- colonna id, quindi pretende anche il privilegio di LETTURA su quella
-- colonna. Il browser non ce l'ha — e non deve averlo, perche' le
-- tabelle brain_* non si toccano dal browser. Errore secco:
-- "permission denied for table brain_queries".
--
-- Dare il SELECT per far passare l'UPDATE sarebbe stato il rimedio
-- sbagliato: si allarga un permesso per far funzionare un gesto. Il
-- gesto passa da una funzione, come tutto il resto del cervello, e i
-- permessi diretti sulla tabella si tolgono.

create or replace function public.brain_voto(p_query_id uuid, p_utile boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  update brain_queries
     set utile = p_utile
   where id = p_query_id
     and (user_id = auth.uid() or auth.uid() is null);

  if not found then
    raise exception 'Questa domanda non e'' tua.';
  end if;
end $$;

revoke all on function public.brain_voto(uuid, boolean) from public, anon;
grant execute on function public.brain_voto(uuid, boolean) to authenticated;

comment on function public.brain_voto(uuid, boolean) is
  'Registra il pollice su/giu'' di chi ha fatto la domanda. Esiste perche'' un UPDATE diretto dal browser pretenderebbe anche il SELECT sulla colonna del filtro, e le tabelle brain_* non si toccano dal browser.';

-- Via i permessi diretti: adesso non servono piu' a nessuno, e lasciarli
-- vuol dire lasciare una porta aperta che nessuno usa.
revoke update (utile, escalation) on public.brain_queries from authenticated;
drop policy if exists "chi ha chiesto segna se la risposta e' servita" on public.brain_queries;
