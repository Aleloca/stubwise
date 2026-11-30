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

/**
 * Migrazione 0250 (la posta solo con la classificazione nuova, il drop): via
 * `project_email_routes`, `email_rejections` e le tre colonne dell'ammissione
 * di `instance_settings`. Catena fino alla 0249 con righe vere (regole, uno
 * scarto, l'istanza), poi la 0250 sullo stesso DB: il resto resta.
 */

const DRIZZLE_DIR = path.join(fileURLToPath(new URL("..", import.meta.url)), "drizzle");
const IDX = 250;

type Journal = { entries: { idx: number; when: number; tag: string }[] };

async function migrationsFolderUpTo(stopBeforeIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "sw-mig250-"));
  await cp(DRIZZLE_DIR, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal;
  const dropped = journal.entries.filter((e) => e.idx >= stopBeforeIdx);
  journal.entries = journal.entries.filter((e) => e.idx < stopBeforeIdx);
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  await Promise.all(dropped.map((e) => rm(path.join(dir, `${e.tag}.sql`), { force: true })));
  return dir;
}

describe("migrazione 0250: via le regole della posta, gli scarti e la configurazione dell'ammissione", () => {
  let container: StartedPostgreSqlContainer;
  let db: Db;
  let client: { end: () => Promise<unknown> };
  let projectId: string;

  const tables = async () =>
    (await db.execute<{ table_name: string }>(sql`select table_name from information_schema.tables where table_schema = 'public'`)).map((r) => r.table_name);
  const columns = async (table: string) =>
    (await db.execute<{ column_name: string }>(sql`select column_name from information_schema.columns where table_name = ${table}`)).map((r) => r.column_name);

  beforeAll(async () => {
    container = await new PostgreSqlContainer("pgvector/pgvector:pg17").withEnvironment({ POSTGRES_INITDB_ARGS: "--locale=C" }).start();
    const handle = createDb(container.getConnectionUri());
    db = handle.db;
    client = handle.client;
    await migrate(db, { migrationsFolder: await migrationsFolderUpTo(IDX) });
    projectId = (
      await db.execute<{ id: string }>(sql`
        insert into "projects" ("name", "slug", "ingestion_key") values ('Shop', ${`shop-${randomUUID().slice(0, 6)}`}, ${randomUUID()}) returning "id"`)
    )[0]!.id;
    await db.execute(sql`insert into "project_email_routes" ("project_id", "kind", "value") values (${projectId}, 'sender_domain', 'cliente.com'), (${projectId}, 'keyword', 'export')`);
    await db.execute(sql`update "instance_settings" set "email_admission_deny_labels" = array['SPAM'], "email_admission_deny_automated" = false where "id" = 1`);
    await migrate(db, { migrationsFolder: DRIZZLE_DIR });
  }, 180_000);

  afterAll(async () => {
    await client?.end();
    await container?.stop();
  });

  it("via le due tabelle, con i loro dati", async () => {
    const all = await tables();
    expect(all).not.toContain("project_email_routes");
    expect(all).not.toContain("email_rejections");
    expect(all).toContain("email_messages");
  });

  it("via le tre colonne dell'ammissione; il resto dell'istanza resta", async () => {
    const instance = await columns("instance_settings");
    for (const c of ["email_admit_workspace_domains", "email_admission_deny_labels", "email_admission_deny_automated"]) expect(instance).not.toContain(c);
    expect(instance).toContain("attachments_switch");
    expect(await db.execute(sql`select 1 from "instance_settings" where "id" = 1`)).toHaveLength(1);
  });

  it("il progetto delle regole resta", async () => {
    expect(await db.execute(sql`select 1 from "projects" where "id" = ${projectId}`)).toHaveLength(1);
  });
});
