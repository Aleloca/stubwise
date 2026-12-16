-- sviluppo prodotti, fetta 1e (15 dic 2026, piano docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md):
-- i tipi di campo «persona» e «tabella». Solo il CHECK: i valori sono jsonb
-- (una persona è il suo id, una tabella le sue righe) e le colonne stanno in
-- `config`. Rollback (D9): il server della 1d non legge questi tipi; prima di
-- scendere, i campi `person`/`table` vanno tolti (i loro valori in cascata).
ALTER TABLE "custom_fields" DROP CONSTRAINT "custom_fields_type_chk";--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_type_chk" CHECK ("type" IN ('text', 'long_text', 'number', 'currency', 'date', 'boolean', 'choice', 'multi_choice', 'link', 'person', 'table'));
