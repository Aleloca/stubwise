-- Valori dei campi personalizzati sui TRAGUARDI (Sviluppo prodotti, fetta 1d, 15 dic 2026;
-- piano `docs/plans/2026-12-14-sviluppo-prodotti-1d-traguardi-plan.md`). Solo additiva.
--
-- D1: la stessa tabella della 1c. Una riga è di UNA task O di UN traguardo
-- (CHECK uno e uno solo), con le stesse regole di confermato e bozza. FK
-- composta sul progetto anche per il traguardo, in cascata: un traguardo
-- eliminato porta via i suoi valori e la sua storia.
--
-- Rollback: il server della 1c legge la tabella solo per `ticket_id` (`=` o
-- `IN`), quindi una riga di un traguardo non esce mai; i suoi trigger la
-- ignorano (sotto) e la cascata di una task non la tocca. Innocua.
ALTER TABLE "milestones" ADD CONSTRAINT "milestones_id_project_unique" UNIQUE ("id", "project_id");
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD COLUMN "milestone_id" uuid;
--> statement-breakpoint
ALTER TABLE "custom_field_values" ALTER COLUMN "ticket_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_milestone_field_unique" UNIQUE ("milestone_id", "field_id");
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_one_target_chk" CHECK (num_nonnulls("ticket_id", "milestone_id") = 1);
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_milestone_fk" FOREIGN KEY ("milestone_id","project_id") REFERENCES "public"."milestones"("id","project_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- D5 (decisa da 46): la storia dei CAMPI del traguardo. Un enum suo, nato con
-- il valore che serve: nessun ADD VALUE nel batch. Nome, data e stato si
-- aggiungeranno qui (registro dei rimandi).
CREATE TYPE "public"."milestone_event_kind" AS ENUM('custom_field_changed');
--> statement-breakpoint
CREATE TABLE "milestone_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"milestone_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid,
	"kind" "milestone_event_kind" NOT NULL,
	"payload" jsonb,
	"via_client" text DEFAULT nullif(current_setting('stubwise.via_client', true), ''),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "milestone_events_via_client_chk" CHECK ("via_client" IS NULL OR "via_client" = 'claude_code')
);
--> statement-breakpoint
ALTER TABLE "milestone_events" ADD CONSTRAINT "milestone_events_milestone_fk" FOREIGN KEY ("milestone_id","project_id") REFERENCES "public"."milestones"("id","project_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "milestone_events" ADD CONSTRAINT "milestone_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "milestone_events_milestone_id_created_at_idx" ON "milestone_events" USING btree ("milestone_id","created_at");
--> statement-breakpoint
-- D6: i traguardi non hanno webhook (`milestone.*` non esiste, rimando legato a
-- §I). I trigger della 0267 pubblicano solo le righe delle TASK: la regola è
-- scritta qui, non dedotta dal fatto che la pubblicazione non trovi la task.
CREATE OR REPLACE FUNCTION "custom_field_values_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	r record;
BEGIN
	-- Ogni ramo nomina solo le tabelle di transizione del suo evento.
	IF TG_OP = 'INSERT' THEN
		FOR r IN SELECT DISTINCT n."ticket_id", n."project_id" FROM new_rows n WHERE n."ticket_id" IS NOT NULL AND n."value" IS NOT NULL LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
	ELSIF TG_OP = 'UPDATE' THEN
		FOR r IN
			SELECT DISTINCT n."ticket_id", n."project_id" FROM new_rows n JOIN old_rows o ON o."id" = n."id"
			WHERE n."ticket_id" IS NOT NULL AND n."value" IS DISTINCT FROM o."value"
		LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
	ELSE
		FOR r IN SELECT DISTINCT o."ticket_id", o."project_id" FROM old_rows o WHERE o."ticket_id" IS NOT NULL AND o."value" IS NOT NULL LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
	END IF;
	RETURN NULL;
END;
$$;
