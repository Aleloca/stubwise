import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notifications, users } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/** Migrazione 0253 (chiusure automatiche, design §5): il kind `closure.applied`. */
let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

describe("migrazione 0253", () => {
  it("una notifica `closure.applied` si scrive", async () => {
    const [u] = await t.db.insert(users).values({ email: `c-${randomUUID().slice(0, 6)}@x.test`, passwordHash: "x", role: "member" }).returning();
    const [n] = await t.db.insert(notifications).values({ userId: u!.id, kind: "closure.applied", event: { kind: "closure.applied" }, status: "open" }).returning();
    expect(n!.kind).toBe("closure.applied");
  });

  it("il journal: 0252 e 0253 in fila, `when` crescente; la 0253 è il solo ADD VALUE", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0252_closures");
    expect(tags.slice(i, i + 2)).toEqual(["0252_closures", "0253_closure_applied"]);
    const whens = journal.entries.map((e) => e.when);
    expect(whens.every((w, k) => k === 0 || w > whens[k - 1]!)).toBe(true);
    const sql = readFileSync(new URL("../drizzle/0253_closure_applied.sql", import.meta.url), "utf8").replace(/--.*$/gm, "").trim();
    expect(sql).toBe(`ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'closure.applied';`);
  });
});
