import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { AI_OPERATIONS } from "@stubwise/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentRuns, aiModelSettings, closures } from "./schema.js";
import { expectSqlState, seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0254 (backfill delle chiusure, `docs/plans/2026-11-30-chiusure-backfill-design.md`
 * §5): la fonte `backfill` con `source_ref` nullable SOLO per lei, e
 * l'operazione AI `closures_backfill`. Solo additiva.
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

const base = () => ({ projectId, targetKind: "task" as const, targetId: randomUUID(), state: "suggested" as const });

describe("migrazione 0254", () => {
  it("una card `backfill` si scrive senza `source_ref`, con la prova breve in `source_code`", async () => {
    const [row] = await t.db.insert(closures).values({ ...base(), source: "backfill", sourceRef: null, sourceCode: "abc1234" }).returning();
    expect(row).toMatchObject({ source: "backfill", sourceRef: null, sourceCode: "abc1234" });
  });

  it("le fonti `email` e `release` vogliono ancora `source_ref` (23514), e una fonte ignota resta fuori", async () => {
    await expectSqlState(t.db.insert(closures).values({ ...base(), source: "email", sourceRef: null }), "23514");
    await expectSqlState(t.db.insert(closures).values({ ...base(), source: "release", sourceRef: null }), "23514");
    await expectSqlState(t.db.insert(closures).values({ ...base(), source: "slack" as never, sourceRef: randomUUID() }), "23514");
    await t.db.insert(closures).values({ ...base(), source: "email", sourceRef: randomUUID() });
  });

  it("l'operazione `closures_backfill` è ammessa nei CHECK di `agent_runs` e `ai_model_settings`", async () => {
    await t.db.insert(agentRuns).values({ operation: "closures_backfill", model: "sonnet" } as never);
    await t.db.insert(aiModelSettings).values({ operation: "closures_backfill", model: "sonnet" } as never);
    await expectSqlState(t.db.insert(agentRuns).values({ operation: "closures_magic", model: "sonnet" } as never), "23514");
  });

  it("il CHECK della 0254 elenca `AI_OPERATIONS` di allora (dopo l'hanno riscritto la 0262 e la 0279)", () => {
    const text = readFileSync(new URL("../drizzle/0254_closures_backfill.sql", import.meta.url), "utf8");
    const match = /"agent_runs_operation_chk" CHECK \(operation in \(([^)]*)\)\)/.exec(text);
    const listed = match![1]!.split(",").map((s) => s.trim().replace(/'/g, ""));
    // Le operazioni nate DOPO la 0254, ognuna con la migrazione che l'ha aggiunta: il resto è quello di allora.
    const later: Record<string, string> = { mail_reread: "0262", task_analysis: "0279" };
    expect(listed.sort()).toEqual(AI_OPERATIONS.filter((o) => !(o in later)).sort());
    expect(listed).toContain("closures_backfill");
    for (const op of Object.keys(later)) expect(listed).not.toContain(op);
  });

  it("il journal: 0253 e 0254 in fila, `when` crescente", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0253_closure_applied");
    expect(tags.slice(i, i + 2)).toEqual(["0253_closure_applied", "0254_closures_backfill"]);
    expect(journal.entries[i + 1]!.when).toBeGreaterThan(journal.entries[i]!.when);
  });
});
