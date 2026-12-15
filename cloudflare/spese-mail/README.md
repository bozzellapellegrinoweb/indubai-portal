# spese-mail — Email Worker di spese.indubai.it

Nove righe di lavoro vero: legge la mail grezza che Cloudflare gli consegna e
la passa a `spese-inbox` su Supabase, che la apre e ne ricava le spese.

**Perche' cosi' poco.** Sul piano gratuito dei Workers un handler che
spacchetta MIME e PDF sfonda il limite di CPU: la mail si perde e nei log
resta un `EXCEEDED_CPU`. Il lavoro pesante sta dove la CPU non e' contata, cioe'
nella edge function.

**Perche' niente provider di posta.** Email Routing di Cloudflare e' gratuito e
gira su un dominio che abbiamo gia'. Resend per fare la stessa cosa avrebbe
voluto un secondo dominio di ricezione, cioe' un piano a pagamento.

## Configurazione

Variabili del worker:

| nome | valore |
|---|---|
| `INBOX_URL` | `https://gvdoqcgkzbziqufahhxh.supabase.co/functions/v1/spese-inbox` |
| `INBOX_TOKEN` | segreto condiviso, lo stesso di `MAIL_INBOX_TOKEN` su Supabase |

`INBOX_TOKEN` e' l'unica cosa che protegge `spese-inbox`, che e' pubblica e
scrive in contabilita'. Va messo come **secret** del worker, non come variabile
in chiaro, e deve coincidere con `MAIL_INBOX_TOKEN` nei segreti delle edge
function.

## La regola di instradamento

Una sola, catch-all, verso questo worker. La documentazione presenta il
catch-all come una cosa dell'apice, ma e' una regola di zona: l'MX dell'apice
di `indubai.it` resta Aruba, quindi a Cloudflare arriva solo la posta di
`spese.indubai.it` e solo quella il catch-all puo' vedere. Cosi' ogni cliente
ha il suo indirizzo senza una regola a testa.

In cambio arriva anche cio' che non abbiamo consegnato a nessuno: e'
`spese-inbox` a scartare tutto cio' che non e' `invoice@` o
`invoice-<codice>@`, senza lasciarne traccia.
