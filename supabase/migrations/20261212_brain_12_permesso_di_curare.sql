-- Chi puo' entrare nella pagina Memoria.
--
-- La prima versione dava il permesso ai senior sempre, "perche'
-- _getAllowed() da' ad admin e senior tutte le pagine". Non e' piu' vero:
-- quel cablaggio e' stato tolto, e nel codice c'e' scritto perche' —
-- qualunque elenco configurato per i senior veniva ignorato, e vedevano
-- il portale intero, report sul fatturato compresi.
--
-- Quindi qui vale la stessa regola del menu: l'admin sempre, tutti gli
-- altri secondo la matrice. Altrimenti un senior a cui togli la Memoria
-- non vedrebbe la voce, ma il suo token funzionerebbe ancora contro
-- brain-cura, e la revoca sarebbe finta.
--
-- Il ripiego sui predefiniti serve per un ruolo che non ha ancora una
-- riga salvata: senza, nascerebbe senza permessi invece che con i suoi.
create or replace function public.puo_curare_brain(p_utente uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_ruolo  text;
  v_pagine text[];
begin
  if p_utente is null then return false; end if;

  select role::text into v_ruolo from profiles where id = p_utente;
  if v_ruolo is null then return false; end if;
  if v_ruolo = 'admin' then return true; end if;

  select allowed_pages into v_pagine from role_permissions where role = v_ruolo;

  if v_pagine is null then
    return v_ruolo = 'senior';
  end if;

  return 'brain' = any(v_pagine);
end $$;

revoke all on function public.puo_curare_brain(uuid) from public, anon, authenticated;
grant execute on function public.puo_curare_brain(uuid) to service_role;

comment on function public.puo_curare_brain(uuid) is
  'Admin sempre; ogni altro ruolo secondo la matrice, voce brain. Un ruolo senza riga ripiega sui predefiniti (oggi: solo senior). Le voci solo_admin restano agli admin anche fra chi puo'' curare: quel filtro lo mette brain-cura.';
