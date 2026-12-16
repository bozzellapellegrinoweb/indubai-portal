-- Ricezione delle spese via email: spese.indubai.it
--
-- Il cliente non carica piu' niente a mano. Gira al proprio indirizzo le
-- ricevute che gli arrivano dai portali (Meta, Google, Amazon, AWS...), oppure
-- mette quell'indirizzo direttamente nel campo "email di fatturazione" del
-- fornitore, e il documento entra nella stessa coda di approvazione che lo
-- staff usa gia' da expenses.html. Nessuna schermata nuova da imparare.
--
-- Il problema vero non e' leggere la ricevuta: quello lo fa gia'
-- client-expense con Claude. Il problema e' sapere DI CHI e'. Per questo
-- l'indirizzo pubblico (invoice@spese.indubai.it) non basta: ogni cliente ha
-- la sua variante con un codice in coda, e il codice e' la risposta certa.

-- ── 1. Il codice del cliente nell'indirizzo ──────────────────────────────
--
-- invoice-7f3a9c@spese.indubai.it: sei caratteri esadecimali, casuali, e il
-- nome del cliente non compare mai. Niente segno piu' (invoice+cliente@...):
-- Meta, Google e Amazon lo rifiutano spesso nel campo di fatturazione, il
-- trattino lo accettano tutti.
--
-- Non e' una credenziale come expense_token: chi conosce il codice puo' solo
-- MANDARE documenti a quel cliente, non leggerne. Il danno massimo e' una
-- spesa sbagliata nella coda, che lo staff scarta in un click.
alter table public.clients
  add column if not exists inbound_code text
    default encode(extensions.gen_random_bytes(3), 'hex');

-- I clienti che c'erano gia' non hanno default applicato: glielo diamo ora.
update public.clients set inbound_code = encode(extensions.gen_random_bytes(3), 'hex')
 where inbound_code is null;

create unique index if not exists clients_inbound_code_key
  on public.clients (inbound_code) where inbound_code is not null;

-- ── 2. Il registro di tutto quello che arriva ────────────────────────────
--
-- Ogni messaggio ricevuto lascia una riga, anche quello che non siamo
-- riusciti ad attribuire e anche quello che non conteneva allegati. Serve a
-- due cose: non perdere niente, e poter rispondere a "ma quella ricevuta ve
-- l'avevo mandata" guardando un registro invece che una memoria.
create table if not exists public.expense_inbox (
  id              uuid primary key default gen_random_uuid(),
  -- l'id del messaggio su Resend: e' la chiave dell'idempotenza. I webhook
  -- si ripetono, e un documento contato due volte in contabilita' e' peggio
  -- di un documento mancante.
  provider_id     text unique,
  to_address      text,
  inbound_code    text,
  from_address    text not null,
  from_domain     text generated always as (lower(split_part(from_address, '@', 2))) stored,
  subject         text,
  received_at     timestamptz not null default now(),
  client_id       uuid references public.clients(id) on delete set null,
  -- come ci siamo arrivati: 'codice', 'mittente', 'manuale'. Scritto in
  -- chiaro perche' fra sei mesi la domanda sara' "perche' questa spesa e'
  -- finita su questo cliente" e la risposta deve stare nella riga.
  match_reason    text,
  -- da_smistare | lavorata | ignorata | errore
  status          text not null default 'da_smistare',
  attachments     jsonb not null default '[]'::jsonb,
  -- le spese create da questo messaggio, per poterle ritrovare
  expense_ids     uuid[] not null default '{}',
  error_msg       text,
  assigned_by     uuid references public.profiles(id) on delete set null,
  assigned_at     timestamptz,
  created_at      timestamptz not null default now()
);

create index if not exists expense_inbox_status_idx  on public.expense_inbox (status, received_at desc);
create index if not exists expense_inbox_client_idx  on public.expense_inbox (client_id, received_at desc);
create index if not exists expense_inbox_sender_idx  on public.expense_inbox (from_address);

-- ── 3. La tabella che impara ─────────────────────────────────────────────
--
-- Quando qualcuno smista a mano un messaggio dalla coda, il portale scrive
-- qui la regola: quel mittente, d'ora in poi, e' quel cliente. E' il motivo
-- per cui la coda si svuota da sola col tempo invece di crescere.
--
-- Il pattern e' un indirizzo intero (mario@clientecorp.com) oppure un
-- dominio con la chiocciola davanti (@clientecorp.com). Un pattern porta a
-- UN cliente solo: se due clienti ricevessero fatture dallo stesso mittente
-- la regola non sarebbe piu' una regola, e in quel caso serve il codice
-- nell'indirizzo, che non sbaglia mai.
create table if not exists public.inbox_senders (
  id          uuid primary key default gen_random_uuid(),
  pattern     text not null unique,
  client_id   uuid not null references public.clients(id) on delete cascade,
  created_by  uuid references public.profiles(id) on delete set null,
  note        text,
  created_at  timestamptz not null default now()
);

create index if not exists inbox_senders_client_idx on public.inbox_senders (client_id);

-- ── 4. Chi puo' vedere cosa ──────────────────────────────────────────────
--
-- Stesso criterio di client_expenses: sono dati economici dei clienti.
-- is_portal_staff() esclude i ruoli 'client' e 'ambassador',
-- sees_financials() chi non deve vedere i numeri. Il cliente non ha niente
-- da leggere qui: lui manda e basta.
alter table public.expense_inbox  enable row level security;
alter table public.inbox_senders  enable row level security;

drop policy if exists "staff legge expense_inbox"  on public.expense_inbox;
create policy "staff legge expense_inbox" on public.expense_inbox
  for select using (is_portal_staff() and sees_financials());

drop policy if exists "staff smista expense_inbox" on public.expense_inbox;
create policy "staff smista expense_inbox" on public.expense_inbox
  for update using (is_portal_staff() and sees_financials());

drop policy if exists "staff legge inbox_senders" on public.inbox_senders;
create policy "staff legge inbox_senders" on public.inbox_senders
  for select using (is_portal_staff() and sees_financials());

drop policy if exists "staff scrive inbox_senders" on public.inbox_senders;
create policy "staff scrive inbox_senders" on public.inbox_senders
  for insert with check (is_portal_staff() and sees_financials());

drop policy if exists "staff cancella inbox_senders" on public.inbox_senders;
create policy "staff cancella inbox_senders" on public.inbox_senders
  for delete using (is_portal_staff() and sees_financials());

-- L'inserimento in expense_inbox lo fa solo la edge function con la service
-- role key, che salta le policy: nessuna policy di insert, di proposito.

comment on column public.clients.inbound_code is
  'Codice nell''indirizzo di ricezione spese: invoice-<code>@spese.indubai.it';
comment on table  public.expense_inbox is
  'Registro dei messaggi ricevuti su spese.indubai.it, attribuiti e non';
comment on table  public.inbox_senders is
  'Regole mittente -> cliente, scritte smistando a mano dalla coda';
