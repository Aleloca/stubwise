import { randomUUID } from "node:crypto";
import {
  automationEvents,
  automationRuns,
  automations,
  automationVersions,
  customFieldGroups,
  customFields,
  customFieldValues,
  driveFolders,
  milestones,
  projectClients,
  projectMembers,
  projects,
  projectTaskTypes,
  roles,
  tickets,
  users,
} from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { AutomationFlow, Condition } from "@stubwise/shared";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { consumeAutomationEvents } from "./consumer.js";

/**
 * Sviluppo prodotti, fetta 4.1 (D3, D4): i dati nuovi dell'inizio — tipo, traguardo, azienda,
 * date, campi personalizzati CONFERMATI — composti dalle righe vere, e
 * l'inizio «traguardo creato». Anche nei filtri.
 */

let t: TestDb;
let projectId: string;
let ownerId: string;
let n = 1;

beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
beforeEach(async () => {
  await t.db.delete(automations);
  await t.db.delete(automationEvents);
  ({ projectId } = await seedRepository(t.db));
  await t.db.update(projects).set({ code: `W${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}` }).where(eq(projects.id, projectId));
  ownerId = (await t.db.insert(users).values({ email: `o-${randomUUID()}@x.it`, passwordHash: "x", role: "member" }).returning())[0]!.id;
  const [role] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "project_lead"));
  await t.db.insert(projectMembers).values({ projectId, userId: ownerId, roleId: role!.id });
});
afterAll(async () => {
  await t?.stop();
});

const flowOn = (event: string, filter?: Condition): AutomationFlow =>
  ({ trigger: { kind: "stubwise", event, ...(filter ? { filter } : {}) }, steps: [], titleTemplate: "Run" }) as AutomationFlow;

async function automation(flow: AutomationFlow) {
  const seq = n++;
  const [a] = await t.db
    .insert(automations)
    .values({ code: `W4-A${seq}-${randomUUID().slice(0, 4)}`, seq, name: `Auto ${seq}`, projectId, ownerId, status: "active", activeSince: new Date(Date.now() - 60_000) })
    .returning();
  await t.db.insert(automationVersions).values({ automationId: a!.id, n: 1, flow, publishedAt: new Date(Date.now() - 60_000), publishedBy: ownerId });
  return a!;
}
const runsOf = (automationId: string) => t.db.select().from(automationRuns).where(eq(automationRuns.automationId, automationId)).orderBy(asc(automationRuns.n));

async function field(appliesTo: "milestone" | "task_type", key: string, type: "text" | "number" | "table", taskTypeId?: string) {
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: `G ${n++}`, appliesTo, taskTypeId: taskTypeId ?? null, position: n }).returning();
  return (
    await t.db
      .insert(customFields)
      .values({ projectId, groupId: g!.id, key, label: key, type, position: 1, config: type === "table" ? { columns: [{ key: "nome", label: "Nome", type: "text" }] } : {} })
      .returning()
  )[0]!;
}

describe("Sviluppo prodotti, fetta 4.1: i dati nuovi dell'inizio", () => {
  it("«traguardo creato» parte col traguardo, la sua data e i campi confermati scritti nella stessa transazione", async () => {
    const a = await automation(flowOn("milestone_created"));
    const owner = await field("milestone", "owner", "text");
    const budget = await field("milestone", "budget", "number");
    await t.db.transaction(async (tx) => {
      const [m] = await tx.insert(milestones).values({ projectId, name: "PRD14", dueDate: new Date("2027-03-31T23:30:00Z") }).returning();
      await tx.insert(customFieldValues).values([
        { projectId, milestoneId: m!.id, fieldId: owner.id, value: "Olga", updatedAt: new Date() },
        // Una bozza non è un dato dell'inizio.
        { projectId, milestoneId: m!.id, fieldId: budget.id, draftValue: 900, draftMeta: { sources: [], estimate: false, note: null }, draftAt: new Date() },
      ]);
    });
    await consumeAutomationEvents({ db: t.db });
    const [run] = await runsOf(a.id);
    const ev = run!.event as { traguardo: Record<string, unknown> };
    expect(ev.traguardo).toMatchObject({ nome: "PRD14", data: "2027-03-31T23:30:00.000Z", campi: { owner: "Olga" } });
    expect(ev.traguardo.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(ev.traguardo.campi).not.toHaveProperty("budget");
  });

  it("una task chiusa porta tipo, traguardo, azienda coi ruoli, date e campi (una tabella come elenco di celle)", async () => {
    const [type] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase · Budget", position: 1 }).returning();
    const fornitori = await field("task_type", "fornitori", "table", type!.id);
    const [m] = await t.db.insert(milestones).values({ projectId, name: "PRD14" }).returning();
    const [folder] = await t.db.insert(driveFolders).values({ projectId, name: `F${n++}` }).returning();
    const [company] = await t.db.insert(projectClients).values({ projectId, name: "Vetreria", rootFolderId: folder!.id, roles: ["supplier"] }).returning();
    const a = await automation(flowOn("task_created"));
    const [task] = await t.db
      .insert(tickets)
      .values({ projectId, number: 500 + n++, title: "Budget", type: "task", priority: "medium", source: "manual", taskTypeId: type!.id, milestoneId: m!.id, clientId: company!.id, startDate: "2027-01-08", dueDate: "2027-01-29" })
      .returning();
    await t.db.insert(customFieldValues).values({ projectId, ticketId: task!.id, fieldId: fornitori.id, value: [{ id: "r1", cells: { nome: "Lumen" } }], updatedAt: new Date() });
    await consumeAutomationEvents({ db: t.db });
    const ev = (await runsOf(a.id))[0]!.event as { task: Record<string, unknown> };
    expect(ev.task).toMatchObject({
      id: task!.id,
      tipo: { id: type!.id, nome: "Fase · Budget" },
      traguardo: { id: m!.id, nome: "PRD14" },
      azienda: { id: company!.id, nome: "Vetreria", ruoli: ["supplier"] },
      inizio: "2027-01-08",
      scadenza: "2027-01-29",
      campi: { fornitori: [{ nome: "Lumen" }] },
    });
  });

  it("i filtri sul tipo (per id) e su un campo", async () => {
    const [budget] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase · Budget", position: 1 }).returning();
    const [other] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase · Grafiche", position: 2 }).returning();
    const importo = await field("task_type", "importo", "number", budget!.id);
    const byType = await automation(flowOn("task_created", { left: { ref: "task.tipo.id" }, op: "is", right: { value: budget!.id } }));
    const bigOnly = await automation(flowOn("task_created", { left: { ref: "task.campi.importo" }, op: "gt", right: { value: 1000 } }));
    const insertTask = async (taskTypeId: string, amount: number | null) =>
      t.db.transaction(async (tx) => {
        const [row] = await tx.insert(tickets).values({ projectId, number: 700 + n++, title: "T", type: "task", priority: "medium", source: "manual", taskTypeId }).returning();
        if (amount !== null) await tx.insert(customFieldValues).values({ projectId, ticketId: row!.id, fieldId: importo.id, value: amount, updatedAt: new Date() });
      });
    await insertTask(budget!.id, 5000);
    await insertTask(budget!.id, 10);
    await insertTask(other!.id, null);
    await consumeAutomationEvents({ db: t.db });
    expect(await runsOf(byType.id)).toHaveLength(2);
    expect(await runsOf(bigOnly.id)).toHaveLength(1);
  });

  it("solo i campi del tipo di adesso: un valore rimasto da un altro tipo non c'è", async () => {
    const [budget] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase · Budget", position: 1 }).returning();
    const [other] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase · Ordine", position: 2 }).returning();
    const importo = await field("task_type", "importo", "number", budget!.id);
    const numero = await field("task_type", "numero", "text", other!.id);
    const a = await automation(flowOn("task_created"));
    await t.db.transaction(async (tx) => {
      const [row] = await tx.insert(tickets).values({ projectId, number: 900 + n++, title: "T", type: "task", priority: "medium", source: "manual", taskTypeId: budget!.id }).returning();
      await tx.insert(customFieldValues).values([
        { projectId, ticketId: row!.id, fieldId: importo.id, value: 10, updatedAt: new Date() },
        { projectId, ticketId: row!.id, fieldId: numero.id, value: "ORD-1", updatedAt: new Date() },
      ]);
    });
    await consumeAutomationEvents({ db: t.db });
    const ev = (await runsOf(a.id))[0]!.event as { task: { campi: Record<string, unknown> } };
    expect(ev.task.campi).toEqual({ importo: 10 });
  });

  it("review B4: le celle delle colonne archiviate di una tabella non sono dati dell'inizio", async () => {
    const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: `G ${n++}`, appliesTo: "milestone", position: n }).returning();
    const [f] = await t.db
      .insert(customFields)
      .values({
        projectId,
        groupId: g!.id,
        key: "fornitori",
        label: "Fornitori",
        type: "table",
        position: 1,
        config: { columns: [{ id: randomUUID(), key: "nome", label: "Nome", type: "text", config: {}, archived: false }, { id: randomUUID(), key: "vecchia", label: "Vecchia", type: "text", config: {}, archived: true }] },
      })
      .returning();
    const a = await automation(flowOn("milestone_created"));
    await t.db.transaction(async (tx) => {
      const [m] = await tx.insert(milestones).values({ projectId, name: `T ${n++}` }).returning();
      await tx.insert(customFieldValues).values({ projectId, milestoneId: m!.id, fieldId: f!.id, value: [{ id: "r1", cells: { nome: "Lumen", vecchia: "segreto" } }], updatedAt: new Date() });
    });
    await consumeAutomationEvents({ db: t.db });
    const ev = (await runsOf(a.id))[0]!.event as { traguardo: { campi: Record<string, unknown> } };
    expect(ev.traguardo.campi).toEqual({ fornitori: [{ nome: "Lumen" }] });
  });

  it("un traguardo nato chiuso non fa partire «traguardo creato»", async () => {
    const a = await automation(flowOn("milestone_created"));
    await t.db.insert(milestones).values({ projectId, name: "Già fatto", status: "closed" });
    await consumeAutomationEvents({ db: t.db });
    expect(await runsOf(a.id)).toEqual([]);
  });
});
