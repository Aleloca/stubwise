-- La posta solo con la classificazione nuova, primo rilascio (29 nov 2026,
-- scelte A–D del maintainer; docs/plans/2026-11-29-posta-solo-v2-costo.md e la
-- voce «La posta solo con la classificazione nuova» del deploy-log).
--
-- Solo DATI, nessun DROP: le tabelle e le colonne dell'ammissione e delle
-- regole della posta (`project_email_routes`, `email_rejections`, le tre
-- colonne `email_admission_*`/`email_admit_*` di `instance_settings`) le toglie
-- la migrazione del rilascio DOPO, quando questo è verificato in produzione:
-- il codice di prima le nomina ancora, e il rollback deve reggere.
--
-- Il permesso d'istanza `mail_admission.view` non esiste più nel codice
-- (serviva a leggere le regole d'ammissione, che non ci sono). Un ruolo che lo
-- porta ancora non si potrebbe più salvare (`invalid_permissions`: il client
-- rimanda i permessi che legge), quindi si toglie dalle righe. Innocuo per il
-- rollback: nessuna rotta di prima lo usa più dal ritiro del web vecchio.
UPDATE "roles" SET "permissions" = array_remove("permissions", 'mail_admission.view')
 WHERE 'mail_admission.view' = ANY("permissions");
