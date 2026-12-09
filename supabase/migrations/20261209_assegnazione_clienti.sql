-- Distribuzione dei clienti ai dipendenti: chi puo' farlo.
-- Stessa regola di canSeePage('assegnazioni'): admin e senior sempre, gli
-- altri solo se la matrice permessi concede la voce.
create or replace function public.puo_assegnare_clienti()
 returns boolean language sql stable security definer set search_path to 'public'
as $function$
  select case
    when auth.uid() is null then true
    else coalesce((
      select case
        when p.role::text in ('admin', 'senior') then true
        else coalesce(
          (select array_length(rp.allowed_pages, 1) is null
                  or 'assegnazioni' = any(rp.allowed_pages)
             from role_permissions rp
            where rp.role = p.role::text),
          false)
      end
      from profiles p where p.id = auth.uid()
    ), false)
  end;
$function$;

-- Finora cambiare il referente di un cliente era riservato all'admin nella
-- sola interfaccia: la policy UPDATE su clients lascia passare qualunque
-- membro dello staff, quindi bastava chiamare l'API per assegnarsi clienti.
-- Qui il limite diventa vero. Scatta solo se assigned_to cambia davvero.
create or replace function public.clients_guard_assegnazione()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
  if new.assigned_to is distinct from old.assigned_to
     and not puo_assegnare_clienti() then
    raise exception 'Non hai il permesso di cambiare il referente di un cliente';
  end if;
  return new;
end $function$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'clients_guard_assegnazione_trg') then
    create trigger clients_guard_assegnazione_trg
      before update on public.clients
      for each row execute function public.clients_guard_assegnazione();
  end if;
end $$;

-- "Vede solo i suoi clienti" sta su profiles, dove sta anche il ruolo: la
-- policy UPDATE la apre al solo admin, e allargarla farebbe passare anche i
-- cambi di ruolo. Quindi una funzione che tocca quell'unica colonna, e
-- niente altro, cosi' un senior puo' restringere un collega senza poterlo
-- promuovere. L'admin non si puo' restringere.
create or replace function public.imposta_scope_clienti(p_profilo uuid, p_scope text)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
begin
  if not puo_assegnare_clienti() then
    raise exception 'Non hai il permesso di cambiare la visibilita'' dei clienti';
  end if;
  if p_scope not in ('all', 'assigned') then
    raise exception 'Valore non ammesso: %', p_scope;
  end if;
  update profiles set clients_scope = p_scope
   where id = p_profilo and role::text <> 'admin';
end $function$;

grant execute on function public.imposta_scope_clienti(uuid, text) to authenticated;
