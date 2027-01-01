-- La regola RLS non serve a niente se il ruolo non ha il permesso sulla tabella.
--
-- `task_partecipanti` e' nata con i soli permessi di `postgres`: su questo
-- progetto i GRANT predefiniti per `authenticated` e `service_role` non ci
-- sono (anche `anon` su `tasks` non ha niente, ed e' giusto cosi'). Risultato:
-- la pagina chiede `tasks?select=...,task_partecipanti(user_id)` e PostgREST
-- risponde 42501 «permission denied» — non per una riga, per la tabella — e
-- l'elenco delle task non si carica affatto.
--
-- Non si vedeva da nessuna prova fatta finora, perche' le policy si provano
-- con `set local role authenticated` dentro una transazione che gira come
-- proprietario: gli INSERT di prova li facevo da li', e `e_partecipante()` e
-- `task_partecipanti_di()` sono `security definer`, quindi i permessi di
-- tabella non li toccano mai. Una policy puo' essere perfetta e la porta
-- restare chiusa un gradino piu' sotto.
grant select, insert, update, delete on table public.task_partecipanti
  to authenticated, service_role;
