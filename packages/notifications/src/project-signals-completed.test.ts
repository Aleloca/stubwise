import { aiJobs } from "@stubwise/db";
import { seedTicket, startTestDb, type TestDb } from "@stubwise/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isProjectIdle, PULSE_IN_FLIGHT_STATUSES } from "./project-signals.js";
import { IN_FLIGHT_JOB_STATUSES } from "./actions.js";
import { TERMINAL_JOB_STATUSES } from "./pr-correction-cycle.js";

/**
 * Sviluppo prodotti, fetta 4b: lo stato nuovo `completed` (un'analisi finita
 * senza PR) è terminale per il polso, come una PR aperta: un progetto con
 * solo analisi finite è fermo, e il pulse può proporre.
 */
let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

describe("`completed` per il polso", () => {
  it("non è fra gli stati in volo, è fra i terminali", () => {
    expect(IN_FLIGHT_JOB_STATUSES as readonly string[]).not.toContain("completed");
    expect(PULSE_IN_FLIGHT_STATUSES as readonly string[]).not.toContain("completed");
    expect(TERMINAL_JOB_STATUSES as readonly string[]).toContain("completed");
  });

  it("un progetto con solo un'analisi finita non ha lavoro in volo", async () => {
    const { projectId, ticketId } = await seedTicket(t.db);
    await t.db.insert(aiJobs).values({ ticketId, status: "completed", workKind: "analysis", finishedAt: new Date() });
    const idle = await isProjectIdle(t.db, projectId);
    expect(idle.blockers).not.toContain("job_in_flight");
    expect(idle.blockers).not.toContain("job_held");
    // Il controllo: lo stesso progetto con un fix in corso sì.
    const other = await seedTicket(t.db, { projectId, number: 2 });
    await t.db.insert(aiJobs).values({ ticketId: other.ticketId, status: "fixing" });
    expect((await isProjectIdle(t.db, projectId)).blockers).toContain("job_in_flight");
  });
});
