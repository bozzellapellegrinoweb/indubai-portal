-- L'avviso della bacheca lo manda il database, non la pagina.
--
-- Com'era: l'email partiva da bacheca.html, nella funzione notifyNewPost(),
-- e aveva due difetti.
--
-- 1. Non guardava i permessi. Mandava a tutti i profili staff, cioe' a
--    chiunque non fosse client o ambassador. Oggi non si notava, perche' i
--    sei profili in servizio hanno tutti la Bacheca; ma il ruolo
--    commerciale nella matrice non ce l'ha, e il primo commerciale assunto
--    avrebbe ricevuto l'email con un link che lo rimbalza fuori.
--
-- 2. Esisteva solo nel browser. I cinque post del dicembre 2026 sono stati
--    pubblicati con il tool MCP board_post, che inserisce la riga e basta:
--    zero email. L'ultima email della bacheca e' del 9 luglio 2026, e il
--    post di auguri del 18 dicembre non e' arrivato a nessuno. L'avviso
--    dipendeva da *dove* veniva scritto il post, non dal fatto che un post
--    fosse stato scritto.
--
-- Era scollegato anche l'interruttore di /notifiche-admin: ne' la pagina ne'
-- la funzione send-email leggevano notification_settings, che per
-- board_new_post serviva solo a scrivere l'event_type nel registro. Si
-- poteva spegnere l'avviso e le email continuavano.
--
-- Quindi l'avviso diventa un trigger su board_posts. Parte da qualunque
-- strada arrivi il post — pagina, MCP, API, cron — e si spegne davvero
-- dall'interruttore.

-- ── 1. Chi vede la bacheca ───────────────────────────────────────────
-- Stessa regola di _getAllowed() in js/app.js, e di puo_curare_brain():
-- l'admin sempre, ogni altro ruolo secondo la matrice. Il ripiego sui
-- predefiniti serve a un ruolo che non ha ancora una riga salvata: senza,
-- nascerebbe senza permessi invece che con i suoi.
create or replace function public.vede_bacheca(p_utente uuid)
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

  -- Predefiniti di ROLE_PAGES_DEFAULT: senior, junior, mini_admin e
  -- collaborator nascono con la Bacheca, il commerciale no. Il junior ce
  -- l'ha dal 16 dicembre 2026 ("La bacheca la vede anche il junior"):
  -- se cambia quell'elenco in js/app.js, cambia anche questo.
  if v_pagine is null then
    return v_ruolo in ('senior', 'junior', 'mini_admin', 'collaborator');
  end if;

  return 'bacheca' = any(v_pagine);
end $$;

comment on function public.vede_bacheca(uuid) is
  'Admin sempre; ogni altro ruolo secondo la matrice, voce bacheca. Un ruolo senza riga ripiega sui predefiniti di js/app.js.';

-- ── 2. I destinatari di un post ──────────────────────────────────────
-- L'autore non si avvisa da solo. Serve anche l'indirizzo, che sta in
-- auth.users: per questo la funzione e' security definer.
create or replace function public.bacheca_destinatari(p_autore uuid)
returns table (utente uuid, indirizzo text, ruolo text)
language sql
stable
security definer
set search_path to 'public', 'auth'
as $$
  select p.id, u.email::text, p.role::text
    from profiles p
    join auth.users u on u.id = p.id
   where p.id is distinct from p_autore
     and p.role::text not in ('client', 'ambassador')
     and u.email is not null
     and public.vede_bacheca(p.id)
     and exists (
       select 1 from notification_settings s
        where s.event_type = 'board_new_post'
          and s.enabled
          and (s.roles is null or p.role::text = any(s.roles))
     );
$$;

comment on function public.bacheca_destinatari(uuid) is
  'Chi riceve l''email di un nuovo post: ha il permesso bacheca, non e'' l''autore, e il suo ruolo rientra nell''interruttore board_new_post di /notifiche-admin.';

revoke all on function public.vede_bacheca(uuid)        from public, anon, authenticated;
revoke all on function public.bacheca_destinatari(uuid) from public, anon, authenticated;
grant execute on function public.vede_bacheca(uuid)        to service_role;
grant execute on function public.bacheca_destinatari(uuid) to service_role;

-- ── 3. L'avviso ──────────────────────────────────────────────────────
-- Una chiamata a send-email per destinatario, cosi' nessuno vede gli
-- indirizzi degli altri e il registro email_log tiene una riga a testa.
--
-- Tutto dentro un BEGIN/EXCEPTION: pubblicare un post non deve mai fallire
-- perche' l'email non parte. Un avviso mancato e' un fastidio, un post
-- perso e' un danno.
create or replace function public.bacheca_avvisa()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions', 'auth'
as $$
declare
  v_autore text;
  v_corpo  text;
  r        record;
  -- Chiave pubblica del progetto: sta gia' nel codice della pagina, serve
  -- solo a passare il gateway e da sola non autorizza niente.
  v_anon constant text :=
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
    || 'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd2ZG9xY2dremJ6aXF1ZmFoaHhoIiwicm9sZSI6'
    || 'ImFub24iLCJpYXQiOjE3NzIwMzIwNTEsImV4cCI6MjA4NzYwODA1MX0.'
    || 'I0hB8POnRunvGyr7XXItp8E5H70i0slG-pqxqzCOBOg';
begin
  begin
    select coalesce(full_name, 'Un collaboratore') into v_autore
      from profiles where id = new.author_id;

    v_corpo :=
      '<h2 style="margin:0 0 8px;font-size:18px;color:#1a2744">'
      || replace(replace(replace(new.title, '&', '&amp;'), '<', '&lt;'), '>', '&gt;')
      || '</h2>'
      || '<p style="color:#4b5563;font-size:14px"><strong>'
      || replace(replace(replace(coalesce(v_autore, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;')
      || '</strong> ha pubblicato un nuovo post nella bacheca.</p>'
      || '<a href="https://portal.indubai.it/bacheca.html" style="display:inline-block;'
      || 'margin-top:16px;padding:10px 20px;background:#1a2744;color:white;'
      || 'text-decoration:none;border-radius:8px;font-weight:600;font-size:14px">'
      || 'Vai alla bacheca &rarr;</a>';

    for r in select * from public.bacheca_destinatari(new.author_id) loop
      perform net.http_post(
        url     := 'https://gvdoqcgkzbziqufahhxh.supabase.co/functions/v1/send-email',
        headers := jsonb_build_object('Content-Type', 'application/json',
                                      'Authorization', 'Bearer ' || v_anon),
        body    := jsonb_build_object(
                     'to',          r.indirizzo,
                     'subject',     '📌 Nuovo post in Bacheca: ' || new.title,
                     'html',        v_corpo,
                     'event_type',  'board_new_post',
                     'entity_id',   new.id,
                     'entity_type', 'board_post'),
        timeout_milliseconds := 20000);
    end loop;
  exception when others then
    raise warning 'bacheca_avvisa: avviso non partito per il post % (%)', new.id, sqlerrm;
  end;

  return new;
end $$;

drop trigger if exists trg_board_avvisa on board_posts;
create trigger trg_board_avvisa
  after insert on board_posts
  for each row execute function public.bacheca_avvisa();

-- ── 4. L'interruttore non deve escludere nessuno di nascosto ─────────
-- La riga seminata nell'agosto 2026 elencava {admin,senior,mini_admin,
-- junior,staff}: i ruoli collaborator e smm non esistevano ancora, e oggi
-- hanno la Bacheca nella matrice. Lasciata com'era, questa migrazione li
-- avrebbe tagliati fuori in silenzio — lo stesso difetto che chiude.
-- Qui l'elenco si allarga a tutti i ruoli interni; restringerlo e' una
-- decisione dell'admin, dalla pagina Notifiche.
update notification_settings
   set roles = array['admin','senior','mini_admin','junior','staff','collaborator','smm','commerciale'],
       updated_at = now()
 where event_type = 'board_new_post';
