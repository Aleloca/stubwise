-- Sviluppo prodotti, fetta 4b: la fase `analysis` dei run legati a un job.
-- Il valore nuovo dell'enum va in una migrazione a sé e non si usa in questo
-- batch (CLAUDE.md, «Migrazioni Drizzle»).
ALTER TYPE "agent_run_phase" ADD VALUE IF NOT EXISTS 'analysis';
