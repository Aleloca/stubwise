-- Webhook delle chiavi API (fetta 3 di «API pubbliche», 7 dic 2026): l'avviso
-- «webhook spento» dopo 24 ore di errori, a chi l'ha configurato. In uno
-- statement a sé, e il valore non si usa in nessun'altra migrazione dello
-- stesso batch (CLAUDE.md, «Migrazioni Drizzle»). ⚠️ Rollback: un server di
-- prima dà 500 su /api/inbox finché ne esistono righe (la pulizia sta nella
-- voce di deploy-log).
ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'api_key.webhook_disabled';
