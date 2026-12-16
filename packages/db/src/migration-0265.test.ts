import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataEvents, projects, projectTaskTypes, taskFilters, tickets } from "./schema.js";
import { seedKeyWebhook, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0265 (tipi di task per progetto, sviluppo prodotti, fetta 1a, 14 dic 2026):
 * `project_task_types`, `tickets.task_type_id` con la FK COMPOSTA sul
 * progetto, il trigger che azzera il tipo quando `type` non è `task`, e
 * `taskType` fra i campi pubblici del trigger dei webhook.
 */
let t: TestDb;
let projectId: string;
let otherId: string;
beforeAll(async () => {
  t = await startTestDb();
  const mk = async (name: string) =>
    (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
  projectId = await mk("Tipi");
  otherId = await mk("Altro");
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
const taskType = async (name: string, project = projectId) =>
  (await t.db.insert(projectTaskTypes).values({ projectId: project, name, position: pos++ }).returning())[0]!.id;
let n = 1;
const ticket = (project: string, taskTypeId: string | null, type: "task" | "bug" | "review" = "task") =>
  t.db.insert(tickets).values({ projectId: project, number: n++, title: "T", type, priority: "medium", source: "manual", taskTypeId }).returning();
const typeOf = async (id: string) => (await t.db.select({ taskTypeId: tickets.taskTypeId }).from(tickets).where(eq(tickets.id, id)))[0]?.taskTypeId;

describe("migrazione 0265", () => {
  it("due tipi vivi «Fase»/«fase» violano l'unicità; archiviato il primo, il secondo entra", async () => {
    const first = await taskType("Fase");
    expect(await pgCode(taskType("fase"))).toBe("23505");
    await t.db.update(projectTaskTypes).set({ archivedAt: new Date() }).where(eq(projectTaskTypes.id, first));
    await expect(taskType("fase")).resolves.toBeTruthy();
    await expect(taskType("FASE", otherId)).resolves.toBeTruthy();
  });

  it("un nome vuoto o di soli spazi viola il CHECK", async () => {
    expect(await pgCode(taskType("   "))).toBe("23514");
  });

  it("una task col tipo di un ALTRO progetto viola la FK composta, all'INSERT e all'UPDATE", async () => {
    const foreign = await taskType(`Estero ${n}`, otherId);
    expect(await pgCode(ticket(projectId, foreign))).toBe("23503");
    const [row] = await ticket(projectId, null);
    expect(await pgCode(t.db.update(tickets).set({ taskTypeId: foreign }).where(eq(tickets.id, row!.id)))).toBe("23503");
  });

  it("il tipo vale solo con type = 'task': all'INSERT un bug o una review nascono senza", async () => {
    const own = await taskType(`Nostro ${n}`);
    const [bug] = await ticket(projectId, own, "bug");
    const [review] = await ticket(projectId, own, "review");
    expect(bug!.taskTypeId).toBeNull();
    expect(review!.taskTypeId).toBeNull();
  });

  it("riscrivere type (triage, PATCH) a un altro valore azzera il tipo; task → task lo tiene", async () => {
    const own = await taskType(`Cambio ${n}`);
    const [row] = await ticket(projectId, own);
    await t.db.update(tickets).set({ type: "task", title: "Altro titolo" }).where(eq(tickets.id, row!.id));
    expect(await typeOf(row!.id)).toBe(own);
    await t.db.update(tickets).set({ type: "bug" }).where(eq(tickets.id, row!.id));
    expect(await typeOf(row!.id)).toBeNull();
    // Rimettere il tipo su un bug non lo fa entrare.
    await t.db.update(tickets).set({ taskTypeId: own }).where(eq(tickets.id, row!.id));
    expect(await typeOf(row!.id)).toBeNull();
    // Insieme a type = 'task' sì.
    await t.db.update(tickets).set({ type: "task", taskTypeId: own }).where(eq(tickets.id, row!.id));
    expect(await typeOf(row!.id)).toBe(own);
  });

  it("eliminare il tipo (la rete) azzera solo task_type_id", async () => {
    const own = await taskType(`Via ${n}`);
    const [row] = await ticket(projectId, own);
    await t.db.delete(projectTaskTypes).where(eq(projectTaskTypes.id, own));
    const [after] = await t.db.select().from(tickets).where(eq(tickets.id, row!.id));
    expect(after).toMatchObject({ taskTypeId: null, projectId, title: "T" });
  });

  it("webhook: un cambio di tipo è `taskType` in `changes`; un type che lo azzera dà `type` e `taskType`", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated"] });
    const own = await taskType(`Hook ${n}`);
    const [row] = await ticket(projectId, null);
    const changesOf = async () =>
      (await t.db.select({ payload: dataEvents.payload }).from(dataEvents).where(eq(dataEvents.objectId, row!.id))).map((e) => e.payload["changes"]);
    await t.db.update(tickets).set({ taskTypeId: own }).where(eq(tickets.id, row!.id));
    await t.db.update(tickets).set({ type: "bug" }).where(eq(tickets.id, row!.id));
    expect(await changesOf()).toEqual([["taskType"], ["type", "taskType"]]);
  });

  it("un filtro salvato si raggruppa per `taskType`; un valore sconosciuto viola ancora il CHECK", async () => {
    await expect(t.db.insert(taskFilters).values({ name: "Fasi", visibility: "public", view: "list", groupBy: "taskType" })).resolves.toBeTruthy();
    expect(await pgCode(t.db.insert(taskFilters).values({ name: "X", visibility: "public", view: "list", groupBy: "boh" as "none" }))).toBe("23514");
  });

  it("eliminare il progetto porta via tipi e task", async () => {
    const [p] = await t.db.insert(projects).values({ name: "Via", slug: `via-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    const own = await taskType("Fase", p!.id);
    await ticket(p!.id, own);
    await t.db.delete(projects).where(eq(projects.id, p!.id));
    expect(await t.db.select().from(projectTaskTypes).where(eq(projectTaskTypes.projectId, p!.id))).toEqual([]);
  });
});
