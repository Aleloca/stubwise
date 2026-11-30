import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closures, projectDecisions } from "./schema.js";
import { expectSqlState, seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0252 (chiusure automatiche, `docs/plans/2026-11-30-chiusure-automatiche-design.md`
 * §4): la tabella `closures` e l'origine `closure` del registro decisioni.
 * Solo additiva, nessun enum Postgres nuovo.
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

const base = () => ({ projectId, targetKind: "task" as const, targetId: randomUUID(), source: "email" as const, sourceRef: randomUUID(), state: "suggested" as const });

describe("migrazione 0252", () => {
  it("una chiusura si scrive, con `auto` falso di partenza e `created_at` dal DB", async () => {
    const [row] = await t.db.insert(closures).values(base()).returning();
    expect(row).toMatchObject({ auto: false, previous: null, sourceCode: null, decidedAt: null });
    expect(row!.createdAt).toBeInstanceOf(Date);
  });

  it("i CHECK: tipo di voce, fonte e stato fuori elenco si rifiutano (23514)", async () => {
    await expectSqlState(t.db.insert(closures).values({ ...base(), targetKind: "milestone" as never }), "23514");
    await expectSqlState(t.db.insert(closures).values({ ...base(), source: "slack" as never }), "23514");
    await expectSqlState(t.db.insert(closures).values({ ...base(), state: "done" as never }), "23514");
  });

  it("una sola card `suggested` per voce; le altre righe della stessa voce no (indice unico parziale)", async () => {
    const one = base();
    await t.db.insert(closures).values(one);
    await expectSqlState(t.db.insert(closures).values({ ...one, sourceRef: randomUUID() }), "23505");
    await t.db.insert(closures).values({ ...one, state: "applied" });
    await t.db.insert(closures).values({ ...one, state: "dismissed" });
    // Stesso id, tipo di voce diverso: un'altra voce.
    await t.db.insert(closures).values({ ...one, targetKind: "request" });
  });

  it("il registro decisioni ammette l'origine `closure`, e rifiuta ancora un'origine sconosciuta", async () => {
    const [d] = await t.db
      .insert(projectDecisions)
      .values({ projectId, source: "closure", sourceKey: `closure:${randomUUID()}`, title: "Chiusa perché fatta", decision: "MEE-12" })
      .returning();
    expect(d!.source).toBe("closure");
    await expectSqlState(
      t.db.insert(projectDecisions).values({ projectId, source: "ai" as never, sourceKey: `x:${randomUUID()}`, title: "x", decision: "x" }),
      "23514",
    );
  });

  it("il journal: 0251 e 0252 in fila, `when` crescente; la 0252 non usa `closure.applied`", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0251_rilasci_unici");
    expect(tags.slice(i, i + 2)).toEqual(["0251_rilasci_unici", "0252_closures"]);
    const whens = journal.entries.map((e) => e.when);
    expect(whens.every((w, k) => k === 0 || w > whens[k - 1]!)).toBe(true);
    const sql = readFileSync(new URL("../drizzle/0252_closures.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
    expect(sql).not.toContain("closure.applied");
  });
});
