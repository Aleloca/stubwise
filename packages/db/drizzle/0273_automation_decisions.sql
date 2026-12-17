-- Sviluppo prodotti, fetta 4.2 (piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`):
-- i passi «trova task», «chiedi una decisione», «registra decisione» e
-- «aggiorna task» delle automazioni.
--
-- I valori nuovi degli enum vanno ognuno in uno statement a sé e non si usano
-- in questo batch (CLAUDE.md, «Migrazioni Drizzle»).
ALTER TYPE "automation_effect_kind" ADD VALUE IF NOT EXISTS 'find';
--> statement-breakpoint
ALTER TYPE "automation_effect_kind" ADD VALUE IF NOT EXISTS 'decision';
--> statement-breakpoint
ALTER TYPE "automation_effect_kind" ADD VALUE IF NOT EXISTS 'decision_record';
--> statement-breakpoint
ALTER TYPE "automation_effect_kind" ADD VALUE IF NOT EXISTS 'task_update';
--> statement-breakpoint
-- La richiesta di decisione che un'esecuzione ha aperto (D10): l'origine si
-- deriva a lettura da qui («chiesta dall'automazione …»).
ALTER TABLE "decision_requests" ADD COLUMN "automation_run_id" uuid REFERENCES "automation_runs"("id") ON DELETE SET NULL;
--> statement-breakpoint
-- La decisione che un'esecuzione aspetta (come `waiting_ticket_id`): l'attesa
-- non ha scadenza (P3), la muove solo la sveglia qui sotto.
ALTER TABLE "automation_runs" ADD COLUMN "waiting_decision_id" uuid REFERENCES "decision_requests"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX "automation_runs_waiting_decision_idx" ON "automation_runs" ("waiting_decision_id") WHERE "waiting_decision_id" IS NOT NULL;
--> statement-breakpoint
-- Il registro decisioni accetta le voci scritte da un'automazione (D11).
ALTER TABLE "project_decisions" DROP CONSTRAINT "project_decisions_source_chk";
--> statement-breakpoint
ALTER TABLE "project_decisions" ADD CONSTRAINT "project_decisions_source_chk" CHECK (source in ('ask_user', 'plan_review', 'pulse', 'manual', 'email', 'closure', 'automation'));
--> statement-breakpoint
-- LA SVEGLIA NASCE NEL DB (D10): una richiesta di un'esecuzione che riceve
-- la risposta, viene ritirata o sparisce (la task eliminata la porta via in
-- cascata) mette l'input `event` della decisione nella coda dell'esecuzione.
-- Vale per ogni porta (app, API, MCP) senza che il server tocchi il motore.
-- Se l'esecuzione non c'è più (la stessa cascata), o è già finita (l'esecutore
-- ritira la decisione aperta DOPO averla chiusa), non scrive niente.
CREATE FUNCTION "decision_requests_wake_run"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	r record;
	answered boolean;
BEGIN
	IF TG_OP = 'DELETE' THEN
		r := OLD;
		IF OLD."answered_at" IS NOT NULL OR OLD."withdrawn_at" IS NOT NULL THEN
			RETURN NULL;
		END IF;
		answered := false;
	ELSE
		r := NEW;
		answered := NEW."answered_at" IS NOT NULL;
	END IF;
	IF NOT EXISTS (
		SELECT 1 FROM "automation_runs"
		WHERE "id" = r."automation_run_id" AND "status" NOT IN ('done', 'failed', 'cancelled')
	) THEN
		RETURN NULL;
	END IF;
	INSERT INTO "automation_run_inputs" ("run_id", "input", "by_id")
	VALUES (
		r."automation_run_id",
		jsonb_build_object(
			'kind', 'event',
			'payload', jsonb_build_object(
				'kind', 'decision',
				'decisionId', r."id",
				'arrivata', answered,
				'risposta', CASE
					WHEN NOT answered THEN ''
					WHEN r."answer_option_index" IS NOT NULL THEN coalesce(r."options"[r."answer_option_index" + 1], '')
					ELSE coalesce(r."answer_text", '')
				END,
				'da', CASE WHEN answered THEN coalesce(r."answered_by_user_id"::text, '') ELSE '' END
			)
		),
		CASE WHEN answered THEN r."answered_by_user_id" ELSE NULL END
	);
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "decision_requests_wake_run_upd" AFTER UPDATE ON "decision_requests"
	FOR EACH ROW
	WHEN (NEW."automation_run_id" IS NOT NULL AND (
		(OLD."answered_at" IS NULL AND NEW."answered_at" IS NOT NULL)
		OR (OLD."withdrawn_at" IS NULL AND NEW."withdrawn_at" IS NOT NULL)
	))
	EXECUTE FUNCTION "decision_requests_wake_run"();
--> statement-breakpoint
CREATE TRIGGER "decision_requests_wake_run_del" AFTER DELETE ON "decision_requests"
	FOR EACH ROW WHEN (OLD."automation_run_id" IS NOT NULL)
	EXECUTE FUNCTION "decision_requests_wake_run"();
