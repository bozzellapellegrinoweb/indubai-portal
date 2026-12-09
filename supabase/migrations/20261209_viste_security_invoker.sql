-- Quattro viste scavalcavano le policy delle tabelle sotto.
--
-- Appartengono a postgres e, senza `security_invoker`, una vista gira con i
-- privilegi del PROPRIETARIO, non di chi la interroga. Quindi le policy RLS
-- delle tabelle sottostanti non venivano applicate: bastava chiedere la vista
-- invece della tabella.
--
-- Misurato prima della correzione, impersonando un ruolo junior:
--   finance_transactions (tabella, policy solo admin) ..... 0 righe
--   finance_monthly_summary (vista sulle stesse tabelle) .. 15 righe
--
-- Cioe' il riepilogo mensile del cashflow di gruppo era leggibile da chiunque
-- avesse un accesso al portale.
--
-- Le altre tre contano da oggi, perche' da oggi i clienti si possono
-- assegnare a un singolo dipendente (clients_scope = 'assigned'): senza
-- questa correzione la restrizione varrebbe su `clients` ma non sulle viste,
-- e chi e' ristretto leggerebbe comunque tutta l'anagrafica.
-- clients_subscription_status e' la piu' delicata: espone service_cost, cioe'
-- quanto paga ogni cliente, che al ruolo commerciale non deve arrivare.
--
-- Le usano la dashboard dello staff e i tool MCP, che girano col token di chi
-- chiede: con security_invoker restituiscono quello che quella persona puo'
-- vedere, che e' il comportamento voluto. Il portale clienti non le usa.
--
-- Verificato dopo, con una junior ristretta a 3 clienti:
--   clients = 3, clients_subscription_status = 3,
--   clients_missing_bank_statements = 3, finance_monthly_summary = 0.
alter view public.finance_monthly_summary          set (security_invoker = true);
alter view public.clients_subscription_status      set (security_invoker = true);
alter view public.clients_missing_bank_statements  set (security_invoker = true);
alter view public.dashboard_current_month          set (security_invoker = true);
