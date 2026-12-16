-- sviluppo prodotti, fetta 2 (15 dic 2026, piano docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md):
-- la data di inizio delle task (D9) e il BLOCCO VERO (D1–D6, C1).
--
-- La data di inizio: una DATA come la scadenza, mai dopo di lei.
ALTER TABLE "tickets" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_start_before_due_chk" CHECK ("start_date" IS NULL OR "due_date" IS NULL OR "start_date" <= "due_date");--> statement-breakpoint
-- Un solo padre per task (D6): il blocco ereditato segue UNA catena.
CREATE UNIQUE INDEX "ticket_links_one_parent" ON "ticket_links" ("target_ticket_id") WHERE "kind" = 'parent';--> statement-breakpoint
-- Un lavoro di Claude fermo perché la task è bloccata (D5, C3). In uno statement a sé:
-- il valore non si usa in questo batch.
ALTER TYPE "held_reason" ADD VALUE IF NOT EXISTS 'blocked';--> statement-breakpoint
-- Il primo bloccante APERTO di una task (D2): suo o di un antenato (catena dei `parent`),
-- prima i diretti, poi l'antenato più vicino; `via_id` è l'antenato (null se diretto).
-- Un bloccante è aperto se la sua famiglia non è `closed` (ogni chiusura sblocca).
CREATE FUNCTION "stubwise_open_blocker_of"(p_ticket uuid) RETURNS TABLE("blocker_id" uuid, "via_id" uuid)
LANGUAGE sql STABLE AS $$
	WITH RECURSIVE chain(id, depth) AS (
		SELECT p_ticket, 0
		UNION ALL
		SELECT l."source_ticket_id", c.depth + 1
		FROM chain c JOIN "ticket_links" l ON l."kind" = 'parent' AND l."target_ticket_id" = c.id
		WHERE c.depth < 50
	)
	SELECT b."id", CASE WHEN c.depth = 0 THEN NULL ELSE c.id END
	FROM chain c
	JOIN "ticket_links" l ON l."kind" = 'blocks' AND l."target_ticket_id" = c.id
	JOIN "tickets" b ON b."id" = l."source_ticket_id"
	JOIN "project_statuses" s ON s."id" = b."status_id"
	WHERE s."family" <> 'closed'
	ORDER BY c.depth, b."number"
	LIMIT 1
$$;--> statement-breakpoint
-- L'AUTORITÀ del blocco (D3, corretto da C1): AFTER UPDATE per riga, senza lista di colonne,
-- così vede lo `status_id` FINALE (dopo `tickets_state` e ogni altro BEFORE, anche quando
-- lo statement non nomina la colonna: il cambio di progetto). Una task con un bloccante
-- aperto non ENTRA in una famiglia `active` o `closed` da un'altra famiglia (D1). Salta solo
-- con `stubwise.block_check = 'off'` nella transazione, impostata da un elenco CHIUSO di
-- scrittori di fatti (D4, test sul sorgente).
CREATE FUNCTION "tickets_open_blocker"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_old text;
	v_new text;
	v_blocker uuid;
BEGIN
	IF NEW."status_id" IS NOT DISTINCT FROM OLD."status_id" THEN RETURN NULL; END IF;
	IF current_setting('stubwise.block_check', true) = 'off' THEN RETURN NULL; END IF;
	SELECT s."family" INTO v_old FROM "project_statuses" s WHERE s."id" = OLD."status_id";
	SELECT s."family" INTO v_new FROM "project_statuses" s WHERE s."id" = NEW."status_id";
	IF v_new NOT IN ('active', 'closed') OR v_new IS NOT DISTINCT FROM v_old THEN RETURN NULL; END IF;
	SELECT o."blocker_id" INTO v_blocker FROM stubwise_open_blocker_of(NEW."id") o;
	IF v_blocker IS NOT NULL THEN
		RAISE EXCEPTION 'blocked_by_open' USING ERRCODE = 'SW409', DETAIL = v_blocker::text;
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "tickets_open_blocker" AFTER UPDATE ON "tickets"
	FOR EACH ROW EXECUTE FUNCTION "tickets_open_blocker"();--> statement-breakpoint
-- I webhook delle task (D9): `startDate` fra i campi pubblici.
CREATE OR REPLACE FUNCTION "tickets_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_code text;
	v_changes text[] := '{}';
BEGIN
	IF TG_OP = 'DELETE' THEN
		-- Nella cancellazione a cascata del progetto la riga del progetto può non esserci più.
		SELECT p."code" INTO v_code FROM "projects" p WHERE p."id" = OLD."project_id";
		-- `requestedByUserId` (review della fetta 3): la consegna lo usa per la regola di
		-- `visibleTasksCondition` (tickets.view_all O richiedente) e non lo manda mai.
		PERFORM data_publish_event('task.deleted', OLD."project_id", OLD."id",
			jsonb_build_object('id', OLD."id", 'code', v_code || '-' || OLD."number", 'title', OLD."title",
				'requestedByUserId', OLD."requested_by_user_id"));
		RETURN OLD;
	END IF;
	SELECT p."code" INTO v_code FROM "projects" p WHERE p."id" = NEW."project_id";
	IF TG_OP = 'INSERT' THEN
		PERFORM data_publish_event('task.created', NEW."project_id", NEW."id",
			jsonb_build_object('id', NEW."id", 'code', v_code || '-' || NEW."number"));
		RETURN NEW;
	END IF;
	IF NEW."title" IS DISTINCT FROM OLD."title" THEN v_changes := v_changes || 'title'::text; END IF;
	IF NEW."body" IS DISTINCT FROM OLD."body" THEN v_changes := v_changes || 'description'::text; END IF;
	IF NEW."type" IS DISTINCT FROM OLD."type" THEN v_changes := v_changes || 'type'::text; END IF;
	IF NEW."priority" IS DISTINCT FROM OLD."priority" THEN v_changes := v_changes || 'priority'::text; END IF;
	IF NEW."status_id" IS DISTINCT FROM OLD."status_id" THEN v_changes := v_changes || 'statusId'::text; END IF;
	IF NEW."assignee_id" IS DISTINCT FROM OLD."assignee_id" THEN v_changes := v_changes || 'assigneeId'::text; END IF;
	IF NEW."planned_week" IS DISTINCT FROM OLD."planned_week" THEN v_changes := v_changes || 'plannedWeek'::text; END IF;
	IF NEW."due_date" IS DISTINCT FROM OLD."due_date" THEN v_changes := v_changes || 'dueDate'::text; END IF;
	IF NEW."start_date" IS DISTINCT FROM OLD."start_date" THEN v_changes := v_changes || 'startDate'::text; END IF;
	IF NEW."department_id" IS DISTINCT FROM OLD."department_id" THEN v_changes := v_changes || 'departmentId'::text; END IF;
	IF NEW."milestone_id" IS DISTINCT FROM OLD."milestone_id" THEN v_changes := v_changes || 'milestoneId'::text; END IF;
	IF NEW."labels" IS DISTINCT FROM OLD."labels" THEN v_changes := v_changes || 'labels'::text; END IF;
	IF NEW."effort" IS DISTINCT FROM OLD."effort" THEN v_changes := v_changes || 'size'::text; END IF;
	IF NEW."client_id" IS DISTINCT FROM OLD."client_id" THEN v_changes := v_changes || 'client'::text; END IF;
	IF NEW."task_type_id" IS DISTINCT FROM OLD."task_type_id" THEN v_changes := v_changes || 'taskType'::text; END IF;
	-- sviluppo prodotti, fetta 1c (review della #217, B3, decisione di 46): col tipo cambiano i valori VISIBILI dei
	-- campi (D4), se la task ne ha. L'archivio di campi e gruppi non fa evento (limite nell'invariante).
	IF NEW."task_type_id" IS DISTINCT FROM OLD."task_type_id"
		AND EXISTS (SELECT 1 FROM "custom_field_values" v WHERE v."ticket_id" = NEW."id" AND v."value" IS NOT NULL) THEN
		v_changes := v_changes || 'customFields'::text;
	END IF;
	IF NEW."closed_at" IS DISTINCT FROM OLD."closed_at" THEN v_changes := v_changes || 'closedAt'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NEW;
	END IF;
	PERFORM data_publish_event('task.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'code', v_code || '-' || NEW."number", 'changes', to_jsonb(v_changes)));
	RETURN NEW;
END;
$$;
