-- Valori dei campi personalizzati sulle task (Sviluppo prodotti, fetta 1c, 14 dic 2026;
-- piano `docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`). Solo additiva: una
-- tabella nuova, due UNIQUE (id, project_id) per le FK composte, un valore
-- nuovo dell'enum della storia (statement a sé, mai usato nel batch) e il
-- trigger dei webhook.
--
-- Una riga per (task, campo) con DUE posti (D1): il valore CONFERMATO
-- (`value`) e la BOZZA (`draft_*`), che non lo sostituisce finché qualcuno non
-- la conferma. Il valore è JSON, validato dal servizio contro la definizione
-- (`checkCustomFieldValue` di `@stubwise/shared`), non dal DB.
--
-- FK COMPOSTE sul progetto (D9): una task e un campo dello stesso progetto.
-- Chi aggiungerà lo spostamento di progetto di una task cancella i suoi valori
-- nello stesso UPDATE; senza, la FK lo ferma. Che il campo sia del TIPO della
-- task lo controlla il servizio: il tipo cambia, i valori restano (D4).
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_id_project_unique" UNIQUE ("id", "project_id");
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_id_project_unique" UNIQUE ("id", "project_id");
--> statement-breakpoint
CREATE TABLE "custom_field_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"value" jsonb,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone,
	"draft_value" jsonb,
	"draft_meta" jsonb,
	"draft_by_user_id" uuid,
	"draft_at" timestamp with time zone,
	CONSTRAINT "custom_field_values_ticket_field_unique" UNIQUE ("ticket_id", "field_id"),
	CONSTRAINT "custom_field_values_not_empty_chk" CHECK ("value" IS NOT NULL OR "draft_value" IS NOT NULL),
	CONSTRAINT "custom_field_values_value_chk" CHECK (("value" IS NULL) = ("updated_at" IS NULL)),
	CONSTRAINT "custom_field_values_draft_chk" CHECK (("draft_value" IS NULL) = ("draft_meta" IS NULL) AND ("draft_value" IS NULL) = ("draft_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_ticket_fk" FOREIGN KEY ("ticket_id","project_id") REFERENCES "public"."tickets"("id","project_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_field_fk" FOREIGN KEY ("field_id","project_id") REFERENCES "public"."custom_fields"("id","project_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_draft_by_user_id_users_id_fk" FOREIGN KEY ("draft_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "custom_field_values_field_idx" ON "custom_field_values" USING btree ("field_id");
--> statement-breakpoint
ALTER TYPE "ticket_event_kind" ADD VALUE IF NOT EXISTS 'custom_field_changed';
--> statement-breakpoint
-- Webhook (D11, decisa da 46): `task.updated` con `changes = ["customFields"]`
-- SOLO quando cambia il valore CONFERMATO. Scrivere o scartare una bozza non
-- emette niente: chi riceve non sente rumore per dati che nessuno ha
-- confermato. Nella cascata di una task (o del progetto) la task non c'è più:
-- niente evento (il `task.deleted` lo fa già il trigger delle task).
--
-- UN evento per task e per transazione (review della #217, B2): trigger per
-- ISTRUZIONE con le tabelle di transizione (una patch di N chiavi è un evento,
-- non N), e una task che ha già il suo `customFields` in questa transazione
-- (`txid`) non ne fa un altro. Le tabelle di transizione vogliono un trigger
-- per evento: tre trigger, una funzione.
CREATE FUNCTION "custom_field_values_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	r record;
BEGIN
	-- Ogni ramo nomina solo le tabelle di transizione del suo evento.
	IF TG_OP = 'INSERT' THEN
		FOR r IN SELECT DISTINCT n."ticket_id", n."project_id" FROM new_rows n WHERE n."value" IS NOT NULL LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
	ELSIF TG_OP = 'UPDATE' THEN
		FOR r IN
			SELECT DISTINCT n."ticket_id", n."project_id" FROM new_rows n JOIN old_rows o ON o."id" = n."id"
			WHERE n."value" IS DISTINCT FROM o."value"
		LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
	ELSE
		FOR r IN SELECT DISTINCT o."ticket_id", o."project_id" FROM old_rows o WHERE o."value" IS NOT NULL LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- La pubblicazione di una task: tace se la task non c'è più (cascata) o se ha
-- già il suo `customFields` in questa transazione.
CREATE FUNCTION "custom_field_values_publish"(p_ticket uuid, p_project uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	v_code text;
	v_number integer;
BEGIN
	SELECT p."code", t."number" INTO v_code, v_number
	FROM "tickets" t JOIN "projects" p ON p."id" = t."project_id"
	WHERE t."id" = p_ticket;
	IF NOT FOUND THEN RETURN; END IF;
	IF EXISTS (
		SELECT 1 FROM "data_events" e
		-- `dispatched_at IS NULL` fa entrare nell'indice parziale `data_events_pending_idx` (review della
		-- #217, N3): le righe della transazione in corso non sono mai smistate, la logica non cambia.
		WHERE e."dispatched_at" IS NULL AND e."object_id" = p_ticket AND e."type" = 'task.updated' AND e."txid" = txid_current()
			AND e."payload" -> 'changes' = '["customFields"]'::jsonb
	) THEN
		RETURN;
	END IF;
	PERFORM data_publish_event('task.updated', p_project, p_ticket,
		jsonb_build_object('id', p_ticket, 'code', v_code || '-' || v_number, 'changes', jsonb_build_array('customFields')));
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "custom_field_values_data_event_ins" AFTER INSERT ON "custom_field_values"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "custom_field_values_data_event"();
--> statement-breakpoint
CREATE TRIGGER "custom_field_values_data_event_upd" AFTER UPDATE ON "custom_field_values"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "custom_field_values_data_event"();
--> statement-breakpoint
CREATE TRIGGER "custom_field_values_data_event_del" AFTER DELETE ON "custom_field_values"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "custom_field_values_data_event"();
--> statement-breakpoint
-- La funzione dei webhook delle task (0265) con `customFields` quando cambia il
-- tipo e la task ha valori confermati (review della #217, B3).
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
