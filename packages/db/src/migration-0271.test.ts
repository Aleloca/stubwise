import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customFieldGroups, customFields, driveFolders, projectClients } from "./schema.js";
import { seedTicket, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0271 (Sviluppo prodotti, fetta 3, 15 dic 2026, piano
 * `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`): i RUOLI delle aziende del
 * progetto (D1, D2) e il tipo di campo `company` (D7).
 */
let t: TestDb;
let projectId: string;
let n = 0;

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedTicket(t.db));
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
const folder = async () => (await t.db.insert(driveFolders).values({ projectId, name: `F${n++}` }).returning())[0]!.id;
const company = async (roles?: string[]) =>
  t.db
    .insert(projectClients)
    .values({ projectId, name: `Azienda ${n++}`, rootFolderId: await folder(), ...(roles ? { roles: roles as never } : {}) })
    .returning();

describe("migrazione 0271: i ruoli delle aziende", () => {
  it("senza ruoli un'azienda è `{client}` (le righe di prima, D2)", async () => {
    const [row] = await company();
    expect(row!.roles).toEqual(["client"]);
  });

  it("un ruolo noto, o più di uno, sì", async () => {
    expect((await company(["supplier"]))[0]!.roles).toEqual(["supplier"]);
    expect((await company(["client", "supplier", "partner"]))[0]!.roles).toEqual(["client", "supplier", "partner"]);
  });

  it("un ruolo ignoto, l'insieme vuoto e un doppione: 23514", async () => {
    expect(await code(company(["vendor"]))).toBe("23514");
    expect(await code(company([]))).toBe("23514");
    expect(await code(company(["supplier", "supplier"]))).toBe("23514");
  });

  it("anche un UPDATE passa dal CHECK", async () => {
    const [row] = await company();
    expect(await code(t.db.update(projectClients).set({ roles: [] as never }).where(eq(projectClients.id, row!.id)))).toBe("23514");
  });
});

describe("migrazione 0271: il tipo di campo `company`", () => {
  it("`company` è un tipo ammesso; un tipo ignoto no", async () => {
    const [group] = await t.db.insert(customFieldGroups).values({ projectId, name: "Prodotto", appliesTo: "milestone", position: 0 }).returning();
    const [field] = await t.db.insert(customFields).values({ projectId, groupId: group!.id, key: "fornitore", label: "Fornitore", type: "company", position: 0 }).returning();
    expect(field!.type).toBe("company");
    expect(
      await code(t.db.execute(sql`insert into custom_fields (project_id, group_id, key, label, type, position) values (${projectId}, ${group!.id}, 'x', 'X', 'vendor', 1)`)),
    ).toBe("23514");
  });
});
