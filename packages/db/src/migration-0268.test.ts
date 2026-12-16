import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customFieldGroups, customFields, customFieldValues, dataEvents, milestoneEvents, milestones, projects, tickets } from "./schema.js";
import { seedKeyWebhook, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0268 (valori dei campi sui traguardi, sviluppo prodotti, fetta 1d, 15 dic 2026):
 * la stessa tabella della 1c con `milestone_id` (uno e un solo bersaglio), la
 * FK composta sul progetto in cascata, la storia `milestone_events` (D5) e
 * nessun webhook per i traguardi (D6).
 */
let t: TestDb;
let projectId: string;
let otherId: string;
let fieldId: string;
let n = 1;
const mkProject = async (name: string) =>
  (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
const mkField = async (project: string) => {
  const [g] = await t.db.insert(customFieldGroups).values({ projectId: project, name: `G ${n++}`, appliesTo: "milestone", position: n }).returning();
  return (await t.db.insert(customFields).values({ projectId: project, groupId: g!.id, key: `k_${n++}`, label: "Campo", type: "text", position: 1 }).returning())[0]!.id;
};
const milestone = async (project = projectId) => (await t.db.insert(milestones).values({ projectId: project, name: `M ${n++}` }).returning())[0]!.id;
const ticket = async () =>
  (await t.db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!.id;
beforeAll(async () => {
  t = await startTestDb();
  projectId = await mkProject("Traguardi");
  otherId = await mkProject("Altro");
  fieldId = await mkField(projectId);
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
const onMilestone = (milestoneId: string, values: Partial<typeof customFieldValues.$inferInsert> = {}) =>
  t.db.insert(customFieldValues).values({ projectId, milestoneId, fieldId, value: "uno", updatedAt: now, ...values }).returning();

describe("migrazione 0268", () => {
  it("un traguardo dello stesso progetto, una riga per (traguardo, campo); un altro progetto no (23503)", async () => {
    const own = await milestone();
    await expect(onMilestone(own)).resolves.toBeTruthy();
    expect(await pgCode(onMilestone(own))).toBe("23505");
    expect(await pgCode(onMilestone(await milestone(otherId)))).toBe("23503");
  });

  it("CHECK: uno e un solo bersaglio (23514)", async () => {
    expect(await pgCode(onMilestone(await milestone(), { ticketId: await ticket() }))).toBe("23514");
    expect(await pgCode(t.db.insert(customFieldValues).values({ projectId, fieldId, value: "x", updatedAt: now }))).toBe("23514");
    // La 1c resta com'era: una riga di una task sola.
    await expect(t.db.insert(customFieldValues).values({ projectId, ticketId: await ticket(), fieldId, value: "x", updatedAt: now })).resolves.toBeTruthy();
  });

  it("il traguardo se ne va, valori e storia con lui", async () => {
    const own = await milestone();
    await onMilestone(own);
    await t.db.insert(milestoneEvents).values({ milestoneId: own, projectId, kind: "custom_field_changed", payload: { key: "k" } });
    expect(await pgCode(t.db.insert(milestoneEvents).values({ milestoneId: own, projectId: otherId, kind: "custom_field_changed" }))).toBe("23503");
    await t.db.delete(milestones).where(eq(milestones.id, own));
    expect(await t.db.select().from(customFieldValues).where(eq(customFieldValues.milestoneId, own))).toEqual([]);
    expect(await t.db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, own))).toEqual([]);
  });

  it("D6: scrivere, cambiare e togliere il valore di un traguardo non fa nascere data_events; quello di una task sì", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated", "task.created", "task.deleted"] });
    const own = await milestone();
    const task = await ticket();
    await t.db.delete(dataEvents);
    const [row] = await onMilestone(own);
    await t.db.update(customFieldValues).set({ value: "due" }).where(eq(customFieldValues.id, row!.id));
    await t.db.delete(customFieldValues).where(eq(customFieldValues.id, row!.id));
    expect(await t.db.select().from(dataEvents)).toEqual([]);
    await t.db.insert(customFieldValues).values({ projectId, ticketId: task, fieldId, value: "x", updatedAt: now });
    expect((await t.db.select({ type: dataEvents.type }).from(dataEvents)).map((e) => e.type)).toEqual(["task.updated"]);
  });

  it("B1 (review della #218): la regola dei trigger è SCRITTA, non dedotta: ogni ramo filtra `ticket_id IS NOT NULL`", async () => {
    // I test sopra restano verdi anche senza il filtro (la pubblicazione tace senza task): questo lo guarda nel sorgente.
    const [row] = await t.db.execute<{ def: string }>(sql`select pg_get_functiondef('custom_field_values_data_event'::regproc) as def`);
    const def = row!.def;
    expect(def.match(/n\."ticket_id" IS NOT NULL/g)).toHaveLength(2);
    expect(def.match(/o\."ticket_id" IS NOT NULL/g)).toHaveLength(1);
  });
});
