-- sviluppo prodotti, fetta 3 (15 dic 2026, piano docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md):
-- i clienti di progetto diventano AZIENDE del progetto con i RUOLI (cliente,
-- fornitore, partner; almeno uno, senza doppioni), e il tipo di campo
-- personalizzato «azienda» (`company`). Le righe di oggi diventano «cliente»
-- dal default (D2), senza un UPDATE. Il server salva i ruoli in ordine
-- canonico (D1). Un CHECK non ammette sottoquery: la regola sta in una
-- funzione IMMUTABLE.
-- Rollback (D13): il server di prima ignora `roles`, ma non conosce il tipo
-- `company`: prima di scendere si tolgono i campi e le colonne `company`
-- (query nella voce del deploy-log), poi i due CHECK tornano com'erano.
CREATE FUNCTION "stubwise_company_roles_valid"(p_roles text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
	SELECT cardinality(p_roles) >= 1
		AND p_roles <@ ARRAY['client', 'supplier', 'partner']::text[]
		AND cardinality(p_roles) = (SELECT count(DISTINCT r) FROM unnest(p_roles) AS r)
$$;--> statement-breakpoint
ALTER TABLE "project_clients" ADD COLUMN "roles" text[] DEFAULT '{client}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "project_clients" ADD CONSTRAINT "project_clients_roles_chk" CHECK (stubwise_company_roles_valid("roles"));--> statement-breakpoint
ALTER TABLE "custom_fields" DROP CONSTRAINT "custom_fields_type_chk";--> statement-breakpoint
ALTER TABLE "custom_fields" ADD CONSTRAINT "custom_fields_type_chk" CHECK ("type" IN ('text', 'long_text', 'number', 'currency', 'date', 'boolean', 'choice', 'multi_choice', 'link', 'person', 'table', 'company'));
