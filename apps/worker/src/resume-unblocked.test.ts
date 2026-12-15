import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiJobs, prCorrections, projectStatuses, ticketLinks, tickets } from "@stubwise/db";
import { seedTicket, startTestDb, type TestDb } from "@stubwise/db/testing";
import { resumeUnblockedJobs } from "./queue.js";

// Wilco 2 (D5): un job fermo per blocco (`held`, `blocked`) riparte da solo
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
});
