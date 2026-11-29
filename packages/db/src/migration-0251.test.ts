import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "./client.js";
import { seedRepository } from "./testing.js";

/**
 * Migrazione 0251 (rilasci unici, `docs/plans/2026-11-29-rilasci-unici-design.md`
 * §3): colonne nuove su `releases`, `release_pushes`, `release_notes_written`
 * e la COPIA dello storico — ogni `doc_pages` di kind `releases` di ogni
 * repository, con l'intervallo preso dalla coda del giro dove c'è.
 *
 * Catena fino alla 0250 con righe vere, poi la 0251 sullo stesso DB.
 */

const DRIZZLE_DIR = path.join(fileURLToPath(new URL("..", import.meta.url)), "drizzle");
const IDX = 251;

type Journal = { entries: { idx: number; when: number; tag: string }[] };

async function migrationsFolderUpTo(stopBeforeIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "sw-mig251-"));
  await cp(DRIZZLE_DIR, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal;
  const dropped = journal.entries.filter((e) => e.idx >= stopBeforeIdx);
  journal.entries = journal.entries.filter((e) => e.idx < stopBeforeIdx);
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  await Promise.all(dropped.map((e) => rm(path.join(dir, `${e.tag}.sql`), { force: true })));
  return dir;
}

describe("migrazione 0251: rilasci unici e storico delle note", () => {
  let container: StartedPostgreSqlContainer;
  let db: Db;
  let client: { end: () => Promise<unknown> };
  let projectId: string;
  let repositoryId: string;
  let withInterval: string;
  let withoutInterval: string;
  let detachedPage: string;
  let technicalPage: string;

  const page = async (repo: string, kind: string, title: string, significant: boolean | null, createdAt: string) =>
    (
      await db.execute<{ id: string }>(sql`
        insert into "doc_pages" ("repository_id", "kind", "slug", "title", "body", "significant", "links", "created_at")
        values (${repo}, ${kind}::doc_page_kind, ${`s-${randomUUID()}`}, ${title}, ${`Body of ${title}: checkout faster`}, ${significant},
                ${kind === "releases" ? sql`'[{"type":"related","slug":"checkout","title":"Checkout"}]'::jsonb` : sql`null`}, ${createdAt}::timestamptz)
        returning "id"`)
    )[0]!.id;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("pgvector/pgvector:pg17").withEnvironment({ POSTGRES_INITDB_ARGS: "--locale=C" }).start();
    const handle = createDb(container.getConnectionUri());
    db = handle.db;
    client = handle.client;
    await migrate(db, { migrationsFolder: await migrationsFolderUpTo(IDX) });

    ({ projectId, repositoryId } = await seedRepository(db));
    withInterval = await page(repositoryId, "releases", "Faster checkout", true, "2026-11-20T03:00:00Z");
    withoutInterval = await page(repositoryId, "releases", "Old note", null, "2026-10-01T03:00:00Z");
    technicalPage = await page(repositoryId, "technical", "Architecture", null, "2026-11-01T03:00:00Z");
    await db.execute(sql`
      insert into "nightly_items" ("repository_id", "project_id", "phase", "key", "status", "payload", "night")
      values (${repositoryId}, ${projectId}, 'release', 'a..b', 'done',
              ${JSON.stringify({ fromSha: "a".repeat(40), toSha: "b".repeat(40), commits: ["c1", "c2"], pageId: withInterval })}::jsonb, '2026-11-20')`);
    // Un repository STACCATO (project_id null): niente sezione Rilasci, la nota resta solo nei Docs.
    const other = await seedRepository(db);
    await db.execute(sql`update "repositories" set "project_id" = null where "id" = ${other.repositoryId}`);
    detachedPage = await page(other.repositoryId, "releases", "Detached", true, "2026-11-21T03:00:00Z");

    await migrate(db, { migrationsFolder: DRIZZLE_DIR });
  }, 180_000);

  afterAll(async () => {
    await client?.end();
    await container?.stop();
  });

  const history = () =>
    db.execute<{
      legacy_doc_page_id: string;
      project_id: string;
      release_id: string | null;
      title: string;
      significant: boolean;
      from_sha: string | null;
      to_sha: string | null;
      commits: string[];
      links: unknown;
      source: string;
      written_at: Date;
    }>(sql`select * from "release_notes_written" order by "written_at"`);

  it("copia ogni nota di rilascio come storico del progetto, con l'intervallo dove la coda lo ricorda", async () => {
    const rows = await history();
    expect(rows.map((r) => r.legacy_doc_page_id)).toEqual([withoutInterval, withInterval]);
    const [old, recent] = rows;
    expect(recent).toMatchObject({
      project_id: projectId,
      release_id: null,
      title: "Faster checkout",
      significant: true,
      from_sha: "a".repeat(40),
      to_sha: "b".repeat(40),
      commits: ["c1", "c2"],
      source: "nightly_history",
      links: [{ type: "related", slug: "checkout", title: "Checkout" }],
    });
    expect(new Date(recent!.written_at).toISOString()).toBe("2026-11-20T03:00:00.000Z");
    // Senza elemento in coda: niente intervallo; `significant` null vale «significativa».
    expect(old).toMatchObject({ from_sha: null, to_sha: null, commits: [], significant: true });
  });

  it("non copia le pagine non di rilascio né quelle di un repository staccato, e lascia le doc_pages dove sono", async () => {
    const ids = (await history()).map((r) => r.legacy_doc_page_id);
    expect(ids).not.toContain(technicalPage);
    expect(ids).not.toContain(detachedPage);
    const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from "doc_pages" where "kind" = 'releases'`);
    expect(row?.n).toBe(3);
  });

  it("rilanciare la copia non duplica niente", async () => {
    const migration = await readFile(path.join(DRIZZLE_DIR, "0251_rilasci_unici.sql"), "utf8");
    const copy = migration.slice(migration.indexOf('INSERT INTO "release_notes_written"'));
    await db.execute(sql.raw(copy));
    expect(await history()).toHaveLength(2);
  });

  it("le note si cercano col full-text", async () => {
    const rows = await db.execute<{ title: string }>(
      sql`select "title" from "release_notes_written" where "search_tsv" @@ websearch_to_tsquery('english', 'checkout') order by "title"`,
    );
    expect(rows.map((r) => r.title)).toEqual(["Faster checkout", "Old note"]);
  });

  it("una nota storica non ha rilascio, una nota di rilascio sì (CHECK)", async () => {
    await expect(
      db.execute(sql`
        insert into "release_notes_written" ("project_id", "repository_id", "title", "body", "source")
        values (${projectId}, ${repositoryId}, 't', 'b', 'release')`),
    ).rejects.toThrow();
    await expect(
      db.execute(sql`
        insert into "release_notes_written" ("project_id", "repository_id", "title", "body", "source")
        values (${projectId}, ${repositoryId}, 't', 'b', 'nightly')`),
    ).rejects.toThrow();
  });

  it("`releases` ha le colonne nuove coi default di un rilascio da PR, e `origin` è chiuso", async () => {
    const [row] = await db.execute<{ origin: string; rewritten: boolean; open_until: Date | null }>(sql`
      insert into "releases" ("code", "seq", "project_id", "repository_id", "pr_url", "title", "merge_sha", "merged_at", "via_stubwise")
      values ('T-V1', 1, ${projectId}, ${repositoryId}, 'https://example.com/pr/1', 'PR', ${"d".repeat(40)}, now(), false)
      returning "origin", "rewritten", "open_until"`);
    expect(row).toEqual({ origin: "pr", rewritten: false, open_until: null });
    await expect(
      db.execute(sql`
        insert into "releases" ("code", "seq", "project_id", "repository_id", "pr_url", "title", "merge_sha", "merged_at", "via_stubwise", "origin")
        values ('T-V2', 2, ${projectId}, ${repositoryId}, 'https://example.com/c', 'x', ${"e".repeat(40)}, now(), false, 'tag')`),
    ).rejects.toThrow();
  });

  it("`release_pushes`: un push per (repository, after_sha), stato chiuso", async () => {
    const insert = (after: string, state = "pending") =>
      db.execute(sql`
        insert into "release_pushes" ("repository_id", "before_sha", "after_sha", "state")
        values (${repositoryId}, ${"0".repeat(40)}, ${after}, ${state})`);
    await insert("f".repeat(40));
    await expect(insert("f".repeat(40))).rejects.toThrow();
    await expect(insert("1".repeat(40), "done")).rejects.toThrow();
  });
});
