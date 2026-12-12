-- Le tabelle brain_* hanno RLS attiva e nessuna policy: nessun utente del
-- portale puo' leggerle, ed e' giusto cosi'. Ma mancava anche il privilegio
-- di tabella al service role, che RLS lo scavalca e il GRANT no: la prima
-- chiamata di brain-embed e' morta con "permission denied for table
-- brain_docs".
--
-- Si concede il minimo che serve, tabella per tabella, e nient'altro:
-- nessuna DELETE, perche' nessuna di queste funzioni cancella voci.
grant select, insert, update on public.brain_docs       to service_role;
grant select, insert, update on public.brain_queries    to service_role;
grant select, insert         on public.brain_ingest_log to service_role;
