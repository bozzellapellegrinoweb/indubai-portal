-- Chiama brain-salute, che dice se la chiave di Anthropic c'e' e se il
-- modello risponde. Serve per saperlo PRIMA di una domanda vera: senza, il
-- primo ad accorgersi di una chiave scaduta sarebbe un collaboratore davanti
-- a una schermata bianca.
--
-- Il token lo prende da Vault, non lo digita nessuno. L'esito si legge in
-- net._http_response, perche' pg_net e' asincrona.
create or replace function public.brain_prova_salute()
 returns text language plpgsql security definer
 set search_path to 'public', 'extensions', 'vault'
as $function$
declare
  v_token text;
  v_anon constant text :=
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.'
    || 'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd2ZG9xY2dremJ6aXF1ZmFoaHhoIiwicm9sZSI6'
    || 'ImFub24iLCJpYXQiOjE3NzIwMzIwNTEsImV4cCI6MjA4NzYwODA1MX0.'
    || 'I0hB8POnRunvGyr7XXItp8E5H70i0slG-pqxqzCOBOg';
begin
  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'brain_cron_token';
  if v_token is null then return 'manca brain_cron_token in Vault'; end if;

  perform net.http_post(
    url     := 'https://gvdoqcgkzbziqufahhxh.supabase.co/functions/v1/brain-salute',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_anon),
    body    := jsonb_build_object('token', v_token),
    timeout_milliseconds := 30000);

  return 'controllo inviato, l''esito arriva in net._http_response';
end $function$;

revoke all on function public.brain_prova_salute() from public, anon, authenticated;
