-- I partecipanti di una task: chi la segue senza esserne l'assegnatario.
--
-- Fino a oggi una task aveva due persone sole, e tutte e due per forza: chi
-- l'ha creata e chi la deve fare. Un terzo poteva entrarci in un modo solo,
-- la menzione in un commento — che avvisa una volta e poi finisce li'. Non
-- c'era modo di dire "questa la segue anche Martina", ne' di vederlo.
--
-- L'assegnatario resta uno: una task con due responsabili non ha un
-- responsabile. I partecipanti sono gli altri, e contano per tre cose: la
-- vedono, ricevono gli avvisi, e si vedono nell'elenco.

-- ── 1. La tabella ───────────────────────────────────────────────────
create table if not exists public.task_partecipanti (
  task_id     uuid        not null references public.tasks(id)    on delete cascade,
  user_id     uuid        not null references public.profiles(id) on delete cascade,
  aggiunto_da uuid                 references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (task_id, user_id)
);
create index if not exists task_partecipanti_user_idx on public.task_partecipanti(user_id);
alter table public.task_partecipanti enable row level security;

-- ── 2. «Partecipo?», senza ricorsione ───────────────────────────────
-- La regola su `tasks` deve poter chiedere "sono fra i partecipanti", e la
-- regola su `task_partecipanti` deve poter chiedere "vedo questa task". Se
-- se lo chiedono a vicenda passando dalle regole, Postgres si ferma con
-- «infinite recursion detected in policy». Quindi la domanda la risponde una
-- funzione security definer, che le regole non le attraversa.
create or replace function public.e_partecipante(p_task uuid)
returns boolean language sql stable security definer
set search_path to 'public'
as $$ select exists (select 1 from task_partecipanti
                      where task_id = p_task and user_id = auth.uid()) $$;

create or replace function public.task_partecipanti_di(p_task uuid)
returns uuid[] language sql stable security definer
set search_path to 'public'
as $$ select coalesce(array_agg(user_id), '{}'::uuid[])
        from task_partecipanti where task_id = p_task $$;

-- ── 3. I permessi ───────────────────────────────────────────────────
-- Senza questo il partecipante riceverebbe un'email con un link a una task
-- che non puo' aprire: Bianca ha `tasks_scope = 'own'` e vede solo le sue.
-- Un invito che porta a una pagina vuota e' peggio di nessun invito.
drop policy if exists "tasks_solo_staff" on public.tasks;
create policy "tasks_solo_staff" on public.tasks
  for all to authenticated
  using (
    public.is_portal_staff()
    and (not public.is_commerciale()
         or assigned_to = auth.uid()
         or created_by  = auth.uid()
         or public.e_partecipante(id)
         or client_id in (select c.id from public.clients c))
    and (public.sees_all_tasks()
         or assigned_to = auth.uid()
         or created_by  = auth.uid()
         or public.e_partecipante(id))
  );

drop policy if exists "partecipanti_dello_staff" on public.task_partecipanti;
create policy "partecipanti_dello_staff" on public.task_partecipanti
  for all to authenticated
  using (
    public.is_portal_staff()
    and (user_id = auth.uid() or task_id in (select t.id from public.tasks t))
  );

-- ── 4. L'interruttore, prima di chi lo legge ────────────────────────
-- `roles` resta nullo come gli altri avvisi delle task: nullo vuol dire
-- tutti, e una lista scritta oggi invecchia al primo ruolo nuovo.
insert into public.notification_settings (event_type, label, category, audience, enabled, roles, position)
select 'task_partecipante', 'Aggiunto fra i partecipanti di una task', 'Task', 'user', true, null, 55
 where not exists (select 1 from public.notification_settings where event_type = 'task_partecipante');

-- ── 5. L'avviso a chi viene aggiunto ────────────────────────────────
create or replace function public.task_partecipante_avvisa()
returns trigger language plpgsql security definer
set search_path to 'public', 'extensions', 'auth', 'vault'
as $$
declare
  v_task    record;
  v_chi     text;
  v_cliente text;
begin
  begin
    -- chi si aggiunge da solo non si avvisa; dal MCP auth.uid() e' nullo e
    -- l'avviso parte lo stesso, com'e' per tutti gli altri.
    if new.user_id is not distinct from auth.uid() then return new; end if;
    if not public.avviso_acceso('task_partecipante', new.user_id) then return new; end if;

    select t.id, t.title, t.due_date, t.client_id into v_task
      from tasks t where t.id = new.task_id;
    if not found then return new; end if;

    select c.company_name into v_cliente from clients c where c.id = v_task.client_id;
    select coalesce(full_name, 'Un collega') into v_chi
      from profiles where id = new.aggiunto_da;

    perform public.email_manda(
      public.email_di(new.user_id),
      '👥 Ti hanno messo su una task: ' || v_task.title,
      '<h2 style="margin:0 0 16px;color:#1a2744;font-size:20px">👥 Segui una task</h2>'
      || '<p style="color:#374151;font-size:15px"><strong>'
      || public.html_scappa(coalesce(v_chi, 'Un collega'))
      || '</strong> ti ha messo fra i partecipanti. Non sei l''assegnatario: '
      || 'la vedi e ricevi gli aggiornamenti.</p>'
      || '<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:16px">'
      || '<tr><td style="padding:8px;color:#6b7280">Task</td><td style="padding:8px;font-weight:600">'
      || public.html_scappa(v_task.title) || '</td></tr>'
      || case when v_cliente is null then '' else
           '<tr style="background:#f9f9f9"><td style="padding:8px;color:#6b7280">Cliente</td>'
           || '<td style="padding:8px">' || public.html_scappa(v_cliente) || '</td></tr>' end
      || case when v_task.due_date is null then '' else
           '<tr><td style="padding:8px;color:#6b7280">Scadenza</td><td style="padding:8px;font-weight:600">'
           || to_char(v_task.due_date, 'DD/MM/YYYY') || '</td></tr>' end
      || '</table>' || public.email_bottone_task(v_task.id),
      'task_partecipante', v_task.id, 'task');
  exception when others then
    raise warning 'task_partecipante_avvisa: avviso non partito per % su % (%)',
      new.user_id, new.task_id, sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists trg_task_partecipante_avvisa on public.task_partecipanti;
create trigger trg_task_partecipante_avvisa
  after insert on public.task_partecipanti
  for each row execute function public.task_partecipante_avvisa();
