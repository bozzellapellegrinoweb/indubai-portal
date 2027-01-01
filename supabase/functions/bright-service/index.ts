import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { servi } from "../_shared/zoho/servizio.ts";

// Stesso codice di zoho-proxy, che e' l'originale: queste due si erano
// separate e bright-service, quella che il portale chiama davvero, era
// rimasta indietro — con la chiave di servizio scritta dentro e senza la
// cache condivisa del token Zoho.
//
// Nel repository questo file non c'era affatto: al suo posto c'era un
// collegamento a /Users/pbmacmini/..., cioe' a una cartella sul Mac di
// qualcuno, che qui non esiste e non e' mai esistita.
serve(servi);
