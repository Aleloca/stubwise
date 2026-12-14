-- Valori dei campi personalizzati sulle task (Wilco, fetta 1c, 14 dic 2026;
-- piano `docs/plans/2026-12-14-wilco-1c-valori-plan.md`). Solo additiva: una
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
CREATE FUNCTION "custom_field_values_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_project uuid;
	v_ticket uuid;
	v_code text;
	v_number integer;
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."value" IS NULL THEN RETURN NULL; END IF;
		v_project := NEW."project_id"; v_ticket := NEW."ticket_id";
	ELSIF TG_OP = 'DELETE' THEN
		IF OLD."value" IS NULL THEN RETURN NULL; END IF;
		v_project := OLD."project_id"; v_ticket := OLD."ticket_id";
	ELSE
		IF NEW."value" IS NOT DISTINCT FROM OLD."value" THEN RETURN NULL; END IF;
		v_project := NEW."project_id"; v_ticket := NEW."ticket_id";
	END IF;
	SELECT p."code", t."number" INTO v_code, v_number
	FROM "tickets" t JOIN "projects" p ON p."id" = t."project_id"
	WHERE t."id" = v_ticket;
	IF NOT FOUND THEN RETURN NULL; END IF;
	PERFORM data_publish_event('task.updated', v_project, v_ticket,
		jsonb_build_object('id', v_ticket, 'code', v_code || '-' || v_number, 'changes', jsonb_build_array('customFields')));
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "custom_field_values_data_event" AFTER INSERT OR UPDATE OR DELETE ON "custom_field_values"
	FOR EACH ROW EXECUTE FUNCTION "custom_field_values_data_event"();
