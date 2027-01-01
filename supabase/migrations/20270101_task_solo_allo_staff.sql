-- Le task e i loro commenti non sono piu' leggibili da chiunque abbia un account.
--
-- La regola su `tasks` chiedeva `auth.role() = 'authenticated'` e poi
-- `sees_all_tasks() or assigned_to = auth.uid() or created_by = auth.uid()`.
-- Sembra stretta, e per lo staff lo e'. Ma `sees_all_tasks()` legge
-- `profiles.tasks_scope` e vale
--
--   coalesce((select tasks_scope = 'all' from profiles where id = auth.uid()), true)
--
-- cioe' **true** per chiunque non abbia quella colonna impostata — e i clienti
-- non ce l'hanno. Un cliente del portale clienti, col suo token, leggeva tutte
-- le task. Provato: 249 task su 249, e 470 commenti su 470, perche' la regola
-- su `task_comments` per i non-commerciali non chiedeva proprio niente.
--
-- Non e' una cosa che si vede dall'interfaccia: il portale clienti non mostra
-- le task e non le chiede. Si vede chiamando l'API col proprio token, che e'
-- esattamente quello che CLAUDE.md dice di non dimenticare — il dato lo
-- protegge il database, non la pagina.
--
-- Il portale clienti non legge `tasks` da nessuna parte (controllato), quindi
-- chiudere non toglie niente a nessuno. Il `notify_client` delle task resta
-- com'era: e' un'email, non una lettura.

-- ── tasks ───────────────────────────────────────────────────────────
-- Le due regole di prima erano identiche parola per parola: una sola basta,
-- e due permissive in OR non stringono niente.
drop policy if exists "auth tasks"              on public.tasks;
drop policy if exists "tasks_scope_per_persona" on public.tasks;

create policy "tasks_solo_staff" on public.tasks
  for all to authenticated
  using (
    public.is_portal_staff()
    and (not public.is_commerciale()
         or assigned_to = auth.uid()
         or created_by  = auth.uid()
         or client_id in (select c.id from public.clients c))
    and (public.sees_all_tasks()
         or assigned_to = auth.uid()
         or created_by  = auth.uid())
  );

-- ── task_comments ───────────────────────────────────────────────────
-- Prima: per chi non e' commerciale, nessuna condizione. Adesso i commenti
-- seguono la task: si vedono quelli delle task che si vedono, e basta —
-- la sottoquery passa a sua volta dalla regola qui sopra.
drop policy if exists "auth task_comments" on public.task_comments;

create policy "task_comments_seguono_la_task" on public.task_comments
  for all to authenticated
  using (
    public.is_portal_staff()
    and task_id in (select t.id from public.tasks t)
  );
