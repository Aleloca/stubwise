-- Chiusure fra thread e per azione (docs/plans/2026-12-09-chiusure-fra-thread-design.md,
-- parte B): le azioni di una proposta chiuse da sole mentre la proposta resta
-- aperta, e le azioni a cui si riferisce una riga di `closures`. Solo additiva:
-- due colonne nullable, le righe di prima valgono «nessuna» e «la proposta intera».
-- E `closures.cross_thread`: la riga viene da una mail di un ALTRO thread (la
-- vista nasconde mittente ed estratto solo per queste, scelta del maintainer);
-- le righe di prima sono tutte dello stesso thread (false).
ALTER TABLE "email_proposals" ADD COLUMN "auto_done" jsonb;
--> statement-breakpoint
ALTER TABLE "closures" ADD COLUMN "action_indices" integer[];
--> statement-breakpoint
ALTER TABLE "closures" ADD COLUMN "cross_thread" boolean DEFAULT false NOT NULL;
