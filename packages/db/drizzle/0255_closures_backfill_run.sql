-- Backfill delle chiusure, revisione (1 dic 2026): il MARCATORE di rollback.
-- Ogni riga di `closures` scritta da un giro del backfill (una chiusura
-- automatica, una card nuova) porta l'id del giro (`backfill_run_id`, un uuid
-- che lo script stampa all'inizio); quelle della posta (#170), dei rilasci e
-- delle persone restano null. Così la SQL di rollback della voce «Backfill
-- delle chiusure» del deploy-log prende SOLO il lavoro del backfill, non
-- quello della #170 nella stessa finestra. Solo additiva: una colonna
-- nullable, nessun default, nessuna riga riscritta.
ALTER TABLE "closures" ADD COLUMN "backfill_run_id" uuid;
--> statement-breakpoint
CREATE INDEX "closures_backfill_run_idx" ON "closures" USING btree ("backfill_run_id") WHERE "closures"."backfill_run_id" IS NOT NULL;
