-- «Accedi con Stubwise» (sviluppo prodotti, fetta 6, 17 dic 2026; piano
-- `docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`). OAuth 2.0
-- authorization code + PKCE per le app esterne CONFIDENZIALI: l'admin
-- d'istanza registra l'app (nome, URL di ritorno esatti, progetti ammessi,
-- segreto), la persona acconsente una volta, il token agisce come lei con i
-- suoi permessi, solo nei progetti ammessi e consentiti, senza permessi
-- d'istanza. Solo hash di segreti, codici e token (`hashServerKey`). Le app
-- non si eliminano (D4): la storia deve poterne dire il nome.
CREATE TABLE "oauth_apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"client_id" text NOT NULL UNIQUE,
	"secret_hash" text NOT NULL UNIQUE,
	"redirect_uris" text[] NOT NULL,
	"rate_limit_per_minute" integer DEFAULT 600 NOT NULL,
	"disabled_at" timestamp with time zone,
	"secret_rotated_at" timestamp with time zone,
	"created_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_apps_name_chk" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
	CONSTRAINT "oauth_apps_redirect_uris_chk" CHECK (cardinality("redirect_uris") BETWEEN 1 AND 5),
	CONSTRAINT "oauth_apps_rate_limit_chk" CHECK ("rate_limit_per_minute" BETWEEN 1 AND 6000)
);
--> statement-breakpoint
-- Il nome è unico fra le app attive: due «App di esempio» nella storia non si distinguerebbero.
CREATE UNIQUE INDEX "oauth_apps_active_name_idx" ON "oauth_apps" (lower(btrim("name"))) WHERE "disabled_at" IS NULL;
--> statement-breakpoint
-- I progetti ammessi (almeno uno: lo controlla il servizio, D2).
CREATE TABLE "oauth_app_projects" (
	"app_id" uuid NOT NULL REFERENCES "oauth_apps"("id") ON DELETE CASCADE,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
	CONSTRAINT "oauth_app_projects_pk" PRIMARY KEY ("app_id", "project_id")
);
--> statement-breakpoint
CREATE INDEX "oauth_app_projects_project_idx" ON "oauth_app_projects" ("project_id");
--> statement-breakpoint
-- Il consenso di una persona a un'app, una volta sola: ricorda i progetti
-- consentiti. Lo scope di una richiesta è `progetti dell'app ∩ consentiti`.
CREATE TABLE "oauth_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"app_id" uuid NOT NULL REFERENCES "oauth_apps"("id") ON DELETE CASCADE,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"project_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_grants_live_idx" ON "oauth_grants" ("app_id", "user_id") WHERE "revoked_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "oauth_grants_user_idx" ON "oauth_grants" ("user_id");
--> statement-breakpoint
-- Il codice monouso dell'autorizzazione: 2 minuti, legato a challenge, URI e app
-- (lo stampo è `desktop_handoffs`).
CREATE TABLE "oauth_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"app_id" uuid NOT NULL REFERENCES "oauth_apps"("id") ON DELETE CASCADE,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"grant_id" uuid NOT NULL REFERENCES "oauth_grants"("id") ON DELETE CASCADE,
	"code_hash" text NOT NULL UNIQUE,
	"code_challenge" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "oauth_codes_user_idx" ON "oauth_codes" ("user_id");
--> statement-breakpoint
-- Accesso (1 ora) e refresh (30 giorni senza uso, a rotazione). Una FAMIGLIA
-- nasce a ogni scambio di un codice; il riuso di un refresh già usato la revoca
-- intera (D6).
CREATE TABLE "oauth_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL REFERENCES "oauth_grants"("id") ON DELETE CASCADE,
	"family_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_tokens_kind_chk" CHECK ("kind" IN ('access', 'refresh')),
	CONSTRAINT "oauth_tokens_used_chk" CHECK ("used_at" IS NULL OR "kind" = 'refresh')
);
--> statement-breakpoint
CREATE INDEX "oauth_tokens_grant_idx" ON "oauth_tokens" ("grant_id");
--> statement-breakpoint
CREATE INDEX "oauth_tokens_family_idx" ON "oauth_tokens" ("family_id");
--> statement-breakpoint
-- «via <app>» (D1), sulle sei tabelle di `via_client` (0237 e 0268): una colonna NUOVA, non un valore nuovo di `via_client`. Un
-- server vecchio in rollback la ignora; un `via_client = 'oauth:…'` lo
-- manderebbe in 500 sulla storia, e il registro è append-only. DEFAULT dalla
-- variabile di transazione `stubwise.via_oauth_app_id`, che SOLO il server
-- imposta per una richiesta col token di un'app. Nessuna FK: le app non si
-- eliminano, e il nome si deriva a lettura.
ALTER TABLE "comments" ADD COLUMN "via_oauth_app_id" uuid DEFAULT nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid;
--> statement-breakpoint
ALTER TABLE "ticket_events" ADD COLUMN "via_oauth_app_id" uuid DEFAULT nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid;
--> statement-breakpoint
ALTER TABLE "decision_requests" ADD COLUMN "via_oauth_app_id" uuid DEFAULT nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid;
--> statement-breakpoint
ALTER TABLE "project_decisions" ADD COLUMN "via_oauth_app_id" uuid DEFAULT nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid;
--> statement-breakpoint
ALTER TABLE "change_log" ADD COLUMN "via_oauth_app_id" uuid DEFAULT nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid;
--> statement-breakpoint
ALTER TABLE "milestone_events" ADD COLUMN "via_oauth_app_id" uuid DEFAULT nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid;
--> statement-breakpoint
-- La colonna nuova entra nella tupla che un UPDATE annidato (l'azione di una
-- FK) non può cambiare, come `via_client` nella 0237.
CREATE OR REPLACE FUNCTION "change_log_append_only"() RETURNS trigger AS $$
BEGIN
	IF TG_OP = 'UPDATE'
		AND pg_trigger_depth() > 1
		AND (NEW."id", NEW."at", NEW."actor_email", NEW."actor_kind", NEW."type", NEW."subject_kind", NEW."subject_id", NEW."data", NEW."via_claude_action_id", NEW."undo_of_action_id", NEW."via_client", NEW."via_oauth_app_id")
			IS NOT DISTINCT FROM (OLD."id", OLD."at", OLD."actor_email", OLD."actor_kind", OLD."type", OLD."subject_kind", OLD."subject_id", OLD."data", OLD."via_claude_action_id", OLD."undo_of_action_id", OLD."via_client", OLD."via_oauth_app_id")
		AND (NEW."actor_user_id" IS NOT DISTINCT FROM OLD."actor_user_id" OR NEW."actor_user_id" IS NULL)
		AND (NEW."project_id" IS NOT DISTINCT FROM OLD."project_id" OR NEW."project_id" IS NULL)
	THEN
		RETURN NEW;
	END IF;
	RAISE EXCEPTION 'change_log is append-only (%)', TG_OP;
END;
$$ LANGUAGE plpgsql;
