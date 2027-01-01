# Regole di sviluppo — InDubai Portal

## Ogni pagina nuova si collega ai permessi. Sempre.

Non esistono pagine riservate "per costruzione". Se una pagina si vede solo
perché il menu la mostra a un ruolo cablato nel codice, è sbagliata: l'admin
deve poterla concedere o togliere dal portale, senza chiedere un rilascio.

Quando si aggiunge una pagina servono **tre** passaggi, non uno:

1. **La voce di menu** in `js/app.js`, dentro `allNavItems`, in una sezione
   normale. Non dentro i blocchi `...(role === 'admin' ? [...] : [])`: quelli
   la rendono invisibile al sistema permessi.

2. **Il valore predefinito per ruolo** in `js/app.js`, dentro
   `ROLE_PAGES_DEFAULT`. È l'unica fonte: `users.html` lo rilegge da
   `window.ROLE_PAGES_DEFAULT`, non tiene una copia propria.
   Una pagina assente dai predefiniti semplicemente non parte concessa, e si
   concede dalla matrice.

3. **La voce nella matrice permessi** in `users.html`, dentro `ALL_PAGES`,
   nella sezione giusta. Senza questa l'admin non la può concedere.

### Perché tutti e tre

`savePermissions()` scrive in `role_permissions` solo le pagine presenti nella
matrice. Una pagina che sta nel menu ma non nel catalogo viene **cancellata a
ogni salvataggio**, in silenzio: è così che la Pipeline è sparita a junior,
mini_admin e collaborator. Oggi il salvataggio conserva le pagine fuori
catalogo, ma la rete di protezione non sostituisce il passaggio 3.

### E poi un quarto, che non si vede

I tre passaggi rendono la pagina **concedibile**, non **concessa**. Per i
ruoli che hanno gia' una riga salvata in `role_permissions` la pagina nuova
nasce invisibile, perche' `_getAllowed()` preferisce la riga salvata ai
predefiniti:

```
if (_dynPerms && r in _dynPerms) return _dynPerms[r];
if (r in ROLE_PAGES_DEFAULT)     return ROLE_PAGES_DEFAULT[r];
```

Quindi un `ROLE_PAGES_DEFAULT` nuovo non ha voce in capitolo per nessun
ruolo gia' salvato. L'unico che vede la pagina e' l'admin, che non passa
dall'elenco — ed e' anche l'unico che la prova, quindi sembra funzionare.

E' successo a `chiedi`: pubblicata il 12 dicembre con i tre passaggi
fatti, con tanto di etichetta lampeggiante «novita» nel menu, e per
nessun dipendente esisteva. Se ne e' accorto solo un controllo dei dati,
non l'uso.

Dopo aver pubblicato una pagina nuova, quindi, una riga di SQL che
**aggiunge soltanto**:

```sql
update role_permissions
   set allowed_pages = allowed_pages || array['<id>']
 where role in (<i ruoli dei predefiniti>)
   and not ('<id>' = any(allowed_pages));
```

Mai togliere: una pagina assente perche' non esisteva e' un buco, ma una
pagina tolta dall'admin e' una decisione, e dall'SQL non si distinguono.

### Come verificarlo

```
# ogni voce di menu deve comparire nella matrice
grep -o "href: '/[a-z0-9-]*\.html'" js/app.js
grep -o "{ id:'[a-z0-9-]*'" users.html
```

Le uniche voci legittimamente fuori dalla matrice sono quelle della sezione
`ADMIN` che toccano il portale stesso: `attivita`, `ambassadors`, `users`,
`notifiche-admin`, `mcp`. Tutto il resto va concedibile.

Piu' una: `finance` (Cashflow Gruppo), che e' riservato al solo admin per
decisione. Non va "sistemato" spostandolo in una sezione normale: lo
renderebbe concedibile, ma `_getAllowed()` da' ad admin **e senior** tutte le
pagine, quindi comparirebbe ai senior. Finche' quella regola resta, una
pagina che i senior non devono vedere sta nel blocco `role === 'admin'` e si
difende da sola nel proprio file, come fa `finance.html`.

### Gli strumenti dentro un'altra pagina

Non tutto e' una pagina del menu. Un pannello dentro la scheda cliente (la
scheda Testamento, l'Onboarding) non passa dal controllo dei permessi, perche'
`client-detail` e' esentata dal redirect: la si apre da Clienti, non dal menu.

Quando lo stesso strumento ha una pagina nel menu e un pannello nella scheda
cliente, **usano lo stesso id**, cosi' una concessione sola copre entrambi:
`testamento.html` e la scheda Testamento sono tutti e due `testamento`.
L'id deve coincidere col nome del file, perche' `app.js` ricava la pagina
corrente dall'indirizzo e chi non ce l'ha viene rimandato altrove.

Vale la stessa regola, con due aggiunte:

- la pagina che lo ospita chiede il permesso da se', con
  `window.canSeePage('<id>')`, e **rimuove** dal DOM il pannello, non lo
  nasconde con il CSS;
- il dato lo chiude una policy RLS che legge la stessa voce. Esempio:
  `can_see_wills()` in `20261106_permesso_testamento.sql`, con la lista dei
  ruoli predefiniti in `wills_default_roles()` da tenere allineata a
  `ROLE_PAGES_DEFAULT`.

Togliere un permesso a un ruolo che ce l'ha oggi e' un cambio di
comportamento: il predefinito conserva cio' che si vede, e la revoca la decide
l'admin dalla matrice.

## I dati li protegge il database, non l'interfaccia

Nascondere un campo o una voce di menu non è una misura di sicurezza: il dato
arriva comunque al browser e si legge dagli strumenti per sviluppatori, o
chiamando l'API con il proprio token.

- **Righe** → RLS su Postgres. È l'unica barriera vera.
- **Colonne** → se un ruolo non deve vedere un importo, la query non deve
  chiederlo (`columns:` esplicito), e il dato va spostato in una tabella
  separata con RLS propria quando la riservatezza conta davvero.

Funzioni già pronte: `is_portal_staff()`, `sees_financials()`,
`is_commerciale()`, `sees_only_assigned_clients()`.

### Un `coalesce` in una funzione di permesso apre la porta a tutti

La regola su `tasks` sembrava stretta: `sees_all_tasks() or assigned_to =
auth.uid() or created_by = auth.uid()`. Ma `sees_all_tasks()` era

```sql
coalesce((select tasks_scope = 'all' from profiles where id = auth.uid()), true)
```

e quel `true` vale per **chiunque non abbia quella colonna impostata**: i
clienti non ce l'hanno. Un cliente del portale clienti, col suo token,
leggeva tutte le task e tutti i commenti — provato, 249 su 249 e 470 su 470.
I commenti erano ancora più aperti: per chi non è commerciale la regola non
chiedeva niente.

Dall'interfaccia non si vedeva: il portale clienti le task non le mostra e
non le chiede. Si vede solo chiamando l'API col proprio token, o leggendo la
regola fino in fondo — cioè fino *dentro* le funzioni che cita.

Quindi: una funzione di permesso che fa `coalesce(..., true)` sta decidendo
chi entra quando non sa rispondere, e il predefinito giusto è quasi sempre il
contrario. E il primo anello di ogni regola è «questa tabella chi la
riguarda»: `is_portal_staff()`, non `auth.role() = 'authenticated'`, che vuol
dire soltanto «ha fatto l'accesso da qualche parte».

La prova sta in una transazione che si annulla, con i token finti dei ruoli
veri:

```sql
set local role authenticated;
perform set_config('request.jwt.claims',
  json_build_object('sub', <id>, 'role','authenticated')::text, true);
select count(*) from tasks;
```

Attenzione: `reset role` **non** cancella `request.jwt.claims`. Se resta
addosso, le righe che seguono girano per conto di quella persona e il
risultato sembra un difetto del codice — è successo qui, e per un momento è
sembrato che un trigger non partisse.

## Anche gli avvisi li manda il database, non la pagina

Un post, una task, una spesa non arrivano solo dalla pagina: arrivano dal tool
MCP, dall'API, da un cron. Un avviso scritto nel JavaScript della pagina
esiste **solo per chi passa da quella strada**, e chi legge il codice non se
ne accorge, perché la funzione c'è e sembra funzionare.

È successo alla bacheca. L'email stava in `notifyNewPost()` dentro
`bacheca.html`. Fra il 15 e il 18 dicembre 2026 sono usciti cinque post, tutti
pubblicati con il tool MCP `board_post`, che inserisce la riga e basta: **zero
email**. L'ultima era del 9 luglio. Il post di auguri a tutto lo staff non è
arrivato a nessuno, e nessuno se n'è accorto per tre giorni.

Quindi l'avviso sta in un trigger sulla tabella — `trg_board_avvisa` su
`board_posts` — e i destinatari li decide il **permesso**, non «tutto lo
staff». La vecchia versione mandava a chiunque non fosse `client` o
`ambassador`: il primo commerciale assunto avrebbe ricevuto l'email con un
link che lo rimbalza fuori dalla pagina.

Lo stesso valeva per le **task**, e si è scoperto lo stesso giorno: le quattro
email — assegnata, completata, avviso al cliente, commento o menzione — erano
tutte dentro `tasks.html`. Chi assegnava una task dal tool MCP vedeva comparire
la notifica in-app dell'assegnatario e credeva di averlo avvisato; l'email non
partiva. Ora sono `trg_tasks_avvisa` su `tasks` e `trg_task_commento_avvisa`
su `task_comments`.

Regola generale: se una notifica deve partire da un fatto (una riga nuova, uno
stato che cambia), il fatto sta nel database e l'avviso anche. Per mandarla c'è
`email_manda()`, che si fa riconoscere da `send-email` col segreto del Vault:
un trigger nuovo la chiama e non deve reinventare niente.

Una cosa che il database non sa è **chi ha fatto l'azione**. La pagina
escludeva se stessa dai destinatari; in SQL c'è `auth.uid()`, che vale quando
la chiamata porta il token di una persona e non vale col ruolo di servizio,
cioè dal MCP. Lì non si esclude nessuno, quindi chi assegna dal MCP può
ricevere il proprio avviso: è il prezzo per non perderli tutti, e si toglie il
giorno in cui il MCP dirà chi sta scrivendo.

### Un interruttore che nessuno legge è peggio che nessun interruttore

In `notification_settings` c'è una riga per ogni `event_type`, con `enabled` e
i `roles`, e `/notifiche-admin` la mostra all'admin. Per `board_new_post`
quella riga esisteva da agosto 2026 e **non la leggeva nessuno**: né la
pagina, né `send-email`, che usa `event_type` solo per scriverlo in
`email_log`. Si poteva spegnere l'avviso e le email continuavano, togliere un
ruolo e quel ruolo le riceveva lo stesso.

Chi aggiunge un `event_type` aggiunge anche chi lo legge. E lo prova
spegnendolo: è l'unica verifica che non si può barare, perché cercare il nome
dell'evento nel codice non dice niente — lo cita anche chi manda l'email senza
leggere l'interruttore.

Si prova dentro una transazione che si annulla da sola, così non resta spento:

```sql
do $$
declare v_acceso int; v_spento int;
begin
  select count(*) into v_acceso from public.bacheca_destinatari(<autore>);
  update notification_settings set enabled = false where event_type = 'board_new_post';
  select count(*) into v_spento from public.bacheca_destinatari(<autore>);
  raise exception 'acceso=% spento=%', v_acceso, v_spento;  -- annulla tutto
end $$;
```

Se `spento` non è zero, l'interruttore è finto. Per la bacheca: 5 e 0.

Attenzione anche all'elenco dei `roles`: quello di `board_new_post` era fermo
ai ruoli esistenti nell'agosto 2026 e non conosceva `collaborator` e `smm`.
Collegare l'interruttore senza allargarlo avrebbe tagliato fuori in silenzio
due ruoli che il permesso ce l'hanno.

### Chi può far partire un'email, e verso chi

`send-email` manda posta dal dominio dello studio, quindi chi chiama va
riconosciuto. Fino al 26 dicembre 2026 non lo era: la funzione controllava che
il token **ci fosse**, non che fosse valido. La chiave pubblica del progetto è
un JWT firmato, sta nel codice di ogni pagina ed è pubblica per costruzione,
quindi chiunque aprisse il portale poteva mandare posta da
`noreply@indubai.it` a chiunque, con qualunque testo, senza un account.
Phishing dal dominio vero, con SPF e DKIM in regola.

Oggi i chiamanti sono cinque, e la decisione sta in
`supabase/functions/send-email/logica.ts`, pura e con la sua prova accanto:

| Chiamante | Come si riconosce | Verso chi |
|---|---|---|
| `servizio` | chiave di servizio | chiunque |
| `token` | segreto nel Vault, nel corpo | chiunque |
| `staff` | JWT di un profilo interno | chiunque |
| `cliente` | JWT di cliente o ambassador | solo gli indirizzi di casa |
| `anonimo` | nient'altro | solo gli eventi delle pagine pubbliche, e il destinatario lo impone la funzione |

Tre cose da non rompere:

1. **Il ruolo si legge dal token, non si chiede a `auth.getUser`.** Si può fare
   perché la firma la verifica il gateway: un JWT contraffatto che dichiara
   `authenticated` viene respinto con 401 prima di arrivare alla funzione —
   provato. `getUser` sarebbe una chiamata di rete in più: se fallisse un
   momento, un utente vero diventerebbe anonimo e le email smetterebbero senza
   un errore. Per lo stesso motivo `service_role` si riconosce dal token e non
   solo dal confronto con la variabile d'ambiente: una rotazione della chiave,
   o una copia vecchia su Vercel, fermerebbe in silenzio il benvenuto ai
   clienti, gli ambassador, le ferie e i report.
2. **Quella lettura vale solo con `verify_jwt = true`.** Per questo
   `send-email` è scritta per nome in `supabase/config.toml`: con `false`
   chiunque potrebbe dichiararsi `authenticated` e la guardia non varrebbe
   niente.
3. **I trigger del database usano `token_email_valido()`**, che confronta col
   segreto nel Vault. Il valore non sta in nessuna variabile d'ambiente da
   tenere allineata, e la funzione non va mai concessa ad `anon` o
   `authenticated`: il segreto si proverebbe dal browser.

Le chiamate rifiutate finiscono in `email_log` con `status = 'rifiutata'` e
l'indirizzo che era stato chiesto, così un abuso si vede invece di sparire in
un log di console.

Una guardia come questa sbaglia in due modi e nessuno dei due dà errore: o
entra chiunque, e non se ne accorge nessuno finché non arriva una segnalazione
di phishing; o non entra più nessuno, e le email del portale smettono in
silenzio. Per questo la decisione è una funzione pura con 35 prove
(`node supabase/functions/send-email/prova.mjs`), e per questo si prova anche
dal vivo, con una chiamata vera, prima di considerarla a posto.

## I conti Zoho: chi chiama, e per chi

Le due funzioni dei conti Zoho Books avevano `verify_jwt = false` e dentro non
guardavano nessuno. Rispondevano a chiunque, **senza token**: provato con una
chiamata a mani vuote, che tornava 500 sul corpo malformato invece di 401.
Fra le azioni c'e' `list_orgs`, che elenca tutte le organizzazioni Zoho senza
bisogno di sapere niente, e poi `get_invoices` e `get_expenses` per ognuna. La
dashboard del portale clienti passava la chiave pubblica e l'`org_id` preso
dalla pagina: bastava cambiarlo nel browser per chiedere i conti di un altro.

La chiave pubblica del progetto e' un JWT valido, sta nel codice di ogni pagina
ed e' pubblica per costruzione. Quindi **«ha un token» non vuol dire «e'
qualcuno»**, e una pagina che manda quella non dice chi sta chiamando: la
funzione non poteva riconoscere nessuno nemmeno volendo.

Adesso la decisione sta in `supabase/functions/_shared/zoho/guardia.ts`, pura,
con 43 prove accanto (`node supabase/functions/_shared/zoho/prova.mjs`):

| Chiamante | Come si riconosce | Che cosa puo' chiedere |
|---|---|---|
| `servizio` | chiave di servizio, o ruolo nel token | tutto |
| `staff` | JWT di un profilo interno | tutto |
| `cliente` | JWT di cliente o ambassador | solo `client_summary`, **e solo sui propri conti** |
| `anonimo` | nient'altro, chiave pubblica compresa | niente |

Tre cose da non rompere:

1. **Per un cliente l'organizzazione non e' quella che ha chiesto: e' la
   sua.** Si legge da `client_users` e `clients.zoho_org_id` in
   `_shared/zoho/chi.ts`, con la chiave di servizio. Quello che arriva dal
   browser non e' un dato, e' una proposta — e una proposta si sostituisce,
   non si confronta: confrontarla vorrebbe dire rispondere «no» a chi sbaglia
   indirizzo e «si'» a chi indovina.
2. **Il ruolo si legge dal token, e vale solo con `verify_jwt = true`.** Per
   questo tutte e due stanno scritte per nome in `supabase/config.toml`: con
   `false` chiunque potrebbe dichiararsi `authenticated` col `sub` di un
   altro. Non si chiama `auth.getUser`: sarebbe una chiamata di rete in piu',
   e un suo momento storto trasformerebbe una persona vera in un anonimo.
3. **Una lettura fallita lascia il chiamante `anonimo`.** Si chiude, non si
   apre — e si scrive nei log, perche' da fuori un guasto momentaneo e un
   rifiuto legittimo si somigliano troppo.

`zoho-proxy` e `bright-service` sono lo stesso codice, in
`_shared/zoho/servizio.ts`. Erano due copie che si erano separate, e questo
e' il punto: la correzione sulla quota dei token Zoho — dieci ogni dieci
minuti, con la cache condivisa in `zoho_token_cache` — era finita in
`zoho-proxy`, con tanto di commento che la diceva «quella che il portale
chiama di piu'», mentre il portale chiamava `bright-service` in sei call
site su sette. Quella teneva la cache nella memoria dell'istanza e aveva la
chiave di servizio scritta dentro in chiaro. Nel repository, al suo posto,
c'era un collegamento a `/Users/pbmacmini/...`, cioe' a una cartella sul Mac
di qualcuno.

Due copie che fanno la stessa cosa non restano uguali: divergono, e la
correzione finisce in quella sbagliata senza che nessuno se ne accorga,
perche' tutte e due rispondono.

### Come si prova

La guardia sbaglia in due modi e nessuno dei due da' errore: o entra
chiunque, e non se ne accorge nessuno; o non entra piu' nessuno, e i conti
spariscono dalle pagine in silenzio. Le 43 prove pure coprono la decisione;
dal vivo si prova che la chiave pubblica non passa:

```
curl -X POST .../functions/v1/zoho-proxy -H 'Authorization: Bearer <chiave anon>' \
     -d '{"action":"list_orgs"}'      # {"error":"serve_un_accesso"}, 403
curl -X POST .../functions/v1/zoho-proxy -d '{"action":"list_orgs"}'   # 401 dal gateway
```

Un token di staff o di cliente vero non si puo' fabbricare da fuori, quindi
quelle due strade le prova il primo clic: se la scheda cliente o la dashboard
del portale clienti dicono «serve_un_accesso», e' il riconoscimento che non
trova la riga, non la guardia che funziona troppo.

## Le task: filtrare e' il mestiere della pagina

Al 31 dicembre 2026 il portale aveva 248 task. I filtri erano un
`currentFilter` solo — una variabile, un valore — quindi erano
**alternativi**: o la categoria, o lo stato, o «le mie». «Le task di Bianca
in ritardo» non era una domanda difficile da porre: era una domanda che la
pagina non sapeva ricevere. E per assegnatario non si filtrava affatto,
mentre Bianca ne aveva tredici scadute e Pellegrino otto, e dall'elenco non
si vedeva.

Quindi i filtri sono uno stato composto, `F`, e si sommano: persona, stato,
scadenza, categoria, cliente, ricerca, piu' l'ordine. Tre cose che vanno
insieme e non vanno separate:

1. **i conteggi seguono gli altri filtri.** `applica(tasks, 'persona')`
   salta un campo solo: le pastiglie delle persone contano dentro lo stato e
   la scadenza scelti. Con «in ritardo» acceso, accanto a Mercedes c'e' 2,
   non 87. Un numero che non c'entra con quello che si sta guardando e'
   peggio di nessun numero, perche' lo si legge lo stesso;
2. **una pastiglia a zero non compare.** L'elenco e' di chi ha qualcosa qui
   dentro, piu' chi e' selezionato. Un elenco di persone a zero e' una riga
   che si scorre per niente;
3. **«Azzera filtri» esiste e si vede solo quando c'e' qualcosa da
   azzerare.** Con sei filtri combinabili, una pagina vuota non dice piu' da
   se' perche' e' vuota.

### Gli avvisi portano alla task, non all'elenco

La campanella, il push e l'email mandano a `/tasks.html?id=<task>`: lo
scrive gia' il tool MCP `task_create`. La pagina leggeva soltanto `client` e
`filter`, quindi il link apriva l'elenco — e fra 248 task la notifica
diceva «c'e' qualcosa» e poi la task bisognava ritrovarla a mano.

Due dettagli che si dimenticano: una task **gia' fatta** sta fuori
dall'elenco «da fare», quindi aprirla da un link deve anche allargare il
filtro, se no sembra sparita; e `?client=` deve filtrare **l'elenco**, non
solo riempire il modulo della task nuova, se no chi arriva dalla scheda di
un cliente vede le task di tutti.

Il pulsante dentro le email e' `email_bottone_task(uuid)`, e la firma ha un
argomento apposta: la versione senza non poteva che portare all'elenco, e
nessuno se ne accorgeva leggendo il codice, perche' un pulsante che si apre
sembra un pulsante che funziona. L'email al cliente non usa quel pulsante —
punta al portale clienti, dove la task del gestionale non esiste.

### Una task ha un assegnatario, e dei partecipanti

L'assegnatario resta uno: una task con due responsabili non ha un
responsabile. Ma fino a gennaio 2027 le persone erano due e tutte e due per
forza — chi l'ha creata e chi la deve fare — e un terzo poteva entrarci solo
con una menzione in un commento, che avvisa una volta e poi finisce lì.
Mancava anche il gesto più semplice: **affidarla a un altro**. Dal pannello
non si poteva, quindi una task nata sulla persona sbagliata restava lì.

`task_partecipanti` è la tabella, e i partecipanti contano per tre cose: la
vedono, ricevono gli avvisi, e si vedono nell'elenco. Cinque attenzioni:

1. **I permessi vengono prima degli avvisi.** Bianca ha `tasks_scope =
   'own'`: senza aggiungere la partecipazione alla regola RLS, l'avviso le
   sarebbe arrivato con un link a una task che non può aprire. Un invito che
   porta a una pagina vuota è peggio di nessun invito.
2. **Una policy non basta: serve anche il GRANT.** La tabella e' nata coi
   soli permessi di `postgres` — qui i predefiniti per `authenticated` non ci
   sono — e PostgREST rispondeva 42501 «permission denied for table», quindi
   l'elenco delle task non si caricava affatto. Non si vedeva da nessuna
   prova: le policy si provano con `set local role authenticated` dentro una
   transazione che gira come proprietario, e le funzioni `security definer` i
   permessi di tabella non li toccano. Chi aggiunge una tabella aggiunge il
   `grant`, e la prova sta nel fare *anche le scritture* con il ruolo vero.
3. **La regola su `tasks` e quella su `task_partecipanti` si chiedono a
   vicenda**, e Postgres si ferma con «infinite recursion detected in
   policy». Per questo «partecipo?» lo risponde `e_partecipante(uuid)`, che è
   `security definer` e le regole non le attraversa.
4. **Affidarla a un altro lascia chi la teneva fra i partecipanti.** Senza
   questo, passarla vuol dire perderla di vista, e allora non la si passa e
   la si tiene. Il × sul nome serve proprio a disfare quella scelta.
5. **Il filtro per persona conta chi è *coinvolto*, non chi è assegnato.**
   Altrimenti «le mie» nasconderebbe proprio quelle appena passate a
   qualcuno.

### Il banco

```
node tests/banco/prova-task.mjs
```

Cinquantaquattro controlli su una giornata finta che ha la distribuzione vera —
93 a Pellegrino, 87 a Mercedes, 34 a Bianca, 13 delle sue in ritardo — a
1440 e a 390. Tiene fermo che i filtri si sommino, che i numeri seguano, e
che la fascia resti una fascia: su telefono faceva 290 pixel di filtri prima
della prima task, e una tendina larga («BETA CONSULTING DMCC») mandava le
quattro su tre righe finche' non hanno avuto `min-width: 0`.

## Prima di aprire un branch

`main` è il branch pubblicato. Un branch va aperto **da `main` aggiornato** e
tenuto corto: un branch vecchio di settimane diverge e diventa impossibile da
unire.

```
git fetch origin && git checkout -b <nome> origin/main
```

## La Regia SMM: i presidi stanno nel database

La sezione social (`regia.html`) e' l'unica parte del portale in cui lavorano
agenti AI che scrivono sul database da soli. Per questo tre regole non sono
controlli nell'interfaccia ma trigger su `smm_contents`, e vanno lasciate li':

1. un contenuto non entra in **approvazione** senza il via libera del
   Revisore (`revisore_ok`);
2. non si **pubblica** senza un'approvazione umana registrata, e sulle
   categorie sensibili con la doppia approvazione accesa serve anche l'admin;
3. i **termini vietati** (avvocato, studio legale, lawyer, law firm) fermano
   il via libera. Il Revisore e' un modello e puo' distrarsi: quella
   particolare regola riguarda la qualifica professionale, quindi e' scritta
   due volte.

Spostarne una in JavaScript vuol dire toglierla: gli agenti scrivono dal
server, non dal browser.

### La stanza non deve raccontare cose false

Nella scena 3D gli agenti camminano, prendono il caffe', si sdraiano in
pausa e si parlano. E' la parte che si vede da lontano, e per questo e'
anche quella che puo' mentire piu' facilmente: un agente che si alza
mentre sta lavorando dice a chi passa che non sta lavorando.

Quindi il movimento segue lo stato vero e non il caso:

- chi ha `posa` `lavora`, `mano_alzata` o `spento` **resta al suo posto**;
- si alza solo chi e' libero, e per un motivo che esiste — una
  collaborazione vera fra i lavori aperti, o una pausa;
- mai piu' di due **in piedi** che partono insieme, e quattro fuori posto
  in tutto. Il tetto riguarda chi cammina o sta ritto, non chi e' seduto
  altrove: tre che camminano insieme sono un corteo, tre seduti al tavolo
  riunioni sono una riunione. Chi e' seduto fuori posto e ha finito il suo
  tempo aspetta che il tetto si liberi, ma dopo quaranta secondi si alza
  comunque — un tetto che inchioda qualcuno al divano non e' un tetto, e'
  un guasto — quindi di fatto si arriva a tre.

E chi resta alla scrivania senza lavorare non sta immobile: si stiracchia,
si appoggia allo schienale, guarda il telefono, pensa. Erano cinque agenti
liberi su otto nella stessa identica posa, e le uscite verso il caffe' o il
divano sono rade di proposito — quindi la stanza stava ferma quasi sempre.

`tests/banco/prova-movimento.cjs` guarda la stanza per due minuti e mezzo
e verifica proprio questo. I muri sono piani a faccia singola di
proposito: quando la camera gira dietro spariscono invece di tagliare la
vista.

### Approvare vuol dire programmare

Non esiste piu' il gesto «e adesso trascinalo nel calendario». Quando il
manager approva, il contenuto prende da solo una data e passa in
`in_calendario`; da li' lo pubblica il cron come prima.

La data la decide il piano, perche' e' il piano che sa queste cose:

- i **giorni** sono quelli di `smm_piano.giorni` (vuoto = tutti);
- l'**ora** e' `smm_piano.ora`, se no `smm_settings.ora_uscita`, se no le
  21:00 di Dubai — le 18:00 in Italia, che e' il pubblico;
- un giorno e' libero se non c'e' gia' un altro contenuto **dello stesso
  tipo** in calendario: il piano chiede una storia al giorno, e due storie
  lo stesso giorno non sono il piano;
- mai nel passato, e mai entro dieci minuti: il cron gira ogni cinque e
  deve restare il tempo di cambiare idea.

Tutto resta spostabile a mano, e **togliere un contenuto dal calendario non
lo riprogramma**: il trigger non riparte quando lo stato torna ad
«approvato» venendo da «in_calendario», altrimenti non si potrebbe piu'
toglierlo.

Due cose da non rompere:

1. il trigger si chiama `trg_smm_zz_programma` e il nome conta. Postgres
   esegue i trigger in ordine di nome, questo cambia `stato`, e i presidi
   che leggono `new.stato` si chiamano tutti `trg_smm_guard_*`: un nome che
   viene prima della «g» salterebbe il controllo sui termini vietati, in
   silenzio. C'e' un test che lo prova davvero — rinominando il trigger,
   fallisce;
2. un contenuto in «approvato» **con** una data non esce:
   `smm_programmati_in_scadenza` pretende `in_calendario`. Era uno dei due
   modi di restare fermi, ed e' successo.

I test sono in `tests/smm.test.mjs`, gruppo «Approvare vuol dire
programmare»: undici prove, fra cui l'ordine dei trigger e la seconda firma
sulle categorie sensibili, che aspetta l'amministratore prima di dare una
data.

### Un tipo di contenuto si puo' fermare

`smm_settings.tipi_fermi` e' la lista dei tipi in pausa. Un tipo in pausa si
approva ancora — la firma resta registrata — ma **non prende una data** e
**non esce**, neanche se in calendario c'era gia' finito prima della pausa.
Fermare la creazione non e' una terza regola: e' la riga di piano in pausa,
piu' l'agente che lo produce spento.

Non si cabla mai un tipo nel codice. Il 16 novembre si sono fermati i reel
perche' il manager non era contento di come venivano realizzati, e fra una
settimana torneranno fatti in un altro modo: una decisione del genere e' la
posizione di un interruttore, non una riga di `if`.

Per questo la decisione sta in un file suo — `20261116_smm_reel_in_pausa.sql`
— che **il banco di prova non rigioca**. Il meccanismo sta in
`20261116_smm_tipi_fermi.sql` e quello si', si rigioca. Mettere la decisione
dentro la migrazione del meccanismo ha rotto quattro test al primo
tentativo, ed era il sintomo giusto: ogni ambiente nuovo sarebbe nato coi
reel spenti per sempre, e i test avrebbero provato il piano editoriale di
InDubai invece del motore.

La si cambia dalla Direzione, con i tasti sotto «Che cosa e' fermo».

### «Tocca a te» non puo' crescere all'infinito

La striscia in cima alla Regia e' la lista delle cose che aspettano una
persona. Il 16 novembre erano diciotto — una domanda, tre contenuti fermati
dal Revisore, la settimana scoperta, tredici pronti da approvare — e la
griglia andava a tre righe: 550 pixel di tessere, la stanza schiacciata al
suo minimo di 360 e la pagina che scorreva. Diciotto cose da fare non sono
un difetto: sono una giornata normale, e i contenuti pronti si accumulano
da soli.

Quindi:

- la striscia mostra **quante ne stanno in una riga**, e dice quante
  restano («Altre 12»), che e' un tasto, non una perdita. Quante ne stanno
  lo chiede alla griglia (`gridTemplateColumns`), non a una copia del
  `minmax` del foglio di stile: due copie divergono al primo ritocco;
- l'ordine lo decide `toccaATe()` in `js/regia-dati.js`, e i contenuti
  **pronti da approvare vanno in fondo**: sono i piu' numerosi e i meno
  urgenti, e stando per primi nascondevano chi aspetta una risposta;
- titolo e testo delle tessere hanno un tetto di righe, e cosi' il testo
  dei fumetti nella stanza. Una domanda lunga una pagina si legge nel
  pannello, che e' dove si risponde: in una tessera faceva 322 pixel, in un
  fumetto copriva la stanza.

`tests/banco/prova-pieno.cjs` tiene fermo il contratto su uno schermo da
scrivania, con la giornata piena accesa da
`window.__BANCO_GIORNATA = 'piena'` (i dati stanno nello stub, non nel
test). Verifica anche che nessun cartellino finisca sotto un fumetto: i
cartellini si posizionano **dopo**, proprio per potersi scansare.

### Il nome e il mestiere sono due cose diverse

Gli agenti si chiamano Vegeta, Bulma, Gohan, Trunks, Goku, Piccolo, Crilin e
Whis. In `smm_agents` sono due colonne: `nome` e' la persona, `ruolo` e' cosa
fa. Prima coincidevano — si chiamavano "Direttore", "Copywriter" — e bastava
scrivere il nome.

Adesso non basta piu': dove c'era il solo nome vanno tutti e due. Cartellino
nella stanza, fumetto, fascia laterale, «Tocca a te», tendina di chi fa una
riga del piano. «Piccolo ha una domanda» non dice di cosa si parla, e il
mestiere dipinto sul monitor non salva niente: alla scala di resa e' alto tre
pixel.

Chi aggiunge un agente scrive tutti e due, e aggiorna anche
`tests/banco/stub-regia-dati.js`. Una finta col nome vecchio e' la trappola
del mestiere di `tests/banco/LEGGIMI.md`: il banco direbbe che la stanza
scrive "Direttore" mentre il portale scrive "Vegeta".

La **vetrina** (tasto V) e' la Regia da appendere a uno schermo in
ufficio: niente linguette ne' filtri, schermo intero vero, camera che gira
piano. Non e' la modalita' di lavoro, che e' lo **schermo intero** (tasto
F) e nasconde solo il menu del portale.

### Dove esce un contenuto non si scrive nel codice

Le piattaforme stanno in `smm_contents.piattaforme`, con un predefinito che
dipende dal formato (`smm_piattaforme_predefinite`): le storie solo dove
esistono, i reel anche su TikTok e YouTube, i caroselli anche su LinkedIn.
Il manager le cambia dal pannello del contenuto, con
`smm_piattaforme_imposta`.

Per mesi quella colonna e' esistita senza che nessuno la leggesse, mentre
`smm_programmati_in_scadenza` aveva `array['instagram','facebook']` scritto
dentro la funzione: un reel montato apposta per TikTok non ci sarebbe mai
arrivato, e non c'era un posto in cui accorgersene. Una colonna che nessuna
schermata mostra e nessun codice legge e' una colonna morta, e le colonne
morte tornano morte da sole: quando se ne aggiunge una, serve anche chi la
scrive, chi la legge e un test che lo verifichi.

Quali account siano davvero collegati su GoHighLevel si chiede a
`smm-publish` con `{"azione":"account"}`: non tocca nessun contenuto e non
manda niente. Prima si poteva sapere soltanto tentando una pubblicazione.

Il resto dell'impianto, con le regole editoriali importate dal progetto che
genera i post, sta in `docs/SMM_INVENTARIO.md`, `docs/SMM_PORTALE.md` e
`docs/SMM_PIANO.md`. I test sono in `tests/smm.test.mjs` e girano su un
PostgreSQL vero:

```
node tests/smm.test.mjs
```
