-- Sviluppo prodotti, fetta 4b (piano `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`):
-- Claude su task senza codice. Solo additiva.
--
-- Il tipo di task sceglie la strada del lavoro di Claude (codice o analisi),
-- porta le istruzioni per Claude e chi rivede (una persona o un ruolo del
-- progetto: la chiave del preset o l'id del ruolo, come le automazioni).
ALTER TABLE "project_task_types" ADD COLUMN "claude_work" text DEFAULT 'code' NOT NULL;
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD CONSTRAINT "project_task_types_claude_work_chk" CHECK ("claude_work" in ('code', 'analysis'));
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD COLUMN "claude_instructions" text;
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD CONSTRAINT "project_task_types_claude_instructions_chk" CHECK ("claude_instructions" IS NULL OR char_length("claude_instructions") <= 4000);
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD COLUMN "reviewer_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD COLUMN "reviewer_role" text;
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD CONSTRAINT "project_task_types_reviewer_chk" CHECK (num_nonnulls("reviewer_user_id", "reviewer_role") <= 1);
--> statement-breakpoint
-- La strada del lavoro, decisa da `startRun` dal tipo della task.
ALTER TABLE "ai_jobs" ADD COLUMN "work_kind" text DEFAULT 'code' NOT NULL;
--> statement-breakpoint
ALTER TABLE "ai_jobs" ADD CONSTRAINT "ai_jobs_work_kind_chk" CHECK ("work_kind" in ('code', 'analysis'));
--> statement-breakpoint
-- L'esecuzione d'automazione che ha accodato il lavoro (review della 4b, A1): avvio e
-- fine dell'analisi la rimettono in `stubwise.automation_run_id`, così gli eventi che
-- scrivono portano l'origine e la catena delle automazioni (`chainAllows`) si ferma.
ALTER TABLE "ai_jobs" ADD COLUMN "automation_run_id" uuid REFERENCES "automation_runs"("id") ON DELETE SET NULL;
--> statement-breakpoint
-- L'operazione AI `task_analysis`: il suo modello si sceglie come gli altri, e i consumi la nominano.
ALTER TABLE "agent_runs" DROP CONSTRAINT "agent_runs_operation_chk";
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_operation_chk" CHECK (operation in ('triage', 'fix_plan', 'fix_execute', 'pr_review', 'summary', 'backlog_intake', 'backlog_refine', 'commit_summary', 'release_notes', 'docs_nightly', 'docs_generation', 'drive_summary', 'daily_report', 'weekly_brief', 'mail_classify', 'mail_draft', 'meeting_summary', 'automation_step', 'chat', 'claude_chat', 'backlog_merge', 'plugin_smoke', 'credential_test', 'usage_probe', 'support_triage_check', 'server_analysis', 'server_fix_plan', 'mail_reply_judgment', 'product_doc_update', 'closures_backfill', 'mail_reread', 'task_analysis'));
--> statement-breakpoint
ALTER TABLE "ai_model_settings" DROP CONSTRAINT "ai_model_settings_operation_chk";
--> statement-breakpoint
ALTER TABLE "ai_model_settings" ADD CONSTRAINT "ai_model_settings_operation_chk" CHECK (operation in ('triage', 'fix_plan', 'fix_execute', 'pr_review', 'summary', 'backlog_intake', 'backlog_refine', 'commit_summary', 'release_notes', 'docs_nightly', 'docs_generation', 'drive_summary', 'daily_report', 'weekly_brief', 'mail_classify', 'mail_draft', 'meeting_summary', 'automation_step', 'chat', 'claude_chat', 'backlog_merge', 'plugin_smoke', 'credential_test', 'usage_probe', 'support_triage_check', 'server_analysis', 'server_fix_plan', 'mail_reply_judgment', 'product_doc_update', 'closures_backfill', 'mail_reread', 'task_analysis'));
