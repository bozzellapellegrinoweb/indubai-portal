-- Un cliente nuovo nasce 'business' per predefinito. Se pero' il nome non ha
-- forma societaria e non c'e' nessun indizio di azienda, nasce 'unknown':
-- vale lo stesso come azienda nelle pagine, ma accende il contatore
-- "Da classificare" in Clienti e qualcuno decide.
--
-- Non lo si marca 'individual' d'ufficio: il nome da solo sbaglia in tutte e
-- due le direzioni, e marcarlo privato lo farebbe sparire dagli Estratti
-- Conto in silenzio. 'unknown' chiede, 'individual' decide: in automatico si
-- puo' solo chiedere.
--
-- Un 'individual' scritto apposta (dall'interfaccia o da uno script) resta
-- com'e': il trigger interviene solo sul valore predefinito.
create or replace function public.clients_tipo_iniziale()
 returns trigger language plpgsql
as $function$
begin
  if new.client_kind = 'business'
     and new.company_type is null
     and new.license_number is null
     and new.free_zone is null
     and not coalesce(new.vat_registered, false)
     and not coalesce(new.corporate_tax_registered, false)
     and new.company_name !~* '(fzco|fze|l\.?l\.?c|fz-?llc|holding|trading|consulting|capital|group|international|ltd|limited|s\.?r\.?l|academy|lab|tech)'
  then
    new.client_kind := 'unknown';
  end if;
  return new;
end $function$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'clients_tipo_iniziale_trg') then
    create trigger clients_tipo_iniziale_trg
      before insert on public.clients
      for each row execute function public.clients_tipo_iniziale();
  end if;
end $$;
