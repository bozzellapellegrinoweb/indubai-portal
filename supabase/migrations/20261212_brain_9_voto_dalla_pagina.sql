-- Il pollice su e giu' e il tasto che passa la domanda a Pellegrino devono
-- scrivere su brain_queries dalla pagina. Finora quelle tabelle erano chiuse
-- a chiunque non fosse il service role, il che e' giusto per il contenuto
-- del cervello ma impedisce anche a una persona di dire "questa risposta non
-- mi e' servita".
--
-- Si apre lo spiraglio piu' stretto possibile. La policy limita alle proprie
-- righe, e il GRANT sulle sole due colonne limita a cosa si puo' toccare:
-- nessuno puo' riscrivere la domanda, la risposta o le voci consultate, che
-- sono il registro di cosa e' stato chiesto e devono restare come sono.
-- Nessuna SELECT: la pagina scrive e basta, sa gia' cosa ha chiesto. Per
-- questo le due chiamate usano returning:false, altrimenti il RETURNING
-- chiederebbe una lettura che non c'e' e l'aggiornamento sembrerebbe fallito.
do $$
begin
  if not exists (select 1 from pg_policy
                  where polrelid = 'public.brain_queries'::regclass
                    and polname = 'chi ha chiesto segna se la risposta e'' servita') then
    create policy "chi ha chiesto segna se la risposta e' servita"
      on public.brain_queries for update to authenticated
      using (user_id = auth.uid())
      with check (user_id = auth.uid());
  end if;
end $$;

grant update (utile, escalation) on public.brain_queries to authenticated;
