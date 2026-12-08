-- Chiavi API (fetta 1 di «API pubbliche», 7 dic 2026; design
-- `docs/plans/2026-12-07-api-pubbliche-design.md`, piano
-- `docs/plans/2026-12-07-api-pubbliche-piano-1-chiavi.md`). Una chiave non è
-- di nessuno: ha dietro un UTENTE DI SERVIZIO (`users.is_api_key`, NON
-- `is_agent`), un perimetro (alcuni progetti o «tutti», anche futuri) e un
-- ruolo di progetto. Il perimetro è la terza fonte (`api_key`) della vista
-- `project_access`: visibilità e permessi la vedono senza un ramo parallelo,
-- e chi legge PERSONE dalla vista la esclude con `projectAccessRowCounts`.
ALTER TABLE "users" ADD COLUMN "is_api_key" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"service_user_id" uuid NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE RESTRICT,
	-- Solo l'hash (`hashServerKey`), come i PAT: il segreto esce una volta.
	"token_hash" text NOT NULL UNIQUE,
	-- «Tutti i progetti», anche quelli creati dopo: un flag, non un elenco copiato.
	"all_projects" boolean DEFAULT false NOT NULL,
	-- Una chiave VIVA ha sempre il suo ruolo (CHECK sotto); una revocata non
	-- tiene in ostaggio il ruolo: eliminarlo la lascia senza (review della #194).
	-- Il nome del ruolo di allora resta nelle voci del registro.
	"project_role_id" uuid REFERENCES "roles"("id") ON DELETE SET NULL,
	-- La SCELTA del ruolo d'istanza (null = nessuno); quello che vale sta su
	-- `users.instance_role_id` dell'utente di servizio (`api_key_base` per null,
	-- e per una chiave revocata).
	"instance_role_id" uuid REFERENCES "roles"("id") ON DELETE SET NULL,
	"rate_limit_per_minute" integer DEFAULT 600 NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_keys_name_chk" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
	CONSTRAINT "api_keys_rate_limit_chk" CHECK ("rate_limit_per_minute" BETWEEN 1 AND 6000),
	CONSTRAINT "api_keys_live_role_chk" CHECK ("revoked_at" IS NOT NULL OR "project_role_id" IS NOT NULL)
);
--> statement-breakpoint
-- Vuota quando `all_projects`.
CREATE TABLE "api_key_projects" (
	"api_key_id" uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
	"project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
	CONSTRAINT "api_key_projects_pk" PRIMARY KEY ("api_key_id", "project_id")
);
--> statement-breakpoint
CREATE INDEX "api_key_projects_project_idx" ON "api_key_projects" ("project_id");
--> statement-breakpoint
-- La stessa difesa di `project_members_role_scope` (0097), sulle due colonne.
CREATE FUNCTION "api_keys_role_scope"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."project_role_id" IS NOT NULL
		AND (SELECT "scope" FROM "roles" WHERE "id" = NEW."project_role_id") IS DISTINCT FROM 'project' THEN
		RAISE EXCEPTION 'il ruolo % non è un ruolo di progetto', NEW."project_role_id"
			USING ERRCODE = 'check_violation';
	END IF;
	IF NEW."instance_role_id" IS NOT NULL
		AND (SELECT "scope" FROM "roles" WHERE "id" = NEW."instance_role_id") IS DISTINCT FROM 'instance' THEN
		RAISE EXCEPTION 'il ruolo % non è un ruolo d''istanza', NEW."instance_role_id"
			USING ERRCODE = 'check_violation';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "api_keys_role_scope" BEFORE INSERT OR UPDATE OF "project_role_id", "instance_role_id" ON "api_keys"
	FOR EACH ROW EXECUTE FUNCTION "api_keys_role_scope"();
--> statement-breakpoint
-- Il ruolo d'istanza di SISTEMA, vuoto, delle chiavi senza permessi
-- d'istanza (`users.instance_role_id` è NOT NULL). Nascosto dall'elenco dei
-- ruoli, non assegnabile a una persona, non modificabile (il server).
INSERT INTO "roles" ("name", "scope", "permissions", "preset_key")
VALUES ('Stubwise API key (no instance permissions)', 'instance', '{}', 'api_key_base')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Un utente di servizio non entra nel reparto di ripiego (0109): i permessi
-- di reparto si sommerebbero al ruolo della chiave.
CREATE OR REPLACE FUNCTION users_default_department() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."is_api_key" THEN
		RETURN NULL;
	END IF;
	INSERT INTO "department_members" ("department_id", "user_id", "position")
	SELECT "id", NEW."id", 0 FROM "departments" WHERE "is_default"
	ON CONFLICT DO NOTHING;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- La terza fonte: `api_key`, una riga per progetto del perimetro di ogni
-- chiave VIVA (la revocata sparisce dalla richiesta dopo). La scadenza non è
-- qui: la guarda l'autenticazione. Colonne identiche a quelle della 0239.
CREATE OR REPLACE VIEW "project_access" AS
	SELECT pm."project_id", pm."user_id", pm."role_id", 'member'::text AS "source", NULL::uuid AS "workspace_id"
	FROM "project_members" pm
	UNION ALL
	SELECT wp."project_id", wm."user_id", wm."role_id", 'workspace'::text AS "source", wm."workspace_id"
	FROM "workspace_members" wm
	JOIN "workspace_projects" wp ON wp."workspace_id" = wm."workspace_id"
	UNION ALL
	SELECT akp."project_id", ak."service_user_id", ak."project_role_id", 'api_key'::text AS "source", NULL::uuid AS "workspace_id"
	FROM "api_keys" ak
	JOIN "api_key_projects" akp ON akp."api_key_id" = ak."id"
	WHERE NOT ak."all_projects" AND ak."revoked_at" IS NULL
	UNION ALL
	SELECT p."id", ak."service_user_id", ak."project_role_id", 'api_key'::text AS "source", NULL::uuid AS "workspace_id"
	FROM "api_keys" ak
	CROSS JOIN "projects" p
	WHERE ak."all_projects" AND ak."revoked_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "change_log" DROP CONSTRAINT "change_log_actor_kind_chk";
--> statement-breakpoint
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_actor_kind_chk" CHECK ("actor_kind" IN ('user', 'agent', 'system', 'api_key'));
