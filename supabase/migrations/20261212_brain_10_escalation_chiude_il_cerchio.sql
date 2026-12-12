-- Il cerchio dell'escalation si chiude.
--
-- Finora "Passa a Pellegrino" creava una task e finiva li'. Pellegrino
-- rispondeva, il collaboratore era contento, e il cervello non imparava
-- niente: la stessa domanda sarebbe tornata la settimana dopo e il bot
-- avrebbe detto di nuovo "su questo ti passo a Pellegrino".
--
-- Adesso la task e la domanda restano legate, e quando la task si chiude
-- la risposta diventa una voce. Non una voce buona: una **bozza**, spenta
-- (attivo = false), che il bot non vede finche' Pellegrino non la guarda
-- nella pagina di revisione. Un filo di conversazione non e' dottrina, e
-- una risposta scritta di fretta dentro una task che diventa da sola
-- quello che il bot ripete ai clienti sarebbe peggio del non sapere.
--
-- Due cose che questa migrazione difende:
--
--  1. chiudere una task non deve MAI fallire per colpa del cervello. Il
--     guard dei segreti alza un'eccezione quando trova un IBAN o un
--     codice fiscale: se quell'eccezione uscisse, Pellegrino proverebbe a
--     chiudere la task e vedrebbe un errore incomprensibile. Qui viene
--     raccolta, e il motivo resta scritto nella riga di escalation;
--  2. la bozza nasce spenta. brain_cerca filtra su attivo, quindi una
--     bozza non finisce in nessuna risposta prima di essere approvata.

create table if not exists public.brain_escalations (
  id         uuid primary key default uuid_generate_v4(),
  query_id   uuid not null references public.brain_queries(id) on delete cascade,
  task_id    uuid not null references public.tasks(id)         on delete cascade,
  doc_id     uuid references public.brain_docs(id)             on delete set null,
  nota       text,
  created_at timestamptz not null default now(),
  chiusa_il  timestamptz,
  unique (task_id)
);

comment on table public.brain_escalations is
  'Il filo fra una domanda girata a Pellegrino, la task che ne e'' nata e la bozza di voce che torna indietro quando la task si chiude.';

create index if not exists brain_escalations_query_idx on public.brain_escalations (query_id);
create index if not exists brain_escalations_aperte_idx on public.brain_escalations (chiusa_il) where chiusa_il is null;

alter table public.brain_escalations enable row level security;
revoke all on public.brain_escalations from anon, authenticated;
grant select, insert, update on public.brain_escalations to service_role;

-- ── Aprire il filo ───────────────────────────────────────────────────
-- La chiama la pagina subito dopo aver creato la task. Solo chi ha fatto
-- la domanda puo' collegarla: altrimenti chiunque potrebbe attaccare una
-- domanda altrui a una task qualunque.
create or replace function public.brain_escalation_apri(p_query_id uuid, p_task_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare v_id uuid;
begin
  if not exists (
    select 1 from brain_queries q
     where q.id = p_query_id
       and (q.user_id = auth.uid() or auth.uid() is null)
  ) then
    raise exception 'Questa domanda non e'' tua.';
  end if;

  insert into brain_escalations (query_id, task_id)
  values (p_query_id, p_task_id)
  on conflict (task_id) do update set query_id = excluded.query_id
  returning id into v_id;

  update brain_queries set escalation = true where id = p_query_id;
  return v_id;
end $$;

revoke all on function public.brain_escalation_apri(uuid, uuid) from public;
grant execute on function public.brain_escalation_apri(uuid, uuid) to authenticated;

-- ── Raccogliere la risposta quando la task si chiude ─────────────────
create or replace function public.brain_escalation_raccogli()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  e          record;
  v_risposta text;
  v_domanda  text;
  v_doc      uuid;
begin
  -- Solo il passaggio verso "completed", una volta sola.
  if new.status is distinct from 'completed' or old.status = 'completed' then
    return new;
  end if;

  select * into e
    from brain_escalations
   where task_id = new.id and doc_id is null and chiusa_il is null;
  if not found then return new; end if;

  -- La risposta e' quello che ha scritto chi aveva la task in mano. I
  -- commenti di altri sono la discussione, non la risposta.
  select string_agg(c.content, E'\n\n' order by c.created_at)
    into v_risposta
    from task_comments c
   where c.task_id = new.id
     and (new.assigned_to is null or c.author_id = new.assigned_to);

  select q.domanda into v_domanda from brain_queries q where q.id = e.query_id;

  -- Una task chiusa senza scrivere niente non insegna niente, e inventare
  -- una voce dalla descrizione sarebbe peggio.
  if v_risposta is null or length(btrim(v_risposta)) < 20 then
    update brain_escalations
       set chiusa_il = now(),
           nota = 'Chiusa senza una risposta scritta, non c''e'' niente da imparare.'
     where id = e.id;
    return new;
  end if;

  begin
    insert into brain_docs (
      tipo, visibilita, titolo, domanda, risposta,
      fonte, fonte_ref, fonte_data, affidabilita, attivo
    ) values (
      'know_how', 'staff',
      left(coalesce(v_domanda, 'Domanda dal bot'), 120),
      v_domanda, btrim(v_risposta),
      'portale', 'task:' || new.id, current_date,
      'da_verificare', false
    )
    returning id into v_doc;

    update brain_escalations
       set doc_id = v_doc, chiusa_il = now()
     where id = e.id;

  exception when others then
    -- Qui ci finisce soprattutto il guard dei segreti. Chiudere una task
    -- non deve fallire per colpa del cervello: il motivo resta scritto e
    -- si legge dalla pagina di revisione.
    update brain_escalations
       set chiusa_il = now(),
           nota = 'La risposta non e'' entrata nel cervello. ' || sqlerrm
     where id = e.id;
  end;

  return new;
end $$;

drop trigger if exists trg_brain_escalation_raccogli on public.tasks;
create trigger trg_brain_escalation_raccogli
  after update of status on public.tasks
  for each row execute function public.brain_escalation_raccogli();
