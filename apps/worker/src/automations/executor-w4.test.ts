import { randomUUID } from "node:crypto";
import {
  automationRunLog,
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
  ticketLinks,
  tickets,
  users,
} from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { AutomationFlow, Step } from "@stubwise/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { executeEffect } from "./effects.js";
import { executeDueRuns } from "./executor.js";

/**
 * Sviluppo prodotti, fetta 4.1 (D2, D5, D6): il «crea task» ricco nell'esecutore vero. Il flusso
 * 1 dello sviluppo prodotti in piccolo: dal traguardo, le fasi col tipo, le date in catena, il
 * padre, i blocchi, l'azienda e i valori dei campi; tutto in UNA transazione
 * per passo, e un passo rifatto ridà gli stessi dati.
 */

let t: TestDb;
let projectId: string;
let code: string;
let ownerId: string;
let seq = 1;

beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
beforeEach(async () => {
  ({ projectId } = await seedRepository(t.db));
  code = `W${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
  await t.db.update(projects).set({ code }).where(eq(projects.id, projectId));
  ownerId = (await t.db.insert(users).values({ email: `${randomUUID()}@x.it`, passwordHash: "x", role: "member", displayName: "Olga" }).returning())[0]!.id;
  const [role] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "project_lead"));
  await t.db.insert(projectMembers).values({ projectId, userId: ownerId, roleId: role!.id });
});
afterAll(async () => {
  await t?.stop();
});

const auto = { mode: "auto" } as const;
const task = (id: string, over: Partial<Extract<Step, { kind: "createTask" }>> = {}): Step => ({
  id,
  kind: "createTask",
  title: `Fase ${id}`,
  description: "",
  assignee: null,
  dueInDays: null,
  project: { mode: "own" },
  milestoneRef: null,
  approval: auto,
  ...over,
});

async function runOf(steps: Step[], event: Record<string, unknown>) {
  const n = seq++;
  const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "milestone_created" }, steps, titleTemplate: "Prodotto" };
  const [a] = await t.db
    .insert(automations)
    .values({ code: `${code}-A${n}`, seq: n, name: `Auto ${n}`, projectId, ownerId, status: "active", activeSince: new Date() })
    .returning();
  await t.db.insert(automationVersions).values({ automationId: a!.id, n: 1, flow, publishedAt: new Date(), publishedBy: ownerId });
  const [run] = await t.db.insert(automationRuns).values({ automationId: a!.id, n: 1, version: 1, title: "Run", origin: "stubwise", event, projectIds: [projectId] }).returning();
  return { automation: a!, run: run! };
}
const reload = async (id: string) => (await t.db.select().from(automationRuns).where(eq(automationRuns.id, id)))[0]!;
const ticketsOfRun = (id: string) => t.db.select().from(tickets).where(eq(tickets.automationRunId, id)).orderBy(asc(tickets.number));

async function fixtures() {
  const [budgetType] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase · Budget", position: 1 }).returning();
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "Budget", appliesTo: "task_type", taskTypeId: budgetType!.id, position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "importo", label: "Importo", type: "number", position: 1 });
  const [m] = await t.db.insert(milestones).values({ projectId, name: "PRD14", dueDate: new Date("2027-03-31T23:30:00Z") }).returning();
  const [folder] = await t.db.insert(driveFolders).values({ projectId, name: `F${seq++}` }).returning();
  const [company] = await t.db.insert(projectClients).values({ projectId, name: `Vetreria ${seq++}`, rootFolderId: folder!.id, roles: ["supplier"] }).returning();
  return { budgetType: budgetType!, milestone: m!, company: company! };
}

describe("Sviluppo prodotti, fetta 4.1: «crea task» ricco", () => {
  it("il flusso 1 in piccolo: fasi in catena dal giorno del traguardo (a Roma), padre, blocchi, tipo, azienda, valori", async () => {
    const { budgetType, milestone, company } = await fixtures();
    const { run } = await runOf(
      [
        task("a", { as: "fase1", milestoneKey: "traguardo.id", startDate: { from: "traguardo.data", days: 0 }, dueDate: { from: "traguardo.data", days: 7 } }),
        task("b", {
          as: "fase2",
          milestoneKey: "traguardo.id",
          taskTypeId: budgetType.id,
          clientId: company.id,
          blockedByKeys: ["fase1.id"],
          startDate: { from: "fase1.scadenza", days: 0 },
          dueDate: { from: "fase1.scadenza", days: 21 },
          fields: [{ key: "importo", value: "1200" }],
        }),
        task("c", { title: "Sotto-attività", parentKey: "fase2.id" }),
      ],
      { traguardo: { id: milestone.id, data: "2027-03-31T23:30:00.000Z", nome: "PRD14" } },
    );
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("done");
    const [f1, f2, sub] = await ticketsOfRun(run.id);
    // 23:30 UTC del 31 marzo è il 1° aprile a Roma; poi 7 e 21 giorni di calendario.
    expect(f1).toMatchObject({ startDate: "2027-04-01", dueDate: "2027-04-08", milestoneId: milestone.id });
    expect(f2).toMatchObject({ startDate: "2027-04-08", dueDate: "2027-04-29", taskTypeId: budgetType.id, clientId: company.id, milestoneId: milestone.id });
    const links = await t.db.select().from(ticketLinks).where(inArray(ticketLinks.targetTicketId, [f2!.id, sub!.id]));
    expect(links.map((l) => [l.sourceTicketId, l.targetTicketId, l.kind]).sort()).toEqual(
      [
        [f1!.id, f2!.id, "blocks"],
        [f2!.id, sub!.id, "parent"],
      ].sort(),
    );
    const [value] = await t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, f2!.id));
    expect(value!.value).toBe(1200);
    // Il registro dice cosa ha scritto il passo col nome.
    const log = await t.db.select().from(automationRunLog).where(and(eq(automationRunLog.runId, run.id), eq(automationRunLog.stepId, "a")));
    expect(log.find((l) => l.outcome === "ok")!.output).toMatchObject({ "fase1.id": f1!.id, "fase1.scadenza": "2027-04-08" });
  });

  it("un rifiuto a metà non lascia niente: un valore che lo scrittore dei campi rifiuta annulla anche la task", async () => {
    const { budgetType } = await fixtures();
    // 12,5 è un numero (il piano lo accetta), ma il campo è intero: lo rifiuta lo scrittore, DOPO la task.
    const { run } = await runOf([task("a", { taskTypeId: budgetType.id, fields: [{ key: "importo", value: "12,5" }] })], {});
    await executeDueRuns({ db: t.db });
    const after = await reload(run.id);
    expect(after).toMatchObject({ status: "failed", error: "invalid_input" });
    expect(await ticketsOfRun(run.id)).toEqual([]);
  });

  it("un bloccante vuoto (il dato non c'è) è task_not_found, e niente task", async () => {
    const { run } = await runOf([task("a", { blockedByKeys: ["traguardo.id"] })], { traguardo: { id: "" } });
    await executeDueRuns({ db: t.db });
    expect(await reload(run.id)).toMatchObject({ status: "failed", error: "task_not_found" });
    expect(await ticketsOfRun(run.id)).toEqual([]);
  });

  it("review B1: un proprietario che crea ma non modifica (Contributor) non scrive valori né legami: permission_lost, e niente task", async () => {
    const { budgetType } = await fixtures();
    const [contributor] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "contributor"));
    await t.db.update(projectMembers).set({ roleId: contributor!.id }).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, ownerId)));
    const [parent] = await t.db.insert(tickets).values({ projectId, number: 9000 + seq++, title: "Padre", type: "task", priority: "medium", source: "manual", requestedByUserId: ownerId }).returning();
    const withValues = await runOf([task("a", { taskTypeId: budgetType.id, fields: [{ key: "importo", value: "3" }] })], {});
    const withParent = await runOf([task("a", { parentKey: "padre.id" })], { padre: { id: parent!.id } });
    const plain = await runOf([task("a")], {});
    await executeDueRuns({ db: t.db });
    expect(await reload(withValues.run.id)).toMatchObject({ status: "failed", error: "permission_lost" });
    expect(await reload(withParent.run.id)).toMatchObject({ status: "failed", error: "permission_lost" });
    expect(await ticketsOfRun(withValues.run.id)).toEqual([]);
    expect(await ticketsOfRun(withParent.run.id)).toEqual([]);
    // Senza valori né legami basta `tickets.create`, come prima.
    expect(await reload(plain.run.id)).toMatchObject({ status: "done" });
  });

  it("review B8: un padre di un altro progetto è task_other_project; un id che non è un uuid è task_not_found", async () => {
    const { projectId: other } = await seedRepository(t.db);
    const [foreign] = await t.db.insert(tickets).values({ projectId: other, number: 1, title: "Altrove", type: "task", priority: "medium", source: "manual" }).returning();
    const a = await runOf([task("a", { parentKey: "padre.id" })], { padre: { id: foreign!.id } });
    const b = await runOf([task("a", { parentKey: "padre.id" })], { padre: { id: "------------------------------------" } });
    await executeDueRuns({ db: t.db });
    expect(await reload(a.run.id)).toMatchObject({ status: "failed", error: "task_other_project" });
    expect(await reload(b.run.id)).toMatchObject({ status: "failed", error: "task_not_found" });
  });

  it("un passo rifatto ridà gli stessi dati in uscita, senza una seconda task", async () => {
    const { automation, run } = await runOf([task("a")], {});
    const eff = {
      kind: "createTask" as const,
      stepId: "a",
      path: "0",
      args: { title: "Una", description: "", assignee: null, dueInDays: 3, milestoneCode: null },
      projectTarget: { mode: "own" as const },
    };
    const env = { db: t.db, runId: run.id, runNumber: 1, automation: { id: automation.id, code: automation.code, name: automation.name, projectId, ownerId }, now: "2027-01-01T08:00:00.000Z" };
    const first = (await executeEffect(eff, env)) as { input: { fields: Record<string, unknown> } };
    const second = (await executeEffect(eff, env)) as { input: { fields: Record<string, unknown> } };
    expect(first.input.fields).toMatchObject({ scadenza: "2027-01-04", titolo: "Una" });
    expect(second.input.fields).toEqual(first.input.fields);
    expect(await ticketsOfRun(run.id)).toHaveLength(1);
  });
});
