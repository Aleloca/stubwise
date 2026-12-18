-- Sviluppo prodotti, fetta 4b: la fase `analysis` dei run legati a un job e lo
-- stato `completed` di un job finito senza PR.
-- Il valore nuovo dell'enum va in una migrazione a sé e non si usa in questo
-- batch (CLAUDE.md, «Migrazioni Drizzle»).
ALTER TYPE "agent_run_phase" ADD VALUE IF NOT EXISTS 'analysis';
--> statement-breakpoint
-- Lo stato terminale e riuscito di un lavoro di Claude finito senza PR (l'analisi).
-- Nessun default né seed lo usa in questo batch.
ALTER TYPE "ai_job_status" ADD VALUE IF NOT EXISTS 'completed';
