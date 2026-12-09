-- La rilettura delle risposte (docs/plans/2026-12-09-proposte-superate-design.md,
-- parte A e «Scelte dopo la revisione» §7): quando una proposta della posta nasce
-- tardi, il worker rilegge le risposte del thread già classificate con un run a sé.
-- Solo additiva: l'operazione AI `mail_reread` nei CHECK di `agent_runs` e
-- `ai_model_settings` (il suo modello si sceglie come gli altri). Le righe di
-- prima passano i CHECK nuovi.
ALTER TABLE "agent_runs" DROP CONSTRAINT "agent_runs_operation_chk";
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_operation_chk" CHECK (operation in ('triage', 'fix_plan', 'fix_execute', 'pr_review', 'summary', 'backlog_intake', 'backlog_refine', 'commit_summary', 'release_notes', 'docs_nightly', 'docs_generation', 'drive_summary', 'daily_report', 'weekly_brief', 'mail_classify', 'mail_draft', 'meeting_summary', 'automation_step', 'chat', 'claude_chat', 'backlog_merge', 'plugin_smoke', 'credential_test', 'usage_probe', 'support_triage_check', 'server_analysis', 'server_fix_plan', 'mail_reply_judgment', 'product_doc_update', 'closures_backfill', 'mail_reread'));
--> statement-breakpoint
ALTER TABLE "ai_model_settings" DROP CONSTRAINT "ai_model_settings_operation_chk";
--> statement-breakpoint
ALTER TABLE "ai_model_settings" ADD CONSTRAINT "ai_model_settings_operation_chk" CHECK (operation in ('triage', 'fix_plan', 'fix_execute', 'pr_review', 'summary', 'backlog_intake', 'backlog_refine', 'commit_summary', 'release_notes', 'docs_nightly', 'docs_generation', 'drive_summary', 'daily_report', 'weekly_brief', 'mail_classify', 'mail_draft', 'meeting_summary', 'automation_step', 'chat', 'claude_chat', 'backlog_merge', 'plugin_smoke', 'credential_test', 'usage_probe', 'support_triage_check', 'server_analysis', 'server_fix_plan', 'mail_reply_judgment', 'product_doc_update', 'closures_backfill', 'mail_reread'));
