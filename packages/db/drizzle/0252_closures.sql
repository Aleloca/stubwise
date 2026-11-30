-- Chiusure automatiche (docs/plans/2026-11-30-chiusure-automatiche-design.md
-- §4, piano A): una proposta della posta, una task o una richiesta che una
-- fonte (una mail del thread, un rilascio) dice FATTA. Una riga per chiusura:
-- `suggested` è la card «Sembra fatta: chiudere?», `applied` la chiusura
-- (da sola o confermata), `dismissed` «Lascia aperta», `reopened` «Riapri».
-- `previous` tiene lo stato di prima, per «Riapri». Lo scrittore unico è
-- `packages/db/src/closures.ts`.
--
-- Solo additiva: nessun enum Postgres nuovo (`target_kind`, `source` e
-- `state` sono text con CHECK). Il valore `closure.applied` di
-- `notification_kind` sta nella 0253, da sola, e qui non si usa (CLAUDE.md,
-- «Migrazioni Drizzle»). Il CHECK del registro decisioni si allarga a
-- `closure` (la conferma umana di una card): le righe di prima lo passano.
CREATE TABLE "closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_ref" uuid NOT NULL,
	"source_code" text,
	"state" text NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"previous" jsonb,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"reopened_by_user_id" uuid,
	"reopened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "closures_target_kind_chk" CHECK ("closures"."target_kind" IN ('task', 'request', 'email_proposal')),
	CONSTRAINT "closures_source_chk" CHECK ("closures"."source" IN ('email', 'release')),
	CONSTRAINT "closures_state_chk" CHECK ("closures"."state" IN ('suggested', 'applied', 'dismissed', 'reopened'))
);
--> statement-breakpoint
ALTER TABLE "closures" ADD CONSTRAINT "closures_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "closures" ADD CONSTRAINT "closures_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "closures" ADD CONSTRAINT "closures_reopened_by_user_id_users_id_fk" FOREIGN KEY ("reopened_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Una sola card per voce: la seconda fonte si unisce alla prima.
CREATE UNIQUE INDEX "closures_suggested_target_idx" ON "closures" USING btree ("target_kind","target_id") WHERE "closures"."state" = 'suggested';
--> statement-breakpoint
CREATE INDEX "closures_project_state_created_idx" ON "closures" USING btree ("project_id","state","created_at");
--> statement-breakpoint
CREATE INDEX "closures_target_idx" ON "closures" USING btree ("target_kind","target_id");
--> statement-breakpoint
ALTER TABLE "project_decisions" DROP CONSTRAINT "project_decisions_source_chk";
--> statement-breakpoint
ALTER TABLE "project_decisions" ADD CONSTRAINT "project_decisions_source_chk" CHECK ("source" in ('ask_user', 'plan_review', 'pulse', 'manual', 'email', 'closure'));
