-- Webhook delle chiavi API (fetta 3 di «API pubbliche», 7 dic 2026; design
-- `docs/plans/2026-12-07-api-pubbliche-design.md`, piano
-- `docs/plans/2026-12-07-api-pubbliche-piano-3-webhook.md`). Gli eventi sui
-- DATI nascono qui, nei trigger, e solo qui: un'outbox NUOVA, `data_events`,
-- sorella di `automation_events` (non un suo allargamento: quella ha un
-- consumatore solo e trigger tarati sulle automazioni). Il worker la smista in
-- `api_key_webhook_deliveries` (cursore proprio: `dispatched_at`).
-- L'interruttore `stubwise.data_events = 'off'` lo usano SOLO migrazioni e
-- backfill, mai gli scrittori di massa (sono gesti di qualcuno).
SELECT set_config('stubwise.data_events', 'off', true);
--> statement-breakpoint
CREATE TABLE "data_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	-- Senza FK: la cancellazione a cascata di un progetto scrive ancora i suoi eventi.
	"project_id" uuid NOT NULL,
	"object_id" uuid,
	-- La fotografia: l'identità per la resa (`code`, `repositoryId`/`slug`,
	-- `ticketId`), `changes` sui `*.updated`, i campi congelati delle cancellazioni.
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"txid" bigint DEFAULT txid_current() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"dispatched_at" timestamp with time zone,
	CONSTRAINT "data_events_type_chk" CHECK ("type" IN (
		'task.created', 'task.updated', 'task.deleted',
		'request.created', 'request.updated',
		'comment.created', 'comment.updated', 'comment.deleted',
		'doc_page.created', 'doc_page.updated', 'doc_page.deleted',
		'product_page.created', 'product_page.updated', 'product_page.deleted',
		'release.created', 'release.note_published'
	))
);
--> statement-breakpoint
CREATE INDEX "data_events_pending_idx" ON "data_events" ("occurred_at") WHERE "dispatched_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "data_events_dispatched_idx" ON "data_events" ("dispatched_at") WHERE "dispatched_at" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "api_key_webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"events" text[] NOT NULL,
	-- `encrypt` di `packages/db/src/secrets.ts`; in chiaro solo nella risposta di creazione e di rigenerazione.
	"secret_encrypted" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"disabled_reason" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"first_failure_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"secret_rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_key_webhooks_name_chk" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
	CONSTRAINT "api_key_webhooks_url_chk" CHECK ("url" ~* '^https://' AND length("url") <= 2000),
	CONSTRAINT "api_key_webhooks_events_chk" CHECK (cardinality("events") >= 1),
	CONSTRAINT "api_key_webhooks_disabled_chk" CHECK ("disabled_reason" IS NULL OR "disabled_reason" IN ('manual', 'failures'))
);
--> statement-breakpoint
CREATE INDEX "api_key_webhooks_key_idx" ON "api_key_webhooks" ("api_key_id");
--> statement-breakpoint
CREATE INDEX "api_key_webhooks_events_idx" ON "api_key_webhooks" USING gin ("events") WHERE "enabled";
--> statement-breakpoint
CREATE TABLE "api_key_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL REFERENCES "api_key_webhooks"("id") ON DELETE CASCADE,
	-- Nessuna FK: gli eventi si potano prima delle consegne.
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"project_id" uuid NOT NULL,
	"object_id" uuid,
	-- La fotografia dell'evento, per rinviare anche dopo la potatura di `data_events`.
	"event_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"skip_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now(),
	"last_status_code" integer,
	-- Un codice breve, mai il corpo della risposta.
	"last_error" text,
	"duration_ms" integer,
	"resend_of" uuid REFERENCES "api_key_webhook_deliveries"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "api_key_webhook_deliveries_status_chk" CHECK ("status" IN ('pending', 'sent', 'failed', 'skipped')),
	CONSTRAINT "api_key_webhook_deliveries_skip_chk" CHECK ("skip_reason" IS NULL OR "skip_reason" IN ('not_visible', 'gone', 'webhook_disabled', 'key_inactive'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "api_key_webhook_deliveries_event_uq" ON "api_key_webhook_deliveries" ("webhook_id", "event_id") WHERE "resend_of" IS NULL;
--> statement-breakpoint
CREATE INDEX "api_key_webhook_deliveries_due_idx" ON "api_key_webhook_deliveries" ("next_attempt_at") WHERE "status" = 'pending';
--> statement-breakpoint
CREATE INDEX "api_key_webhook_deliveries_webhook_idx" ON "api_key_webhook_deliveries" ("webhook_id", "created_at" DESC);
--> statement-breakpoint
-- L'unico punto che scrive `data_events`. Esce con l'interruttore spento, e se
-- NESSUN webhook acceso vuole quel tipo: un'istanza senza webhook non accumula
-- righe, e un webhook acceso dopo non riceve il passato.
CREATE FUNCTION "data_publish_event"(p_type text, p_project uuid, p_object uuid, p_payload jsonb) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
	IF p_project IS NULL OR coalesce(current_setting('stubwise.data_events', true), '') = 'off' THEN
		RETURN;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM "api_key_webhooks" w WHERE w."enabled" AND p_type = ANY (w."events")) THEN
		RETURN;
	END IF;
	INSERT INTO "data_events" ("type", "project_id", "object_id", "payload")
	VALUES (p_type, p_project, p_object, coalesce(p_payload, '{}'::jsonb));
END;
$$;
--> statement-breakpoint
-- Task. I campi PUBBLICI stanno in UNA lista, qui, coi nomi di `taskViewSchema`
-- in `changes`: un campo pubblico nuovo si aggiunge qui, o i suoi cambi non escono.
CREATE FUNCTION "tickets_data_event"() RETURNS trigger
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
	IF NEW."closed_at" IS DISTINCT FROM OLD."closed_at" THEN v_changes := v_changes || 'closedAt'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NEW;
	END IF;
	PERFORM data_publish_event('task.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'code', v_code || '-' || NEW."number", 'changes', to_jsonb(v_changes)));
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "tickets_data_event" AFTER INSERT OR UPDATE OR DELETE ON "tickets"
	FOR EACH ROW EXECUTE FUNCTION "tickets_data_event"();
--> statement-breakpoint
-- Richieste (voci di backlog). Una voce che nasce già fusa non è una richiesta nuova.
CREATE FUNCTION "backlog_items_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_changes text[] := '{}';
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF NEW."merged_into_id" IS NULL THEN
			PERFORM data_publish_event('request.created', NEW."project_id", NEW."id", jsonb_build_object('id', NEW."id"));
		END IF;
		RETURN NEW;
	END IF;
	IF NEW."title" IS DISTINCT FROM OLD."title" THEN v_changes := v_changes || 'title'::text; END IF;
	IF NEW."document" IS DISTINCT FROM OLD."document" THEN v_changes := v_changes || 'description'::text; END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status" THEN v_changes := v_changes || 'status'::text; END IF;
	IF NEW."urgency" IS DISTINCT FROM OLD."urgency" THEN v_changes := v_changes || 'urgency'::text; END IF;
	IF NEW."effort" IS DISTINCT FROM OLD."effort" THEN v_changes := v_changes || 'size'::text; END IF;
	IF NEW."risk" IS DISTINCT FROM OLD."risk" THEN v_changes := v_changes || 'risk'::text; END IF;
	IF NEW."risk_note" IS DISTINCT FROM OLD."risk_note" THEN v_changes := v_changes || 'riskNote'::text; END IF;
	IF NEW."client_id" IS DISTINCT FROM OLD."client_id" THEN v_changes := v_changes || 'client'::text; END IF;
	IF NEW."merged_into_id" IS DISTINCT FROM OLD."merged_into_id" THEN v_changes := v_changes || 'mergedIntoId'::text; END IF;
	IF NEW."request_count" IS DISTINCT FROM OLD."request_count" THEN v_changes := v_changes || 'requesterIds'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NEW;
	END IF;
	PERFORM data_publish_event('request.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'changes', to_jsonb(v_changes)));
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "backlog_items_data_event" AFTER INSERT OR UPDATE ON "backlog_items"
	FOR EACH ROW EXECUTE FUNCTION "backlog_items_data_event"();
--> statement-breakpoint
-- Commenti (il progetto dal ticket). Cancellare un commento (corpo vuoto e
-- `deleted_at`) è `comment.deleted`, non anche `comment.updated`.
CREATE FUNCTION "comments_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_project uuid;
	v_requester uuid;
BEGIN
	SELECT t."project_id", t."requested_by_user_id" INTO v_project, v_requester FROM "tickets" t WHERE t."id" = NEW."ticket_id";
	IF TG_OP = 'INSERT' THEN
		PERFORM data_publish_event('comment.created', v_project, NEW."id", jsonb_build_object('id', NEW."id", 'ticketId', NEW."ticket_id"));
	ELSIF OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL THEN
		-- Il richiedente della task (review della fetta 3): la consegna lo usa, non lo manda.
		PERFORM data_publish_event('comment.deleted', v_project, NEW."id",
			jsonb_build_object('id', NEW."id", 'taskId', NEW."ticket_id", 'requestedByUserId', v_requester));
	ELSIF NEW."deleted_at" IS NULL AND NEW."body" IS DISTINCT FROM OLD."body" THEN
		PERFORM data_publish_event('comment.updated', v_project, NEW."id",
			jsonb_build_object('id', NEW."id", 'ticketId', NEW."ticket_id", 'changes', jsonb_build_array('body')));
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "comments_data_event" AFTER INSERT OR UPDATE ON "comments"
	FOR EACH ROW EXECUTE FUNCTION "comments_data_event"();
--> statement-breakpoint
-- Pagine Docs. Una riga è VISIBILE se manuale (`generation_id` null) o della
-- generazione corrente del repository: la regola della rotta GET delle pagine.
CREATE FUNCTION "doc_page_is_visible"(p_repository uuid, p_generation uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
	SELECT p_generation IS NULL OR p_generation = (SELECT r."current_doc_generation_id" FROM "repositories" r WHERE r."id" = p_repository);
$$;
--> statement-breakpoint
CREATE FUNCTION "doc_page_other_visible"(p_repository uuid, p_slug text, p_exclude uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
	SELECT EXISTS (
		SELECT 1 FROM "doc_pages" d
		WHERE d."repository_id" = p_repository AND d."slug" = p_slug AND d."id" <> p_exclude
			AND doc_page_is_visible(d."repository_id", d."generation_id")
	);
$$;
--> statement-breakpoint
CREATE FUNCTION "doc_pages_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_project uuid;
	v_old_visible boolean := false;
	v_new_visible boolean := false;
	v_moved boolean := false;
BEGIN
	IF TG_OP <> 'INSERT' THEN v_old_visible := doc_page_is_visible(OLD."repository_id", OLD."generation_id"); END IF;
	IF TG_OP <> 'DELETE' THEN v_new_visible := doc_page_is_visible(NEW."repository_id", NEW."generation_id"); END IF;
	IF TG_OP = 'UPDATE' THEN v_moved := NEW."slug" IS DISTINCT FROM OLD."slug"; END IF;
	SELECT r."project_id" INTO v_project FROM "repositories" r
		WHERE r."id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."repository_id" ELSE NEW."repository_id" END;
	IF v_project IS NULL THEN
		RETURN NULL;
	END IF;
	-- Una pagina che sparisce (cancellata, non più visibile, o con lo slug cambiato):
	-- `deleted` solo se era l'ultima visibile con quello slug.
	IF v_old_visible AND (TG_OP = 'DELETE' OR NOT v_new_visible OR v_moved) THEN
		IF NOT doc_page_other_visible(OLD."repository_id", OLD."slug", OLD."id") THEN
			PERFORM data_publish_event('doc_page.deleted', v_project, OLD."id",
				jsonb_build_object('repositoryId', OLD."repository_id", 'slug', OLD."slug", 'title', OLD."title"));
		END IF;
	END IF;
	IF v_new_visible AND (TG_OP = 'INSERT' OR NOT v_old_visible OR v_moved) THEN
		PERFORM data_publish_event(
			CASE WHEN doc_page_other_visible(NEW."repository_id", NEW."slug", NEW."id") THEN 'doc_page.updated' ELSE 'doc_page.created' END,
			v_project, NEW."id", jsonb_build_object('repositoryId', NEW."repository_id", 'slug', NEW."slug"));
	ELSIF v_new_visible AND v_old_visible AND (NEW."title" IS DISTINCT FROM OLD."title" OR NEW."body" IS DISTINCT FROM OLD."body") THEN
		PERFORM data_publish_event('doc_page.updated', v_project, NEW."id",
			jsonb_build_object('repositoryId', NEW."repository_id", 'slug', NEW."slug", 'changes', to_jsonb(
				array_remove(ARRAY[
					CASE WHEN NEW."title" IS DISTINCT FROM OLD."title" THEN 'title' END,
					CASE WHEN NEW."body" IS DISTINCT FROM OLD."body" THEN 'body' END
				], NULL))));
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "doc_pages_data_event" AFTER INSERT OR UPDATE OR DELETE ON "doc_pages"
	FOR EACH ROW EXECUTE FUNCTION "doc_pages_data_event"();
--> statement-breakpoint
-- Il cambio di generazione corrente: confronto per slug fra la vecchia e la
-- nuova (le manuali restano visibili prima e dopo: niente). Una pagina uguale
-- non produce niente.
CREATE FUNCTION "repositories_doc_generation_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	r record;
BEGIN
	IF NEW."project_id" IS NULL THEN
		RETURN NULL;
	END IF;
	FOR r IN
		SELECT coalesce(n."slug", o."slug") AS slug, n."id" AS new_id, o."id" AS old_id,
			n."title" AS new_title, o."title" AS old_title, n."body" AS new_body, o."body" AS old_body
		FROM (SELECT d."id", d."slug", d."title", d."body" FROM "doc_pages" d WHERE d."repository_id" = NEW."id" AND d."generation_id" = NEW."current_doc_generation_id") n
		FULL JOIN (SELECT d."id", d."slug", d."title", d."body" FROM "doc_pages" d WHERE d."repository_id" = NEW."id" AND d."generation_id" = OLD."current_doc_generation_id") o
			ON o."slug" = n."slug"
		WHERE NOT EXISTS (
			SELECT 1 FROM "doc_pages" m WHERE m."repository_id" = NEW."id" AND m."generation_id" IS NULL AND m."slug" = coalesce(n."slug", o."slug")
		)
	LOOP
		IF r.old_id IS NULL THEN
			PERFORM data_publish_event('doc_page.created', NEW."project_id", r.new_id, jsonb_build_object('repositoryId', NEW."id", 'slug', r.slug));
		ELSIF r.new_id IS NULL THEN
			PERFORM data_publish_event('doc_page.deleted', NEW."project_id", r.old_id,
				jsonb_build_object('repositoryId', NEW."id", 'slug', r.slug, 'title', r.old_title));
		ELSIF r.new_title IS DISTINCT FROM r.old_title OR r.new_body IS DISTINCT FROM r.old_body THEN
			PERFORM data_publish_event('doc_page.updated', NEW."project_id", r.new_id, jsonb_build_object('repositoryId', NEW."id", 'slug', r.slug));
		END IF;
	END LOOP;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "repositories_doc_generation_data_event" AFTER UPDATE OF "current_doc_generation_id" ON "repositories"
	FOR EACH ROW WHEN (OLD."current_doc_generation_id" IS DISTINCT FROM NEW."current_doc_generation_id")
	EXECUTE FUNCTION "repositories_doc_generation_data_event"();
--> statement-breakpoint
-- Documenti di prodotto. Il codice della pagina lo risolve il worker all'invio
-- (`doc_page_codes` può nascere dopo la pagina).
CREATE FUNCTION "product_pages_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_changes text[] := '{}';
BEGIN
	IF TG_OP = 'DELETE' THEN
		PERFORM data_publish_event('product_page.deleted', OLD."project_id", OLD."id", jsonb_build_object('id', OLD."id", 'title', OLD."title"));
		RETURN OLD;
	END IF;
	IF TG_OP = 'INSERT' THEN
		PERFORM data_publish_event('product_page.created', NEW."project_id", NEW."id", jsonb_build_object('id', NEW."id"));
		RETURN NEW;
	END IF;
	IF NEW."title" IS DISTINCT FROM OLD."title" THEN v_changes := v_changes || 'title'::text; END IF;
	IF NEW."blocks" IS DISTINCT FROM OLD."blocks" THEN v_changes := v_changes || 'blocks'::text; END IF;
	IF NEW."parent_id" IS DISTINCT FROM OLD."parent_id" THEN v_changes := v_changes || 'parentId'::text; END IF;
	IF NEW."order" IS DISTINCT FROM OLD."order" THEN v_changes := v_changes || 'order'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NEW;
	END IF;
	PERFORM data_publish_event('product_page.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'changes', to_jsonb(v_changes)));
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "product_pages_data_event" AFTER INSERT OR UPDATE OR DELETE ON "product_pages"
	FOR EACH ROW EXECUTE FUNCTION "product_pages_data_event"();
--> statement-breakpoint
CREATE FUNCTION "releases_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	PERFORM data_publish_event('release.created', NEW."project_id", NEW."id", jsonb_build_object('id', NEW."id", 'code', NEW."code"));
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "releases_data_event" AFTER INSERT ON "releases"
	FOR EACH ROW EXECUTE FUNCTION "releases_data_event"();
--> statement-breakpoint
-- Solo le note di un rilascio: una nota dello storico (`release_id` null) no.
CREATE FUNCTION "release_notes_written_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."release_id" IS NOT NULL THEN
		PERFORM data_publish_event('release.note_published', NEW."project_id", NEW."id",
			jsonb_build_object('id', NEW."id", 'releaseId', NEW."release_id"));
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "release_notes_written_data_event" AFTER INSERT ON "release_notes_written"
	FOR EACH ROW EXECUTE FUNCTION "release_notes_written_data_event"();
