# spese.indubai.it — ricezione delle spese per email

## Com'e' fatta

```
cliente / fornitore
   └─ invoice-7f3a9c@spese.indubai.it
        └─ Resend (solo ricezione, MX sul sottodominio)
             └─ webhook email.received  →  spese-inbox
                  ├─ attribuisce il cliente (codice → mittente → coda)
                  ├─ scarica gli allegati dall'API di Resend
                  ├─ li legge con Claude (stesso prompt di client-expense)
                  └─ crea la spesa in client_expenses, status 'pending'
                       └─ expenses.html: la stessa coda di sempre
```

L'MX sta sul **sottodominio**. L'MX di `indubai.it` resta su Aruba e non si
tocca: le caselle dello studio non c'entrano con questa cosa.

## Perche' non Cloudflare Email Routing

Cloudflare abilita Email Routing per zona e, nel farlo, riscrive l'MX
dell'apice. Sull'apice di `indubai.it` c'e' Aruba, cioe' la posta vera dello
studio. Resend lavora sul sottodominio senza toccare niente sopra.

## Configurazione, una volta sola

1. **Dominio in Resend.** `spese-admin` con `{"azione":"crea_dominio"}`:
   aggiunge `spese.indubai.it` in sola ricezione e ritorna il record MX
   (`record: "Receiving"`). Il valore e' specifico dell'account e della
   regione: va letto da li', non indovinato.
2. **DNS in Cloudflare.** Quel record MX su `spese.indubai.it`. Deve essere
   l'MX a priorita' piu' bassa del sottodominio — che e' facile, perche' e'
   l'unico.
3. **Verifica.** `spese-admin` con `{"azione":"verifica_dominio"}` finche'
   il record risulta `verified`.
4. **Webhook.** `spese-admin` con `{"azione":"crea_webhook"}`: crea il
   webhook su `email.received` verso `spese-inbox` e ritorna il segreto di
   firma. Quel segreto va nei segreti della funzione come
   `RESEND_WEBHOOK_SECRET` e da nessun'altra parte.
5. **Prova.** Mandare una mail con un PDF a `invoice-<codice>@spese.indubai.it`
   usando l'`inbound_code` di un cliente di prova. Deve comparire una riga in
   `expense_inbox` con `status = 'lavorata'` e una spesa `pending` in
   `expenses.html`.

Finche' il punto 4 non e' fatto, `spese-inbox` rifiuta tutto con
`firma_non_valida`: un endpoint pubblico che scrive in contabilita' non si
fida di chi bussa.

## Segreti che servono

| nome | a cosa serve |
|---|---|
| `RESEND_API_KEY` | gia' presente (la usa `send-email`): scarica gli allegati |
| `RESEND_WEBHOOK_SECRET` | **da aggiungere**: verifica la firma del webhook |
| `ANTHROPIC_API_KEY` | gia' presente: legge le ricevute |

## Gli indirizzi

- `invoice@spese.indubai.it` — l'indirizzo pubblico, quello che si dice a
  voce. Non porta a nessun cliente: finisce in coda e lo smista una persona.
- `invoice-<codice>@spese.indubai.it` — uno per cliente, `clients.inbound_code`.
  E' questo che si mette nel campo "billing email" dei portali.

Niente segno piu' (`invoice+cliente@`): Meta, Google e Amazon lo rifiutano
spesso in quel campo, il trattino lo accettano tutti. E niente nome del
cliente nell'indirizzo: sulla fattura di un fornitore quel nome lo leggono
tutti quelli che la toccano.

## Quando la coda si svuota da sola

`inbox_senders` e' la memoria: smistando a mano un messaggio, il portale
scrive la regola mittente → cliente, e il messaggio dopo di quel mittente va
da solo. Un pattern porta a un cliente solo. Quando lo stesso fornitore
fattura a piu' clienti — Meta, tipicamente — la regola non esiste: li' serve
il codice nell'indirizzo, che non sbaglia.

## Cosa manca ancora

- La pagina del portale per smistare la coda e scrivere le regole. Oggi
  `expense_inbox` si legge solo dal database.
- `client-expense` usa ancora `claude-haiku-4-5`; qui si usa `claude-haiku-5-5`.
  Stesso prompt, modello diverso: vanno allineati.
