import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiJobs, automationRuns, automations, projectTaskTypes, tickets, users, type Db } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { PRESET_ROLES, type ProjectPermission } from "@stubwise/shared";
import { createTicket } from "../db/tickets.js";
import { startRun, type ProjectActor } from "./jobs.js";

/**
 * Sviluppo prodotti, fetta 4b (piano `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`):
 * `startRun` sceglie la strada del lavoro dal TIPO della task. Un tipo
 * «analisi» fa un job `work_kind = 'analysis'` senza piano e senza gate (P3:
 * restano `runs.start`, budget, blocco e lock); tutto il resto resta codice.
 */
let testDb: TestDb;
let db: Db;
let projectId: string;
let analysisTypeId: string;
let codeTypeId: string;
/** Legacy Member: senza `plans.approve`, quindi un fix passa dal gate. */
let operator: ProjectActor;

const permissionsOf = (key: string) => new Set(PRESET_ROLES.find((r) => r.key === key)!.permissions as ProjectPermission[]);

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  ({ projectId } = await seedRepository(db));
  const [u] = await db.insert(users).values({ email: `op-${randomUUID()}@example.com`, passwordHash: "x", role: "member" }).returning({ id: users.id });
  operator = { id: u!.id, permissions: permissionsOf("legacy_member") };
  const [a] = await db.insert(projectTaskTypes).values({ projectId, name: "Analisi", position: 1, claudeWork: "analysis" }).returning();
  const [c] = await db.insert(projectTaskTypes).values({ projectId, name: "Sviluppo", position: 2 }).returning();
  analysisTypeId = a!.id;
  codeTypeId = c!.id;
}, 120_000);

afterAll(async () => {
  await testDb.stop();
});

async function seedTask(opts: { type?: "task" | "bug"; taskTypeId?: string | null; plan?: string } = {}): Promise<string> {
  const ticket = await createTicket(db, {
    projectId,
    title: "Task di servizio",
    type: opts.type ?? "task",
    priority: "medium",
    source: "manual",
    actorId: null,
    ...(opts.plan === undefined ? {} : { implementationPlan: opts.plan }),
  });
  if (opts.taskTypeId) await db.update(tickets).set({ taskTypeId: opts.taskTypeId }).where(eq(tickets.id, ticket.id));
  return ticket.id;
}
const jobOf = async (jobId: string) => (await db.select().from(aiJobs).where(eq(aiJobs.id, jobId)))[0]!;

describe("startRun: la strada dell'analisi (fetta 4b)", () => {
  it("una task di tipo analisi: job `analysis` in coda, senza gate né piano, anche per chi non approva e con un piano salvato", async () => {
    const ticketId = await seedTask({ taskTypeId: analysisTypeId, plan: "Un piano rimasto da prima" });
    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toMatchObject({ ok: true, status: "queued" });
    const job = await jobOf((result as { jobId: string }).jobId);
    expect(job).toMatchObject({ workKind: "analysis", status: "queued", planApprovalRequired: false, resumeMode: null, planText: null, requestedByUserId: operator.id });
  });

  it("review della 4b (A1): un avvio da persona azzera l'esecuzione d'origine del job riciclato", async () => {
    const ticketId = await seedTask({ taskTypeId: analysisTypeId });
    const [a] = await db.insert(automations).values({ code: "TST-A1", seq: 1, name: "Auto", projectId, ownerId: operator.id, status: "active", activeSince: new Date() }).returning({ id: automations.id });
    const [run] = await db.insert(automationRuns).values({ automationId: a!.id, n: 1, version: 1, title: "Run", origin: "stubwise", event: {}, projectIds: [projectId] }).returning({ id: automationRuns.id });
    const [old] = await db.insert(aiJobs).values({ ticketId, workKind: "analysis", status: "failed", automationRunId: run!.id }).returning({ id: aiJobs.id });
    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toMatchObject({ ok: true, jobId: old!.id, status: "queued" });
    expect(await jobOf(old!.id)).toMatchObject({ status: "queued", automationRunId: null, requestedByUserId: operator.id });
  });

  it("il controllo: un tipo «codice» col piano salvato passa dal gate come sempre, job `code`", async () => {
    const ticketId = await seedTask({ taskTypeId: codeTypeId, plan: "Il piano" });
    const result = await startRun(db, { ticketId, actor: operator });
    expect(result).toMatchObject({ ok: true, status: "awaiting_plan_approval" });
    expect((await jobOf((result as { jobId: string }).jobId)).workKind).toBe("code");
  });

  it("senza tipo, o un bug, è codice; anche `requirePlanApproval` non mette un'analisi sul gate", async () => {
    const plain = await startRun(db, { ticketId: await seedTask(), actor: operator });
    expect((await jobOf((plain as { jobId: string }).jobId)).workKind).toBe("code");
    const bug = await startRun(db, { ticketId: await seedTask({ type: "bug" }), actor: operator });
    expect((await jobOf((bug as { jobId: string }).jobId)).workKind).toBe("code");
    const forced = await startRun(db, { ticketId: await seedTask({ taskTypeId: analysisTypeId, plan: "x" }), actor: operator, requirePlanApproval: true });
    expect(forced).toMatchObject({ ok: true, status: "queued" });
    expect((await jobOf((forced as { jobId: string }).jobId)).planApprovalRequired).toBe(false);
  });

  it("restano `runs.start` e il lavoro già in corso", async () => {
    const ticketId = await seedTask({ taskTypeId: analysisTypeId });
    expect(await startRun(db, { ticketId, actor: { id: operator.id, permissions: permissionsOf("viewer") } })).toEqual({ ok: false, error: "forbidden" });
    expect(await startRun(db, { ticketId, actor: operator })).toMatchObject({ ok: true });
    expect(await startRun(db, { ticketId, actor: operator })).toMatchObject({ ok: false, error: "job_in_flight" });
  });

  it("dopo un'analisi `completed` (stato nuovo della 4b) si rilancia: nessun `job_in_flight`, stesso job di nuovo in coda", async () => {
    const ticketId = await seedTask({ taskTypeId: analysisTypeId });
    const first = (await startRun(db, { ticketId, actor: operator })) as { jobId: string };
    await db.update(aiJobs).set({ status: "completed", finishedAt: new Date() }).where(eq(aiJobs.id, first.jobId));
    const again = await startRun(db, { ticketId, actor: operator });
    expect(again).toMatchObject({ ok: true, jobId: first.jobId, status: "queued" });
    expect(await jobOf(first.jobId)).toMatchObject({ status: "queued", workKind: "analysis", finishedAt: null });
  });

  it("un rilancio dopo un lavoro finito ricicla il job, e il tipo cambiato nel frattempo cambia la strada", async () => {
    const ticketId = await seedTask({ taskTypeId: codeTypeId });
    const first = (await startRun(db, { ticketId, actor: operator })) as { jobId: string };
    await db.update(aiJobs).set({ status: "failed" }).where(eq(aiJobs.id, first.jobId));
    await db.update(tickets).set({ taskTypeId: analysisTypeId }).where(eq(tickets.id, ticketId));
    const again = (await startRun(db, { ticketId, actor: operator })) as { jobId: string };
    expect(again.jobId).toBe(first.jobId);
    expect(await jobOf(again.jobId)).toMatchObject({ workKind: "analysis", status: "queued" });
  });
});
