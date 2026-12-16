import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { automationEvents, customFieldGroups, customFields, customFieldValues, dataEvents, milestones, projects, tickets } from "./schema.js";
import { seedKeyWebhook, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0272 (Sviluppo prodotti, fetta 4.1, 16 dic 2026, piano
 * `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`): l'inizio «traguardo
 * creato» (D4) e un evento solo dei webhook per una task creata coi suoi
 * valori (D6).
 */
let t: TestDb;
let projectId: string;
let fieldId: string;
let n = 1;

beforeAll(async () => {
  t = await startTestDb();
  projectId = (await t.db.insert(projects).values({ name: "W4", slug: `w4-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "G", appliesTo: "milestone", position: 1 }).returning();
  fieldId = (await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "k", label: "Campo", type: "text", position: 1 }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const created = async (milestoneId: string) =>
  t.db.select({ kind: automationEvents.kind, payload: automationEvents.payload, origin: automationEvents.originRunId }).from(automationEvents).where(eq(automationEvents.objectId, milestoneId));

describe("migrazione 0272: «traguardo creato»", () => {
  it("un traguardo nuovo pubblica `milestone_created` con nome e data", async () => {
    const [m] = await t.db.insert(milestones).values({ projectId, name: `P ${n++}`, dueDate: new Date("2027-01-15T10:00:00Z") }).returning();
    const rows = await created(m!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("milestone_created");
    expect(rows[0]!.payload).toMatchObject({ name: m!.name });
    expect(rows[0]!.origin).toBeNull();
  });

  it("un traguardo nato chiuso no (la regola della 0256), e chiuderlo dopo dà solo `milestone_reached`", async () => {
    const [closed] = await t.db.insert(milestones).values({ projectId, name: `C ${n++}`, status: "closed" }).returning();
    expect(await created(closed!.id)).toEqual([]);
    const [open] = await t.db.insert(milestones).values({ projectId, name: `O ${n++}` }).returning();
    await t.db.update(milestones).set({ status: "closed" }).where(eq(milestones.id, open!.id));
    expect((await created(open!.id)).map((r) => r.kind)).toEqual(["milestone_created", "milestone_reached"]);
  });

  it("con la GUC delle automazioni spenta niente evento", async () => {
    const id = await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.automation_events', 'off', true)`);
      return (await tx.insert(milestones).values({ projectId, name: `G ${n++}` }).returning())[0]!.id;
    });
    expect(await created(id)).toEqual([]);
  });
});

describe("migrazione 0272: un evento solo per una task creata coi valori", () => {
  beforeEach(async () => {
    await t.db.delete(dataEvents);
  });
  const taskField = async () => {
    const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: `T ${n++}`, appliesTo: "milestone", position: n }).returning();
    return (await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: `t_${n++}`, label: "Campo", type: "text", position: 1 }).returning())[0]!.id;
  };
  const events = async (ticketId: string) =>
    (await t.db.select({ type: dataEvents.type, payload: dataEvents.payload }).from(dataEvents).where(eq(dataEvents.objectId, ticketId))).map((e) => [e.type, e.payload["changes"] ?? null]);

  it("task e valori nella stessa transazione: solo `task.created`; un valore dopo: `task.updated`", async () => {
    await seedKeyWebhook(t.db, { events: ["task.created", "task.updated"] });
    const field = await taskField();
    const ticketId = await t.db.transaction(async (tx) => {
      const [row] = await tx.insert(tickets).values({ projectId, number: 1000 + n++, title: "T", type: "task", priority: "medium", source: "automation" }).returning();
      await tx.insert(customFieldValues).values({ projectId, ticketId: row!.id, fieldId: field, value: "uno", updatedAt: new Date() });
      return row!.id;
    });
    expect(await events(ticketId)).toEqual([["task.created", null]]);
    await t.db.update(customFieldValues).set({ value: "due" }).where(eq(customFieldValues.ticketId, ticketId));
    expect(await events(ticketId)).toEqual([
      ["task.created", null],
      ["task.updated", ["customFields"]],
    ]);
  });

  it("il campo dei traguardi resta com'era (nessun evento delle task)", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated"] });
    const [m] = await t.db.insert(milestones).values({ projectId, name: `V ${n++}` }).returning();
    await t.db.insert(customFieldValues).values({ projectId, milestoneId: m!.id, fieldId, value: "x", updatedAt: new Date() });
    expect(await t.db.select().from(dataEvents)).toEqual([]);
  });
});
