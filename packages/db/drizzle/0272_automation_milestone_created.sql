-- sviluppo prodotti, fetta 4.1 (16 dic 2026, piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`):
-- l'inizio «traguardo creato» delle automazioni (D4) e un evento solo dei
-- webhook per una task creata coi suoi valori (D6).
--
-- Il valore nuovo dell'enum va in uno statement a sé e non si usa in questo
-- batch (CLAUDE.md, «Migrazioni Drizzle»): la funzione lo nomina, ma gira solo
-- dopo il commit, a un INSERT vero. ⚠️ Il trigger USA il valore nuovo: una
-- migrazione futura che inserisce traguardi aperti nello stesso batch della
-- 0272 (su una base che non l'ha ancora) fallirebbe. Chi inserisce traguardi in
-- una migrazione la mette in un rilascio successivo, o apre con
-- `set_config('stubwise.automation_events', 'off', true)`, che salta il trigger
-- prima di toccare l'enum.
ALTER TYPE "automation_event_kind" ADD VALUE IF NOT EXISTS 'milestone_created';
--> statement-breakpoint
-- Un traguardo NUOVO. Uno nato già chiuso non è un evento (la regola della
-- 0256: ciò che nasce fatto non accende automazioni). Il filtro sta nel WHEN.
-- Il payload è la fotografia della riga; i campi dell'inizio (anche i valori
-- dei campi personalizzati, scritti nella stessa transazione da
-- `POST /api/milestones`) li compone il consumatore.
CREATE FUNCTION "automation_event_milestone_created"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM "automation_publish_event"('milestone_created', NEW."project_id", NEW."id",
		jsonb_build_object('name', NEW."name", 'dueDate', NEW."due_date"));
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "milestones_automation_created" AFTER INSERT ON "milestones"
	FOR EACH ROW WHEN (NEW."status" <> 'closed')
	EXECUTE FUNCTION "automation_event_milestone_created"();
--> statement-breakpoint
-- I valori scritti nella transazione che CREA la task (un'automazione con
-- `createTask` ricco, D6) non fanno un `task.updated` in più: il `task.created`
-- della stessa transazione porta già i valori, perché il `data` si costruisce
-- all'invio (rimando della fetta 1c dello sviluppo prodotti, «un evento solo»). Il resto come la 0267.
CREATE OR REPLACE FUNCTION "custom_field_values_publish"(p_ticket uuid, p_project uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
	v_code text;
	v_number integer;
BEGIN
	SELECT p."code", t."number" INTO v_code, v_number
	FROM "tickets" t JOIN "projects" p ON p."id" = t."project_id"
	WHERE t."id" = p_ticket;
	IF NOT FOUND THEN RETURN; END IF;
	IF EXISTS (
		SELECT 1 FROM "data_events" e
		WHERE e."dispatched_at" IS NULL AND e."object_id" = p_ticket AND e."txid" = txid_current()
			AND (
				e."type" = 'task.created'
				OR (e."type" = 'task.updated' AND e."payload" -> 'changes' = '["customFields"]'::jsonb)
			)
	) THEN
		RETURN;
	END IF;
	PERFORM data_publish_event('task.updated', p_project, p_ticket,
		jsonb_build_object('id', p_ticket, 'code', v_code || '-' || v_number, 'changes', jsonb_build_array('customFields')));
END;
$$;
