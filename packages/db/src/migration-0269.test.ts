import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customFieldGroups, customFields, projects } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0269 (Sviluppo prodotti, fetta 1e, 15 dic 2026): i tipi «persona» e «tabella» nel
 * CHECK dei campi; un tipo che non c'è resta fuori.
 */
let t: TestDb;
let projectId: string;
let groupId: string;
beforeAll(async () => {
  t = await startTestDb();
  projectId = (await t.db.insert(projects).values({ name: "Tipi", slug: `tipi-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
  groupId = (await t.db.insert(customFieldGroups).values({ projectId, name: "G", appliesTo: "milestone", position: 1 }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code;
  }
};

describe("migrazione 0269", () => {
  it("persona e tabella si creano; un tipo ignoto no (23514)", async () => {
    await expect(t.db.insert(customFields).values({ projectId, groupId, key: "chi", label: "Chi", type: "person", position: 1 }).returning()).resolves.toHaveLength(1);
    await expect(
      t.db.insert(customFields).values({ projectId, groupId, key: "fogli", label: "Fogli", type: "table", position: 2, config: { columns: [] } }).returning(),
    ).resolves.toHaveLength(1);
    expect(await code(t.db.insert(customFields).values({ projectId, groupId, key: "az", label: "Az", type: "vendor" as never, position: 3 }))).toBe("23514");
  });
});
