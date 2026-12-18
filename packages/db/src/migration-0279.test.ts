import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentRuns, aiJobs, aiModelSettings, projectTaskTypes, users } from "./schema.js";
import { expectSqlState, seedTicket, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazioni 0279 e 0280 (con lo stato `completed`) (Sviluppo prodotti, fetta 4b, piano
 * `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`): la strada del
 * lavoro di Claude sul tipo di task, le istruzioni, chi rivede, la strada sul
 * job, l'operazione `task_analysis` e la fase `analysis`.
 */
let t: TestDb;
let projectId: string;
let ticketId: string;

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId, ticketId } = await seedTicket(t.db));
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const taskType = (over: Partial<typeof projectTaskTypes.$inferInsert> = {}) =>
  t.db.insert(projectTaskTypes).values({ projectId, name: `Tipo ${randomUUID().slice(0, 6)}`, position: 0, ...over }).returning();

describe("migrazione 0279: il tipo di task e il lavoro di Claude", () => {
  it("un tipo nasce sulla strada del codice, senza istruzioni né chi rivede", async () => {
    const [type] = await taskType();
    expect(type).toMatchObject({ claudeWork: "code", claudeInstructions: null, reviewerUserId: null, reviewerRole: null });
  });

  it("la strada è codice o analisi, nient'altro (CHECK)", async () => {
    expect((await taskType({ claudeWork: "analysis" }))[0]!.claudeWork).toBe("analysis");
    await expectSqlState(t.db.execute(sql`insert into project_task_types (project_id, name, position, claude_work) values (${projectId}, 'X', 0, 'docs')`), "23514");
  });

  it("le istruzioni stanno in 4000 caratteri (CHECK)", async () => {
    expect((await taskType({ claudeInstructions: "a".repeat(4000) }))[0]!.claudeInstructions).toHaveLength(4000);
    await expectSqlState(taskType({ claudeInstructions: "a".repeat(4001) }), "23514");
  });

  it("chi rivede è una persona o un ruolo, mai tutti e due (CHECK)", async () => {
    const [person] = await t.db.insert(users).values({ email: `r-${randomUUID()}@example.test`, passwordHash: "x", role: "member", displayName: "Chi rivede" }).returning();
    expect((await taskType({ reviewerUserId: person!.id }))[0]!.reviewerUserId).toBe(person!.id);
    expect((await taskType({ reviewerRole: "project_lead" }))[0]!.reviewerRole).toBe("project_lead");
    await expectSqlState(taskType({ reviewerUserId: person!.id, reviewerRole: "project_lead" }), "23514");
  });

  it("eliminare la persona che rivede la toglie dal tipo, che resta", async () => {
    const [person] = await t.db.insert(users).values({ email: `r-${randomUUID()}@example.test`, passwordHash: "x", role: "member", displayName: "Uscente" }).returning();
    const [type] = await taskType({ reviewerUserId: person!.id });
    await t.db.delete(users).where(eq(users.id, person!.id));
    const [after] = await t.db.select().from(projectTaskTypes).where(eq(projectTaskTypes.id, type!.id));
    expect(after!.reviewerUserId).toBeNull();
  });

  it("un job nasce sulla strada del codice, e la strada è codice o analisi (CHECK)", async () => {
    const [job] = await t.db.insert(aiJobs).values({ ticketId }).returning();
    expect(job!.workKind).toBe("code");
    await t.db.update(aiJobs).set({ status: "skipped" }).where(eq(aiJobs.id, job!.id));
    const [analysis] = await t.db.insert(aiJobs).values({ ticketId, workKind: "analysis" }).returning();
    expect(analysis!.workKind).toBe("analysis");
    await t.db.update(aiJobs).set({ status: "skipped" }).where(eq(aiJobs.id, analysis!.id));
    await expectSqlState(t.db.execute(sql`insert into ai_jobs (ticket_id, work_kind) values (${ticketId}, 'docs')`), "23514");
  });

  it("l'operazione `task_analysis` passa i CHECK dei consumi e dei modelli, una sconosciuta no", async () => {
    await t.db.insert(aiModelSettings).values({ operation: "task_analysis", model: "sonnet" });
    await expectSqlState(t.db.execute(sql`insert into ai_model_settings (operation, model) values ('analisi_libera', 'sonnet')`), "23514");
    const [job] = await t.db.insert(aiJobs).values({ ticketId, workKind: "analysis" }).returning();
    // 0280: la fase `analysis` (un valore d'enum nuovo, in una migrazione a sé).
    const [run] = await t.db.insert(agentRuns).values({ operation: "task_analysis", projectId, jobId: job!.id, phase: "analysis", model: "sonnet" }).returning();
    expect(run).toMatchObject({ operation: "task_analysis", phase: "analysis" });
  });

  it("0280: lo stato `completed` di un job finito senza PR", async () => {
    const [job] = await t.db.insert(aiJobs).values({ ticketId, workKind: "analysis", status: "completed", finishedAt: new Date() }).returning();
    expect(job!.status).toBe("completed");
  });
});
