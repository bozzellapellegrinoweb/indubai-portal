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

## Quando la coda si svuota da sola

`inbox_senders` e' la memoria: smistando a mano un messaggio, il portale scrive
la regola mittente → cliente, e il messaggio dopo di quel mittente va da solo.
Un pattern porta a un cliente solo. Quando lo stesso fornitore fattura a piu'
clienti — Meta, tipicamente — la regola non esiste: li' serve il codice
nell'indirizzo, che non sbaglia.

## La prova

`node supabase/functions/spese-inbox/prova.mjs` — ventiquattro casi su `logica.ts`,
lo stesso file che importa `index.ts`: la guardia, l'attribuzione, il filtro
degli allegati e quello degli indirizzi. Non serve nessuna dipendenza.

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

## Cosa manca ancora

- La pagina del portale per smistare la coda e scrivere le regole. Oggi
  `expense_inbox` si legge solo dal database.
- `client-expense` usa ancora `claude-haiku-4-5`; qui si usa `claude-haiku-5-5`.
  Stesso prompt, modello diverso: vanno allineati.
