import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { customFieldGroups, customFields, customFieldValues, dataEvents, projects, projectTaskTypes, tickets } from "./schema.js";
import { seedKeyWebhook, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0267 (valori dei campi personalizzati, sviluppo prodotti, fetta 1c, 14 dic 2026):
 * `custom_field_values` con il valore confermato e la bozza, le FK composte
 * sul progetto, e il trigger dei webhook che esce SOLO quando cambia il
 * valore confermato (D11, decisa da 46).
 */
let t: TestDb;
let projectId: string;
let otherId: string;
let fieldId: string;
let foreignFieldId: string;
let n = 1;
const mkProject = async (name: string) =>
  (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
const mkField = async (project: string) => {
  const [g] = await t.db.insert(customFieldGroups).values({ projectId: project, name: `G ${n++}`, appliesTo: "milestone", position: n }).returning();
  return (await t.db.insert(customFields).values({ projectId: project, groupId: g!.id, key: `k_${n++}`, label: "Campo", type: "text", position: 1 }).returning())[0]!.id;
};
const ticket = async (project = projectId) =>
  (await t.db.insert(tickets).values({ projectId: project, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!.id;
beforeAll(async () => {
  t = await startTestDb();
  projectId = await mkProject("Valori");
  otherId = await mkProject("Altro");
  fieldId = await mkField(projectId);
  foreignFieldId = await mkField(otherId);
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
const now = new Date();
const confirmed = (ticketId: string, values: Partial<typeof customFieldValues.$inferInsert> = {}) =>
  t.db.insert(customFieldValues).values({ projectId, ticketId, fieldId, value: "uno", updatedAt: now, ...values }).returning();
const draft = { draftValue: "bozza", draftMeta: { sources: [], estimate: false, note: null }, draftAt: now };

describe("migrazione 0267", () => {
  it("FK composte: una task o un campo di un altro progetto no (23503); una riga per (task, campo)", async () => {
    const own = await ticket();
    const foreign = await ticket(otherId);
    await expect(confirmed(own)).resolves.toBeTruthy();
    expect(await pgCode(confirmed(own))).toBe("23505");
    expect(await pgCode(confirmed(foreign))).toBe("23503");
    expect(await pgCode(confirmed(own, { fieldId: foreignFieldId }))).toBe("23503");
  });

  it("CHECK: almeno un posto pieno; valore con la sua data; bozza tutta o niente (23514)", async () => {
    expect(await pgCode(confirmed(await ticket(), { value: null, updatedAt: null }))).toBe("23514");
    expect(await pgCode(confirmed(await ticket(), { updatedAt: null }))).toBe("23514");
    expect(await pgCode(confirmed(await ticket(), { value: null, updatedAt: null, draftValue: "x", draftAt: now }))).toBe("23514");
    await expect(confirmed(await ticket(), { value: null, updatedAt: null, ...draft })).resolves.toBeTruthy();
  });

  it("la task se ne va, i valori con lei; spostarla di progetto coi valori la FK lo ferma", async () => {
    const own = await ticket();
    await confirmed(own);
    expect(await pgCode(t.db.update(tickets).set({ projectId: otherId, number: n++ }).where(eq(tickets.id, own)))).toBe("23503");
    await t.db.delete(tickets).where(eq(tickets.id, own));
    expect(await t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, own))).toEqual([]);
  });

  describe("webhook: solo il valore confermato", () => {
    beforeEach(async () => {
      await t.db.delete(dataEvents);
    });
    const changes = async (ticketId: string) =>
      (await t.db.select({ type: dataEvents.type, payload: dataEvents.payload }).from(dataEvents).where(eq(dataEvents.objectId, ticketId))).map((e) => [
        e.type,
        e.payload["changes"],
      ]);

    it("senza un webhook acceso niente righe", async () => {
      const own = await ticket();
      await confirmed(own);
      expect(await changes(own)).toEqual([]);
    });

    it("valore scritto, cambiato, tolto: un evento ciascuno; bozza scritta o scartata, stesso valore riscritto: niente", async () => {
      await seedKeyWebhook(t.db, { events: ["task.updated"] });
      const own = await ticket();
      const [row] = await confirmed(own, { value: null, updatedAt: null, ...draft });
      expect(await changes(own)).toEqual([]);
      // Conferma: la bozza diventa il valore.
      await t.db.update(customFieldValues).set({ value: "bozza", updatedAt: now, draftValue: null, draftMeta: null, draftAt: null }).where(eq(customFieldValues.id, row!.id));
      await t.db.update(customFieldValues).set({ ...draft }).where(eq(customFieldValues.id, row!.id));
      await t.db.update(customFieldValues).set({ draftValue: null, draftMeta: null, draftAt: null }).where(eq(customFieldValues.id, row!.id));
      await t.db.update(customFieldValues).set({ value: "bozza", updatedAt: new Date() }).where(eq(customFieldValues.id, row!.id));
      await t.db.update(customFieldValues).set({ value: "due" }).where(eq(customFieldValues.id, row!.id));
      await t.db.delete(customFieldValues).where(eq(customFieldValues.id, row!.id));
      const updated = ["task.updated", ["customFields"]];
      expect(await changes(own)).toEqual([updated, updated, updated]);
    });

    it("B2: una sola istruzione su più campi, o più istruzioni nella stessa transazione, fanno UN evento", async () => {
      await seedKeyWebhook(t.db, { events: ["task.updated"] });
      const own = await ticket();
      const second = await mkField(projectId);
      await t.db.insert(customFieldValues).values([
        { projectId, ticketId: own, fieldId, value: "a", updatedAt: now },
        { projectId, ticketId: own, fieldId: second, value: "b", updatedAt: now },
      ]);
      expect(await changes(own)).toHaveLength(1);
      await t.db.delete(dataEvents);
      await t.db.transaction(async (tx) => {
        await tx.update(customFieldValues).set({ value: "c" }).where(and(eq(customFieldValues.ticketId, own), eq(customFieldValues.fieldId, fieldId)));
        await tx.delete(customFieldValues).where(and(eq(customFieldValues.ticketId, own), eq(customFieldValues.fieldId, second)));
      });
      expect(await changes(own)).toEqual([["task.updated", ["customFields"]]]);
    });

    it("B3: cambiare il tipo di una task coi valori porta `customFields` fra i cambi; senza valori no", async () => {
      await seedKeyWebhook(t.db, { events: ["task.updated"] });
      const typeA = (await t.db.insert(projectTaskTypes).values({ projectId, name: `A ${n++}`, position: n }).returning())[0]!.id;
      const typeB = (await t.db.insert(projectTaskTypes).values({ projectId, name: `B ${n++}`, position: n }).returning())[0]!.id;
      const withValues = await ticket();
      const without = await ticket();
      await confirmed(withValues);
      await t.db.delete(dataEvents);
      await t.db.update(tickets).set({ taskTypeId: typeA }).where(eq(tickets.id, withValues));
      await t.db.update(tickets).set({ taskTypeId: typeB }).where(eq(tickets.id, without));
      expect(await changes(withValues)).toEqual([["task.updated", ["taskType", "customFields"]]]);
      expect(await changes(without)).toEqual([["task.updated", ["taskType"]]]);
    });

    it("la cascata di una task non fa un `task.updated`", async () => {
      await seedKeyWebhook(t.db, { events: ["task.updated"] });
      const own = await ticket();
      await confirmed(own);
      await t.db.delete(dataEvents);
      await t.db.delete(tickets).where(eq(tickets.id, own));
      expect(await changes(own)).toEqual([]);
    });
  });
});
