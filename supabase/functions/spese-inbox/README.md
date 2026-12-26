# spese.indubai.it — ricezione delle spese per email

## Com'e' fatta

```
cliente / fornitore
   └─ invoice-7f3a9c@spese.indubai.it
        └─ Cloudflare Email Routing (solo sul sottodominio)
             └─ Email Worker spese-mail: legge la mail grezza e la inoltra
                  └─ spese-inbox
                       ├─ attribuisce il cliente (codice → mittente → coda)
                       ├─ apre il MIME e sceglie gli allegati che contano
                       ├─ li legge con Claude (stesso prompt di client-expense)
                       └─ crea la spesa in client_expenses, status 'pending'
                            └─ expenses.html: la stessa coda di sempre

    cliente sconosciuto?
       └─ i file si mettono da parte in _coda/<riga>/
            └─ expenses.html, linguetta «Posta da smistare»
                 └─ spese-coda: una persona dice di chi e'
                      ├─ sposta il file in <cliente>/ e crea la spesa
                      └─ se vuole, scrive la regola sul mittente
```

L'MX sta sul **sottodominio**. L'MX di `indubai.it` resta su Aruba e non si
tocca: le caselle dello studio non c'entrano con questa cosa.

## Perche' Cloudflare e non un provider di posta

Non costa niente. Email Routing e' gratuito, l'Email Worker sta nel piano
gratuito dei Workers, e il dominio ce l'abbiamo gia'. Resend, per ricevere su
un sottodominio, vuole un secondo dominio di ricezione, cioe' un piano a
pagamento — per un pezzo di tubo che Cloudflare da' gratis.

Il rischio da evitare era un altro: Email Routing e' una funzione di zona e,
abilitata sull'apice, riscrive l'MX dell'apice. Sull'apice di `indubai.it` c'e'
Aruba. Si abilita quindi **solo per il sottodominio**: Cloudflare, interrogato
su `spese.indubai.it`, chiede quattro record e tutti e quattro stanno sul
sottodominio — tre MX verso `route1/2/3.mx.cloudflare.net` e un SPF. Sull'apice
non tocca niente.

## Il worker fa pochissimo, di proposito

Legge la mail e la inoltra. Niente MIME, niente PDF: sul piano gratuito dei
Workers la CPU e' contata, e un handler che spacchetta allegati sfonda il
limite — la mail si perde e nei log resta un `EXCEEDED_CPU`. Il lavoro pesante
sta nella edge function, dove la CPU non e' contata.

Se `spese-inbox` non risponde, il worker **fallisce**: per chi ha mandato e' un
errore temporaneo, quindi la mail resta nella sua coda e torna. Meglio un
ritardo che una ricevuta persa.

## Configurazione, una volta sola

1. **Abilitare Email Routing sul sottodominio.**
   `POST /zones/{zona}/email/routing/dns` con `{"name": "spese.indubai.it"}`.
   Aggiunge e blocca i quattro record sul sottodominio.
2. **Il worker.** `cloudflare/spese-mail/worker.js`, con `INBOX_URL` e il
   segreto `INBOX_TOKEN`.
3. **La regola.** Una sola, catch-all, verso il worker. La documentazione dice
   che il catch-all e' solo per l'apice, ma e' una regola di zona: siccome
   l'MX dell'apice resta Aruba, a Cloudflare arriva soltanto la posta del
   sottodominio, e quindi il catch-all vede solo quella. Cosi' ogni cliente ha
   il suo indirizzo senza una regola a testa e senza il tetto delle 200 regole
   per dominio.

   Il prezzo e' che arriva anche cio' che non abbiamo mai consegnato: per
   questo `spese-inbox` scarta senza lasciare traccia tutto cio' che non e'
   `invoice@` o `invoice-<codice>@`. Una coda da smistare piena di spam non la
   guarda piu' nessuno, e una coda che nessuno guarda e' peggio di non averla.

   Da sapere per il futuro: se un giorno qualcuno accendesse Email Routing
   anche sull'apice, quel catch-all comincerebbe a prendersi la posta di
   `@indubai.it`. Accendere l'apice significa pero' sostituire l'MX di Aruba,
   che non si fa per sbaglio.
4. **Il segreto condiviso.** Lo stesso valore in `MAIL_INBOX_TOKEN` (segreti
   delle edge function) e in `INBOX_TOKEN` (segreti del worker).
5. **Prova.** Mandare una mail con un PDF a `invoice-<codice>@spese.indubai.it`
   usando l'`inbound_code` di un cliente di prova. Deve comparire una riga in
   `expense_inbox` con `status = 'lavorata'` e una spesa `pending` in
   `expenses.html`.

Finche' il punto 4 non e' fatto, `spese-inbox` rifiuta tutto con
`token_non_valido`: un endpoint pubblico che scrive in contabilita' non si fida
di chi bussa.

## Segreti che servono

| nome | dove | a cosa serve |
|---|---|---|
| `MAIL_INBOX_TOKEN` | edge function | **da aggiungere**: e' la guardia di `spese-inbox` |
| `INBOX_TOKEN` | worker | **da aggiungere**: lo stesso valore |
| `ANTHROPIC_API_KEY` | edge function | gia' presente: legge le ricevute |

Nessuna chiave di un provider di posta, perche' non c'e' nessun provider.

## Gli indirizzi

- `invoice@spese.indubai.it` — l'indirizzo pubblico, quello che si dice a
  voce. Non porta a nessun cliente: finisce in coda e lo smista una persona.
- `invoice-<codice>@spese.indubai.it` — uno per cliente, `clients.inbound_code`.
  E' questo che si mette nel campo "billing email" dei portali.

Niente segno piu' (`invoice+cliente@`): Meta, Google e Amazon lo rifiutano
spesso in quel campo, il trattino lo accettano tutti. E niente nome del cliente
nell'indirizzo: sulla fattura di un fornitore quel nome lo leggono tutti quelli
che la toccano.

## Quando il cliente non si sa

Il documento non si butta: gli allegati che contano finiscono in
`expense-receipts/_coda/<riga>/`, e il percorso si scrive sulla riga del suo
allegato in `expense_inbox.attachments`. Senza questo passaggio la coda da
smistare sarebbe un elenco di nomi di file senza i file, e chi smista
dovrebbe comunque andare a cercare la mail: il punto della coda e' che il
documento ci sia gia'.

C'e' un tetto, `CODA_MAX = 300` righe da smistare, oltre il quale gli allegati
non si conservano piu' e la riga lo dice. Non e' prudenza astratta:
`invoice@spese.indubai.it` lo conosce chiunque lo riceva, e senza un limite
basta ripetere l'invio per riempire il bucket un PDF alla volta.

Si smista dal portale, in **expenses.html**, linguetta «Posta da smistare».
Non e' una pagina nuova e non ha un permesso suo: e' la stessa pagina dove lo
staff approva le spese, con lo stesso id `expenses`. Cosi' chi gia' lavora li'
trova il lavoro dove sta, e il documento smistato ricompare nella linguetta
accanto come una spesa qualsiasi — nessuna schermata nuova, nessun processo
nuovo.

Il tasto chiama `spese-coda`, che sposta il file nella cartella del cliente,
lo legge con Claude e crea la spesa in attesa. Il permesso non e' un elenco di
ruoli copiato nella funzione: la riga si legge con il token di chi ha premuto,
e se la policy `staff smista expense_inbox` non gliela mostra la risposta e'
la stessa che per una riga inventata. Vale anche per il cliente a cui si
assegna, cercato con lo stesso token.

## Quando la coda si svuota da sola

`inbox_senders` e' la memoria: smistando a mano un messaggio si puo' scrivere
la regola mittente → cliente, e il messaggio dopo di quel mittente va da solo.
Un pattern porta a un cliente solo.

La regola **non** e' il predefinito, ed e' voluto: va scritta quando a mandare
la ricevuta e' il cliente dal suo indirizzo, non quando a mandarla e' il
fornitore. Meta scrive da `noreply@meta.com` per venti clienti: ricordare quel
mittente metterebbe nei libri di uno solo anche le spese di tutti gli altri, in
silenzio e per mesi. Li' serve il codice nell'indirizzo, che non sbaglia.

Per lo stesso motivo la regola **per dominio** e' rifiutata sui domini di posta
gratuita — `@gmail.com`, `@libero.it` e compagnia — e ripiega sul solo
indirizzo, dicendolo. Quale pattern scrivere lo decide `patternRegola()` in
`_shared/spese/regole.ts`, che e' pura apposta per poterla provare senza
database: una regola sbagliata non da' nessun errore, fa solo danni che si
scoprono mesi dopo.

## La prova

`node supabase/functions/spese-inbox/prova.mjs` — trentacinque casi sul codice
vero, gli stessi file che importano le funzioni: la guardia, l'attribuzione, il
filtro degli allegati, quello degli indirizzi, l'indice dell'allegato (che e'
quello dell'elenco originale, non del filtrato) e la scelta della regola sul
mittente. Non serve nessuna dipendenza.

## L'inviluppo, non le intestazioni

Il destinatario si legge solo dall'inviluppo SMTP, cioe' dall'indirizzo a cui
la mail e' stata consegnata davvero, che il worker passa in `x-mail-to`. Le
intestazioni `To` e `Cc` le scrive chi manda: con una regola catch-all
chiunque conoscesse il codice di un cliente potrebbe spedire a un indirizzo
qualsiasi del sottodominio mettendo quel codice nel `To`, e la spesa
finirebbe nei libri di quel cliente. La prima versione le leggeva entrambe e
il buco c'era davvero: provato, visto, chiuso.

L'inviluppo e' anche l'unico che vede un Ccn, quindi non si perde niente a
fidarsi solo di lui.

## Una trappola gia' pestata

Le due tabelle erano nate con le policy RLS ma senza GRANT. Sono due cose
diverse: la policy dice chi puo' vedere cosa, la GRANT se un ruolo puo'
toccare la tabella. Senza GRANT nemmeno `service_role` entra, policy o no, e
la prima mail di prova si e' fermata su `permission denied for table
expense_inbox` — con la funzione che rispondeva 500 e il mittente che avrebbe
riprovato all'infinito. Rimesse a posto in
`20261216130000_spese_inbox_grants.sql`. Per ogni tabella nuova: le GRANT
vanno scritte a mano, nella stessa migrazione.

## Una lettura sola per tutte le strade

Il prompt e il modello con cui si legge una ricevuta stanno in
`_shared/spese/ricevuta.ts`, non in una copia per funzione. Lo stesso
documento puo' entrare dall'app del cliente, per email o da una mano che lo
smista, ma chi approva vede una coda sola: se il prompt diverge, due documenti
identici producono due letture diverse e chi guarda non sa piu' cosa sta
confrontando.

## Cosa manca ancora

- `client-expense` ha ancora la sua copia del prompt e usa
  `claude-haiku-4-5`, mentre qui si usa `claude-haiku-5-5`. Va portata anche
  lei su `_shared/spese/ricevuta.ts`: e' un rilascio a parte, perche' tocca la
  strada che i clienti usano ogni giorno.
- `spese-admin` non sta piu' nel repo (serviva solo a configurare Resend) ma e'
  ancora pubblicata su Supabase: va cancellata di la'.
