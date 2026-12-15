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
3. **Le regole.** Una regola di instradamento per indirizzo, verso il worker.
   Email Routing non da' il catch-all sui sottodomini, solo sull'apice — e
   l'apice e' Aruba. Il limite e' 200 regole per dominio: in pratica non
   stringe, perche' la regola si crea quando si consegna l'indirizzo a un
   cliente, non per tutti e 209 i clienti in anagrafica.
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

`node supabase/functions/spese-inbox/prova.mjs` — sedici casi su `logica.ts`,
lo stesso file che importa `index.ts`: la guardia, l'attribuzione e il filtro
degli allegati. Non serve nessuna dipendenza.

## Cosa manca ancora

- La pagina del portale per smistare la coda e scrivere le regole. Oggi
  `expense_inbox` si legge solo dal database.
- `client-expense` usa ancora `claude-haiku-4-5`; qui si usa `claude-haiku-5-5`.
  Stesso prompt, modello diverso: vanno allineati.
