-- Chiusure automatiche (design §5 e §9): «closure.applied», una task o una
-- richiesta chiusa da sola. In uno statement a sé, e il valore non si usa in
-- nessun'altra migrazione dello stesso batch (CLAUDE.md, «Migrazioni
-- Drizzle»). ⚠️ Rollback: un server di prima dà 500 su /api/inbox finché ne
-- esistono righe (la pulizia sta nella voce di deploy-log).
ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'closure.applied';
