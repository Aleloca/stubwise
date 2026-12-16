import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customFieldGroups, customFields, projects, projectTaskTypes } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0266 (definizioni dei campi personalizzati, sviluppo prodotti, fetta 1b, 14 dic
 * 2026): `custom_field_groups` (traguardi o un tipo di task del progetto, FK
 * composta) e `custom_fields` (FK composta sul gruppo, chiave e tipo coi loro
 * CHECK). L'unicità della chiave per bersaglio NON è del DB: la tiene il
 * servizio sotto un lock (provata nei test delle rotte).
 */
let t: TestDb;
let projectId: string;
let otherId: string;
let typeId: string;
let foreignTypeId: string;
beforeAll(async () => {
  t = await startTestDb();
  const mk = async (name: string) =>
    (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
  projectId = await mk("Campi");
  otherId = await mk("Altro");
  typeId = (await t.db.insert(projectTaskTypes).values({ projectId, name: "Budget", position: 1 }).returning())[0]!.id;
  foreignTypeId = (await t.db.insert(projectTaskTypes).values({ projectId: otherId, name: "Budget", position: 1 }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const pgCode = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code;
  }
};
let pos = 1;
const group = (values: Partial<typeof customFieldGroups.$inferInsert> = {}) =>
  t.db
    .insert(customFieldGroups)
    .values({ projectId, name: `Gruppo ${pos}`, appliesTo: "milestone", position: pos++, ...values })
    .returning();
const field = (groupId: string, values: Partial<typeof customFields.$inferInsert> = {}) =>
  t.db
    .insert(customFields)
    .values({ projectId, groupId, key: `campo_${pos}`, label: "Campo", type: "text", position: pos++, ...values })
    .returning();

describe("migrazione 0266", () => {
  it("il bersaglio: un tipo dello stesso progetto sì, di un altro progetto no (23503); task_type senza tipo o milestone con tipo no (23514)", async () => {
    await expect(group({ appliesTo: "task_type", taskTypeId: typeId })).resolves.toBeTruthy();
    expect(await pgCode(group({ appliesTo: "task_type", taskTypeId: foreignTypeId }))).toBe("23503");
    expect(await pgCode(group({ appliesTo: "task_type", taskTypeId: null }))).toBe("23514");
    expect(await pgCode(group({ appliesTo: "milestone", taskTypeId: typeId }))).toBe("23514");
    expect(await pgCode(group({ appliesTo: "boh" as "milestone" }))).toBe("23514");
  });

  it("il nome: unico fra i VIVI dello stesso bersaglio, senza maiuscole; un archiviato lo libera; bersagli diversi lo condividono", async () => {
    const [first] = await group({ name: "Prodotto" });
    expect(await pgCode(group({ name: "prodotto" }))).toBe("23505");
    await expect(group({ name: "Prodotto", appliesTo: "task_type", taskTypeId: typeId })).resolves.toBeTruthy();
    await t.db.update(customFieldGroups).set({ archivedAt: new Date() }).where(eq(customFieldGroups.id, first!.id));
    await expect(group({ name: "PRODOTTO" })).resolves.toBeTruthy();
    expect(await pgCode(group({ name: "   " }))).toBe("23514");
  });

  it("un campo: gruppo dello stesso progetto (23503 altrimenti), chiave e tipo coi loro CHECK", async () => {
    const [g] = await group();
    await expect(field(g!.id, { key: "prezzo_vendita", type: "currency", config: { currency: "EUR" } })).resolves.toBeTruthy();
    expect(await pgCode(field(g!.id, { projectId: otherId }))).toBe("23503");
    for (const key of ["Prezzo", "1prezzo", "prezzo-vendita", "", "a".repeat(64)]) {
      expect(await pgCode(field(g!.id, { key })), key).toBe("23514");
    }
    // Un tipo che non esiste (`table` e `person` esistono dalla 0269, `company` arriva con la fetta G).
    expect(await pgCode(field(g!.id, { type: "nessuno" as "text" }))).toBe("23514");
    expect(await pgCode(field(g!.id, { label: " " }))).toBe("23514");
  });

  it("eliminare il progetto porta via tipi, gruppi e campi nello stesso statement", async () => {
    const [p] = await t.db.insert(projects).values({ name: "Via", slug: `via-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    const [tt] = await t.db.insert(projectTaskTypes).values({ projectId: p!.id, name: "Fase", position: 1 }).returning();
    const [g] = await t.db.insert(customFieldGroups).values({ projectId: p!.id, name: "G", appliesTo: "task_type", taskTypeId: tt!.id, position: 1 }).returning();
    await t.db.insert(customFields).values({ projectId: p!.id, groupId: g!.id, key: "k", label: "K", type: "text", position: 1 });
    await t.db.delete(projects).where(eq(projects.id, p!.id));
    expect(await t.db.select().from(customFields).where(eq(customFields.projectId, p!.id))).toEqual([]);
  });

  it("un tipo di task con gruppi non si elimina da solo (la rete: i tipi si archiviano)", async () => {
    const [tt] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Rete ${pos}`, position: 99 }).returning();
    await group({ appliesTo: "task_type", taskTypeId: tt!.id });
    expect(await pgCode(t.db.delete(projectTaskTypes).where(eq(projectTaskTypes.id, tt!.id)))).toBe("23503");
  });
});
