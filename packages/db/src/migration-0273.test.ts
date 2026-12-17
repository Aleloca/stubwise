import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decisionSourceSchema } from "@stubwise/shared";
import { automationRunInputs, automationRuns, automations, decisionRequests, projectDecisions, tickets, users } from "./schema.js";
import { expectSqlState, seedDecisionRequest, seedTicket, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0273 (Sviluppo prodotti, fetta 4.2, piano
 * `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`, D10 e D11):
 * la sveglia dell'esecuzione che aspetta una decisione nasce nel DB, e il
 * registro accetta le voci `automation`.
 */
let t: TestDb;
let projectId: string;
let ticketId: string;
let userId: string;
let automationId: string;
let n = 1;

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId, ticketId } = await seedTicket(t.db));
  userId = (await t.db.insert(users).values({ email: `d-${randomUUID()}@x.test`, passwordHash: "x", role: "member" }).returning())[0]!.id;
  automationId = (await t.db.insert(automations).values({ code: `W${randomUUID().slice(0, 5)}-A1`, seq: 1, name: "A", projectId }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const newRun = async () =>
  (await t.db.insert(automationRuns).values({ automationId, n: n++, version: 1, title: "R", origin: "manual" }).returning())[0]!.id;

const askFor = async (runId: string | null, opts: { ticketId?: string; options?: string[] } = {}) => {
  const { id } = await seedDecisionRequest(t.db, { ticketId: opts.ticketId ?? ticketId, askedOfUserId: userId, options: opts.options ?? ["Approvato", "Non approvato"] });
  if (runId) await t.db.update(decisionRequests).set({ automationRunId: runId }).where(eq(decisionRequests.id, id));
  return id;
};

const inputsOf = async (runId: string) =>
  t.db.select({ input: automationRunInputs.input, byId: automationRunInputs.byId }).from(automationRunInputs).where(eq(automationRunInputs.runId, runId));

describe("migrazione 0273: la sveglia della decisione", () => {
  it("la risposta con un'opzione mette in coda l'input con il testo dell'opzione e chi ha risposto", async () => {
    const run = await newRun();
    const id = await askFor(run);
    expect(await inputsOf(run)).toEqual([]);
    await t.db.update(decisionRequests).set({ answeredAt: new Date(), answerOptionIndex: 1, answeredByUserId: userId }).where(eq(decisionRequests.id, id));
    expect(await inputsOf(run)).toEqual([
      { input: { kind: "event", payload: { kind: "decision", decisionId: id, arrivata: true, risposta: "Non approvato", da: userId } }, byId: userId },
    ]);
  });

  it("una risposta libera porta il suo testo", async () => {
    const run = await newRun();
    const id = await askFor(run, { options: [] });
    await t.db.update(decisionRequests).set({ answeredAt: new Date(), answerText: "Va bene così", answeredByUserId: userId }).where(eq(decisionRequests.id, id));
    expect((await inputsOf(run))[0]!.input).toMatchObject({ payload: { arrivata: true, risposta: "Va bene così" } });
  });

  it("il ritiro sveglia con `arrivata = false` e i dati vuoti", async () => {
    const run = await newRun();
    const id = await askFor(run);
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, id));
    expect(await inputsOf(run)).toEqual([
      { input: { kind: "event", payload: { kind: "decision", decisionId: id, arrivata: false, risposta: "", da: "" } }, byId: null },
    ]);
  });

  it("la task eliminata porta via la decisione aperta in cascata: vale come ritiro", async () => {
    const run = await newRun();
    const [other] = await t.db.insert(tickets).values({ projectId, number: 500 + n++, title: "Via", type: "task", priority: "medium", source: "manual" }).returning();
    const id = await askFor(run, { ticketId: other!.id });
    await t.db.delete(tickets).where(eq(tickets.id, other!.id));
    expect(await inputsOf(run)).toEqual([
      { input: { kind: "event", payload: { kind: "decision", decisionId: id, arrivata: false, risposta: "", da: "" } }, byId: null },
    ]);
  });

  it("una decisione già chiusa che sparisce non sveglia di nuovo", async () => {
    const run = await newRun();
    const id = await askFor(run);
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, id));
    await t.db.delete(decisionRequests).where(eq(decisionRequests.id, id));
    expect(await inputsOf(run)).toHaveLength(1);
  });

  it("niente per una decisione senza esecuzione, né per un'esecuzione che non c'è più", async () => {
    const before = (await t.db.select().from(automationRunInputs)).length;
    const plain = await askFor(null);
    await t.db.update(decisionRequests).set({ answeredAt: new Date(), answerOptionIndex: 0, answeredByUserId: userId }).where(eq(decisionRequests.id, plain));
    const run = await newRun();
    const id = await askFor(run);
    await t.db.delete(automationRuns).where(eq(automationRuns.id, run));
    const [row] = await t.db.select({ runId: decisionRequests.automationRunId }).from(decisionRequests).where(eq(decisionRequests.id, id));
    expect(row!.runId).toBeNull();
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, id));
    expect((await t.db.select().from(automationRunInputs)).length).toBe(before);
  });

  it("niente per un'esecuzione già finita (la decisione si ritira dopo la fine)", async () => {
    const run = await newRun();
    const id = await askFor(run);
    await t.db.update(automationRuns).set({ status: "cancelled" }).where(eq(automationRuns.id, run));
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, id));
    expect(await inputsOf(run)).toEqual([]);
  });

  it("`waiting_decision_id` torna NULL se la decisione sparisce", async () => {
    const run = await newRun();
    const id = await askFor(run);
    await t.db.update(automationRuns).set({ waitingDecisionId: id }).where(eq(automationRuns.id, run));
    await t.db.delete(decisionRequests).where(eq(decisionRequests.id, id));
    const [r] = await t.db.select({ w: automationRuns.waitingDecisionId }).from(automationRuns).where(eq(automationRuns.id, run));
    expect(r!.w).toBeNull();
  });
});

describe("migrazione 0273: il registro con `automation`", () => {
  const entry = (source: string) => ({
    projectId,
    source: source as "automation",
    sourceKey: `k-${randomUUID()}`,
    title: "T",
    decision: "D",
  });

  it("il CHECK accetta `automation` e rifiuta un'origine ignota", async () => {
    await t.db.insert(projectDecisions).values(entry("automation"));
    await expectSqlState(t.db.insert(projectDecisions).values(entry("robot")), "23514");
  });

  it("la prova del rollback: lo schema di prima rifiuta una voce `automation`, quello nuovo la legge", () => {
    // Lo `z.enum` chiuso del server di prima: `projectDecisionSchema` senza
    // `readerSchema`, quindi una voce sola manda in 500 il registro (piano, «Rilascio e rollback»).
    const before = decisionSourceSchema.exclude(["automation"]);
    expect(before.options).toEqual(["ask_user", "plan_review", "pulse", "manual", "email", "closure"]);
    expect(before.safeParse("automation").success).toBe(false);
    expect(decisionSourceSchema.safeParse("automation").success).toBe(true);
  });
});
