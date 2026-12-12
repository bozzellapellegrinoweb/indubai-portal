-- gte-small gira nel runtime delle edge function, non dentro Postgres:
-- nessun trigger SQL puo' calcolare un vettore. Quindi il lavoro e' diviso.
-- Qui sta la parte del database: segnare cosa va ricalcolato e svegliare chi
-- lo calcola. Il calcolo e' in supabase/functions/brain-embed.
--
-- Nel frattempo la ricerca non si ferma: brain_cerca unisce tre segnali e
-- quello vettoriale semplicemente non contribuisce finche' il vettore manca.
-- Una voce appena scritta si trova lo stesso, per testo e trigrammi.

-- ── 1. Il testo cambia, il vettore non vale piu' ─────────────────────
-- Senza questo, una voce corretta in revisione continuerebbe a farsi
-- trovare con il significato della versione vecchia: il difetto peggiore,
-- perche' non si vede.
create or replace function public.brain_docs_azzera_embedding()
 returns trigger language plpgsql
as $function$
begin
  if new.titolo    is distinct from old.titolo
  or new.domanda   is distinct from old.domanda
  or new.argomento is distinct from old.argomento
  or new.risposta  is distinct from old.risposta then
    new.embedding := null;
  end if;
  return new;
end $function$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'brain_docs_azzera_embedding_trg') then
    create trigger brain_docs_azzera_embedding_trg
      before update on public.brain_docs
      for each row execute function public.brain_docs_azzera_embedding();
  end if;
end $$;

-- ── 2. Il token del cron ─────────────────────────────────────────────
-- Stesso impianto gia' usato dalla Regia: lo genera il database, non esce
-- mai da Postgres, nessuno lo digita. Non apre dati: fa partire un calcolo.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'brain_cron_token') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'brain_cron_token',
      'Token con cui pg_cron sveglia brain-embed. Generato dal database.');
  end if;
end $$;

create or replace function public.brain_token_cron_valido(p_token text)
 returns boolean language plpgsql stable security definer
 set search_path to 'public', 'vault'
as $function$
declare v_atteso text;
begin
  if coalesce(p_token, '') = '' then return false; end if;
  select decrypted_secret into v_atteso
    from vault.decrypted_secrets where name = 'brain_cron_token';
  if v_atteso is null then return false; end if;
  return length(p_token) = length(v_atteso) and p_token = v_atteso;
end $function$;

revoke all on function public.brain_token_cron_valido(text) from public, anon, authenticated;
grant execute on function public.brain_token_cron_valido(text) to service_role;

-- ── 3. La sveglia ────────────────────────────────────────────────────
create or replace function public.brain_sveglia_embed()
 returns text language plpgsql security definer
 set search_path to 'public', 'extensions', 'vault'
as $function$
declare
  v_token text;
  v_mancanti int;
  -- Chiave pubblica del progetto: sta gia' nel codice della pagina, serve
  -- solo a passare il gateway e da sola non autorizza niente. A dire che e'
  -- il cron e' il token nel corpo.
  v_anon constant text :=
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
    || 'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd2ZG9xY2dremJ6aXF1ZmFoaHhoIiwicm9sZSI6'
    || 'ImFub24iLCJpYXQiOjE3NzIwMzIwNTEsImV4cCI6MjA4NzYwODA1MX0.'
    || 'I0hB8POnRunvGyr7XXItp8E5H70i0slG-pqxqzCOBOg';
begin
  select count(*) into v_mancanti
    from brain_docs where embedding is null and attivo;
  if v_mancanti = 0 then return 'niente da calcolare'; end if;

  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'brain_cron_token';
  if v_token is null then return 'manca brain_cron_token in Vault'; end if;

  perform net.http_post(
    url     := 'https://gvdoqcgkzbziqufahhxh.supabase.co/functions/v1/brain-embed',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_anon),
    body    := jsonb_build_object('token', v_token, 'limite', 50),
    timeout_milliseconds := 50000);

  return v_mancanti || ' voci da calcolare, chiamata inviata';
end $function$;

revoke all on function public.brain_sveglia_embed() from public, anon, authenticated;

-- ── 4. Ogni cinque minuti, e solo se serve ───────────────────────────
-- La funzione esce subito quando non c'e' niente da fare, quindi il cron
-- non paga invocazioni a vuoto.
do $$
begin
  if not exists (select 1 from cron.job where jobname = 'brain_embed') then
    perform cron.schedule('brain_embed', '*/5 * * * *', 'select public.brain_sveglia_embed();');
  end if;
end $$;
