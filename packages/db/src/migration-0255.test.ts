import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closures } from "./schema.js";
import { seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0255 (revisione del backfill delle chiusure, 1 dic 2026): il
 * marcatore di rollback `closures.backfill_run_id`, nullable. Solo additiva.
 */
let t: TestDb;
let projectId: string;
beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedRepository(t.db));
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

describe("migrazione 0255", () => {
  it("`backfill_run_id` è nullable: una riga della posta non lo porta, una del backfill sì", async () => {
    const run = randomUUID();
    const [mail] = await t.db
      .insert(closures)
      .values({ projectId, targetKind: "task", targetId: randomUUID(), source: "email", sourceRef: randomUUID(), state: "suggested" })
      .returning();
    const [backfill] = await t.db
      .insert(closures)
      .values({ projectId, targetKind: "task", targetId: randomUUID(), source: "backfill", sourceRef: null, sourceCode: "other_thread", state: "suggested", backfillRunId: run })
      .returning();
    expect(mail!.backfillRunId).toBeNull();
    expect(backfill!.backfillRunId).toBe(run);
  });

  it("l'indice parziale sul marcatore esiste", async () => {
    const rows = await t.db.execute<{ indexdef: string }>(sql`select indexdef from pg_indexes where indexname = 'closures_backfill_run_idx'`);
    expect([...rows].map((r) => r.indexdef).join("")).toContain("WHERE (backfill_run_id IS NOT NULL)");
  });

  it("il journal: 0254 e 0255 in fila, `when` crescente", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0254_closures_backfill");
    expect(tags.slice(i, i + 2)).toEqual(["0254_closures_backfill", "0255_closures_backfill_run"]);
    expect(journal.entries[i + 1]!.when).toBeGreaterThan(journal.entries[i]!.when);
  });
});
