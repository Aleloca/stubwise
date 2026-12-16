import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiJobs, prCorrections, projectStatuses, ticketLinks, tickets } from "@stubwise/db";
import { seedTicket, startTestDb, type TestDb } from "@stubwise/db/testing";
import { resumeUnblockedJobs } from "./queue.js";

// Sviluppo prodotti, fetta 2 (D5): un job fermo per blocco (`held`, `blocked`) riparte da solo
// quando la sua task non ha più bloccanti aperti, diretti o ereditati.
let t: TestDb;
let projectId: string;
let repositoryId: string;
let closed: string;
let n = 50_000;
beforeAll(async () => {
  t = await startTestDb();
  ({ projectId, repositoryId } = await seedTicket(t.db));
  closed = (await t.db.select().from(projectStatuses).where(eq(projectStatuses.projectId, projectId)).orderBy(asc(projectStatuses.position))).find((s) => s.family === "closed")!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});
const task = async () =>
  (await t.db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!.id;
const heldJob = async (ticketId: string, heldReason: "blocked" | "limit" = "blocked") =>
  (await t.db.insert(aiJobs).values({ ticketId, status: "held", heldReason }).returning())[0]!.id;
const statusOf = async (id: string) => (await t.db.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;

describe("resumeUnblockedJobs", () => {
  it("resta fermo finché il bloccante (anche del padre) è aperto; chiuso, riparte; un held per limite no", async () => {
    const [blocker, phase, sub] = [await task(), await task(), await task()];
    await t.db.insert(ticketLinks).values([
      { sourceTicketId: blocker, targetTicketId: phase, kind: "blocks" },
      { sourceTicketId: phase, targetTicketId: sub, kind: "parent" },
    ]);
    const job = await heldJob(sub);
    const other = await heldJob(await task(), "limit");
    expect(await resumeUnblockedJobs(t.db)).not.toContain(job);
    await t.db.update(tickets).set({ statusId: closed }).where(eq(tickets.id, blocker));
    expect(await resumeUnblockedJobs(t.db)).toContain(job);
    const row = await statusOf(job);
    expect(row.status).toBe("queued");
    expect(row.log).toContain("non è più bloccata");
    expect((await statusOf(other)).status).toBe("held");
  });

  it("review della #220, B6: se la task nel frattempo si è chiusa, il job va skipped, non in coda", async () => {
    const [blocker, done] = [await task(), await task()];
    await t.db.insert(ticketLinks).values({ sourceTicketId: blocker, targetTicketId: done, kind: "blocks" });
    const job = await heldJob(done);
    // Chiusa a mano (a GUC spenta, come un fatto), il bloccante ancora aperto.
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
      await tx.update(tickets).set({ statusId: closed }).where(eq(tickets.id, done));
    });
    expect(await resumeUnblockedJobs(t.db)).not.toContain(job);
    expect((await statusOf(job)).status).toBe("skipped");
  });

  it("verifica della #220, 2: una correzione ferma per blocco su una task chiusa: job e correzione si chiudono INSIEME", async () => {
    const [blocker, done] = [await task(), await task()];
    await t.db.insert(ticketLinks).values({ sourceTicketId: blocker, targetTicketId: done, kind: "blocks" });
    const [correction] = await t.db
      .insert(prCorrections)
      .values({ ticketId: done, repositoryId, prNumber: 9, trigger: "provider", status: "queued" })
      .returning();
    const job = (await t.db.insert(aiJobs).values({ ticketId: done, status: "held", heldReason: "blocked", correctionId: correction!.id }).returning())[0]!.id;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
      await tx.update(tickets).set({ statusId: closed }).where(eq(tickets.id, done));
    });
    expect(await resumeUnblockedJobs(t.db)).not.toContain(job);
    expect((await statusOf(job)).status).toBe("skipped");
    const [row] = await t.db.select().from(prCorrections).where(eq(prCorrections.id, correction!.id));
    expect(row).toMatchObject({ status: "done", outcome: "stopped" });
  });

  // Una correzione ferma per blocco, con la task già chiusa a GUC spenta (come un fatto).
  const blockedCorrection = async (opts: { correctionStatus?: "queued" | "done"; prNumber?: number } = {}) => {
    const [blocker, done] = [await task(), await task()];
    await t.db.insert(ticketLinks).values({ sourceTicketId: blocker, targetTicketId: done, kind: "blocks" });
    const [correction] = await t.db
      .insert(prCorrections)
      .values({ ticketId: done, repositoryId, prNumber: opts.prNumber ?? 11, trigger: "provider", status: opts.correctionStatus ?? "queued" })
      .returning();
    const job = (await t.db.insert(aiJobs).values({ ticketId: done, status: "held", heldReason: "blocked", correctionId: correction!.id }).returning())[0]!.id;
    const original = (await t.db.select({ s: tickets.statusId }).from(tickets).where(eq(tickets.id, done)))[0]!.s;
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
      await tx.update(tickets).set({ statusId: closed }).where(eq(tickets.id, done));
    });
    return { done, correction: correction!, job, original };
  };
  const correctionOf = async (id: string) => (await t.db.select().from(prCorrections).where(eq(prCorrections.id, id)))[0]!;

  it("verifica della #220: la task riaperta dopo la select (sotto il lock della correzione) → né job né correzione si toccano", async () => {
    const { done, correction, job, original } = await blockedCorrection({ prNumber: 12 });
    // Una transazione tiene la correzione: `resumeUnblockedJobs` la trova (select fatta) e si ferma
    // sul FOR UPDATE; intanto la task si riapre, e il commit la sblocca.
    let resumed!: Promise<string[]>;
    await t.db.transaction(async (tx) => {
      await tx.select({ id: prCorrections.id }).from(prCorrections).where(eq(prCorrections.id, correction.id)).for("update");
      resumed = resumeUnblockedJobs(t.db);
      await expect
        .poll(async () => (await t.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where not granted and locktype in ('transactionid', 'tuple')`))[0]!.n, { timeout: 10_000 })
        .toBeGreaterThan(0);
      await tx.update(tickets).set({ statusId: original }).where(eq(tickets.id, done));
    });
    await resumed;
    expect((await statusOf(job)).status).toBe("held");
    expect(await correctionOf(correction.id)).toMatchObject({ status: "queued" });
  });

  it("verifica della #220: la correzione non è più in coda → il job resta skipped, nessuna promozione, e il log lo dice", async () => {
    const { done, correction, job } = await blockedCorrection({ correctionStatus: "done", prNumber: 13 });
    const [pending] = await t.db.insert(prCorrections).values({ ticketId: done, repositoryId, prNumber: 14, trigger: "provider", status: "pending" }).returning();
    await resumeUnblockedJobs(t.db);
    expect((await statusOf(job)).status).toBe("skipped");
    expect((await statusOf(job)).log).toContain("non era più in coda");
    expect((await correctionOf(correction.id)).status).toBe("done");
    expect((await correctionOf(pending!.id)).status).toBe("pending");
  });

  it("verifica della #220: chiusa la correzione, la richiesta in attesa del ticket parte e il suo id va nel log del job", async () => {
    const { done, job } = await blockedCorrection({ prNumber: 15 });
    const [pending] = await t.db.insert(prCorrections).values({ ticketId: done, repositoryId, prNumber: 16, trigger: "provider", status: "pending" }).returning();
    await resumeUnblockedJobs(t.db);
    expect((await correctionOf(pending!.id)).status).toBe("queued");
    expect((await statusOf(job)).log).toContain(`richiesta di correzione in attesa avviata (${pending!.id})`);
  });
});
