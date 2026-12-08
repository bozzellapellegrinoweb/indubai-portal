-- Tipo cliente: azienda o persona fisica.
--
-- Perché: Estratti Conto, Abbonamenti, VAT, Corporate Tax, Bilanci e
-- Riconciliazione pescavano tutti dalla stessa lista "clienti attivi", quindi
-- ci finivano dentro anche le persone fisiche. Risultato: righe che nessuno
-- avrebbe mai potuto compilare (44 clienti, 0 abbonamenti, 0 bilanci, ma 39
-- righe VAT e 34 Corporate Tax create in automatico).
--
-- 'unknown' NON vuol dire "privato": vuol dire "nessuno l'ha ancora deciso".
-- Le pagine escludono solo 'individual', così finché non si classifica non
-- sparisce niente da nessuna parte. company_type non bastava: è vuoto su 69
-- clienti, molti dei quali sono aziende vere a cui nessuno l'ha compilato.
alter table public.clients
  add column if not exists client_kind text not null default 'business';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_client_kind_chk') then
    alter table public.clients
      add constraint clients_client_kind_chk
      check (client_kind in ('business', 'individual', 'unknown'));
  end if;
end $$;

comment on column public.clients.client_kind is
  'business = azienda, individual = persona fisica, unknown = da classificare';

-- Chi non ha licenza, free zone, VAT, Corporate Tax né una forma societaria
-- nel nome va rivisto a mano: non lo si dichiara privato d'ufficio.
update public.clients
   set client_kind = 'unknown'
 where client_kind = 'business'
   and company_type is null
   and license_number is null
   and free_zone is null
   and not coalesce(vat_registered, false)
   and not coalesce(corporate_tax_registered, false)
   and company_name !~* '(fzco|fze|l\.?l\.?c|fz-?llc|holding|trading|consulting|capital|group|international|ltd|limited|s\.?r\.?l|academy|lab|tech)';
