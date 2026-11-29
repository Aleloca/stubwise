-- Un solo posto per i rilasci (docs/plans/2026-11-29-rilasci-unici-design.md
-- §3, piano Task 1): i push diretti diventano rilasci, ogni rilascio ha la sua
-- nota, e le note del giro notturno (doc_pages kind 'releases') diventano lo
-- STORICO della sezione Rilasci del progetto.
--
-- Solo additiva: nessuna colonna tolta, `releases.pr_url` resta NOT NULL (per
-- un push è il link di confronto), le doc_pages restano dove sono (le toglie
-- un rilascio successivo). Il server e il worker di prima leggono e scrivono
-- come prima. ⚠️ Il `when` sta dopo quello della 0250 (54: 0248–0250) (test del journal in
-- `migration-0245.test.ts`).

-- 1. `releases`: da dove nasce un rilascio e il raggruppamento dei push.
ALTER TABLE "releases" ADD COLUMN "origin" text DEFAULT 'pr' NOT NULL;
--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "from_sha" text;
--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "open_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "group_started_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "releases" ADD COLUMN "rewritten" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "releases" ADD CONSTRAINT "releases_origin_chk" CHECK ("releases"."origin" IN ('pr', 'push'));
--> statement-breakpoint

-- 2. I push sul ramo di rilascio, registrati dal webhook.
CREATE TABLE "release_pushes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"before_sha" text NOT NULL,
	"after_sha" text NOT NULL,
	"forced" boolean DEFAULT false NOT NULL,
	"pusher_git_name" text,
	"head_subject" text,
	"commit_count" integer DEFAULT 0 NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"release_id" uuid,
	CONSTRAINT "release_pushes_state_chk" CHECK ("release_pushes"."state" IN ('pending', 'absorbed', 'released'))
);
--> statement-breakpoint
ALTER TABLE "release_pushes" ADD CONSTRAINT "release_pushes_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "release_pushes" ADD CONSTRAINT "release_pushes_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "release_pushes_repository_after_idx" ON "release_pushes" USING btree ("repository_id","after_sha");
--> statement-breakpoint
CREATE INDEX "release_pushes_pending_idx" ON "release_pushes" USING btree ("received_at") WHERE "release_pushes"."state" = 'pending';
--> statement-breakpoint

-- 3. Le note: una per rilascio, o storico (release_id null).
CREATE TABLE "release_notes_written" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"release_id" uuid,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"significant" boolean DEFAULT true NOT NULL,
	"from_sha" text,
	"to_sha" text,
	"commits" text[] DEFAULT '{}' NOT NULL,
	"links" jsonb,
	"source" text NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	"legacy_doc_page_id" uuid,
	"search_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce("release_notes_written"."title", '') || ' ' || coalesce("release_notes_written"."body", ''))) STORED,
	CONSTRAINT "release_notes_written_source_chk" CHECK ("release_notes_written"."source" IN ('release', 'nightly_history')),
	CONSTRAINT "release_notes_written_history_chk" CHECK (("release_notes_written"."source" = 'release') = ("release_notes_written"."release_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "release_notes_written" ADD CONSTRAINT "release_notes_written_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "release_notes_written" ADD CONSTRAINT "release_notes_written_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "release_notes_written" ADD CONSTRAINT "release_notes_written_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "release_notes_written_release_idx" ON "release_notes_written" USING btree ("release_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "release_notes_written_legacy_idx" ON "release_notes_written" USING btree ("legacy_doc_page_id");
--> statement-breakpoint
CREATE INDEX "release_notes_written_project_idx" ON "release_notes_written" USING btree ("project_id","written_at" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX "release_notes_written_tsv_idx" ON "release_notes_written" USING gin ("search_tsv");
--> statement-breakpoint

-- 4. Lo storico: ogni nota del giro notturno di OGNI repository, com'è.
--    L'intervallo (from/to/commits) c'è solo dove l'elemento `release` della
--    coda ricorda la pagina (`payload.pageId`); le note più vecchie restano
--    senza. Idempotente su `legacy_doc_page_id`.
INSERT INTO "release_notes_written"
	("project_id", "repository_id", "release_id", "title", "body", "significant",
	 "from_sha", "to_sha", "commits", "links", "source", "written_at", "legacy_doc_page_id")
SELECT p."id", d."repository_id", NULL, d."title", d."body", coalesce(d."significant", true),
	n."payload"->>'fromSha', n."payload"->>'toSha',
	coalesce(ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(n."payload"->'commits') = 'array' THEN n."payload"->'commits' ELSE '[]'::jsonb END)), '{}'),
	d."links", 'nightly_history', d."created_at", d."id"
FROM "doc_pages" d
JOIN "repositories" r ON r."id" = d."repository_id"
-- Un repository staccato da ogni progetto non ha una sezione Rilasci: le sue note restano solo nei Docs.
JOIN "projects" p ON p."id" = r."project_id"
LEFT JOIN LATERAL (
	SELECT ni."payload" FROM "nightly_items" ni
	WHERE ni."repository_id" = d."repository_id" AND ni."phase" = 'release' AND ni."payload"->>'pageId' = d."id"::text
	ORDER BY ni."created_at" DESC LIMIT 1
) n ON true
WHERE d."kind" = 'releases'
ON CONFLICT ("legacy_doc_page_id") DO NOTHING;
