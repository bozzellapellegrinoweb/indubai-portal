-- Il lavoro settimanale: cosa il cervello non ha saputo.
--
-- Il materiale per migliorare il bot esiste gia' — le domande girate a
-- Pellegrino, i pollici giu', le domande a cui non ha trovato nemmeno una
-- fonte — ma sta sparso in brain_queries, e nessuno apre una tabella il
-- lunedi' mattina per curiosita'. Una volta a settimana diventa una sola
-- task, con dentro le domande scritte per esteso.
--
-- Tre scelte, tutte nella stessa direzione:
--
--  1. se non c'e' niente da dire, non crea niente. Una task settimanale
--     che arriva sempre, mezza vuota, si impara a chiudere senza leggere,
--     e il lunedi' che conta qualcosa viene chiusa anche quella;
--  2. le domande ci stanno per intero, non contate. "Tre domande senza
--     risposta" non si puo' lavorare; la domanda scritta si';
--  3. una settimana sola, non l'arretrato. Quello che non e' stato fatto
--     la settimana scorsa e' gia' in una task della settimana scorsa.
create or replace function public.brain_settimana()
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_admin    uuid;
  v_da       timestamptz := now() - interval '7 days';
  v_righe    text := '';
  v_pezzo    text;
  v_n        int;
  v_totale   int := 0;
  v_task     uuid;
begin
  select id into v_admin from profiles where role = 'admin' order by created_at limit 1;
  if v_admin is null then return null; end if;

  -- Le domande girate a Pellegrino e non ancora tornate indietro.
  select count(*), string_agg('- ' || q.domanda, E'\n' order by q.created_at)
    into v_n, v_pezzo
    from brain_queries q
    left join brain_escalations e on e.query_id = q.id
   where q.created_at >= v_da and q.escalation
     and (e.doc_id is null);
  if coalesce(v_n, 0) > 0 then
    v_totale := v_totale + v_n;
    v_righe := v_righe || E'\n\nPassate a te e ancora senza una voce (' || v_n || ')\n' || v_pezzo;
  end if;

  -- Quelle a cui il bot ha risposto ma la risposta non e' servita.
  select count(*), string_agg('- ' || q.domanda, E'\n' order by q.created_at)
    into v_n, v_pezzo
    from brain_queries q
   where q.created_at >= v_da and q.utile is false;
  if coalesce(v_n, 0) > 0 then
    v_totale := v_totale + v_n;
    v_righe := v_righe || E'\n\nRisposte che non sono servite (' || v_n || ')\n' || v_pezzo;
  end if;

  -- Quelle dove non ha trovato nemmeno una fonte: li' manca proprio la
  -- materia, non la formulazione.
  select count(*), string_agg('- ' || q.domanda, E'\n' order by q.created_at)
    into v_n, v_pezzo
    from brain_queries q
   where q.created_at >= v_da
     and coalesce(array_length(q.doc_ids, 1), 0) = 0;
  if coalesce(v_n, 0) > 0 then
    v_totale := v_totale + v_n;
    v_righe := v_righe || E'\n\nDomande su cui non ha trovato niente (' || v_n || ')\n' || v_pezzo;
  end if;

  -- Le bozze nate dalle tue risposte e ferme in attesa di un si'.
  select count(*) into v_n
    from brain_docs d
    join brain_escalations e on e.doc_id = d.id
   where not d.attivo and d.affidabilita = 'da_verificare';
  if coalesce(v_n, 0) > 0 then
    v_totale := v_totale + v_n;
    v_righe := v_righe || E'\n\nBozze che aspettano un si'' nella pagina Memoria: ' || v_n;
  end if;

  -- Le voci con un numero dentro, mai verificate. Non e' una novita'
  -- della settimana, ma e' il debito che cresce, e va ricordato.
  select count(*) into v_n
    from brain_docs
   where attivo and rischio_alto and affidabilita = 'da_verificare';
  if coalesce(v_n, 0) > 0 then
    v_righe := v_righe || E'\n\nVoci con una soglia o una cifra, mai verificate: ' || v_n;
  end if;

  if v_totale = 0 then return null; end if;

  insert into tasks (title, description, created_by, assigned_to, category, priority, status)
  values (
    'La settimana del cervello',
    'Cosa il bot non ha saputo negli ultimi sette giorni.' || v_righe ||
      E'\n\nSi lavora dalla pagina Memoria: correggi una voce, oppure rispondi a chi ' ||
      'ha chiesto e chiudi la task, che la risposta torna qui come bozza.',
    v_admin, v_admin, 'generale', 'normal', 'open'
  )
  returning id into v_task;

  return v_task;
end $$;

revoke all on function public.brain_settimana() from public, anon, authenticated;

-- Lunedi' alle 8:41 di Dubai, cioe' 4:41 UTC. Non alle 8 in punto: a ora
-- tonda parte tutto insieme e il lavoro aspetta in coda.
select cron.schedule('brain-settimana', '41 4 * * 1', 'select public.brain_settimana()');
