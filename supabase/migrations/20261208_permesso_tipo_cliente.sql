-- Chi può cambiare il tipo di un cliente (Azienda/Privato).
--
-- Stessa fonte di verità della matrice permessi: la voce 'clienti-tipo' in
-- role_permissions.allowed_pages, che l'interfaccia legge con canSeePage().
-- admin e senior passano sempre, come fa _getAllowed() in js/app.js: se si
-- guardasse la loro riga in role_permissions il senior vedrebbe il comando
-- e poi si prenderebbe un errore dal database al salvataggio.
create or replace function public.classifica_clienti_ruoli_default()
 returns text[] language sql immutable
as $function$ select array[]::text[] $function$;

-- Senza utente collegato (service role, migrazioni, manutenzione SQL) non c'e'
-- un ruolo del portale da controllare. La policy UPDATE su clients richiede
-- gia' auth.role() = 'authenticated', quindi un anonimo non arriva nemmeno
-- qui: l'unico caso con auth.uid() nullo e' la chiave di servizio.
create or replace function public.puo_classificare_clienti()
 returns boolean language sql stable security definer set search_path to 'public'
as $function$
  select case
    when auth.uid() is null then true
    else coalesce((
      select case
        when p.role::text in ('admin', 'senior') then true
        else coalesce(
          (select array_length(rp.allowed_pages, 1) is null
                  or 'clienti-tipo' = any(rp.allowed_pages)
             from role_permissions rp
            where rp.role = p.role::text),
          false)
      end
      from profiles p
      where p.id = auth.uid()
    ), false)
  end;
$function$;

-- Il controllo non vive solo nell'interfaccia: senza permesso il database
-- rifiuta la modifica. Scatta solo se client_kind cambia davvero, quindi non
-- tocca nessun altro aggiornamento sulla scheda cliente.
create or replace function public.clients_guard_kind()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if new.client_kind is distinct from old.client_kind
     and not puo_classificare_clienti() then
    raise exception 'Non hai il permesso di cambiare il tipo di cliente (Azienda/Privato)';
  end if;
  return new;
end $function$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'clients_guard_kind_trg') then
    create trigger clients_guard_kind_trg
      before update on public.clients
      for each row execute function public.clients_guard_kind();
  end if;
end $$;
