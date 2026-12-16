-- Definizioni dei campi personalizzati (Sviluppo prodotti, fetta 1b, 14 dic 2026; piano
-- `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`). Solo additiva: due tabelle.
-- I VALORI non ci sono (1c): i campi hanno un id stabile a cui punteranno, e
-- non si eliminano mai (si archiviano), come le opzioni delle scelte dentro
-- `config` (gli id non si riusano).
--
-- Un gruppo si attacca ai traguardi del progetto (`milestone`) o a un tipo di
-- task del progetto (`task_type`, FK COMPOSTA sul progetto come in 0265). Il
-- bersaglio non cambia (lo tiene il servizio). Il nome è unico fra i gruppi
-- VIVI dello stesso bersaglio. La chiave di un campo è unica fra i campi VIVI
-- dello stesso BERSAGLIO: il bersaglio sta sul gruppo, quindi non c'è un
-- indice che la tenga; la tiene il servizio sotto un lock per bersaglio (il
-- lock È il vincolo, `docs/invariants/custom-fields.md`).
--
-- Le FK verso i tipi e i gruppi sono NO ACTION (non RESTRICT): eliminare un
-- progetto porta via tipi, gruppi e campi nello stesso statement.
CREATE TABLE "custom_field_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"applies_to" text NOT NULL,
	"task_type_id" uuid,
	"position" integer NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_field_groups_id_project_unique" UNIQUE("id","project_id"),
	CONSTRAINT "custom_field_groups_name_chk" CHECK (btrim("name") <> '' AND char_length("name") <= 80),
	CONSTRAINT "custom_field_groups_applies_to_chk" CHECK ("applies_to" IN ('milestone', 'task_type')),
	CONSTRAINT "custom_field_groups_target_chk" CHECK (("applies_to" = 'task_type') = ("task_type_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "custom_field_groups" ADD CONSTRAINT "custom_field_groups_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_field_groups" ADD CONSTRAINT "custom_field_groups_task_type_fk" FOREIGN KEY ("task_type_id","project_id") REFERENCES "public"."project_task_types"("id","project_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_field_groups" ADD CONSTRAINT "custom_field_groups_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "custom_field_groups_live_name_idx" ON "custom_field_groups" USING btree ("project_id","applies_to",coalesce("task_type_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name")) WHERE "custom_field_groups"."archived_at" IS NULL;
--> statement-breakpoint
CREATE TABLE "custom_fields" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"position" integer NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "custom_fields_key_chk" CHECK ("key" ~ '^[a-z][a-z0-9_]{0,62}$'),
	CONSTRAINT "custom_fields_label_chk" CHECK (btrim("label") <> '' AND char_length("label") <= 80),
	CONSTRAINT "custom_fields_type_chk" CHECK ("type" IN ('text', 'long_text', 'number', 'currency', 'date', 'boolean', 'choice', 'multi_choice', 'link'))
);
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_group_fk" FOREIGN KEY ("group_id","project_id") REFERENCES "public"."custom_field_groups"("id","project_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "custom_fields_group_idx" ON "custom_fields" USING btree ("group_id");
