-- Il valore predefinito era rimasto a 10, che e' la misura che muore. Chi
-- chiamasse la funzione a mano senza argomento si prenderebbe un
-- WORKER_RESOURCE_LIMIT e penserebbe che e' rotta. Il predefinito deve
-- essere la misura che funziona, e il tetto scende da 25 a 10.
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
                                  'limite', greatest(1, least(p_limite, 10))),
    timeout_milliseconds := 55000);

  return v_mancanti || ' da calcolare, chiesto un lotto di ' || greatest(1, least(p_limite, 10));
end $function$;

revoke all on function public.brain_sveglia_embed(int) from public, anon, authenticated;
