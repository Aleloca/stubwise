-- Sviluppo prodotti, fetta 7 (piano `docs/plans/2026-12-18-sviluppo-prodotti-7-api-plan.md`):
-- gli eventi dei dati per l'app esterna. Traguardi (`milestone.*`, coi valori
-- dei campi e la cartella), legami fra task (`task.updated` `["links"]`),
-- richieste di decisione (`decision_request.*`), registro decisioni
-- (`decision.*`) e aziende del progetto (`company.*`). Tutti passano da
-- `data_publish_event` (direttamente o dalla sorella coalescente): la GUC
-- `stubwise.data_events` e «nessun webhook acceso che vuole il tipo» valgono
-- come per gli altri. I contatti delle aziende non fanno evento (D-T8), il
-- `blockedBy` derivato nemmeno (D-T4).
ALTER TABLE "data_events" DROP CONSTRAINT "data_events_type_chk";
--> statement-breakpoint
ALTER TABLE "data_events" ADD CONSTRAINT "data_events_type_chk" CHECK ("type" IN (
	'task.created', 'task.updated', 'task.deleted',
	'request.created', 'request.updated',
	'comment.created', 'comment.updated', 'comment.deleted',
	'doc_page.created', 'doc_page.updated', 'doc_page.deleted',
	'product_page.created', 'product_page.updated', 'product_page.deleted',
	'release.created', 'release.note_published',
	'milestone.created', 'milestone.updated', 'milestone.deleted',
	'decision_request.created', 'decision_request.answered', 'decision_request.withdrawn',
	'decision.recorded', 'decision.updated',
	'company.created', 'company.updated', 'company.archived'
));
--> statement-breakpoint
-- Un evento per oggetto e transazione: un `X.updated` nella transazione che
-- ha già la CREAZIONE dello stesso oggetto non si scrive (il `data` della
-- creazione si costruisce all'invio e porta già lo stato); due `X.updated`
-- uniscono i `changes`. La creazione è `X.created`, tranne il registro, dove è
-- `decision.recorded` (review della #229, 1). Gli altri tipi passano dritti.
CREATE FUNCTION "data_publish_coalesced"(p_type text, p_project uuid, p_object uuid, p_payload jsonb) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	v_id uuid;
	v_created text := CASE p_type WHEN 'decision.updated' THEN 'decision.recorded' ELSE regexp_replace(p_type, '\.updated$', '.created') END;
BEGIN
	IF p_project IS NULL OR coalesce(current_setting('stubwise.data_events', true), '') = 'off' THEN
		RETURN;
	END IF;
	IF p_type LIKE '%.updated' THEN
		IF EXISTS (
			SELECT 1 FROM "data_events" e
			WHERE e."dispatched_at" IS NULL AND e."object_id" = p_object AND e."txid" = txid_current()
				AND e."type" = v_created
		) THEN
			RETURN;
		END IF;
		SELECT e."id" INTO v_id FROM "data_events" e
		WHERE e."dispatched_at" IS NULL AND e."object_id" = p_object AND e."txid" = txid_current() AND e."type" = p_type
		LIMIT 1;
		IF FOUND THEN
			UPDATE "data_events" d
			SET "payload" = jsonb_set(d."payload", '{changes}', (
				SELECT coalesce(jsonb_agg(c ORDER BY c), '[]'::jsonb)
				FROM (
					SELECT DISTINCT jsonb_array_elements_text(
						coalesce(d."payload" -> 'changes', '[]'::jsonb) || coalesce(p_payload -> 'changes', '[]'::jsonb)) AS c
				) s
			))
			WHERE d."id" = v_id;
			RETURN;
		END IF;
	END IF;
	PERFORM data_publish_event(p_type, p_project, p_object, p_payload);
END;
$$;
--> statement-breakpoint
-- Traguardi. I campi PUBBLICI (nomi di `milestoneSchema`) stanno in UNA lista,
-- qui: un campo pubblico nuovo si aggiunge qui, o i suoi cambi non escono.
-- `customFields` e `driveFolder` li pubblicano i trigger delle loro tabelle.
CREATE FUNCTION "milestones_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_changes text[] := '{}';
BEGIN
	IF TG_OP = 'DELETE' THEN
		PERFORM data_publish_event('milestone.deleted', OLD."project_id", OLD."id",
			jsonb_build_object('id', OLD."id", 'projectId', OLD."project_id", 'name', OLD."name"));
		RETURN OLD;
	END IF;
	IF TG_OP = 'INSERT' THEN
		PERFORM data_publish_event('milestone.created', NEW."project_id", NEW."id", jsonb_build_object('id', NEW."id"));
		RETURN NEW;
	END IF;
	IF NEW."name" IS DISTINCT FROM OLD."name" THEN v_changes := v_changes || 'name'::text; END IF;
	IF NEW."description" IS DISTINCT FROM OLD."description" THEN v_changes := v_changes || 'description'::text; END IF;
	IF NEW."due_date" IS DISTINCT FROM OLD."due_date" THEN v_changes := v_changes || 'dueDate'::text; END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status" THEN v_changes := v_changes || 'status'::text; END IF;
	IF NEW."closed_at" IS DISTINCT FROM OLD."closed_at" THEN v_changes := v_changes || 'closedAt'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NEW;
	END IF;
	PERFORM data_publish_coalesced('milestone.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'changes', to_jsonb(v_changes)));
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "milestones_data_event" AFTER INSERT OR UPDATE OR DELETE ON "milestones"
	FOR EACH ROW EXECUTE FUNCTION "milestones_data_event"();
--> statement-breakpoint
-- Un `milestone.updated` per un pezzo del traguardo (valori, cartella). Se il
-- traguardo non c'è più (cascata della sua cancellazione) non pubblica: basta
-- `milestone.deleted`.
CREATE FUNCTION "milestone_part_publish"(p_milestone uuid, p_change text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	v_project uuid;
BEGIN
	SELECT m."project_id" INTO v_project FROM "milestones" m WHERE m."id" = p_milestone;
	IF NOT FOUND THEN RETURN; END IF;
	PERFORM data_publish_coalesced('milestone.updated', v_project, p_milestone,
		jsonb_build_object('id', p_milestone, 'changes', jsonb_build_array(p_change)));
END;
$$;
--> statement-breakpoint
-- I valori dei campi: il ramo delle task resta quello della 0268; si aggiunge
-- quello dei traguardi (il rimando D6 della 0268, chiuso dalla fetta 7).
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
		FOR r IN SELECT DISTINCT n."milestone_id" FROM new_rows n WHERE n."milestone_id" IS NOT NULL AND n."value" IS NOT NULL LOOP
			PERFORM milestone_part_publish(r."milestone_id", 'customFields');
		END LOOP;
	ELSIF TG_OP = 'UPDATE' THEN
		FOR r IN
			SELECT DISTINCT n."ticket_id", n."project_id" FROM new_rows n JOIN old_rows o ON o."id" = n."id"
			WHERE n."ticket_id" IS NOT NULL AND n."value" IS DISTINCT FROM o."value"
		LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
		FOR r IN
			SELECT DISTINCT n."milestone_id" FROM new_rows n JOIN old_rows o ON o."id" = n."id"
			WHERE n."milestone_id" IS NOT NULL AND n."value" IS DISTINCT FROM o."value"
		LOOP
			PERFORM milestone_part_publish(r."milestone_id", 'customFields');
		END LOOP;
	ELSE
		FOR r IN SELECT DISTINCT o."ticket_id", o."project_id" FROM old_rows o WHERE o."ticket_id" IS NOT NULL AND o."value" IS NOT NULL LOOP
			PERFORM custom_field_values_publish(r."ticket_id", r."project_id");
		END LOOP;
		FOR r IN SELECT DISTINCT o."milestone_id" FROM old_rows o WHERE o."milestone_id" IS NOT NULL AND o."value" IS NOT NULL LOOP
			PERFORM milestone_part_publish(r."milestone_id", 'customFields');
		END LOOP;
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- La cartella del traguardo (`driveFolder` di `milestoneSchema`: id del
-- legame, nome, url dalla cartella Google, service account).
CREATE FUNCTION "drive_folder_links_milestone_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP IN ('UPDATE', 'DELETE') AND OLD."milestone_id" IS NOT NULL
		AND (TG_OP = 'DELETE' OR NEW."milestone_id" IS DISTINCT FROM OLD."milestone_id") THEN
		PERFORM milestone_part_publish(OLD."milestone_id", 'driveFolder');
	END IF;
	IF TG_OP IN ('INSERT', 'UPDATE') AND NEW."milestone_id" IS NOT NULL THEN
		IF TG_OP = 'INSERT' OR NEW."milestone_id" IS DISTINCT FROM OLD."milestone_id"
			OR NEW."name" IS DISTINCT FROM OLD."name"
			OR NEW."google_folder_id" IS DISTINCT FROM OLD."google_folder_id"
			OR NEW."via_service_account" IS DISTINCT FROM OLD."via_service_account" THEN
			PERFORM milestone_part_publish(NEW."milestone_id", 'driveFolder');
		END IF;
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "drive_folder_links_milestone_data_event" AFTER INSERT OR UPDATE OR DELETE ON "drive_folder_links"
	FOR EACH ROW EXECUTE FUNCTION "drive_folder_links_milestone_data_event"();
--> statement-breakpoint
-- I legami fra task (`links` di `taskViewSchema`): un `task.updated`
-- `["links"]` per OGNI task distinta toccata dall'istruzione, col SUO
-- progetto; una task che non c'è più (cascata della sua cancellazione) salta.
CREATE FUNCTION "ticket_links_publish"(p_ticket uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	v_project uuid;
	v_code text;
	v_number integer;
BEGIN
	SELECT t."project_id", p."code", t."number" INTO v_project, v_code, v_number
	FROM "tickets" t JOIN "projects" p ON p."id" = t."project_id"
	WHERE t."id" = p_ticket;
	IF NOT FOUND THEN RETURN; END IF;
	PERFORM data_publish_coalesced('task.updated', v_project, p_ticket,
		jsonb_build_object('id', p_ticket, 'code', v_code || '-' || v_number, 'changes', jsonb_build_array('links')));
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "ticket_links_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	r record;
BEGIN
	-- Ogni ramo nomina solo le tabelle di transizione del suo evento.
	IF TG_OP = 'INSERT' THEN
		FOR r IN SELECT x."id" FROM (SELECT n."source_ticket_id" AS "id" FROM new_rows n UNION SELECT n."target_ticket_id" FROM new_rows n) x LOOP
			PERFORM ticket_links_publish(r."id");
		END LOOP;
	ELSIF TG_OP = 'UPDATE' THEN
		FOR r IN
			SELECT x."id" FROM (
				SELECT n."source_ticket_id" AS "id" FROM new_rows n UNION SELECT n."target_ticket_id" FROM new_rows n
				UNION SELECT o."source_ticket_id" FROM old_rows o UNION SELECT o."target_ticket_id" FROM old_rows o
			) x
		LOOP
			PERFORM ticket_links_publish(r."id");
		END LOOP;
	ELSE
		FOR r IN SELECT x."id" FROM (SELECT o."source_ticket_id" AS "id" FROM old_rows o UNION SELECT o."target_ticket_id" FROM old_rows o) x LOOP
			PERFORM ticket_links_publish(r."id");
		END LOOP;
	END IF;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "ticket_links_data_event_ins" AFTER INSERT ON "ticket_links"
	REFERENCING NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ticket_links_data_event"();
--> statement-breakpoint
CREATE TRIGGER "ticket_links_data_event_upd" AFTER UPDATE ON "ticket_links"
	REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ticket_links_data_event"();
--> statement-breakpoint
CREATE TRIGGER "ticket_links_data_event_del" AFTER DELETE ON "ticket_links"
	REFERENCING OLD TABLE AS old_rows
	FOR EACH STATEMENT EXECUTE FUNCTION "ticket_links_data_event"();
--> statement-breakpoint
-- Richieste di decisione: aperta, risposta, ritirata. Il progetto è quello
-- della task; una richiesta se ne va con la sua task (copre `task.deleted`).
CREATE FUNCTION "decision_requests_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_project uuid;
	v_type text;
BEGIN
	IF TG_OP = 'INSERT' THEN
		v_type := 'decision_request.created';
	ELSIF NEW."answered_at" IS NOT NULL AND OLD."answered_at" IS NULL THEN
		v_type := 'decision_request.answered';
	ELSIF NEW."withdrawn_at" IS NOT NULL AND OLD."withdrawn_at" IS NULL THEN
		v_type := 'decision_request.withdrawn';
	ELSE
		RETURN NULL;
	END IF;
	SELECT t."project_id" INTO v_project FROM "tickets" t WHERE t."id" = NEW."ticket_id";
	IF NOT FOUND THEN RETURN NULL; END IF;
	PERFORM data_publish_event(v_type, v_project, NEW."id", jsonb_build_object('id', NEW."id"));
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "decision_requests_data_event" AFTER INSERT OR UPDATE ON "decision_requests"
	FOR EACH ROW EXECUTE FUNCTION "decision_requests_data_event"();
--> statement-breakpoint
-- Registro decisioni. I campi PUBBLICI (nomi di `projectDecisionSchema`) stanno
-- qui. Le voci non si cancellano: se ne vanno solo col progetto.
CREATE FUNCTION "project_decisions_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_changes text[] := '{}';
BEGIN
	IF TG_OP = 'INSERT' THEN
		PERFORM data_publish_event('decision.recorded', NEW."project_id", NEW."id",
			jsonb_build_object('id', NEW."id", 'projectId', NEW."project_id"));
		RETURN NULL;
	END IF;
	IF NEW."title" IS DISTINCT FROM OLD."title" THEN v_changes := v_changes || 'title'::text; END IF;
	IF NEW."context" IS DISTINCT FROM OLD."context" THEN v_changes := v_changes || 'context'::text; END IF;
	IF NEW."decision" IS DISTINCT FROM OLD."decision" THEN v_changes := v_changes || 'decision'::text; END IF;
	IF NEW."consequences" IS DISTINCT FROM OLD."consequences" THEN v_changes := v_changes || 'consequences'::text; END IF;
	IF NEW."ticket_id" IS DISTINCT FROM OLD."ticket_id" THEN v_changes := v_changes || 'ticketId'::text; END IF;
	IF NEW."decided_by_user_id" IS DISTINCT FROM OLD."decided_by_user_id" THEN v_changes := v_changes || 'decidedBy'::text; END IF;
	IF NEW."decided_at" IS DISTINCT FROM OLD."decided_at" THEN v_changes := v_changes || 'decidedAt'::text; END IF;
	IF NEW."superseded_by_id" IS DISTINCT FROM OLD."superseded_by_id" THEN v_changes := v_changes || 'supersededById'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NULL;
	END IF;
	PERFORM data_publish_coalesced('decision.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'projectId', NEW."project_id", 'changes', to_jsonb(v_changes)));
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "project_decisions_data_event" AFTER INSERT OR UPDATE ON "project_decisions"
	FOR EACH ROW EXECUTE FUNCTION "project_decisions_data_event"();
--> statement-breakpoint
-- Aziende del progetto (`clients`/`clientId` dell'API). I campi PUBBLICI
-- (nomi di `projectClientSchema`) stanno qui; i contatti no (D-T8).
-- L'archiviazione è `company.archived` da sola; tornare attiva è un update.
CREATE FUNCTION "project_clients_data_event"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
	v_changes text[] := '{}';
BEGIN
	IF TG_OP = 'INSERT' THEN
		PERFORM data_publish_event('company.created', NEW."project_id", NEW."id",
			jsonb_build_object('id', NEW."id", 'projectId', NEW."project_id"));
		RETURN NULL;
	END IF;
	IF NEW."archived_at" IS NOT NULL AND OLD."archived_at" IS NULL THEN
		PERFORM data_publish_event('company.archived', NEW."project_id", NEW."id",
			jsonb_build_object('id', NEW."id", 'projectId', NEW."project_id"));
		RETURN NULL;
	END IF;
	IF NEW."name" IS DISTINCT FROM OLD."name" THEN v_changes := v_changes || 'name'::text; END IF;
	IF NEW."roles" IS DISTINCT FROM OLD."roles" THEN v_changes := v_changes || 'roles'::text; END IF;
	IF NEW."responsible_user_id" IS DISTINCT FROM OLD."responsible_user_id" THEN v_changes := v_changes || 'responsibleUserId'::text; END IF;
	IF NEW."root_folder_id" IS DISTINCT FROM OLD."root_folder_id" THEN v_changes := v_changes || 'rootFolderId'::text; END IF;
	IF NEW."archived_at" IS DISTINCT FROM OLD."archived_at" THEN v_changes := v_changes || 'archivedAt'::text; END IF;
	IF cardinality(v_changes) = 0 THEN
		RETURN NULL;
	END IF;
	PERFORM data_publish_coalesced('company.updated', NEW."project_id", NEW."id",
		jsonb_build_object('id', NEW."id", 'projectId', NEW."project_id", 'changes', to_jsonb(v_changes)));
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "project_clients_data_event" AFTER INSERT OR UPDATE ON "project_clients"
	FOR EACH ROW EXECUTE FUNCTION "project_clients_data_event"();
--> statement-breakpoint
-- La coalescenza cerca gli eventi della stessa transazione per oggetto: un
-- indice sui soli non smistati, così un'operazione con molti legami non scorre
-- tutta la coda a ogni riga.
CREATE INDEX "data_events_pending_object_idx" ON "data_events" ("object_id", "txid") WHERE "dispatched_at" IS NULL;
