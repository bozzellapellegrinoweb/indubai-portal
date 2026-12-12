-- Cinquanta voci per invocazione erano troppe: il modello gte-small occupa
-- memoria dentro il worker, e dopo cinque embedding la funzione moriva con
-- WORKER_RESOURCE_LIMIT. Non e' un errore da riprovare uguale: va cambiata
-- la misura del boccone.
--
-- La misura l'ho trovata provando, non leggendo: 50 muore, 10 muore, 5 chiude
-- pulito ("fatte: 5, falliti: 0"), 3 pure. Quindi cinque per giro, un giro al
-- minuto: le 633 voci di partenza si riempiono da sole in circa due ore,
-- senza che nessuno guardi, e da li' in avanti il ritmo serve solo alle voci
-- nuove o corrette. La funzione esce subito quando non c'e' niente da fare,
-- quindi un giro a vuoto costa una count.
create or replace function public.brain_sveglia_embed(p_limite int default 5)
 returns text language plpgsql security definer
 set search_path to 'public', 'extensions', 'vault'
as $function$
declare
  v_token text;
  v_mancanti int;
  v_anon constant text :=
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
    || 'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd2ZG9xY2dremJ6aXF1ZmFoaHhoIiwicm9sZSI6'
    || 'ImFub24iLCJpYXQiOjE3NzIwMzIwNTEsImV4cCI6MjA4NzYwODA1MX0.'
    || 'I0hB8POnRunvGyr7XXItp8E5H70i0slG-pqxqzCOBOg';
begin
  select count(*) into v_mancanti from brain_docs where embedding is null and attivo;
  if v_mancanti = 0 then return 'niente da calcolare'; end if;

  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'brain_cron_token';
  if v_token is null then return 'manca brain_cron_token in Vault'; end if;

  perform net.http_post(
    url     := 'https://gvdoqcgkzbziqufahhxh.supabase.co/functions/v1/brain-embed',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_anon),
    body    := jsonb_build_object('token', v_token,
                                  'limite', greatest(1, least(p_limite, 25))),
    timeout_milliseconds := 55000);

  return v_mancanti || ' da calcolare, chiesto un lotto di ' || greatest(1, least(p_limite, 25));
end $function$;

revoke all on function public.brain_sveglia_embed(int) from public, anon, authenticated;

-- La vecchia firma senza parametro non serve piu' e lascerebbe due funzioni
-- con lo stesso nome: il cron chiamerebbe quella sbagliata.
drop function if exists public.brain_sveglia_embed();

do $$
begin
  perform cron.unschedule('brain_embed');
exception when others then null;
end $$;

select cron.schedule('brain_embed', '* * * * *', 'select public.brain_sveglia_embed(5);');
