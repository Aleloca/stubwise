-- Cartelle del Drive (4 dic 2026, fetta 1 di clienti e cartelle del Drive;
-- design `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md`).
-- Le cartelle NATIVE del Drive di un progetto: non sono le cartelle Google
-- collegate (`drive_folder_links`). Non si cancellano mai (lapide), quindi
-- `drive_files.folder_id` e `parent_id` non hanno ON DELETE. `client_id` non
-- ha FK: la aggiunge la fetta 2 con `project_clients`.
-- Il nome di un file CARICATO diventa unico per CARTELLA (decisione del
-- maintainer del 4 dic 2026), non più per progetto. Nessun backfill: i file di
-- oggi restano alla radice (`folder_id` null), e la radice conta come UNA
-- cartella nell'indice (coalesce sull'uuid zero), quindi per loro non cambia
-- nulla. Regole: `docs/invariants/drive.md`, «Le cartelle».
CREATE TABLE "drive_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"client_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid
);
--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_parent_id_drive_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."drive_folders"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "drive_folders_live_name_idx" ON "drive_folders" USING btree ("project_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name")) WHERE "drive_folders"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "drive_folders_project_parent_idx" ON "drive_folders" USING btree ("project_id","parent_id") WHERE "drive_folders"."deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "drive_files" ADD COLUMN "folder_id" uuid;
--> statement-breakpoint
ALTER TABLE "drive_files" ADD CONSTRAINT "drive_files_folder_id_drive_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."drive_folders"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "drive_files_folder_idx" ON "drive_files" USING btree ("folder_id") WHERE "drive_files"."folder_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "drive_files" ADD CONSTRAINT "drive_files_folder_upload_chk" CHECK ("drive_files"."folder_id" IS NULL OR "drive_files"."source" = 'upload');
--> statement-breakpoint
DROP INDEX "drive_files_live_name_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX "drive_files_live_name_idx" ON "drive_files" USING btree ("project_id",coalesce("folder_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name")) WHERE "drive_files"."deleted_at" IS NULL AND "drive_files"."source" = 'upload';
