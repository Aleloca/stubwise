-- Sviluppo prodotti, fetta 5 (piano `docs/plans/2026-12-18-sviluppo-prodotti-5-drive-plan.md`):
-- la cartella Google di un traguardo, creata dal service account dell'istanza
-- dentro una cartella madre di un Drive condiviso (D1–D12).
--
-- Il valore nuovo dell'enum va in uno statement a sé e non si usa in questo
-- batch (CLAUDE.md, «Migrazioni Drizzle»).
ALTER TYPE "automation_effect_kind" ADD VALUE IF NOT EXISTS 'drive_folder_create';
--> statement-breakpoint
-- Il service account dell'istanza (D5): la chiave JSON cifrata (AES-256-GCM,
-- `secrets.ts`), l'email con cui la si mostra, quando e da chi. Le prime tre
-- tutte nulle o tutte valorizzate.
ALTER TABLE "instance_settings" ADD COLUMN "google_sa_key_encrypted" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "google_sa_email" text;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "google_sa_configured_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "google_sa_configured_by" uuid REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_google_sa_chk" CHECK (
	("google_sa_key_encrypted" IS NULL AND "google_sa_email" IS NULL AND "google_sa_configured_at" IS NULL)
	OR ("google_sa_key_encrypted" IS NOT NULL AND "google_sa_email" IS NOT NULL AND "google_sa_configured_at" IS NOT NULL)
);
--> statement-breakpoint
-- La madre del progetto (D2) e il modello delle sottocartelle (D8, S3: un
-- livello, al più 20 nomi; la forma dei nomi la valida il servizio).
ALTER TABLE "projects" ADD COLUMN "drive_parent_folder_id" text;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "drive_parent_folder_name" text;
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "drive_subfolder_template" text[] DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_drive_subfolder_template_chk" CHECK (cardinality("drive_subfolder_template") <= 20);
--> statement-breakpoint
-- Una cartella è la madre di UN progetto solo (review della #228): due PUT
-- concorrenti non la danno a due progetti.
CREATE UNIQUE INDEX "projects_drive_parent_folder_idx" ON "projects" ("drive_parent_folder_id") WHERE "drive_parent_folder_id" IS NOT NULL;
--> statement-breakpoint
-- La cartella del traguardo (D10): una per traguardo, dello stesso progetto
-- (FK composta come per il tipo e il cliente delle task). Eliminare il
-- traguardo slega la cartella, che resta collegata al progetto (S4).
ALTER TABLE "drive_folder_links" ADD COLUMN "milestone_id" uuid;
--> statement-breakpoint
ALTER TABLE "drive_folder_links" ADD CONSTRAINT "drive_folder_links_milestone_fk" FOREIGN KEY ("milestone_id","project_id") REFERENCES "public"."milestones"("id","project_id") ON DELETE SET NULL ("milestone_id") ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "drive_folder_links_milestone_idx" ON "drive_folder_links" ("milestone_id") WHERE "milestone_id" IS NOT NULL;
--> statement-breakpoint
-- Una cartella del service account (S6) non ha casella: si legge con
-- l'account dell'istanza.
ALTER TABLE "drive_folder_links" ADD COLUMN "via_service_account" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "drive_folder_links" ADD CONSTRAINT "drive_folder_links_service_account_chk" CHECK ("via_service_account" = false OR "account_id" IS NULL);
--> statement-breakpoint
-- I file delle sottocartelle dirette di una cartella del service account
-- (S7): la sincronizzazione scende di un livello, e la vista mostra
-- «Analisi / nome file». Null per un file in cima alla cartella.
ALTER TABLE "drive_files" ADD COLUMN "google_subfolder_name" text;
--> statement-breakpoint
-- La creazione idempotente (D11): la riga «in corso» si scrive PRIMA di
-- chiamare Google, e il suo id va nelle `appProperties` della cartella; una
-- sola in corso per traguardo.
CREATE TABLE "drive_folder_creations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
	"milestone_id" uuid NOT NULL,
	"requested_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"via" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"google_folder_id" text,
	"folder_link_id" uuid REFERENCES "drive_folder_links"("id") ON DELETE SET NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	-- Il LEASE della creazione (review della #228): la si aggiorna dopo ogni
	-- chiamata a Google; una `pending` col battito più vecchio di 2 minuti è
	-- abbandonata e si riprende.
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	-- Le sottocartelle del modello create o ritrovate (review della #228):
	-- un collegamento a mano di un altro progetto non le prende.
	"google_subfolder_ids" text[] DEFAULT '{}' NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "drive_folder_creations_via_chk" CHECK ("via" IN ('button', 'automation', 'api')),
	CONSTRAINT "drive_folder_creations_status_chk" CHECK ("status" IN ('pending', 'done', 'failed')),
	CONSTRAINT "drive_folder_creations_milestone_fk" FOREIGN KEY ("milestone_id","project_id") REFERENCES "public"."milestones"("id","project_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX "drive_folder_creations_key_idx" ON "drive_folder_creations" ("idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "drive_folder_creations_pending_idx" ON "drive_folder_creations" ("milestone_id") WHERE "status" = 'pending';
