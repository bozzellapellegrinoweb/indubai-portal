-- "Chiedi a Pellegrino" non lo vedeva nessuno.
--
-- La pagina e' uscita con i tre passaggi del CLAUDE.md fatti: voce di
-- menu, predefinito per ruolo, voce nella matrice. Non e' bastato.
--
-- Le righe gia' salvate in role_permissions sono piu' vecchie della voce
-- nel catalogo, e _getAllowed() preferisce quelle ai predefiniti:
--
--   if (_dynPerms && r in _dynPerms) return _dynPerms[r];
--   if (r in ROLE_PAGES_DEFAULT)     return ROLE_PAGES_DEFAULT[r];
--
-- Quindi il predefinito nuovo non ha mai avuto voce in capitolo. L'unico
-- che vedeva la pagina era l'admin, che non passa dall'elenco. Il
-- lampeggiante "novita" lampeggiava per nessuno.
--
-- QUESTO E' IL QUARTO PASSAGGIO, e non e' nel CLAUDE.md: aggiungere una
-- pagina al catalogo la rende CONCEDIBILE, non CONCESSA. Per i ruoli che
-- hanno gia' una riga salvata va aggiunta a mano, una volta.
--
-- Non e' una decisione dell'admin da rispettare: quando quelle righe
-- sono state salvate la pagina non era nella matrice, quindi la sua
-- assenza e' un buco, non una revoca. Si aggiunge soltanto — mai si
-- toglie niente, cosi' una revoca vera resta dov'e'.

update role_permissions
   set allowed_pages = allowed_pages || array['chiedi']
 where role in ('senior', 'junior', 'mini_admin', 'collaborator', 'commerciale')
   and not ('chiedi' = any(allowed_pages));

-- La Memoria e' il retrobottega del bot: chi corregge quello che il bot
-- dice. Di partenza i soli senior, come i predefiniti.
update role_permissions
   set allowed_pages = allowed_pages || array['brain']
 where role = 'senior'
   and not ('brain' = any(allowed_pages));
