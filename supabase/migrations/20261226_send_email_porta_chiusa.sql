-- La porta di send-email era aperta.
--
-- La funzione controllava che il token ci fosse, non che fosse valido:
--
--     const token = authHeader.replace('Bearer ', '');
--     if (!token) throw new Error('Token mancante');
--
-- La chiave pubblica del progetto e' un JWT firmato, quindi passava il
-- gateway e passava quel controllo. Sta nel codice di ogni pagina, in chiaro,
-- ed e' pubblica per costruzione: chiunque aprisse una pagina del portale
-- poteva far partire posta da noreply@indubai.it verso qualsiasi indirizzo,
-- con qualsiasi testo, senza nemmeno un account. Una email di phishing dal
-- dominio vero dello studio, con il suo SPF e il suo DKIM in regola.
--
-- Adesso send-email riconosce cinque chiamanti (vedi functions/send-email/
-- logica.ts, provato in prova.mjs):
--
--   servizio  chiave di servizio          -> manda a chiunque
--   token     segreto condiviso nel corpo -> manda a chiunque   <- questo file
--   staff     JWT di un profilo interno   -> manda a chiunque
--   cliente   JWT di cliente o ambassador -> solo indirizzi di casa
--   anonimo   nient'altro                 -> solo gli eventi delle pagine
--                                            pubbliche, e il destinatario
--                                            glielo imponiamo noi
--
-- Qui sta la parte che serve ai trigger del database: il segreto con cui si
-- fanno riconoscere.

-- ── 1. Il segreto ────────────────────────────────────────────────────
-- Generato dentro il database: il valore non passa da nessuna parte, non si
-- scrive a mano da nessuna parte, e non sta in nessuna variabile d'ambiente
-- da tenere allineata.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'send_email_token') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'send_email_token',
      'Segreto condiviso fra i trigger del database e la funzione send-email');
  end if;
end $$;

-- ── 2. La verifica, fatta dal database ───────────────────────────────
-- send-email chiama questa, cosi' il segreto resta nel Vault. Stesso schema
-- di brain_token_cron_valido.
create or replace function public.token_email_valido(p_token text)
 returns boolean language plpgsql stable security definer
 set search_path to 'public', 'vault'
as $$
declare v_atteso text;
begin
  if coalesce(p_token, '') = '' then return false; end if;
  select decrypted_secret into v_atteso
    from vault.decrypted_secrets where name = 'send_email_token';
  if v_atteso is null then return false; end if;
  return length(p_token) = length(v_atteso) and p_token = v_atteso;
end $$;

revoke all on function public.token_email_valido(text) from public, anon, authenticated;
grant execute on function public.token_email_valido(text) to service_role;

comment on function public.token_email_valido(text) is
  'Vero se il token e'' quello nel Vault. Lo chiama send-email per riconoscere i trigger del database. Mai concedere ad anon o authenticated: il segreto si proverebbe dal browser.';

-- ── 3. L'avviso della bacheca si fa riconoscere ──────────────────────
-- Stessa funzione di 20261226_bacheca_avviso_dal_database.sql, con il
-- segreto nel corpo della chiamata. Senza, da oggi sarebbe un anonimo e
-- l'avviso verrebbe rifiutato.
create or replace function public.bacheca_avvisa()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions', 'auth', 'vault'
as $$
declare
  v_autore text;
  v_corpo  text;
  v_token  text;
  r        record;
  -- Chiave pubblica del progetto: serve solo a passare il gateway e da sola
  -- non autorizza piu' niente. A dire chi siamo e' il token qui sotto.
  v_anon constant text :=
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
    || 'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd2ZG9xY2dremJ6aXF1ZmFoaHhoIiwicm9sZSI6'
    || 'ImFub24iLCJpYXQiOjE3NzIwMzIwNTEsImV4cCI6MjA4NzYwODA1MX0.'
    || 'I0hB8POnRunvGyr7XXItp8E5H70i0slG-pqxqzCOBOg';
begin
  begin
    select decrypted_secret into v_token
      from vault.decrypted_secrets where name = 'send_email_token';
    if v_token is null then
      raise warning 'bacheca_avvisa: manca send_email_token nel Vault, avviso non partito';
      return new;
    end if;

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
                     'token',       v_token,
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
