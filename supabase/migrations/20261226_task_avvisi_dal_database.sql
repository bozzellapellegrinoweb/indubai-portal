-- Anche le email delle task le manda il database.
--
-- Stessa storia della bacheca, trovata lo stesso giorno. Le quattro email
-- delle task — assegnata, completata, completata-avviso-al-cliente, commento
-- o menzione — stavano tutte dentro tasks.html. Quindi partivano solo se la
-- task passava dal browser.
--
-- Dal tool MCP `task_create` si assegna una task e l'assegnatario riceve la
-- notifica dentro al portale, ma nessuna email. Lo stesso per `task_update`
-- che la completa e per `task_comment`. Chi assegna dal MCP crede di aver
-- avvisato qualcuno, e non ha avvisato nessuno.
--
-- Qui diventano trigger, come per board_posts: partono da qualunque strada
-- arrivi il fatto.
--
-- Una cosa che il database non sa: chi ha fatto l'azione. Il browser escludeva
-- se stesso dai destinatari (`!== myId`). In SQL c'e' `auth.uid()`, che vale
-- quando la chiamata arriva col token di una persona — dal browser, o
-- dall'API con un JWT — e non vale quando arriva col ruolo di servizio, cioe'
-- dal MCP. In quel caso non si esclude nessuno: chi assegna dal MCP puo'
-- ricevere il proprio avviso. E' il prezzo onesto per non perdere gli avvisi
-- a tutti gli altri, e si toglie il giorno in cui il MCP dira' chi sta
-- scrivendo.

-- ── 1. Attrezzi ──────────────────────────────────────────────────────

create or replace function public.html_scappa(p_testo text)
returns text language sql immutable
as $$ select replace(replace(replace(coalesce(p_testo,''),'&','&amp;'),'<','&lt;'),'>','&gt;') $$;

comment on function public.html_scappa(text) is
  'Scappa il minimo indispensabile per mettere un testo dentro l''HTML di un''email. Serve perche' || ' un titolo di task puo'' contenere <, > o &.';

/** L'indirizzo di un profilo, preso da auth.users. */
create or replace function public.email_di(p_utente uuid)
returns text language sql stable security definer
set search_path to 'public', 'auth'
as $$ select u.email::text from auth.users u where u.id = p_utente and u.email is not null $$;

/**
 * L'interruttore di /notifiche-admin per questo evento e questo destinatario.
 * Stessa regola usata per la bacheca: `enabled`, e il ruolo dentro `roles`
 * quando l'elenco c'e'. Per gli eventi che vanno a una persona (`audience`
 * 'user' o 'client') `roles` e' nullo, quindi non restringe niente.
 */
create or replace function public.avviso_acceso(p_evento text, p_utente uuid)
returns boolean language plpgsql stable security definer
set search_path to 'public'
as $$
declare v_acceso boolean; v_ruoli text[]; v_ruolo text;
begin
  select enabled, roles into v_acceso, v_ruoli
    from notification_settings where event_type = p_evento;

  -- Un evento mai registrato non si spegne da nessuna parte: si manda.
  if not found then return true; end if;
  if not v_acceso then return false; end if;
  if v_ruoli is null then return true; end if;

  select role::text into v_ruolo from profiles where id = p_utente;
  -- Un destinatario senza profilo interno e' un cliente: lo decide `enabled`.
  if v_ruolo is null then return true; end if;
  return v_ruolo = any(v_ruoli);
end $$;

/**
 * Manda una email passando da send-email, facendosi riconoscere col segreto
 * del Vault. Non solleva mai: un avviso mancato non deve rompere l'azione
 * che lo ha generato.
 */
create or replace function public.email_manda(
  p_a           text,
  p_oggetto     text,
  p_html        text,
  p_evento      text,
  p_entita      uuid default null,
  p_tipo_entita text default null)
returns void language plpgsql security definer
set search_path to 'public', 'extensions', 'vault'
as $$
declare
  v_token text;
  v_anon constant text :=
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
    || 'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd2ZG9xY2dremJ6aXF1ZmFoaHhoIiwicm9sZSI6'
    || 'ImFub24iLCJpYXQiOjE3NzIwMzIwNTEsImV4cCI6MjA4NzYwODA1MX0.'
    || 'I0hB8POnRunvGyr7XXItp8E5H70i0slG-pqxqzCOBOg';
begin
  if coalesce(p_a, '') = '' then return; end if;

  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'send_email_token';
  if v_token is null then
    raise warning 'email_manda: manca send_email_token nel Vault, % non partita', p_evento;
    return;
  end if;

  perform net.http_post(
    url     := 'https://gvdoqcgkzbziqufahhxh.supabase.co/functions/v1/send-email',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_anon),
    body    := jsonb_build_object(
                 'token',       v_token,
                 'to',          p_a,
                 'subject',     p_oggetto,
                 'html',        p_html,
                 'event_type',  p_evento,
                 'entity_id',   p_entita,
                 'entity_type', p_tipo_entita),
    timeout_milliseconds := 20000);
exception when others then
  raise warning 'email_manda: % non partita (%)', p_evento, sqlerrm;
end $$;

revoke all on function public.email_di(uuid)                             from public, anon, authenticated;
revoke all on function public.avviso_acceso(text, uuid)                  from public, anon, authenticated;
revoke all on function public.email_manda(text,text,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.email_di(uuid)                             to service_role;
grant execute on function public.avviso_acceso(text, uuid)                  to service_role;
grant execute on function public.email_manda(text,text,text,text,uuid,text) to service_role;

-- ── 2. Un pulsante per aprire le task, uguale per tutte le email ─────
create or replace function public.email_bottone_task()
returns text language sql immutable
as $$ select '<p style="text-align:center;margin-top:28px">'
          || '<a href="https://portal.indubai.it/tasks.html" style="background:#1a2744;'
          || 'color:white;padding:12px 28px;border-radius:8px;text-decoration:none;'
          || 'font-size:14px;font-weight:600">Apri Tasks</a></p>' $$;

-- ── 3. Task assegnata, e task completata ────────────────────────────
create or replace function public.tasks_avvisa()
returns trigger language plpgsql security definer
set search_path to 'public', 'extensions', 'auth', 'vault'
as $$
declare
  v_attore    uuid := auth.uid();
  v_cliente   text;
  v_chi       uuid;
  v_indirizzo text;
  v_utente_cl uuid;
begin
  begin
    select c.company_name into v_cliente from clients c where c.id = new.client_id;

    -- ── assegnata: all'inserimento, o quando cambia l'assegnatario ──
    if new.assigned_to is not null
       and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
       and new.assigned_to is distinct from v_attore
       and public.avviso_acceso('task_assigned', new.assigned_to)
    then
      v_indirizzo := public.email_di(new.assigned_to);
      perform public.email_manda(
        v_indirizzo,
        '📋 Nuova task: ' || new.title,
        '<h2 style="margin:0 0 16px;color:#1a2744;font-size:20px">📋 Ti e'' stata assegnata una task</h2>'
        || '<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:16px">'
        || '<tr><td style="padding:8px;color:#6b7280">Task</td><td style="padding:8px;font-weight:600">'
        || public.html_scappa(new.title) || '</td></tr>'
        || case when v_cliente is null then '' else
             '<tr style="background:#f9f9f9"><td style="padding:8px;color:#6b7280">Cliente</td>'
             || '<td style="padding:8px">' || public.html_scappa(v_cliente) || '</td></tr>' end
        || case when new.due_date is null then '' else
             '<tr><td style="padding:8px;color:#6b7280">Scadenza</td><td style="padding:8px;font-weight:600">'
             || to_char(new.due_date, 'DD/MM/YYYY') || '</td></tr>' end
        || case when coalesce(new.description,'') = '' then '' else
             '<tr><td style="padding:8px;color:#6b7280">Descrizione</td><td style="padding:8px">'
             || public.html_scappa(new.description) || '</td></tr>' end
        || '</table>' || public.email_bottone_task(),
        'task_assigned', new.id, 'task');
    end if;

    -- ── completata: all'assegnatario e a chi l'aveva creata ──
    if tg_op = 'UPDATE' and new.status = 'completed' and old.status is distinct from 'completed' then
      -- distinct: assegnatario e creatore sono spesso la stessa persona, e
      -- due email identiche per lo stesso fatto sono un difetto, non uno zelo.
      for v_chi in
        select distinct u from unnest(array[new.assigned_to, new.created_by]) as u
      loop
        continue when v_chi is null;
        continue when v_chi is not distinct from v_attore;
        continue when not public.avviso_acceso('task_completed', v_chi);

        v_indirizzo := public.email_di(v_chi);
        perform public.email_manda(
          v_indirizzo,
          '✅ Task completata: ' || new.title,
          '<h2 style="margin:0 0 16px;color:#059669;font-size:20px">✅ Task completata</h2>'
          || '<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:16px">'
          || '<tr><td style="padding:8px;color:#6b7280">Task</td><td style="padding:8px;font-weight:600">'
          || public.html_scappa(new.title) || '</td></tr>'
          || case when v_cliente is null then '' else
               '<tr style="background:#f9f9f9"><td style="padding:8px;color:#6b7280">Cliente</td>'
               || '<td style="padding:8px">' || public.html_scappa(v_cliente) || '</td></tr>' end
          || '<tr><td style="padding:8px;color:#6b7280">Completata il</td><td style="padding:8px;font-weight:600">'
          || to_char(coalesce(new.completed_at, now()) at time zone 'Asia/Dubai', 'DD/MM/YYYY HH24:MI')
          || '</td></tr></table>' || public.email_bottone_task(),
          'task_completed', new.id, 'task');
      end loop;

      -- ── e al cliente, solo se la task e' marcata visibile a lui ──
      if new.client_id is not null and new.notify_client then
        select cu.user_id into v_utente_cl
          from client_users cu where cu.client_id = new.client_id limit 1;
        if v_utente_cl is not null and public.avviso_acceso('task_completed_client', v_utente_cl) then
          v_indirizzo := public.email_di(v_utente_cl);
          perform public.email_manda(
            v_indirizzo,
            '✅ Aggiornamento: ' || new.title,
            '<h2 style="margin:0 0 16px;color:#059669;font-size:20px">✅ Task completata</h2>'
            || '<p style="color:#374151;font-size:15px">La seguente attivita'' e'' stata completata '
            || 'dal tuo consulente:</p>'
            || '<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:16px">'
            || '<tr><td style="padding:8px;color:#6b7280">Attivita''</td><td style="padding:8px;font-weight:600">'
            || public.html_scappa(new.title) || '</td></tr>'
            || '<tr style="background:#f9f9f9"><td style="padding:8px;color:#6b7280">Stato</td>'
            || '<td style="padding:8px;font-weight:600;color:#059669">✅ Completata</td></tr></table>'
            || '<p style="text-align:center;margin-top:28px"><a href="https://portal.indubai.it/'
            || 'client-portal/dashboard.html" style="background:#059669;color:white;padding:12px 28px;'
            || 'border-radius:8px;text-decoration:none;font-size:14px;font-weight:600">'
            || 'Vai al tuo portale</a></p>',
            'task_completed_client', new.id, 'task');
        end if;
      end if;
    end if;
  exception when others then
    raise warning 'tasks_avvisa: avviso non partito per la task % (%)', new.id, sqlerrm;
  end;

  return new;
end $$;

drop trigger if exists trg_tasks_avvisa on tasks;
create trigger trg_tasks_avvisa
  after insert or update on tasks
  for each row execute function public.tasks_avvisa();

-- ── 4. Commenti e menzioni ──────────────────────────────────────────
-- I destinatari sono gli stessi che sceglieva il browser: i menzionati, piu'
-- l'assegnatario e chi ha creato la task, meno chi ha scritto. Le menzioni
-- stanno nel testo come @[Nome](uuid), quindi si leggono anche da qui.
create or replace function public.task_commento_avvisa()
returns trigger language plpgsql security definer
set search_path to 'public', 'extensions', 'auth', 'vault'
as $$
declare
  v_task      record;
  v_autore    text;
  v_anteprima text;
  v_menzionati uuid[];
  v_chi       uuid;
  v_indirizzo text;
  v_menzione  boolean;
  v_evento    text;
begin
  begin
    select t.id, t.title, t.assigned_to, t.created_by into v_task
      from tasks t where t.id = new.task_id;
    if not found then return new; end if;

    select coalesce(full_name, 'Un collega') into v_autore
      from profiles where id = new.author_id;

    -- Il testo come lo legge una persona: i token delle menzioni diventano
    -- il nome, e gli allegati spariscono.
    v_anteprima := regexp_replace(
                     regexp_replace(coalesce(new.content,''),
                       '@\[([^\]]*)\]\([0-9a-fA-F-]+\)', '@\1', 'g'),
                     '\[FILE:[^\]]*\]', '', 'g');
    v_anteprima := left(btrim(v_anteprima), 400);

    select coalesce(array_agg(distinct m[1]::uuid), '{}')
      into v_menzionati
      from regexp_matches(coalesce(new.content,''),
                          '@\[[^\]]*\]\(([0-9a-fA-F-]{36})\)', 'g') as m;

    -- distinct: una menzione all'assegnatario e' una persona sola, e riceve
    -- una email sola, quella della menzione.
    for v_chi in
      select distinct u
        from unnest(v_menzionati || array[v_task.assigned_to, v_task.created_by]) as u
    loop
      continue when v_chi is null;
      continue when v_chi = new.author_id;

      v_menzione := v_chi = any(v_menzionati);
      v_evento   := case when v_menzione then 'task_mention' else 'task_comment' end;
      continue when not public.avviso_acceso(v_evento, v_chi);

      v_indirizzo := public.email_di(v_chi);
      perform public.email_manda(
        v_indirizzo,
        case when v_menzione then '🔔 Menzione su: ' else '💬 Nuovo commento su: ' end || v_task.title,
        '<h2 style="margin:0 0 16px;color:#1a2744;font-size:20px">'
        || case when v_menzione then '🔔 Ti hanno menzionato' else '💬 Nuovo commento' end
        || '</h2><p style="color:#374151;font-size:15px"><strong>'
        || public.html_scappa(v_autore) || '</strong> '
        || case when v_menzione then 'ti ha menzionato in' else 'ha commentato' end
        || ' la task <strong>' || public.html_scappa(v_task.title) || '</strong>:</p>'
        || '<div style="background:#f3f4f6;border-left:4px solid #1a2744;padding:14px 18px;'
        || 'margin:16px 0;border-radius:6px;font-size:14px;color:#374151">'
        || public.html_scappa(v_anteprima) || '</div>'
        || public.email_bottone_task(),
        v_evento, v_task.id, 'task');
    end loop;
  exception when others then
    raise warning 'task_commento_avvisa: avviso non partito per il commento % (%)', new.id, sqlerrm;
  end;

  return new;
end $$;

drop trigger if exists trg_task_commento_avvisa on task_comments;
create trigger trg_task_commento_avvisa
  after insert on task_comments
  for each row execute function public.task_commento_avvisa();
