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

## Le regole di instradamento

Email Routing non da' il catch-all sui sottodomini, solo sull'apice — e
l'apice di `indubai.it` e' Aruba, che non si tocca. Quindi ogni indirizzo
vuole la sua regola, fino a 200 per dominio. In pratica non e' un limite: la
regola si crea quando si consegna l'indirizzo a un cliente, non per tutti e
209 i clienti in anagrafica.

Se un giorno servisse il catch-all, l'unica strada e' un dominio il cui apice
non abbia posta.
