-- «Già fatta» (1 dic 2026, revisione della PR #172, punto I1; decisione del
-- maintainer): ciò che NASCE già nel suo stato finale non accende automazioni
-- né messaggi della Chat. Il segnale è lo STATO della riga al momento
-- dell'INSERT, non un flag da ricordarsi di impostare: una task nata in uno
-- stato della famiglia «closed», una richiesta nata `archived`. Nessuna GUC e
-- nessuna colonna: vale per OGNI scrittore, e nessuno lo può dimenticare.
-- La doc di prodotto invece SI aggiorna (la funzionalità esiste davvero): la
-- accoda esplicitamente `apps/server/src/services/already-done.ts`, perché
-- `tickets_product_doc_closed` scatta solo sull'UPDATE che entra in «closed».
-- Il traguardo nato completato è già zitto (`milestones_*_reached` sono
-- AFTER UPDATE open → closed). Regole: `docs/invariants/automations.md`.

-- 1. `task_created`: una task nata in uno stato «closed» non è una task da
-- fare. Il WHEN di un trigger non può leggere `project_statuses`: il filtro
-- sta nella funzione, come per `task_closed`.
CREATE OR REPLACE FUNCTION "automation_event_task_created"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF (SELECT "family" FROM "project_statuses" WHERE "id" = NEW."status_id") = 'closed' THEN
		RETURN NULL;
	END IF;
	PERFORM "automation_publish_event"('task_created', NEW."project_id", NEW."id",
		jsonb_build_object('number', NEW."number", 'title', NEW."title", 'statusId', NEW."status_id", 'assigneeId', NEW."assignee_id"));
	RETURN NULL;
END;
$$;
--> statement-breakpoint
-- 2. `request_created` e il messaggio `request_new` della Chat: una richiesta
-- nata archiviata non è una richiesta nuova da guardare.
DROP TRIGGER "backlog_items_automation_request_created" ON "backlog_items";
--> statement-breakpoint
CREATE TRIGGER "backlog_items_automation_request_created" AFTER INSERT ON "backlog_items"
	FOR EACH ROW WHEN (NEW."merged_into_id" IS NULL AND NEW."status" <> 'archived')
	EXECUTE FUNCTION "automation_event_request_created"();
--> statement-breakpoint
DROP TRIGGER "backlog_items_chat_request_new" ON "backlog_items";
--> statement-breakpoint
CREATE TRIGGER "backlog_items_chat_request_new" AFTER INSERT ON "backlog_items"
	FOR EACH ROW WHEN (NEW."merged_into_id" IS NULL AND NEW."status" <> 'archived')
	EXECUTE FUNCTION "chat_event_request_new"();
