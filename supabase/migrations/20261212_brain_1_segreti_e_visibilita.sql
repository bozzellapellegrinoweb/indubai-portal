-- ── Pellegrino Bot, fondamenta 1: niente segreti nelle voci ──────────
--
-- Riconosce IBAN, codici fiscali italiani, password, OTP e numeri di
-- passaporto. Il criterio sul passaporto e' volutamente stretto: pretende un
-- codice con almeno una cifra subito dopo la parola. La versione larga
-- segnalava quattro voci che dicevano solo "serve il passaporto", e un
-- blocco che grida al lupo viene disattivato dopo tre giorni.
-- Collaudato su dieci casi, sei veri e quattro falsi: li separa tutti.
create or replace function public.brain_segreto_trovato(t text)
 returns text language sql immutable
as $function$
  select case
    when t ~ '\m[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}\M' then 'un IBAN'
    when t ~ '\m[A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z]\M' then 'un codice fiscale'
    when t ~* '(password|pwd|parola d''ordine)\s*[:=]\s*\S' then 'una password'
    when t ~* '\m(otp|codice di verifica|verification code)\M[^0-9]{0,12}[0-9]{4,8}\M' then 'un OTP'
    when t ~* '(passaport[oi]|passport)[^A-Za-z0-9]{0,6}(n|no|nr|num|number)?[^A-Za-z0-9]{0,4}(?=[A-Z0-9]{6,9}\M)[A-Z0-9]*[0-9][A-Z0-9]*\M'
      then 'un numero di passaporto'
    else null
  end;
$function$;

create or replace function public.brain_docs_guard_segreti()
 returns trigger language plpgsql
as $function$
declare trovato text;
begin
  trovato := brain_segreto_trovato(
    coalesce(new.titolo,'') || ' ' || coalesce(new.domanda,'') || ' ' ||
    coalesce(new.risposta,'') || ' ' || array_to_string(coalesce(new.tags,'{}'), ' '));
  if trovato is not null then
    raise exception 'La voce contiene % e non puo'' essere salvata nel cervello.', trovato;
  end if;
  return new;
end $function$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'brain_docs_guard_segreti_trg') then
    create trigger brain_docs_guard_segreti_trg
      before insert or update on public.brain_docs
      for each row execute function public.brain_docs_guard_segreti();
  end if;
end $$;

-- ── Fondamenta 2: i casi cliente devono sapere di chi parlano ────────
--
-- La regola e' "caso_cliente lo vede l'admin e chi segue quel cliente". Per
-- applicarla serve client_id, e ce l'avevano 15 voci su 127. Altre 24 si
-- agganciano per nome normalizzato, senza ambiguita'.
update public.brain_docs d
   set client_id = c.id
  from public.clients c
 where d.tipo = 'caso_cliente'
   and d.client_id is null
   and d.cliente_nome is not null
   and norm_nome(c.company_name) = norm_nome(d.cliente_nome)
   and (select count(*) from public.clients c2
         where norm_nome(c2.company_name) = norm_nome(d.cliente_nome)) = 1;

-- Le restanti parlano di un cliente che nessuno sa identificare: finche' e'
-- cosi' non sono mostrabili a "chi segue quel cliente", perche' non si sa chi
-- sia. Restano all'admin. Non e' una punizione, e' l'unico filtro onesto
-- possibile: la pagina di revisione permettera' di agganciarle e riaprirle.
update public.brain_docs
   set visibilita = 'solo_admin'
 where tipo = 'caso_cliente' and client_id is null and visibilita <> 'solo_admin';
