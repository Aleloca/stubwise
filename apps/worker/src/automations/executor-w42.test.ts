import { randomUUID } from "node:crypto";
import {
  automationEffects,
  automationRunInputs,
  automationRuns,
  automations,
  automationVersions,
  decisionRequests,
  milestones,
  projectDecisions,
  projectMembers,
  projects,
  projectStatuses,
  projectTaskTypes,
  roles,
  ticketEvents,
  ticketLinks,
  tickets,
  users,
} from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { AutomationFlow, Step } from "@stubwise/shared";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { executeEffect, type EffectEnv } from "./effects.js";
import { executeDueRuns } from "./executor.js";

/**
 * Sviluppo prodotti, fetta 4.2 (piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`,
 * D9–D12): «trova task», «chiedi una decisione», «registra decisione» e
 * «aggiorna task» nell'esecutore vero. Il flusso 2 dello sviluppo prodotti in piccolo: una fase
 * chiusa, la prossima trovata nel traguardo, la decisione chiesta e aspettata
 * senza scadenza, registrata, e la fase avviata se approvata.
 */

let t: TestDb;
let projectId: string;
let code: string;
let ownerId: string;
let leadId: string;
let activeStatus: string;
let seq = 1;
let num = 1;

beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
beforeEach(async () => {
  ({ projectId } = await seedRepository(t.db));
  code = `D${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
  await t.db.update(projects).set({ code }).where(eq(projects.id, projectId));
  const [role] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "project_lead"));
  ownerId = (await t.db.insert(users).values({ email: `${randomUUID()}@x.it`, passwordHash: "x", role: "member", displayName: "Olga" }).returning())[0]!.id;
  leadId = (await t.db.insert(users).values({ email: `${randomUUID()}@x.it`, passwordHash: "x", role: "member", displayName: "Lea" }).returning())[0]!.id;
  await t.db.insert(projectMembers).values([
    { projectId, userId: ownerId, roleId: role!.id },
    { projectId, userId: leadId, roleId: role!.id },
  ]);
  activeStatus = (await t.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, "active"))))[0]!.id;
});
afterAll(async () => {
  await t?.stop();
});

const auto = { mode: "auto" } as const;
const ticket = async (over: Partial<typeof tickets.$inferInsert> = {}) =>
  (await t.db.insert(tickets).values({ projectId, number: num++, title: `Fase ${num}`, type: "task", priority: "medium", source: "manual", ...over }).returning())[0]!;

async function fixtures() {
  const [m] = await t.db.insert(milestones).values({ projectId, name: `PRD${seq++}` }).returning();
  const [phase] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Fase ${seq++}`, position: seq }).returning();
  // La fase dell'evento è chiusa («task chiusa»): «trova task» con «solo aperte» non la riprende.
  const closed = (await t.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, "closed"))))[0]!.id;
  const done = await ticket({ milestoneId: m!.id, taskTypeId: phase!.id, title: "Concept", statusId: closed });
  const next = await ticket({ milestoneId: m!.id, taskTypeId: phase!.id, title: "Design" });
  const later = await ticket({ milestoneId: m!.id, taskTypeId: phase!.id, title: "Prototipo" });
  return { milestone: m!, phase: phase!, done, next, later };
}

const flow2 = (phaseId: string): Step[] => [
  { id: "f", kind: "findTask", milestoneKey: "task.traguardo.id", taskTypeId: phaseId, openOnly: true, as: "fase", approval: auto },
  { id: "d", kind: "askDecision", taskKey: "task.id", who: { personId: leadId }, question: "Approvare {{task.titolo}}?", options: ["Approvato", "Non approvato"], approval: auto },
  {
    id: "c",
    kind: "condition",
    when: { left: { ref: "decisione.risposta" }, op: "is", right: { value: "Approvato" } },
    then: [
      { id: "r", kind: "recordDecision", title: "Fase {{task.titolo}}", decision: "{{decisione.risposta}}", context: "", consequences: "", taskKey: "task.id", decidedBy: { personRef: "decisione.da" }, approval: auto },
      { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: activeStatus, approval: auto },
    ],
    else: [],
  },
];

async function runOf(steps: Step[], event: Record<string, unknown>) {
  const n = seq++;
  const flow: AutomationFlow = { trigger: { kind: "stubwise", event: "task_closed" }, steps, titleTemplate: "Fase chiusa" };
  const [a] = await t.db
    .insert(automations)
    .values({ code: `${code}-A${n}`, seq: n, name: `Auto ${n}`, projectId, ownerId, status: "active", activeSince: new Date() })
    .returning();
  await t.db.insert(automationVersions).values({ automationId: a!.id, n: 1, flow, publishedAt: new Date(), publishedBy: ownerId });
  const [run] = await t.db.insert(automationRuns).values({ automationId: a!.id, n: 1, version: 1, title: "Run", origin: "stubwise", event, projectIds: [projectId] }).returning();
  return { automation: a!, run: run! };
}
const reload = async (id: string) => (await t.db.select().from(automationRuns).where(eq(automationRuns.id, id)))[0]!;
const decisionOf = async (runId: string) => (await t.db.select().from(decisionRequests).where(eq(decisionRequests.automationRunId, runId)))[0];
const answer = (id: string, optionIndex: number) =>
  t.db.update(decisionRequests).set({ answeredAt: new Date(), answerOptionIndex: optionIndex, answeredByUserId: leadId }).where(eq(decisionRequests.id, id));
const eventOf = (f: Awaited<ReturnType<typeof fixtures>>) => ({ task: { id: f.done.id, titolo: "Concept", traguardo: { id: f.milestone.id } } });

describe("Sviluppo prodotti, fetta 4.2: il flusso 2 nell'esecutore", () => {
  it("Approvato: trova la prossima fase, chiede, aspetta senza scadenza, registra e avvia", async () => {
    const f = await fixtures();
    const { run } = await runOf(flow2(f.phase.id), eventOf(f));
    await executeDueRuns({ db: t.db });
    const waiting = await reload(run.id);
    expect(waiting.status).toBe("waiting_event");
    expect(waiting.dueAt).toBeNull();
    const d = await decisionOf(run.id);
    expect(d).toMatchObject({ ticketId: f.done.id, askedByUserId: ownerId, askedOfUserId: leadId, question: "Approvare Concept?", options: ["Approvato", "Non approvato"] });
    expect(waiting.waitingDecisionId).toBe(d!.id);
    expect(waiting.vars).toMatchObject({ "fase.trovata": true, "fase.id": f.next.id, "fase.codice": `${code}-${f.next.number}` });

    // Senza risposta un altro giro non la muove.
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("waiting_event");

    await answer(d!.id, 0);
    await executeDueRuns({ db: t.db });
    const end = await reload(run.id);
    expect(end.status).toBe("done");
    expect(end.waitingDecisionId).toBeNull();
    expect(end.vars).toMatchObject({ "decisione.arrivata": true, "decisione.risposta": "Approvato", "decisione.da": leadId });

    const [entry] = await t.db.select().from(projectDecisions).where(eq(projectDecisions.projectId, projectId));
    expect(entry).toMatchObject({ source: "automation", title: "Fase Concept", decision: "Approvato", ticketId: f.done.id, decidedByUserId: leadId });
    expect(entry!.sourceRef).toMatchObject({ automationRunId: run.id });

    const [next] = await t.db.select().from(tickets).where(eq(tickets.id, f.next.id));
    expect(next!.statusId).toBe(activeStatus);
    const [changed] = await t.db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, f.next.id), eq(ticketEvents.kind, "status_changed")));
    expect(changed).toMatchObject({ actorId: ownerId, payload: expect.objectContaining({ automationRunId: run.id, toStatusId: activeStatus }) });
  });

  it("Non approvato: niente registro né aggiornamento; ritirata: `arrivata = false`", async () => {
    const f = await fixtures();
    const a = await runOf(flow2(f.phase.id), eventOf(f));
    const b = await runOf(flow2(f.phase.id), eventOf(f));
    await executeDueRuns({ db: t.db });
    await answer((await decisionOf(a.run.id))!.id, 1);
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, (await decisionOf(b.run.id))!.id));
    await executeDueRuns({ db: t.db });
    expect((await reload(a.run.id)).status).toBe("done");
    const bEnd = await reload(b.run.id);
    expect(bEnd.status).toBe("done");
    expect(bEnd.vars).toMatchObject({ "decisione.arrivata": false, "decisione.risposta": "", "decisione.da": "" });
    expect(await t.db.select().from(projectDecisions).where(eq(projectDecisions.projectId, projectId))).toEqual([]);
    expect((await t.db.select().from(tickets).where(eq(tickets.id, f.next.id)))[0]!.statusId).not.toBe(activeStatus);
  });

  it("annullata in attesa: la decisione si ritira, e una risposta dopo non rimette niente in coda", async () => {
    const f = await fixtures();
    const { run } = await runOf(flow2(f.phase.id), eventOf(f));
    await executeDueRuns({ db: t.db });
    await t.db.insert(automationRunInputs).values({ runId: run.id, input: { control: "cancel", byId: ownerId }, byId: ownerId });
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("cancelled");
    const d = await decisionOf(run.id);
    expect(d!.withdrawnAt).not.toBeNull();
    // Una risposta che arriva dopo (la pagina rimasta aperta): la richiesta
    // ritirata non si chiude una seconda volta (CHECK `closed_once`), quindi
    // nessuna sveglia e nessuna voce; il giro dopo non muove niente.
    await expect(answer(d!.id, 0)).rejects.toThrow();
    await executeDueRuns({ db: t.db });
    expect(await t.db.select().from(automationRunInputs).where(and(eq(automationRunInputs.runId, run.id), isNull(automationRunInputs.consumedAt)))).toEqual([]);
    expect((await reload(run.id)).status).toBe("cancelled");
    expect(await t.db.select().from(projectDecisions).where(eq(projectDecisions.projectId, projectId))).toEqual([]);
  });

  it("la risposta arrivata mentre l'esecuzione è sospesa resta in coda e vale alla ripresa (review focus 3)", async () => {
    const f = await fixtures();
    const { automation, run } = await runOf(flow2(f.phase.id), eventOf(f));
    await executeDueRuns({ db: t.db });
    await t.db.insert(automationRunInputs).values({ runId: run.id, input: { control: "suspend", byId: ownerId }, byId: ownerId });
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("suspended");
    await answer((await decisionOf(run.id))!.id, 0);
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("suspended");
    await t.db.update(automations).set({ status: "active" }).where(eq(automations.id, automation.id));
    await t.db.insert(automationRunInputs).values({ runId: run.id, input: { control: "resume", byId: ownerId }, byId: ownerId });
    // La ripresa, poi (al giro dopo) la risposta rimasta in coda.
    await executeDueRuns({ db: t.db });
    await executeDueRuns({ db: t.db });
    expect((await reload(run.id)).status).toBe("done");
  });
});

describe("Sviluppo prodotti, fetta 4.2: gli effetti uno per uno", () => {
  const env = async (steps: Step[] = []) => {
    const { automation, run } = await runOf(steps, {});
    return { db: t.db, runId: run.id, runNumber: 1, automation, now: "2027-01-04T08:00:00Z" } satisfies EffectEnv;
  };

  it("«trova task»: nessuna trovata dà `trovata = false`; più di una, la prima con un avviso; rifatto, gli stessi dati", async () => {
    const f = await fixtures();
    const e = await env();
    const none = await executeEffect({ kind: "findTask", stepId: "f", path: "0", args: { milestoneId: f.milestone.id, taskTypeId: randomUUID(), openOnly: true } }, e);
    expect(none).toMatchObject({ input: { ok: true, fields: { trovata: false, id: "" }, reason: "Nessuna task trovata." } });
    const eff = { kind: "findTask" as const, stepId: "f", path: "1", args: { milestoneId: f.milestone.id, taskTypeId: f.phase.id, openOnly: true } };
    const first = await executeEffect(eff, e);
    expect(first).toMatchObject({ input: { ok: true, fields: { trovata: true, id: f.next.id } } });
    expect((first as { input: { reason?: string } }).input.reason).toMatch(/Trovate 2 task/);
    // Chiusa la prima, un passo NUOVO trova la seconda; il passo rifatto ridà la prima.
    const closed = (await t.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, "closed"))))[0]!.id;
    await t.db.update(tickets).set({ statusId: closed }).where(eq(tickets.id, f.next.id));
    expect(await executeEffect(eff, e)).toMatchObject({ input: { fields: { id: f.next.id } } });
    expect(await executeEffect({ ...eff, path: "2" }, e)).toMatchObject({ input: { fields: { id: f.later.id } } });
    // Con «anche chiuse» la prima è quella dell'evento.
    expect(await executeEffect({ ...eff, path: "3", args: { ...eff.args, openOnly: false } }, e)).toMatchObject({ input: { fields: { id: f.done.id } } });
  });

  it("«chiedi una decisione»: Claude, chi non vede la task e un dato vuoto non decidono", async () => {
    const f = await fixtures();
    const e = await env();
    const outsider = (await t.db.insert(users).values({ email: `${randomUUID()}@x.it`, passwordHash: "x", role: "member" }).returning())[0]!.id;
    const ask = (who: unknown, path: string, taskId = f.done.id) => executeEffect({ kind: "askDecision", stepId: "d", path, args: { taskId, who, question: "Q?", options: [] } }, e);
    expect(await ask({ personId: outsider }, "0")).toMatchObject({ input: { ok: false, error: "decision_target_cannot_see" } });
    expect(await ask({ personId: "" }, "1")).toMatchObject({ input: { ok: false, error: "no_recipient" } });
    expect(await ask({ personId: leadId }, "2", "")).toMatchObject({ input: { ok: false, error: "task_not_found" } });
    const ok = await ask({ projectRole: "project_lead" }, "3");
    expect(ok).toMatchObject({ input: { ok: true, fields: { decisionId: expect.any(String) } } });
    // Rifatto: la stessa richiesta, nessuna seconda riga.
    expect(((await ask({ projectRole: "project_lead" }, "3")) as { input: unknown }).input).toEqual((ok as { input: unknown }).input);
    expect(await t.db.select().from(decisionRequests).where(eq(decisionRequests.automationRunId, e.runId))).toHaveLength(1);
  });

  it("«chiedi una decisione» rifatto dopo il ritiro (Riprova): una richiesta nuova; dopo una risposta: la risposta in coda", async () => {
    const f = await fixtures();
    const e = await env();
    const eff = { kind: "askDecision" as const, stepId: "d", path: "0", args: { taskId: f.done.id, who: { personId: leadId }, question: "Q?", options: ["Sì"] } };
    const first = (await executeEffect(eff, e)) as unknown as { input: { fields: { decisionId: string } } };
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, first.input.fields.decisionId));
    const again = (await executeEffect(eff, e)) as unknown as { input: { fields: { decisionId: string } } };
    expect(again.input.fields.decisionId).not.toBe(first.input.fields.decisionId);
    await t.db.update(automationRuns).set({ status: "failed" }).where(eq(automationRuns.id, e.runId));
    await answer(again.input.fields.decisionId, 0);
    expect(await executeEffect(eff, e)).toMatchObject({ input: { fields: { decisionId: again.input.fields.decisionId } } });
    const queued = await t.db.select().from(automationRunInputs).where(eq(automationRunInputs.runId, e.runId));
    expect(queued.map((q) => q.input)).toContainEqual({ kind: "event", payload: { kind: "decision", decisionId: again.input.fields.decisionId, arrivata: true, risposta: "Sì", da: leadId } });
  });

  it("«registra decisione»: una voce per passo e giro, senza chi ha deciso se il dato è vuoto", async () => {
    const f = await fixtures();
    const e = await env();
    const eff = { kind: "recordDecision" as const, stepId: "r", path: "0", args: { title: "T", decision: "D", context: "", consequences: "", taskId: f.done.id, decidedBy: { personId: "" } } };
    expect(await executeEffect(eff, e)).toMatchObject({ input: { ok: true } });
    expect(await executeEffect(eff, e)).toMatchObject({ input: { ok: true } });
    const rows = await t.db.select().from(projectDecisions).where(eq(projectDecisions.projectId, projectId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "automation", decidedByUserId: null, context: null });
    expect((await t.db.select().from(automationEffects).where(eq(automationEffects.runId, e.runId)))[0]!.kind).toBe("decision_record");
  });

  it("«aggiorna task»: una chiusura su una task bloccata fallisce `blocked_by_open` e nomina il bloccante che il proprietario vede (D12)", async () => {
    const f = await fixtures();
    const e = await env();
    await t.db.insert(ticketLinks).values({ sourceTicketId: f.later.id, targetTicketId: f.next.id, kind: "blocks" });
    const closed = (await t.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, "closed"))))[0]!.id;
    const out = await executeEffect({ kind: "updateTask", stepId: "u", path: "0", args: { taskId: f.next.id, statusId: closed, assignee: null, startDate: null, dueDate: null, fields: [] } }, e);
    expect(out).toMatchObject({ input: { ok: false, error: "blocked_by_open", why: { code: "blockedByOpen", params: { task: `${code}-${f.later.number}` } } } });
    expect((await t.db.select().from(tickets).where(eq(tickets.id, f.next.id)))[0]!.statusId).not.toBe(closed);
    expect(await t.db.select().from(automationEffects).where(eq(automationEffects.runId, e.runId))).toEqual([]);
  });

  // Review PR #225, I4: il mondo dell'esecutore sa chi è disattivato.
  it("una persona disattivata non diventa incaricata: «aggiorna task» e «crea task» falliscono `assignee_deactivated`", async () => {
    const f = await fixtures();
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, leadId));
    const e = await env();
    const upd = await executeEffect({ kind: "updateTask", stepId: "u", path: "0", args: { taskId: f.next.id, statusId: null, assignee: { personId: leadId }, startDate: null, dueDate: null, fields: [] } }, e);
    expect(upd).toMatchObject({ input: { ok: false, error: "assignee_deactivated" } });
    expect((await t.db.select().from(tickets).where(eq(tickets.id, f.next.id)))[0]!.assigneeId).toBeNull();
    const created = await executeEffect(
      { kind: "createTask", stepId: "c", path: "1", args: { title: "Nuova", description: "", assignee: { personId: leadId }, dueInDays: null, milestoneCode: null }, projectTarget: { mode: "own" } },
      e,
    );
    expect(created).toMatchObject({ input: { ok: false, error: "assignee_deactivated" } });
    expect(await t.db.select().from(tickets).where(and(eq(tickets.projectId, projectId), eq(tickets.title, "Nuova")))).toEqual([]);
  });

  it("«aggiorna task»: l'inizio dopo la scadenza (con la data che la task ha già) fallisce senza scrivere", async () => {
    const f = await fixtures();
    await t.db.update(tickets).set({ dueDate: "2027-01-05" }).where(eq(tickets.id, f.next.id));
    const e = await env();
    const out = await executeEffect({ kind: "updateTask", stepId: "u", path: "0", args: { taskId: f.next.id, statusId: null, assignee: null, startDate: { anchor: "2027-01-10", days: 0 }, dueDate: null, fields: [] } }, e);
    expect(out).toMatchObject({ input: { ok: false, error: "start_after_due" } });
  });
});
