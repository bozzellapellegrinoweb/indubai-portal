-- L'onboarding testamento pubblico creava SEMPRE una scheda cliente nuova.
--
-- Il 29 novembre e' nato cosi' un doppione di un cliente che esisteva da
-- ottobre: due schede per la stessa persona, e quella col modulo compilato
-- era la disattivata. Sarebbe successo a ogni compilazione.

-- Nomi confrontabili: minuscole, accenti tolti, punteggiatura via, parole in
-- ordine alfabetico. Cosi' "MARIO ROSSI" e "Rossi Mario" risultano la stessa
-- persona: nome e cognome invertiti, o scritti tutti in maiuscolo, sono il
-- modo in cui i doppioni nascono davvero in questo archivio.
create or replace function public.norm_nome(t text)
 returns text language sql immutable
as $function$
  select coalesce(array_to_string(
    (select array_agg(w order by w)
       from unnest(string_to_array(
         regexp_replace(
           lower(translate(coalesce(t, ''),
                 'àáâãäåèéêëìíîïòóôõöùúûüçñ', 'aaaaaaeeeeiiiiooooouuuucn')),
           '[^a-z0-9 ]', ' ', 'g'), ' ')) w
      where w <> ''), ' '), '');
$function$;

-- Ora prima si cerca: per email, poi per nome normalizzato.
--
-- Due limiti deliberati, perche' sbagliare qui costa piu' di un doppione:
--
-- 1. nel dubbio NON si indovina. Agganciare il testamento di una persona
--    alla scheda sbagliata mette documenti personali sotto il nome di un
--    altro cliente. Si aggancia solo quando la corrispondenza e' unica;
--    altrimenti si crea una scheda e lo si scrive nelle note.
--
-- 2. will_onboardings ha un vincolo di unicita' su client_id: un solo
--    onboarding per cliente. Un candidato che ne ha gia' uno non si puo'
--    agganciare, o l'invio fallirebbe DOPO che il cliente ha compilato tutto
--    e caricato i documenti. In quel caso scheda a parte, con l'avviso che
--    e' una seconda compilazione: meglio una scheda in piu' che un modulo
--    perso.
create or replace function public.will_onboarding_invia(
  p_token uuid, p_payload jsonb, p_scheda text, p_mirror boolean default false,
  p_nome text default null, p_email text default null, p_allegati jsonb default '[]'::jsonb)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  w        will_onboardings%rowtype;
  v_client uuid;
  v_nome   text := nullif(btrim(coalesce(p_nome, '')), '');
  v_email  text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_quanti int;
  v_tot    int;
  v_nota   text := 'Scheda creata dall''invio del modulo Onboarding Testamento.';
  f        jsonb;
begin
  select * into w from will_onboardings where token = p_token;
  if not found           then return jsonb_build_object('ok', false, 'motivo', 'sconosciuta'); end if;
  if w.status <> 'draft' then return jsonb_build_object('ok', false, 'motivo', 'gia_inviata'); end if;

  v_client := w.client_id;

  if v_client is null and v_email is not null then
    select count(*) into v_quanti from clients c
     where lower(btrim(c.email)) = v_email
       and not exists (select 1 from will_onboardings o where o.client_id = c.id);
    if v_quanti = 1 then
      select c.id into v_client from clients c
       where lower(btrim(c.email)) = v_email
         and not exists (select 1 from will_onboardings o where o.client_id = c.id);
    end if;
  end if;

  if v_client is null and v_nome is not null then
    select count(*) into v_tot from clients c where norm_nome(c.company_name) = norm_nome(v_nome);

    select count(*) into v_quanti from clients c
     where norm_nome(c.company_name) = norm_nome(v_nome)
       and not exists (select 1 from will_onboardings o where o.client_id = c.id);

    if v_quanti = 1 then
      select c.id into v_client from clients c
       where norm_nome(c.company_name) = norm_nome(v_nome)
         and not exists (select 1 from will_onboardings o where o.client_id = c.id);

    elsif v_quanti > 1 then
      select count(*) into v_quanti from clients c
       where norm_nome(c.company_name) = norm_nome(v_nome) and c.is_active
         and not exists (select 1 from will_onboardings o where o.client_id = c.id);
      if v_quanti = 1 then
        select c.id into v_client from clients c
         where norm_nome(c.company_name) = norm_nome(v_nome) and c.is_active
           and not exists (select 1 from will_onboardings o where o.client_id = c.id);
      else
        v_nota := v_nota || ' ATTENZIONE: esistono gia'' ' || v_tot ||
                  ' schede con lo stesso nome, nessuna agganciabile senza scegliere:'
                  ' verificare se e'' un doppione.';
      end if;

    elsif v_tot > 0 then
      v_nota := v_nota || ' ATTENZIONE: il nome corrisponde a ' || v_tot ||
                ' schede che hanno gia'' un onboarding testamento.'
                ' Questa e'' una seconda compilazione: verificare.';
    end if;
  end if;

  if v_client is null then
    insert into clients (company_name, contact_name, email, is_active, notes)
    values (coalesce(v_nome, 'Testamento — da identificare'), v_nome, v_email, false, v_nota)
    returning id into v_client;
  end if;

  update will_onboardings
     set client_id   = v_client,
         status      = 'submitted',
         payload     = coalesce(p_payload, payload),
         scheda_text = p_scheda,
         mirror      = coalesce(p_mirror, mirror),
         inviato_il  = now()
   where token = p_token;

  for f in select * from jsonb_array_elements(coalesce(p_allegati, '[]'::jsonb)) loop
    if coalesce(f->>'path', '') <> '' then
      insert into client_files (client_id, storage_path, display_name, original_name,
                                file_size, mime_type, folder)
      values (v_client, f->>'path', coalesce(f->>'nome', 'documento'),
              coalesce(f->>'nome', 'documento'),
              coalesce((f->>'dim')::bigint, 0), nullif(f->>'tipo', ''), '/Testamento')
      on conflict do nothing;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'client_id', v_client);
end $function$;
