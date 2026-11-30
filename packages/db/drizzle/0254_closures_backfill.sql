-- Backfill delle chiusure (docs/plans/2026-11-30-chiusure-backfill-design.md
-- §5): lo script a mano che controlla le voci aperte di oggi. Solo additiva:
-- - `closures.source` ammette `backfill` (una prova trovata dal controllo: un
--   commit fuori da ogni rilascio, una mail di un altro thread). Una fonte
--   `backfill` non ha una riga a cui puntare, quindi `source_ref` diventa
--   nullable SOLO per lei: le fonti `email` e `release` lo vogliono ancora;
-- - l'operazione AI `closures_backfill` in `agent_runs` e in
--   `ai_model_settings` (il suo modello si sceglie come gli altri).
-- Le righe di prima passano tutti i CHECK nuovi.
ALTER TABLE "closures" DROP CONSTRAINT "closures_source_chk";
--> statement-breakpoint
ALTER TABLE "closures" ADD CONSTRAINT "closures_source_chk" CHECK ("closures"."source" IN ('email', 'release', 'backfill'));
--> statement-breakpoint
ALTER TABLE "closures" ALTER COLUMN "source_ref" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "closures" ADD CONSTRAINT "closures_source_ref_chk" CHECK ("closures"."source" = 'backfill' OR "closures"."source_ref" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "agent_runs" DROP CONSTRAINT "agent_runs_operation_chk";
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_operation_chk" CHECK (operation in ('triage', 'fix_plan', 'fix_execute', 'pr_review', 'summary', 'backlog_intake', 'backlog_refine', 'commit_summary', 'release_notes', 'docs_nightly', 'docs_generation', 'drive_summary', 'daily_report', 'weekly_brief', 'mail_classify', 'mail_draft', 'meeting_summary', 'automation_step', 'chat', 'claude_chat', 'backlog_merge', 'plugin_smoke', 'credential_test', 'usage_probe', 'support_triage_check', 'server_analysis', 'server_fix_plan', 'mail_reply_judgment', 'product_doc_update', 'closures_backfill'));
--> statement-breakpoint
ALTER TABLE "ai_model_settings" DROP CONSTRAINT "ai_model_settings_operation_chk";
--> statement-breakpoint
ALTER TABLE "ai_model_settings" ADD CONSTRAINT "ai_model_settings_operation_chk" CHECK (operation in ('triage', 'fix_plan', 'fix_execute', 'pr_review', 'summary', 'backlog_intake', 'backlog_refine', 'commit_summary', 'release_notes', 'docs_nightly', 'docs_generation', 'drive_summary', 'daily_report', 'weekly_brief', 'mail_classify', 'mail_draft', 'meeting_summary', 'automation_step', 'chat', 'claude_chat', 'backlog_merge', 'plugin_smoke', 'credential_test', 'usage_probe', 'support_triage_check', 'server_analysis', 'server_fix_plan', 'mail_reply_judgment', 'product_doc_update', 'closures_backfill'));
