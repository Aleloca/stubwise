-- La posta solo con la classificazione nuova, il DROP (rilascio successivo
-- alla 0249; voce «La posta solo con la classificazione nuova, il drop» del
-- deploy-log). Si applica SOLO dopo che il primo rilascio è verificato in
-- produzione: da lì nessun codice legge né scrive queste tabelle e colonne.
--
-- ⚠️ DISTRUTTIVA: le 52 regole della posta dei progetti e le liste
-- d'esclusione d'istanza se ne vanno con i loro dati (scelte B e D del
-- maintainer, 29 nov 2026). Dopo questa migrazione si scende AL MASSIMO al
-- primo rilascio (0248 e 0249): il codice di prima della 0248 nomina queste colonne
-- e darebbe errore. Per tornare più indietro serve il backup fatto prima.
-- Ogni DROP in uno statement a sé.

-- 1. Le regole di routing della posta verso un progetto (fase 6): con la
--    tabella cadono l'unique e il CHECK sul `kind`.
DROP TABLE "project_email_routes";
--> statement-breakpoint
-- 2. Le mail tenute fuori dal cancello (25 set 2026): senza cancello nessuno
--    le scrive più.
DROP TABLE "email_rejections";
--> statement-breakpoint
-- 3. La configurazione d'istanza dell'ammissione (fase 6c, la 0071).
ALTER TABLE "instance_settings" DROP COLUMN "email_admit_workspace_domains";
--> statement-breakpoint
ALTER TABLE "instance_settings" DROP COLUMN "email_admission_deny_labels";
--> statement-breakpoint
ALTER TABLE "instance_settings" DROP COLUMN "email_admission_deny_automated";
