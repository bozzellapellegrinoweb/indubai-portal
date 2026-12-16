-- Le due tabelle di 20261216_spese_inbox.sql sono nate senza privilegi.
--
-- Avevano le policy RLS, che dicono CHI puo' vedere cosa, ma non le GRANT, che
-- dicono se un ruolo puo' toccare la tabella. Senza GRANT nemmeno service_role
-- entra, policy o no: la prima mail di prova si e' fermata su
-- "permission denied for table expense_inbox", con la funzione che rispondeva
-- 500 e il mittente che avrebbe riprovato all'infinito.
--
-- A authenticated si da' solo cio' che le policy gia' permettono. Su
-- expense_inbox manca apposta l'INSERT: le righe le scrive solo la edge
-- function, con la chiave di servizio.

grant select, update          on public.expense_inbox to authenticated;
grant select, insert, update, delete on public.expense_inbox to service_role;

grant select, insert, delete  on public.inbox_senders to authenticated;
grant select, insert, update, delete on public.inbox_senders to service_role;
