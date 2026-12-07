import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { notifications, users } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/** Migrazione 0261 (webhook delle chiavi API, fetta 3 di «API pubbliche»): il kind `api_key.webhook_disabled`. */
let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

describe("migrazione 0261", () => {
  it("una notifica `api_key.webhook_disabled` si scrive", async () => {
    const [u] = await t.db.insert(users).values({ email: `w-${randomUUID().slice(0, 6)}@x.test`, passwordHash: "x", role: "member" }).returning();
    const [n] = await t.db.insert(notifications).values({ userId: u!.id, kind: "api_key.webhook_disabled", event: { kind: "api_key.webhook_disabled" }, status: "open" }).returning();
    expect(n!.kind).toBe("api_key.webhook_disabled");
  });

  it("il journal: 0260 e 0261 in fila, `when` crescente; la 0261 è il solo ADD VALUE", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0260_api_key_webhooks");
    expect(tags.slice(i, i + 2)).toEqual(["0260_api_key_webhooks", "0261_api_key_webhook_disabled"]);
    const whens = journal.entries.map((e) => e.when);
    expect(whens.every((w, k) => k === 0 || w > whens[k - 1]!)).toBe(true);
    const sql = readFileSync(new URL("../drizzle/0261_api_key_webhook_disabled.sql", import.meta.url), "utf8").replace(/--.*$/gm, "").trim();
    expect(sql).toBe(`ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'api_key.webhook_disabled';`);
  });
});
