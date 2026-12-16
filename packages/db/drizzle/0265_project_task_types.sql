-- Tipi di task per progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026; piano
-- `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`). Solo additiva: una
-- tabella nuova, una colonna nullable su `tickets`, un trigger, e la funzione
-- dei webhook che lista anche il campo nuovo.
--
-- Un tipo di progetto è un sottotipo dell'«attività»: vale SOLO con
-- `tickets.type = 'task'`. Non è un CHECK: il triage, la PATCH di
-- `/api/tickets`, la pipeline e l'intake riscrivono `type` senza sapere del
-- tipo, e un CHECK li farebbe fallire. Il trigger `tickets_task_type` AZZERA
-- il tipo quando `type` non è `task` (anche `review`, che l'app mostra come
-- attività). Le rotte danno 400 prima, per chi scrive i due insieme.
--
-- FK COMPOSTA `(task_type_id, project_id)` come `client_id` (0258): un tipo di
-- un altro progetto non entra, e chi sposta una task di progetto azzera il tipo
-- nello stesso UPDATE. Un tipo non si elimina (si archivia, decisione del 14
-- dic 2026): `ON DELETE SET NULL (task_type_id)` è solo la rete.
CREATE TABLE "project_task_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_task_types_id_project_unique" UNIQUE("id","project_id"),
	CONSTRAINT "project_task_types_name_chk" CHECK (btrim("name") <> '' AND char_length("name") <= 80)
);
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD CONSTRAINT "project_task_types_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_task_types" ADD CONSTRAINT "project_task_types_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_task_types_live_name_idx" ON "project_task_types" USING btree ("project_id",lower("name")) WHERE "project_task_types"."archived_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "task_type_id" uuid;
--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_task_type_fk" FOREIGN KEY ("task_type_id","project_id") REFERENCES "public"."project_task_types"("id","project_id") ON DELETE SET NULL ("task_type_id") ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "tickets_task_type_idx" ON "tickets" USING btree ("task_type_id") WHERE "tickets"."task_type_id" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION "tickets_task_type"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."type" <> 'task' THEN
		NEW."task_type_id" := NULL;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "tickets_task_type" BEFORE INSERT OR UPDATE OF "type", "task_type_id" ON "tickets"
	FOR EACH ROW EXECUTE FUNCTION "tickets_task_type"();
--> statement-breakpoint
-- Un filtro salvato si può raggruppare per tipo di task (`taskType`).
ALTER TABLE "task_filters" DROP CONSTRAINT "task_filters_group_by_chk";
--> statement-breakpoint
ALTER TABLE "task_filters" ADD CONSTRAINT "task_filters_group_by_chk" CHECK (
	"group_by" IN ('none', 'status', 'assignee', 'department', 'milestone', 'week', 'project', 'taskType')
);
--> statement-breakpoint
-- La funzione dei webhook (0260) con il campo pubblico nuovo: `taskType`.
-- Task. I campi PUBBLICI stanno in UNA lista, qui, coi nomi di `taskViewSchema`
-- in `changes`: un campo pubblico nuovo si aggiunge qui, o i suoi cambi non escono.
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
	IF NEW."closed_at" IS DISTINCT FROM OLD."closed_at" THEN v_changes := v_changes || 'closedAt'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NEW;
	END IF;
	PERFORM data_publish_event('task.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'code', v_code || '-' || NEW."number", 'changes', to_jsonb(v_changes)));
	RETURN NEW;
END;
$$;
