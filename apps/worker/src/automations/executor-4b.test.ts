import { randomUUID } from "node:crypto";
import { aiJobs, automationEvents, automationRunLog, automationRuns, automations, automationVersions, customFieldGroups, customFields, milestones, projectMembers, projects, projectTaskTypes, roles, tickets, ticketStatusSql, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { AutomationFlow, Step } from "@stubwise/shared";
import { and, eq, sql } from "drizzle-orm";
import type { AgentRunner } from "../agent/runner.js";
import { runAnalysis } from "../analysis/run.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { executeDueRuns } from "./executor.js";

/**
 * Sviluppo prodotti, fetta 4b: Claude incaricato da un'automazione. «Aggiorna
 * task» e «crea task» con `{ claude: true }`, solo su una task di un tipo
 * «analisi», col `runs.start` del proprietario; il lavoro di analisi si accoda
 * nella transazione dell'effetto, e un rifiuto (lavoro già in volo) lascia
 * l'assegnazione e lo dice nel registro.
 */
let t: TestDb;
let projectId: string;
let code: string;
let ownerId: string;
let claudeId: string;
let seq = 1;
let num = 1;

beforeAll(async () => {
  t = await startTestDb();
  claudeId = (await t.db.select({ id: users.id }).from(users).where(eq(users.isAgent, true)))[0]!.id;
}, 120_000);
beforeEach(async () => {
  ({ projectId } = await seedRepository(t.db));
  code = `K${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
  await t.db.update(projects).set({ code }).where(eq(projects.id, projectId));
  ownerId = (await t.db.insert(users).values({ email: `${randomUUID()}@x.it`, passwordHash: "x", role: "member", displayName: "Olga" }).returning())[0]!.id;
  await setOwnerRole("project_lead");
});
afterAll(async () => {
  await t?.stop();
});

async function setOwnerRole(preset: string) {
  await t.db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, ownerId)));
  const [role] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, preset));
  await t.db.insert(projectMembers).values({ projectId, userId: ownerId, roleId: role!.id });
}

const auto = { mode: "auto" } as const;
async function types() {
  const [analysis] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Analisi ${seq++}`, position: seq, claudeWork: "analysis" }).returning();
  const [plain] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Sviluppo ${seq++}`, position: seq }).returning();
  return { analysis: analysis!, plain: plain! };
}
const ticket = async (over: Partial<typeof tickets.$inferInsert> = {}) =>
  (await t.db.insert(tickets).values({ projectId, number: num++, title: `Fase ${num}`, type: "task", priority: "medium", source: "manual", ...over }).returning())[0]!;

async function runOf(steps: Step[], event: Record<string, unknown>) {
  const n = seq++;
  const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "task_closed" }, steps, titleTemplate: "Fase chiusa" };
  const [a] = await t.db.insert(automations).values({ code: `${code}-A${n}`, seq: n, name: `Auto ${n}`, projectId, ownerId, status: "active", activeSince: new Date() }).returning();
  await t.db.insert(automationVersions).values({ automationId: a!.id, n: 1, flow, publishedAt: new Date(), publishedBy: ownerId });
  const [run] = await t.db.insert(automationRuns).values({ automationId: a!.id, n: 1, version: 1, title: "Run", origin: "stubwise", event, projectIds: [projectId] }).returning();
  return run!;
}
const logOf = async (runId: string) => JSON.stringify(await t.db.select().from(automationRunLog).where(eq(automationRunLog.runId, runId)));
const reload = async (id: string) => (await t.db.select().from(automationRuns).where(eq(automationRuns.id, id)))[0]!;
const jobsOf = (ticketId: string) => t.db.select({ status: aiJobs.status, kind: aiJobs.workKind, by: aiJobs.requestedByUserId, gate: aiJobs.planApprovalRequired }).from(aiJobs).where(eq(aiJobs.ticketId, ticketId));
const assigneeOf = async (ticketId: string) => (await t.db.select({ a: tickets.assigneeId }).from(tickets).where(eq(tickets.id, ticketId)))[0]!.a;
const updateToClaude = (key = "task.id"): Step => ({ id: "u", kind: "updateTask", taskKey: key, assignee: { claude: true }, approval: auto });

describe("Claude incaricato da un'automazione (fetta 4b)", () => {
  it("«aggiorna task» su una task «analisi»: Claude incaricato e il lavoro in coda, a nome del proprietario, senza gate", async () => {
    const { analysis } = await types();
    const [m] = await t.db.insert(milestones).values({ projectId, name: `PRD${seq++}` }).returning();
    const target = await ticket({ taskTypeId: analysis.id, milestoneId: m!.id });
    const run = await runOf([updateToClaude()], { task: { id: target.id } });
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("done");
    expect(await assigneeOf(target.id)).toBe(claudeId);
    expect(await jobsOf(target.id)).toEqual([{ status: "queued", kind: "analysis", by: ownerId, gate: false }]);
  });

  it("una task di un altro tipo: l'esecuzione si ferma `claudeNotAnalysis`, niente assegnato né accodato", async () => {
    const { plain } = await types();
    const target = await ticket({ taskTypeId: plain.id });
    const run = await runOf([updateToClaude()], { task: { id: target.id } });
    await executeDueRuns({ db: t.db });
    const r = await reload(run.id);
    expect(r.status).toBe("failed");
    expect(await logOf(run.id)).toContain("claudeNotAnalysis");
    expect(await assigneeOf(target.id)).toBeNull();
    expect(await jobsOf(target.id)).toEqual([]);
  });

  it("un proprietario senza `runs.start`: permesso perso, niente assegnato", async () => {
    const { analysis } = await types();
    const target = await ticket({ taskTypeId: analysis.id });
    await setOwnerRole("contributor");
    const run = await runOf([updateToClaude()], { task: { id: target.id } });
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("failed");
    expect(await assigneeOf(target.id)).toBeNull();
    expect(await jobsOf(target.id)).toEqual([]);
  });

  it("un lavoro già in volo: l'assegnazione resta, nessun secondo job, e il registro lo dice", async () => {
    const { analysis } = await types();
    const target = await ticket({ taskTypeId: analysis.id });
    await t.db.insert(aiJobs).values({ ticketId: target.id, status: "fixing" });
    const run = await runOf([updateToClaude()], { task: { id: target.id } });
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("done");
    expect(await assigneeOf(target.id)).toBe(claudeId);
    expect(await jobsOf(target.id)).toHaveLength(1);
    expect(await logOf(run.id)).toContain("il lavoro non è partito");
  });

  it("«crea task» col tipo «analisi» e Claude: la task nasce a Claude e il lavoro è in coda", async () => {
    const { analysis } = await types();
    const run = await runOf(
      [{ id: "c", kind: "createTask", title: "Analisi di mercato", description: "", assignee: { claude: true }, dueInDays: null, project: { mode: "own" }, milestoneRef: null, approval: auto, taskTypeId: analysis.id, as: "analisi" }],
      {},
    );
    await executeDueRuns({ db: t.db });
    const r = await reload(run.id);
    expect(r.status).toBe("done");
    const taskId = (r.vars as Record<string, string>)["analisi.id"]!;
    expect(await assigneeOf(taskId)).toBe(claudeId);
    expect(await jobsOf(taskId)).toEqual([{ status: "queued", kind: "analysis", by: ownerId, gate: false }]);
  });
});

describe("review della 4b, A1: gli eventi dell'analisi portano l'esecuzione d'origine", () => {
  it("avvio e fine di un'analisi accodata da un'automazione scrivono eventi con quell'origine (la catena li conta); un avvio a mano no", async () => {
    // Un trigger di prova: ogni cambio di stato di una task pubblica un evento, come un trigger vero.
    await t.db.execute(sql`create or replace function test_4b_publish() returns trigger language plpgsql as $$
      begin
        if new.status_id is distinct from old.status_id then
          perform automation_publish_event('source_event', new.project_id, new.id, '{}'::jsonb);
        end if;
        return new;
      end $$`);
    await t.db.execute(sql`drop trigger if exists test_4b_publish on tickets`);
    await t.db.execute(sql`create trigger test_4b_publish after update on tickets for each row execute function test_4b_publish()`);
    try {
      const { analysis } = await types();
      // Un campo del tipo e un esito che lo riempie: la fine dell'analisi gira DAVVERO (review della verifica, A1).
      const [group] = await t.db.insert(customFieldGroups).values({ projectId, name: `Mercato ${seq++}`, appliesTo: "task_type", taskTypeId: analysis.id, position: 1 }).returning({ id: customFieldGroups.id });
      await t.db.insert(customFields).values({ projectId, groupId: group!.id, key: "prezzo", label: "Prezzo", type: "number", config: { decimals: 0 }, position: 1 });
      const target = await ticket({ taskTypeId: analysis.id });
      const run = await runOf([updateToClaude()], { task: { id: target.id } });
      await executeDueRuns({ db: t.db });
      const [job] = await t.db.select().from(aiJobs).where(eq(aiJobs.ticketId, target.id));
      expect(job!.automationRunId).toBe(run.id);
      await t.db.update(aiJobs).set({ status: "triaging" }).where(eq(aiJobs.id, job!.id));
      const output = JSON.stringify({ fields: [{ key: "prezzo", value: 25, sources: [{ url: "https://shop.example/a", title: "Negozio" }], estimate: false, note: null }], summary: "Fatto." });
      const runner: AgentRunner = { async run() { return { output, exitCode: 0 }; } };
      await runAnalysis({ db: t.db, guardPresent: () => true, runner }, { ...job!, status: "triaging" });
      // La fine è girata: job `completed` e la task in revisione (il cambio di stato della FINE).
      expect((await t.db.select({ s: aiJobs.status }).from(aiJobs).where(eq(aiJobs.id, job!.id)))[0]!.s).toBe("completed");
      const [after] = await t.db.select({ status: ticketStatusSql }).from(tickets).where(eq(tickets.id, target.id));
      expect(after!.status).toBe("in_review");
      const events = await t.db.select({ origin: automationEvents.originRunId }).from(automationEvents).where(and(eq(automationEvents.objectId, target.id), eq(automationEvents.kind, "source_event")));
      // Due cambi di stato: l'avvio (in lavorazione) e la fine (in revisione), entrambi con l'origine.
      expect(events.length).toBe(2);
      expect(events.every((e) => e.origin === run.id)).toBe(true);

      // Il controllo: un'analisi avviata da una persona (nessuna origine) scrive eventi senza origine.
      const manual = await ticket({ taskTypeId: analysis.id });
      const [mjob] = await t.db.insert(aiJobs).values({ ticketId: manual.id, workKind: "analysis", status: "triaging", requestedByUserId: ownerId }).returning();
      await runAnalysis({ db: t.db, guardPresent: () => true, runner }, mjob!);
      const mevents = await t.db.select({ origin: automationEvents.originRunId }).from(automationEvents).where(and(eq(automationEvents.objectId, manual.id), eq(automationEvents.kind, "source_event")));
      expect(mevents.length).toBeGreaterThan(0);
      expect(mevents.every((e) => e.origin === null)).toBe(true);
    } finally {
      await t.db.execute(sql`drop trigger if exists test_4b_publish on tickets`);
    }
  });
});
