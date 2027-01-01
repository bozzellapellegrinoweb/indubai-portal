-- Il pulsante delle email delle task apre la task, non l'elenco.
--
-- 20261226_task_avvisi_dal_database.sql ha spostato le email nel database, e
-- il pulsante l'ha copiato com'era: un link a /tasks.html, senza niente
-- dentro. Finche' le task erano poche si trovava lo stesso; al 31 dicembre
-- 2026 erano 248, e "Apri Tasks" mandava chi riceveva l'avviso a cercarsi da
-- solo la riga di cui l'email gli aveva appena detto titolo, cliente e
-- scadenza.
--
-- Il pulsante ora prende l'id. Le due funzioni dei trigger si riscrivono per
-- intero perche' il nome cambia firma: `email_bottone_task()` non esiste
-- piu', c'e' `email_bottone_task(uuid)`, e una funzione vecchia che chiamasse
-- quella senza argomenti fallirebbe in silenzio dentro il proprio
-- `exception when others` — cioe' smetterebbe di mandare le email senza dirlo
-- a nessuno. Per questo stanno nella stessa transazione.
--
-- Il pulsante dell'email al cliente non cambia: quello punta al portale
-- clienti, dove la task del gestionale non esiste.

-- ── 2. Un pulsante che apre *quella* task ───────────────────────────
-- Il vecchio non prendeva niente e portava a /tasks.html. Con 248 task in
-- elenco, "Apri Tasks" voleva dire "cercala tu": l'email diceva quale era,
-- e poi la lasciava trovare a mano.
--
-- L'indirizzo con ?id= lo scriveva gia' il tool MCP per la campanella; da
-- oggi tasks.html lo legge davvero, e apre la task anche se e' gia' fatta.
drop function if exists public.email_bottone_task();
create or replace function public.email_bottone_task(p_task uuid)
returns text language sql immutable
as $$ select '<p style="text-align:center;margin-top:28px">'
          || '<a href="https://portal.indubai.it/tasks.html?id=' || p_task::text
          || '" style="background:#1a2744;'
          || 'color:white;padding:12px 28px;border-radius:8px;text-decoration:none;'
          || 'font-size:14px;font-weight:600">Apri la task</a></p>' $$;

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
        || '</table>' || public.email_bottone_task(new.id),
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
          || '</td></tr></table>' || public.email_bottone_task(new.id),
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
        || public.email_bottone_task(v_task.id),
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
