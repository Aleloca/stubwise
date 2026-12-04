-- Clienti di progetto (4 dic 2026, fetta 2 di clienti e cartelle del Drive;
-- design `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md`, regole
-- `docs/invariants/project-clients.md`). NON sono il committente del progetto
-- (`projects.client_name`): nessun legame. Ogni cliente ha la sua cartella
-- nel Drive (`root_folder_id`), creata dal server nella stessa transazione.
-- `tickets.client_id` e `backlog_items.client_id` hanno una FK COMPOSTA sul
-- progetto: un cliente di un altro progetto non entra, e cancellare un
-- cliente azzera SOLO `client_id` (`ON DELETE SET NULL (client_id)`, PG15+).
CREATE TABLE "project_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"responsible_user_id" uuid,
	"root_folder_id" uuid NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_clients_id_project_unique" UNIQUE("id","project_id")
);
--> statement-breakpoint
ALTER TABLE "project_clients" ADD CONSTRAINT "project_clients_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_clients" ADD CONSTRAINT "project_clients_responsible_user_id_users_id_fk" FOREIGN KEY ("responsible_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_clients" ADD CONSTRAINT "project_clients_root_folder_id_drive_folders_id_fk" FOREIGN KEY ("root_folder_id") REFERENCES "public"."drive_folders"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_clients" ADD CONSTRAINT "project_clients_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_clients_live_name_idx" ON "project_clients" USING btree ("project_id",lower("name")) WHERE "project_clients"."archived_at" IS NULL;
--> statement-breakpoint
CREATE TABLE "project_client_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_client_contacts_kind_chk" CHECK ("project_client_contacts"."kind" in ('email', 'domain')),
	CONSTRAINT "project_client_contacts_value_chk" CHECK ("project_client_contacts"."value" = lower(btrim("project_client_contacts"."value")))
);
--> statement-breakpoint
ALTER TABLE "project_client_contacts" ADD CONSTRAINT "project_client_contacts_client_id_project_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."project_clients"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "project_client_contacts_unique_idx" ON "project_client_contacts" USING btree ("client_id","kind","value");
--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_client_id_project_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."project_clients"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "client_id" uuid;
--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_client_fk" FOREIGN KEY ("client_id","project_id") REFERENCES "public"."project_clients"("id","project_id") ON DELETE SET NULL ("client_id") ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "tickets_client_idx" ON "tickets" USING btree ("client_id") WHERE "tickets"."client_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "backlog_items" ADD COLUMN "client_id" uuid;
--> statement-breakpoint
ALTER TABLE "backlog_items" ADD CONSTRAINT "backlog_items_client_fk" FOREIGN KEY ("client_id","project_id") REFERENCES "public"."project_clients"("id","project_id") ON DELETE SET NULL ("client_id") ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "backlog_items_client_idx" ON "backlog_items" USING btree ("client_id") WHERE "backlog_items"."client_id" IS NOT NULL;
