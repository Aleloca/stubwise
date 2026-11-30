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
 * Migrazione 0248 (la posta solo con la classificazione nuova, primo
 * rilascio, 29 nov 2026): solo dati. Il permesso `mail_admission.view` esce
 * dalle righe dei ruoli (il codice non lo conosce più: un ruolo che lo porta
 * non si potrebbe salvare); tabelle e colonne dell'ammissione restano.
 *
 * Catena fino alla 0247 con un ruolo che ha il permesso, poi la 0248 sullo
 * stesso DB.
 */

const DRIZZLE_DIR = path.join(fileURLToPath(new URL("..", import.meta.url)), "drizzle");
const IDX = 248;

type Journal = { entries: { idx: number; when: number; tag: string }[] };

async function migrationsFolderUpTo(stopBeforeIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "sw-mig248-"));
  await cp(DRIZZLE_DIR, dir, { recursive: true });
  const journalPath = path.join(dir, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal;
  const dropped = journal.entries.filter((e) => e.idx >= stopBeforeIdx);
  journal.entries = journal.entries.filter((e) => e.idx < stopBeforeIdx);
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  await Promise.all(dropped.map((e) => rm(path.join(dir, `${e.tag}.sql`), { force: true })));
  return dir;
}

describe("migrazione 0248: `mail_admission.view` esce dai ruoli, le tabelle dell'ammissione restano", () => {
  let container: StartedPostgreSqlContainer;
  let db: Db;
  let client: { end: () => Promise<unknown> };

  const permissionsOf = async (name: string) =>
    (await db.execute<{ permissions: string[] }>(sql`select "permissions" from "roles" where "name" = ${name}`))[0]!.permissions;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("pgvector/pgvector:pg17").withEnvironment({ POSTGRES_INITDB_ARGS: "--locale=C" }).start();
    const handle = createDb(container.getConnectionUri());
    db = handle.db;
    client = handle.client;
    await migrate(db, { migrationsFolder: await migrationsFolderUpTo(IDX) });
    await db.execute(sql`
      insert into "roles" ("name", "scope", "permissions")
      values ('Lettori', 'instance', array['users.view_all', 'mail_admission.view', 'git_accounts.view']),
             ('Senza', 'instance', array['users.view_all'])`);
    // Fino alla 0248 compresa: la 0249 (il drop del rilascio dopo) ha il suo test.
    await migrate(db, { migrationsFolder: await migrationsFolderUpTo(IDX + 1) });
  }, 180_000);

  afterAll(async () => {
    await client?.end();
    await container?.stop();
  });

  it("il permesso esce da ogni ruolo che lo portava, il resto e l'ordine restano", async () => {
    expect(await permissionsOf("Lettori")).toEqual(["users.view_all", "git_accounts.view"]);
    expect(await permissionsOf("Senza")).toEqual(["users.view_all"]);
    const left = await db.execute(sql`select 1 from "roles" where 'mail_admission.view' = any("permissions")`);
    expect(left).toHaveLength(0);
  });

  it("le tabelle e le colonne dell'ammissione ci sono ancora (le toglie il rilascio dopo)", async () => {
    const tables = await db.execute<{ table_name: string }>(sql`
      select table_name from information_schema.tables where table_name in ('project_email_routes', 'email_rejections') order by table_name`);
    expect(tables.map((r) => r.table_name)).toEqual(["email_rejections", "project_email_routes"]);
    const columns = await db.execute<{ column_name: string }>(sql`
      select column_name from information_schema.columns where table_name = 'instance_settings' and column_name like 'email_admi%' order by column_name`);
    expect(columns.map((r) => r.column_name)).toEqual(["email_admission_deny_automated", "email_admission_deny_labels", "email_admit_workspace_domains"]);
  });
});
