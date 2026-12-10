-- I codici vecchi di un progetto (10 dic 2026): cambiare il codice (WIL2 →
-- NEW) lascia WIL2 come ALIAS, così i link e i riferimenti già scritti
-- (/tasks/WIL2-12, «WIL2-12» in chat e nei doc, le notifiche) continuano ad
-- aprire il progetto. Solo additiva: una tabella nuova, due trigger, e la
-- funzione che sceglie un codice libero che salta anche gli alias.
--
-- Un codice è PRESO se è il codice attuale di un progetto OPPURE un alias:
-- l'unicità la garantiscono i trigger, non un controllo prima. Tutti gli
-- scrittori di un codice prendono lo stesso lock della scelta automatica
-- (`stubwise_project_code`), così due transazioni non possono prendere lo
-- stesso codice da tabelle diverse. Un alias se ne va col suo progetto (ON
-- DELETE CASCADE): eliminato un progetto, oggi il suo codice torna libero, e
-- così i suoi codici vecchi.
CREATE TABLE "project_code_aliases" (
	"code" text PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_code_aliases_code_format_chk" CHECK ("code" ~ '^[A-Z][A-Z0-9]{1,5}$')
);
--> statement-breakpoint
ALTER TABLE "project_code_aliases" ADD CONSTRAINT "project_code_aliases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "project_code_aliases_project_idx" ON "project_code_aliases" USING btree ("project_id");
--> statement-breakpoint
-- Un progetto non prende un codice che è l'alias di un progetto (anche il
-- suo: chi torna al codice vecchio toglie prima l'alias). Il nome del vincolo
-- è quello dell'unicità del codice: chi crea un progetto lo riconosce già come
-- `code_taken`. Il nome del trigger viene dopo `projects_assign_code` in ordine
-- alfabetico, quindi vede anche il codice assegnato da lui.
CREATE FUNCTION projects_code_not_alias() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	PERFORM pg_advisory_xact_lock(hashtext('stubwise_project_code'));
	IF EXISTS (SELECT 1 FROM "project_code_aliases" WHERE "code" = NEW."code") THEN
		RAISE EXCEPTION 'project code % is an alias', NEW."code"
			USING ERRCODE = 'unique_violation', CONSTRAINT = 'projects_code_unique';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "projects_code_not_alias" BEFORE INSERT OR UPDATE OF "code" ON "projects"
	FOR EACH ROW EXECUTE FUNCTION projects_code_not_alias();
--> statement-breakpoint
-- E un alias non è il codice attuale di un progetto.
CREATE FUNCTION project_code_aliases_not_current() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	PERFORM pg_advisory_xact_lock(hashtext('stubwise_project_code'));
	IF EXISTS (SELECT 1 FROM "projects" WHERE "code" = NEW."code") THEN
		RAISE EXCEPTION 'project code % is in use', NEW."code"
			USING ERRCODE = 'unique_violation', CONSTRAINT = 'project_code_aliases_pkey';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "project_code_aliases_not_current" BEFORE INSERT OR UPDATE OF "code" ON "project_code_aliases"
	FOR EACH ROW EXECUTE FUNCTION project_code_aliases_not_current();
--> statement-breakpoint
-- Il primo codice libero per uno slug (0107), che ora salta anche gli alias.
CREATE OR REPLACE FUNCTION stubwise_next_project_code(slug text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
	base text := stubwise_project_code(slug);
	candidate text := base;
	n integer := 1;
BEGIN
	-- Due INSERT concorrenti non devono scegliere lo stesso codice.
	PERFORM pg_advisory_xact_lock(hashtext('stubwise_project_code'));
	WHILE EXISTS (SELECT 1 FROM "projects" WHERE "code" = candidate)
		OR EXISTS (SELECT 1 FROM "project_code_aliases" WHERE "code" = candidate) LOOP
		n := n + 1;
		candidate := left(base, 6 - length(n::text)) || n::text;
	END LOOP;
	RETURN candidate;
END;
$$;
