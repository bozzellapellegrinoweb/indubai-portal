import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { servi } from "../_shared/zoho/servizio.ts";

// L'implementazione e' una sola, in _shared/zoho/servizio.ts: questa funzione
// e quella gemella servono lo stesso codice a due indirizzi diversi, finche'
// le pagine non saranno tutte su uno solo.
serve(servi);
