import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyClosure, closureTargetsOfThread, crossThreadClosureTargets, proposalActionLabels, reopenClosure, revalidateTarget, settleProposalSuggestion, suggestClosure, type ClosureSourceRef, type ClosureTarget } from "./closures.js";
import type { Db } from "./client.js";
import {
  agentQuestions,
  agentSessions,
  aiJobs,
  backlogItemRequesters,
  backlogItems,
  backlogJobs,
  backlogRefineSessions,
  closures,
  decisionRequests,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  notifications,
  projectMembers,
  projects,
  releaseNotesWritten,
  releases,
  roles,
  ticketEvents,
  tickets,
} from "./schema.js";
import { recordTicketStatusChange } from "./ticket-events.js";
import { ticketStatusSql } from "./ticket-status.js";
import { firstStatusOf, roleInsert, seedEmailMessage, seedRepository, seedTicketRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Lo scrittore unico delle chiusure automatiche
 * (`docs/plans/2026-11-30-chiusure-automatiche-design.md` §3, §4, §6), contro
 * un Postgres vero: le voci di un thread, ogni ramo della rivalidazione,
 * applicare e riaprire per i tre tipi di voce, e `changed_after`.
 */
let t: TestDb;
let db: Db;
let projectId: string;
let repositoryId: string;
let projectCode: string;
let otherProjectId: string;
let userId: string;
let accountId: string;
let ticketSeq = 100;

beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
  ({ projectId, repositoryId } = await seedRepository(db));
  ({ projectId: otherProjectId } = await seedRepository(db));
  const [p] = await db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
  projectCode = p!.code;
  const seeded = await seedEmailMessage(db);
  userId = seeded.userId;
  accountId = seeded.accountId;
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

async function newTask(opts: { projectId?: string; role?: "open" | "in_progress" | "done" } = {}) {
  const pid = opts.projectId ?? projectId;
  const [row] = await db
    .insert(tickets)
    .values({ projectId: pid, number: ++ticketSeq, title: `Task ${ticketSeq}`, type: "task", priority: "medium", source: "email", ...roleInsert(pid, opts.role ?? "in_progress") })
    .returning({ id: tickets.id, number: tickets.number });
  return row!;
}

async function newRequest(status: "new" | "refining" | "ready" | "converted" = "new", pid = projectId) {
  const [item] = await db.insert(backlogItems).values({ projectId: pid, title: "Richiesta", source: "manual", status }).returning({ id: backlogItems.id, number: backlogItems.number });
  return item!;
}

/** Un messaggio nel thread `threadId` della casella di prova. */
async function message(threadId: string, opts: { rfc?: string | null; account?: string } = {}) {
  const [m] = await db
    .insert(emailMessages)
    .values({
      accountId: opts.account ?? accountId,
      gmailMessageId: randomUUID(),
      threadId,
      fromAddress: "cliente@acme.test",
      receivedAt: new Date(),
      rfcMessageId: opts.rfc === undefined ? `<${randomUUID()}@acme.test>` : opts.rfc,
    })
    .returning({ id: emailMessages.id, rfc: emailMessages.rfcMessageId });
  return m!;
}

async function proposal(
  emailMessageId: string,
  opts: { status?: "classified" | "proposed" | "actioned" | "ignored"; pid?: string; audience?: "mail_recipients" | "mailbox_owner"; rfc?: string | null; results?: { kind: string; id: string; code: string | null }[] } = {},
) {
  const [p] = await db
    .insert(emailProposals)
    .values({
      emailMessageId,
      projectId: opts.pid ?? projectId,
      status: opts.status ?? "proposed",
      audience: opts.audience ?? "mail_recipients",
      rfcMessageId: opts.rfc ?? null,
      classification: { summary: "Spostare DB Hotel a Verona", actions: [] },
      results: opts.results ?? null,
    })
    .returning({ id: emailProposals.id });
  return p!.id;
}

/** Un job d'intake concluso che ha prodotto (o fuso in) `itemId`. */
async function intakeJob(itemId: string, pid = projectId) {
  const [j] = await db
    .insert(backlogJobs)
    .values({ projectId: pid, kind: "intake", status: "done", payload: { title: "x", body: "y" } as never, resultItemId: itemId })
    .returning({ id: backlogJobs.id });
  return j!.id;
}

async function card(proposalId: string) {
  const [n] = await db.insert(notifications).values({ userId, kind: "google.proposal", event: { kind: "google.proposal", proposalId }, status: "open" }).returning({ id: notifications.id });
  await db.insert(emailProposalRecipients).values({ proposalId, userId, notificationId: n!.id });
  return n!.id;
}

const task = (id: string, pid = projectId): ClosureTarget => ({ kind: "task", id, projectId: pid });
const request = (id: string, pid = projectId): ClosureTarget => ({ kind: "request", id, projectId: pid });
const prop = (id: string, pid = projectId): ClosureTarget => ({ kind: "email_proposal", id, projectId: pid });
const viaEmail = (emailMessageId: string): ClosureSourceRef => ({ kind: "email", emailMessageId });

async function statusOf(ticketId: string) {
  const [r] = await db.select({ status: ticketStatusSql, statusId: tickets.statusId }).from(tickets).where(eq(tickets.id, ticketId));
  return r!;
}

/** Un thread con una proposta aperta, e una confermata da cui sono nate una task e una richiesta. */
async function threadWithEverything() {
  const threadId = randomUUID();
  const first = await message(threadId);
  const second = await message(threadId);
  // Da fare (famiglia `todo`): una task in lavorazione non si chiude da sola dalla posta.
  const t1 = await newTask({ role: "open" });
  const r1 = await newRequest();
  const job = await intakeJob(r1.id);
  const confirmed = await proposal(first.id, { status: "actioned", rfc: first.rfc, results: [{ kind: "task", id: t1.id, code: null }, { kind: "request", id: job, code: null }, { kind: "milestone", id: randomUUID(), code: null }] });
  const open = await proposal(second.id, { status: "proposed", rfc: second.rfc });
  const resolving = await message(threadId);
  return { threadId, first, second, t1, r1, confirmed, open, resolving };
}

describe("closureTargetsOfThread", () => {
  it("la proposta aperta, più task e richiesta nate dalla confermata, con codice e stato di adesso", async () => {
    const th = await threadWithEverything();
    const out = await closureTargetsOfThread(db, { accountId, threadId: th.threadId, projectIds: [projectId], excludeEmailMessageId: th.resolving.id });
    expect(out.map((x) => [x.kind, x.id])).toEqual([
      ["email_proposal", th.open],
      ["task", th.t1.id],
      ["request", th.r1.id],
    ]);
    expect(out[1]).toMatchObject({ code: `${projectCode}-${th.t1.number}`, status: "open", open: true, proposalId: th.confirmed });
    expect(out[2]).toMatchObject({ code: `${projectCode}-R${th.r1.number}`, status: "new", open: true, proposalId: th.confirmed });
    expect(out[0]).toMatchObject({ code: null, title: "Spostare DB Hotel a Verona", open: true, proposalId: th.open });
  });

  it("fuori: un altro thread, un altro progetto, le proposte `mailbox_owner`, quelle già chiuse e la mail in esame", async () => {
    const threadId = randomUUID();
    const a = await message(threadId);
    const self = await message(threadId);
    await proposal(a.id, { audience: "mailbox_owner" });
    await proposal(a.id, { pid: otherProjectId });
    await proposal(self.id, { rfc: self.rfc });
    const ignored = await message(threadId);
    await proposal(ignored.id, { status: "ignored" });
    const elsewhere = await message(randomUUID());
    await proposal(elsewhere.id);
    expect(await closureTargetsOfThread(db, { accountId, threadId, projectIds: [projectId], excludeEmailMessageId: self.id })).toEqual([]);
    expect(await closureTargetsOfThread(db, { accountId, threadId, projectIds: [] })).toEqual([]);
  });

  it("una condivisa che sta sulla copia di un'ALTRA casella si trova dalla chiave (rfc_message_id)", async () => {
    const other = await seedEmailMessage(db);
    const threadId = randomUUID();
    const mine = await message(threadId);
    const copy = await message(randomUUID(), { account: other.accountId, rfc: mine.rfc });
    const shared = await proposal(copy.id, { rfc: mine.rfc });
    const out = await closureTargetsOfThread(db, { accountId, threadId, projectIds: [projectId] });
    expect(out.map((x) => x.id)).toEqual([shared]);
    // Trovata per chiave, non per thread della casella: mai chiudibile da sola.
    expect(out[0]!.sameMailboxThread).toBe(false);
  });

  it("le voci del thread della stessa casella hanno `sameMailboxThread`", async () => {
    const th = await threadWithEverything();
    const out = await closureTargetsOfThread(db, { accountId, threadId: th.threadId, projectIds: [projectId], excludeEmailMessageId: th.resolving.id });
    expect(out.map((x) => x.sameMailboxThread)).toEqual([true, true, true]);
  });

  it("una task chiusa resta nell'elenco, con `open: false`; una task di un altro progetto nei risultati no", async () => {
    const threadId = randomUUID();
    const m = await message(threadId);
    const done = await newTask({ role: "done" });
    const foreign = await newTask({ projectId: otherProjectId });
    await proposal(m.id, { status: "actioned", results: [{ kind: "task", id: done.id, code: null }, { kind: "task", id: foreign.id, code: null }] });
    const out = await closureTargetsOfThread(db, { accountId, threadId, projectIds: [projectId] });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: done.id, open: false, status: "done" });
  });
});

describe("revalidateTarget", () => {
  it("not_found e other_project, per ogni tipo", async () => {
    expect(await revalidateTarget(db, task(randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(await revalidateTarget(db, request(randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(await revalidateTarget(db, prop(randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    const tk = await newTask();
    expect(await revalidateTarget(db, task(tk.id, otherProjectId))).toEqual({ ok: false, reason: "other_project" });
  });

  it("con la fonte email: una voce di un ALTRO thread non esiste (not_in_thread), una del thread sì", async () => {
    const th = await threadWithEverything();
    const stranger = await newTask();
    expect(await revalidateTarget(db, task(stranger.id), viaEmail(th.resolving.id))).toEqual({ ok: false, reason: "not_in_thread" });
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(th.resolving.id))).toEqual({ ok: true });
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(randomUUID()))).toEqual({ ok: false, reason: "not_in_thread" });
  });

  it("con la fonte email: una mail di CONTESTO del thread (`admitted = false`) non è mai una fonte, né per la chiusura né per la card", async () => {
    const th = await threadWithEverything();
    const context = await message(th.threadId);
    await db.update(emailMessages).set({ admitted: false }).where(eq(emailMessages.id, context.id));
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(context.id), { auto: true })).toEqual({ ok: false, reason: "source_not_admitted" });
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(context.id))).toEqual({ ok: false, reason: "source_not_admitted" });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(context.id) }))).toEqual({ ok: false, reason: "source_not_admitted" });
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(context.id), auto: true, actorId: null }))).toEqual({ ok: false, reason: "source_not_admitted" });
    expect(await db.select().from(closures).where(eq(closures.targetId, th.t1.id))).toEqual([]);
  });

  it("con la fonte release: lo stesso progetto; una proposta della posta solo come card, mai da sola", async () => {
    const [rel] = await db
      .insert(releases)
      .values({ code: `${projectCode}-V${randomUUID().slice(0, 4)}`, seq: 1, projectId, repositoryId, prUrl: "https://x/pr/1", title: "R", mergeSha: "abc", mergedAt: new Date(), viaStubwise: false })
      .returning({ id: releases.id });
    const source: ClosureSourceRef = { kind: "release", releaseId: rel!.id, code: "X-V1" };
    const tk = await newTask();
    expect(await revalidateTarget(db, task(tk.id), source)).toEqual({ ok: true });
    const foreign = await newTask({ projectId: otherProjectId });
    expect(await revalidateTarget(db, task(foreign.id, otherProjectId), source)).toEqual({ ok: false, reason: "other_project" });
    const m = await message(randomUUID());
    const p = await proposal(m.id);
    expect(await revalidateTarget(db, prop(p), source)).toEqual({ ok: true });
    expect(await revalidateTarget(db, prop(p), source, { auto: true })).toEqual({ ok: false, reason: "source_mismatch" });
    expect(await revalidateTarget(db, task(tk.id), { kind: "release", releaseId: randomUUID() })).toEqual({ ok: false, reason: "not_found" });
  });

  it("task: già chiusa, domanda aperta, piano in attesa, job vivo, job held, PR aperta; altrimenti ok", async () => {
    const closed = await newTask({ role: "done" });
    expect(await revalidateTarget(db, task(closed.id))).toEqual({ ok: false, reason: "task_closed" });

    const asked = await newTask();
    const [qJob] = await db.insert(aiJobs).values({ ticketId: asked.id, status: "awaiting_input" }).returning({ id: aiJobs.id });
    await db.insert(agentQuestions).values({ jobId: qJob!.id, ticketId: asked.id, round: 1, question: "A o B?", options: [{ label: "A" }, { label: "B" }] });
    expect(await revalidateTarget(db, task(asked.id))).toEqual({ ok: false, reason: "question_open" });

    const plan = await newTask();
    await db.insert(aiJobs).values({ ticketId: plan.id, status: "awaiting_plan_approval" });
    expect(await revalidateTarget(db, task(plan.id))).toEqual({ ok: false, reason: "plan_awaiting" });

    const busy = await newTask();
    await db.insert(aiJobs).values({ ticketId: busy.id, status: "fixing" });
    expect(await revalidateTarget(db, task(busy.id))).toEqual({ ok: false, reason: "job_alive" });

    const held = await newTask();
    await db.insert(aiJobs).values({ ticketId: held.id, status: "held" });
    expect(await revalidateTarget(db, task(held.id))).toEqual({ ok: false, reason: "job_alive" });

    const withPr = await newTask();
    await seedTicketRepository(db, { ticketId: withPr.id, repositoryId, prUrl: "https://x/pr/9", prNumber: 9, prState: "open" });
    expect(await revalidateTarget(db, task(withPr.id))).toEqual({ ok: false, reason: "pr_open" });

    // Un job finito, una PR mergiata, una domanda con risposta: non fermano niente.
    const free = await newTask();
    const [old] = await db.insert(aiJobs).values({ ticketId: free.id, status: "failed" }).returning({ id: aiJobs.id });
    await db.insert(agentQuestions).values({ jobId: old!.id, ticketId: free.id, round: 1, question: "?", options: [{ label: "A" }, { label: "B" }], answer: { optionIndex: 0 }, answeredAt: new Date() });
    await seedTicketRepository(db, { ticketId: free.id, repositoryId, prUrl: "https://x/pr/10", prNumber: 10, prState: "merged" });
    expect(await revalidateTarget(db, task(free.id))).toEqual({ ok: true });
  });

  it("richiesta: solo `new`/`refining`/`ready`, e nessuna sessione di refinement attiva", async () => {
    const converted = await newRequest("converted");
    expect(await revalidateTarget(db, request(converted.id))).toEqual({ ok: false, reason: "request_not_open" });
    const refining = await newRequest("refining");
    const [s] = await db.insert(agentSessions).values({ ownerKey: `refine:${randomUUID()}`, kind: "backlog_refine", title: "Refine", projectId, backlogItemId: refining.id }).returning({ id: agentSessions.id });
    await db.insert(backlogRefineSessions).values({ itemId: refining.id, agentSessionId: s!.id });
    expect(await revalidateTarget(db, request(refining.id))).toEqual({ ok: false, reason: "refine_alive" });
    await db.update(backlogRefineSessions).set({ status: "closed", closedAt: new Date(), closedReason: "idle" }).where(eq(backlogRefineSessions.itemId, refining.id));
    expect(await revalidateTarget(db, request(refining.id))).toEqual({ ok: true });
  });

  it("richiesta: un job del backlog vivo sulla voce (stima in coda o in corso) → `backlog_job_alive`, e la posta ne fa una card", async () => {
    const th = await threadWithEverything();
    const [j] = await db
      .insert(backlogJobs)
      .values({ projectId, kind: "estimate", status: "running", payload: { itemId: th.r1.id } as never })
      .returning({ id: backlogJobs.id });
    expect(await revalidateTarget(db, request(th.r1.id))).toEqual({ ok: false, reason: "backlog_job_alive" });
    expect(await db.transaction((tx) => applyClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }))).toEqual({
      ok: false,
      reason: "backlog_job_alive",
    });
    expect((await db.select().from(backlogItems).where(eq(backlogItems.id, th.r1.id)))[0]!.status).toBe("new");
    expect(await db.transaction((tx) => suggestClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id) }))).toMatchObject({ ok: true, created: true });
    // Finito, non ferma più.
    await db.update(backlogJobs).set({ status: "done" }).where(eq(backlogJobs.id, j!.id));
    expect(await revalidateTarget(db, request(th.r1.id))).toEqual({ ok: true });
    // Un intake in coda già legato alla voce (fusione) conta come vivo.
    await db.insert(backlogJobs).values({ projectId, kind: "intake", status: "queued", payload: { title: "x", body: "y" } as never, resultItemId: th.r1.id });
    expect(await revalidateTarget(db, request(th.r1.id))).toEqual({ ok: false, reason: "backlog_job_alive" });
  });

  it("proposta: solo `classified`/`proposed`", async () => {
    const m = await message(randomUUID());
    expect(await revalidateTarget(db, prop(await proposal(m.id, { status: "classified" })))).toEqual({ ok: true });
    expect(await revalidateTarget(db, prop(await proposal((await message(randomUUID())).id, { status: "actioned" })))).toEqual({ ok: false, reason: "proposal_not_open" });
  });
});

describe("il Message-ID falsificato (revisione di sicurezza, punto 1)", () => {
  /**
   * Un estraneo manda a questa casella, in un thread NUOVO, una mail col
   * Message-ID di un messaggio di un ALTRO thread (qui di un'altra casella), e
   * poi «risolto» nello stesso thread nuovo. La task dell'altro thread si trova
   * per chiave, ma non è del thread di questa casella: niente chiusura
   * automatica (una card sì, la decide una persona).
   */
  async function forged() {
    const other = await seedEmailMessage(db);
    const realThread = randomUUID();
    const original = await message(realThread, { account: other.accountId });
    const victim = await newTask({ role: "open" });
    await proposal(original.id, { status: "actioned", rfc: original.rfc, results: [{ kind: "task", id: victim.id, code: null }] });
    const forgedThread = randomUUID();
    await message(forgedThread, { rfc: original.rfc });
    const resolving = await message(forgedThread);
    return { victim, forgedThread, resolving };
  }

  it("la voce compare (contesto) ma con `sameMailboxThread: false`", async () => {
    const f = await forged();
    const out = await closureTargetsOfThread(db, { accountId, threadId: f.forgedThread, projectIds: [projectId], excludeEmailMessageId: f.resolving.id });
    expect(out.map((x) => [x.id, x.sameMailboxThread])).toEqual([[f.victim.id, false]]);
  });

  it("applyClosure automatica: `not_same_mailbox_thread`, la task resta aperta e non si scrive niente", async () => {
    const f = await forged();
    const before = await statusOf(f.victim.id);
    expect(await revalidateTarget(db, task(f.victim.id), viaEmail(f.resolving.id), { auto: true })).toEqual({ ok: false, reason: "not_same_mailbox_thread" });
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(f.victim.id), source: viaEmail(f.resolving.id), auto: true, actorId: null }));
    expect(r).toEqual({ ok: false, reason: "not_same_mailbox_thread" });
    expect(await statusOf(f.victim.id)).toEqual(before);
    expect(await db.select().from(closures).where(eq(closures.targetId, f.victim.id))).toEqual([]);
    expect(await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, f.victim.id))).toEqual([]);
  });

  it("una card sì, e una persona la può confermare", async () => {
    const f = await forged();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(f.victim.id), source: viaEmail(f.resolving.id) }));
    expect(s).toMatchObject({ ok: true, created: true });
    const suggestionId = (s as { closureId: string }).closureId;
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(f.victim.id), source: viaEmail(f.resolving.id), auto: false, actorId: userId, suggestionId }));
    expect(r).toEqual({ ok: true, closureId: suggestionId });
  });
});

describe("la posta chiude da sola una task in lavorazione, non una in attesa di una decisione (punto 4, rivisto il 3 dic 2026)", () => {
  it("famiglia `active` (3 dic 2026, decisione del maintainer): la posta la chiude DA SOLA come una da fare", async () => {
    const th = await threadWithEverything();
    await db.update(tickets).set({ statusId: await firstStatusOf(db, projectId, "active") }).where(eq(tickets.id, th.t1.id));
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(th.resolving.id), { auto: true })).toEqual({ ok: true });
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    expect(r).toMatchObject({ ok: true });
    const rows = await db.select().from(closures).where(eq(closures.targetId, th.t1.id));
    expect(rows.map((c) => [c.state, c.auto])).toEqual([["applied", true]]);
  });

  it("una richiesta di decisione aperta → `decision_open`; risposta o ritirata non ferma più", async () => {
    const th = await threadWithEverything();
    const [d] = await db.insert(decisionRequests).values({ ticketId: th.t1.id, askedOfUserId: userId, question: "Va bene così?" }).returning({ id: decisionRequests.id });
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(th.resolving.id), { auto: true })).toEqual({ ok: false, reason: "decision_open" });
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }))).toEqual({ ok: false, reason: "decision_open" });
    await db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, d!.id));
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(th.resolving.id), { auto: true })).toEqual({ ok: true });
  });
});

describe("applyClosure e reopenClosure: la task", () => {
  it("automatica: `done`, un evento col closureId e attore nullo, `previous`; «Riapri» rimette lo stato con chi riapre", async () => {
    const th = await threadWithEverything();
    const before = await statusOf(th.t1.id);
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: userId }));
    expect(r.ok).toBe(true);
    const closureId = (r as { closureId: string }).closureId;
    expect((await statusOf(th.t1.id)).status).toBe("done");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, th.t1.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "status_changed", actorId: null, payload: { closureId, from: "open", to: "done" } });
    const [row] = await db.select().from(closures).where(eq(closures.id, closureId));
    expect(row).toMatchObject({ state: "applied", auto: true, source: "email", sourceRef: th.resolving.id, decidedByUserId: null, targetKind: "task" });
    expect(row!.previous).toMatchObject({ statusId: before.statusId, status: "open", triagedAt: null });

    const back = await db.transaction((tx) => reopenClosure(tx, { closureId, actorId: userId }));
    expect(back).toEqual({ ok: true, target: task(th.t1.id) });
    expect(await statusOf(th.t1.id)).toEqual(before);
    const after = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, th.t1.id));
    expect(after.find((e) => (e.payload as { reopenedClosureId?: string }).reopenedClosureId === closureId)).toMatchObject({ actorId: userId, payload: { from: "done", to: "open" } });
    const [reopened] = await db.select().from(closures).where(eq(closures.id, closureId));
    expect(reopened).toMatchObject({ state: "reopened", reopenedByUserId: userId });
    expect(reopened!.reopenedAt).toBeInstanceOf(Date);
  });

  it("changed_after: un evento della task dopo la chiusura, o uno stato cambiato a mano", async () => {
    const a = await newTask();
    const ra = await db.transaction((tx) => applyClosure(tx, { target: task(a.id), source: { kind: "email", emailMessageId: randomUUID() }, auto: false, actorId: userId }));
    // La fonte email inesistente: fuori dal thread per costruzione.
    expect(ra).toEqual({ ok: false, reason: "not_in_thread" });

    const th = await threadWithEverything();
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: false, actorId: userId }));
    const closureId = (r as { closureId: string }).closureId;
    await db.insert(ticketEvents).values({ ticketId: th.t1.id, actorId: userId, kind: "title_changed", payload: { from: "a", to: "b" } });
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId, actorId: userId }))).toEqual({ ok: false, error: "changed_after" });
    expect((await statusOf(th.t1.id)).status).toBe("done");

    const th2 = await threadWithEverything();
    const r2 = await db.transaction((tx) => applyClosure(tx, { target: task(th2.t1.id), source: viaEmail(th2.resolving.id), auto: false, actorId: userId }));
    // Rimessa in lavorazione a mano, senza evento: lo stato non è più quello della chiusura.
    await db.update(tickets).set({ statusId: await firstStatusOf(db, projectId, "active") }).where(eq(tickets.id, th2.t1.id));
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: (r2 as { closureId: string }).closureId, actorId: userId }))).toEqual({ ok: false, error: "changed_after" });
  });

  it("confermata da una persona: l'attore sull'evento e sulla riga", async () => {
    const th = await threadWithEverything();
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: false, actorId: userId }));
    const [row] = await db.select().from(closures).where(eq(closures.id, (r as { closureId: string }).closureId));
    expect(row).toMatchObject({ auto: false, decidedByUserId: userId });
    const [ev] = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, th.t1.id));
    expect(ev!.actorId).toBe(userId);
  });

  it("una task occupata (job vivo) non si chiude, e non si scrive niente", async () => {
    const th = await threadWithEverything();
    await db.insert(aiJobs).values({ ticketId: th.t1.id, status: "queued" });
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    expect(r).toEqual({ ok: false, reason: "job_alive" });
    expect((await statusOf(th.t1.id)).status).toBe("open");
    expect(await db.select().from(closures).where(eq(closures.targetId, th.t1.id))).toEqual([]);
    expect(await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, th.t1.id))).toEqual([]);
  });

  it("un evento scritto da `recordTicketStatusChange` dopo la chiusura conta come «toccata»", async () => {
    const th = await threadWithEverything();
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    await recordTicketStatusChange(db, { ticketId: th.t1.id, from: "done", to: "done_again", actorId: null });
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: (r as { closureId: string }).closureId, actorId: userId }))).toEqual({ ok: false, error: "changed_after" });
  });
});

describe("una voce RIAPERTA non si chiude più da sola (`reopened_before`)", () => {
  it("dopo «Riapri», né la stessa mail né una nuova la chiudono da sole; la card sì, e una persona la può confermare", async () => {
    const th = await threadWithEverything();
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    await db.transaction((tx) => reopenClosure(tx, { closureId: (r as { closureId: string }).closureId, actorId: userId }));
    expect((await statusOf(th.t1.id)).status).toBe("open");

    // La stessa mail (il tetto per mail ha ancora un posto) e una nuova dello stesso thread.
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }))).toEqual({ ok: false, reason: "reopened_before" });
    const later = await message(th.threadId);
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(later.id), { auto: true })).toEqual({ ok: false, reason: "reopened_before" });
    expect((await statusOf(th.t1.id)).status).toBe("open");
    // Senza `auto` la regola non c'è: la card nasce, e chi la conferma chiude.
    expect(await revalidateTarget(db, task(th.t1.id), viaEmail(later.id))).toEqual({ ok: true });
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(later.id) }));
    expect(s).toMatchObject({ ok: true, created: true });
    const suggestionId = (s as { closureId: string }).closureId;
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(later.id), auto: false, actorId: userId, suggestionId }))).toEqual({ ok: true, closureId: suggestionId });
  });

  it("vale per ogni tipo di voce: una richiesta e una proposta riaperte", async () => {
    const th = await threadWithEverything();
    const rr = await db.transaction((tx) => applyClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    await db.transaction((tx) => reopenClosure(tx, { closureId: (rr as { closureId: string }).closureId, actorId: userId }));
    expect(await db.transaction((tx) => applyClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }))).toEqual({ ok: false, reason: "reopened_before" });
    const rp = await db.transaction((tx) => applyClosure(tx, { target: prop(th.open), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    await db.transaction((tx) => reopenClosure(tx, { closureId: (rp as { closureId: string }).closureId, actorId: userId }));
    expect(await db.transaction((tx) => applyClosure(tx, { target: prop(th.open), source: viaEmail(th.resolving.id), auto: true, actorId: null }))).toEqual({ ok: false, reason: "reopened_before" });
  });
});

describe("applyClosure e reopenClosure: la richiesta", () => {
  it("`archived` e `previous`; «Riapri» rimette lo stato; una modifica dopo la chiusura dà changed_after", async () => {
    const th = await threadWithEverything();
    const r = await db.transaction((tx) => applyClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    const closureId = (r as { closureId: string }).closureId;
    const [item] = await db.select().from(backlogItems).where(eq(backlogItems.id, th.r1.id));
    expect(item!.status).toBe("archived");
    const [row] = await db.select().from(closures).where(eq(closures.id, closureId));
    expect(row!.previous).toEqual({ status: "new" });
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId, actorId: userId }))).toMatchObject({ ok: true });
    expect((await db.select().from(backlogItems).where(eq(backlogItems.id, th.r1.id)))[0]!.status).toBe("new");

    const th2 = await threadWithEverything();
    const r2 = await db.transaction((tx) => applyClosure(tx, { target: request(th2.r1.id), source: viaEmail(th2.resolving.id), auto: true, actorId: null }));
    await db.update(backlogItems).set({ title: "Cambiata" }).where(eq(backlogItems.id, th2.r1.id));
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: (r2 as { closureId: string }).closureId, actorId: userId }))).toEqual({ ok: false, error: "changed_after" });
  });
});

describe("applyClosure e reopenClosure: la proposta", () => {
  it("`ignored` con `resolved_by_message`, le card chiuse; «Riapri» rimette stato, esito e card", async () => {
    const th = await threadWithEverything();
    const cardId = await card(th.open);
    const r = await db.transaction((tx) => applyClosure(tx, { target: prop(th.open), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    const closureId = (r as { closureId: string }).closureId;
    const [p] = await db.select().from(emailProposals).where(eq(emailProposals.id, th.open));
    expect(p).toMatchObject({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: th.resolving.id } });
    expect((await db.select().from(notifications).where(eq(notifications.id, cardId)))[0]!.status).toBe("handled");
    const [row] = await db.select().from(closures).where(eq(closures.id, closureId));
    expect(row!.previous).toEqual({ status: "proposed", outcome: null, notificationIds: [cardId] });

    expect(await db.transaction((tx) => reopenClosure(tx, { closureId, actorId: userId }))).toMatchObject({ ok: true });
    const [back] = await db.select().from(emailProposals).where(eq(emailProposals.id, th.open));
    expect(back).toMatchObject({ status: "proposed", outcome: null });
    const [n] = await db.select().from(notifications).where(eq(notifications.id, cardId));
    expect(n).toMatchObject({ status: "open", handledAt: null });
  });

  it("changed_after: la proposta non è più `ignored` con l'esito di questa chiusura", async () => {
    const th = await threadWithEverything();
    const r = await db.transaction((tx) => applyClosure(tx, { target: prop(th.open), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    await db.update(emailProposals).set({ outcome: { type: "superseded_by_message", byEmailMessageId: randomUUID() } }).where(eq(emailProposals.id, th.open));
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: (r as { closureId: string }).closureId, actorId: userId }))).toEqual({ ok: false, error: "changed_after" });
  });
});

describe("suggestClosure, la conferma di una card e «Lascia aperta»", () => {
  it("una card per voce: la seconda fonte si unisce alla prima; i motivi «occupata» non la fermano, gli altri sì", async () => {
    const th = await threadWithEverything();
    await db.insert(aiJobs).values({ ticketId: th.t1.id, status: "fixing" });
    const a = await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id) }));
    expect(a).toMatchObject({ ok: true, created: true });
    const again = await message(th.threadId);
    const b = await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(again.id) }));
    expect(b).toEqual({ ok: true, closureId: (a as { closureId: string }).closureId, created: false });
    const closed = await newTask({ role: "done" });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(closed.id), source: viaEmail(th.resolving.id) }))).toEqual({ ok: false, reason: "not_in_thread" });
  });

  it("«Chiudi» (suggestionId): la card diventa `applied` con chi ha confermato; una card non più aperta no", async () => {
    const th = await threadWithEverything();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id) }));
    const suggestionId = (s as { closureId: string }).closureId;
    const r = await db.transaction((tx) => applyClosure(tx, { target: request(th.r1.id), source: viaEmail(th.resolving.id), auto: false, actorId: userId, suggestionId }));
    expect(r).toEqual({ ok: true, closureId: suggestionId });
    const [row] = await db.select().from(closures).where(eq(closures.id, suggestionId));
    expect(row).toMatchObject({ state: "applied", auto: false, decidedByUserId: userId });
    expect(await db.select().from(closures).where(eq(closures.targetId, th.r1.id))).toHaveLength(1);

    const th2 = await threadWithEverything();
    const s2 = await db.transaction((tx) => suggestClosure(tx, { target: task(th2.t1.id), source: viaEmail(th2.resolving.id) }));
    await db.update(closures).set({ state: "dismissed" }).where(eq(closures.id, (s2 as { closureId: string }).closureId));
    expect(
      await db.transaction((tx) => applyClosure(tx, { target: task(th2.t1.id), source: viaEmail(th2.resolving.id), auto: false, actorId: userId, suggestionId: (s2 as { closureId: string }).closureId })),
    ).toEqual({ ok: false, reason: "suggestion_not_open" });
  });

  it("una chiusura automatica su una voce con una card aperta usa quella riga (una sola)", async () => {
    const th = await threadWithEverything();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id) }));
    const r = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    expect(r).toEqual({ ok: true, closureId: (s as { closureId: string }).closureId });
    expect(await db.select().from(closures).where(eq(closures.targetId, th.t1.id))).toHaveLength(1);
  });

  it("«Lascia aperta»: la stessa fonte non ripropone la voce, né la chiude da sola", async () => {
    const th = await threadWithEverything();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id) }));
    await db.update(closures).set({ state: "dismissed", decidedByUserId: userId, decidedAt: new Date() }).where(eq(closures.id, (s as { closureId: string }).closureId));
    const later = await message(th.threadId);
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(later.id) }))).toEqual({ ok: false, reason: "dismissed" });
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(later.id), auto: true, actorId: null }))).toEqual({ ok: false, reason: "dismissed" });
    // Una persona la chiude comunque, e un rilascio la può ancora proporre.
    const [rel] = await db
      .insert(releases)
      .values({ code: `${projectCode}-V${randomUUID().slice(0, 4)}`, seq: 2, projectId, repositoryId, prUrl: "https://x/pr/2", title: "R", mergeSha: "def", mergedAt: new Date(), viaStubwise: false })
      .returning({ id: releases.id });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: { kind: "release", releaseId: rel!.id, code: "V2" } }))).toMatchObject({ ok: true, created: true });
  });
});

describe("reopenClosure: i rifiuti", () => {
  it("not_found e not_applied", async () => {
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: randomUUID(), actorId: userId }))).toEqual({ ok: false, error: "not_found" });
    const th = await threadWithEverything();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id) }));
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: (s as { closureId: string }).closureId, actorId: userId }))).toEqual({ ok: false, error: "not_applied" });
  });
});


describe("la fonte `backfill` (design del backfill §4, §5): propone e basta", () => {
  const viaBackfill = (code: string | null = "commit:abc1234"): ClosureSourceRef => ({ kind: "backfill", code });

  it("la card nasce senza `source_ref`, con la prova breve in `source_code`", async () => {
    const tk = await newTask();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaBackfill() }));
    expect(s).toMatchObject({ ok: true, created: true });
    const [row] = await db.select().from(closures).where(eq(closures.id, (s as { closureId: string }).closureId));
    expect(row).toMatchObject({ source: "backfill", sourceRef: null, sourceCode: "commit:abc1234", state: "suggested", auto: false });
  });

  it("una chiusura AUTOMATICA dal backfill si rifiuta (`suggest_only`, un motivo da card): la task resta aperta, niente righe", async () => {
    const tk = await newTask();
    expect(await revalidateTarget(db, task(tk.id), viaBackfill(), { auto: true })).toEqual({ ok: false, reason: "suggest_only" });
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(tk.id), source: viaBackfill(), auto: true, actorId: null }))).toEqual({ ok: false, reason: "suggest_only" });
    expect((await statusOf(tk.id)).status).not.toBe("done");
    expect(await db.select().from(closures).where(eq(closures.targetId, tk.id))).toHaveLength(0);
  });

  it("una persona conferma la card: chiusa, `applied` con chi ha confermato, la fonte resta `backfill`", async () => {
    const r = await newRequest();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: request(r.id), source: viaBackfill("other_thread") }));
    const suggestionId = (s as { closureId: string }).closureId;
    expect(
      await db.transaction((tx) => applyClosure(tx, { target: request(r.id), source: viaBackfill("other_thread"), auto: false, actorId: userId, suggestionId })),
    ).toEqual({ ok: true, closureId: suggestionId });
    const [row] = await db.select().from(closures).where(eq(closures.id, suggestionId));
    expect(row).toMatchObject({ state: "applied", auto: false, decidedByUserId: userId, source: "backfill", sourceRef: null });
  });

  it("stesso progetto, e mai una proposta della posta; «Lascia aperta» vale anche per il backfill", async () => {
    const foreign = await newTask({ projectId: otherProjectId });
    expect(await revalidateTarget(db, task(foreign.id), viaBackfill())).toEqual({ ok: false, reason: "other_project" });
    const m = await message(randomUUID());
    expect(await revalidateTarget(db, prop(await proposal(m.id)), viaBackfill())).toEqual({ ok: false, reason: "source_mismatch" });
    const tk = await newTask();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaBackfill() }));
    await db.update(closures).set({ state: "dismissed" }).where(eq(closures.id, (s as { closureId: string }).closureId));
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaBackfill("commit:def5678") }))).toEqual({ ok: false, reason: "dismissed" });
  });
});

describe("«Lascia aperta» vale anche per la stessa PROVA da un'altra fonte (un commit e il rilascio che lo contiene)", () => {
  let relSeq = 100;
  async function release(mergeSha: string, noteCommits: string[] = []) {
    const [rel] = await db
      .insert(releases)
      .values({ code: `${projectCode}-V${++relSeq}`, seq: relSeq, projectId, repositoryId, prUrl: "https://x/pr/9", title: "R", mergeSha, mergedAt: new Date(), viaStubwise: false })
      .returning({ id: releases.id, code: releases.code });
    if (noteCommits.length > 0) {
      await db.insert(releaseNotesWritten).values({ projectId, repositoryId, releaseId: rel!.id, title: "Nota", body: "x", source: "release", commits: noteCommits });
    }
    return rel!;
  }
  async function dismiss(closureId: string) {
    await db.update(closures).set({ state: "dismissed", decidedByUserId: userId, decidedAt: new Date() }).where(eq(closures.id, closureId));
  }
  const viaRelease = (r: { id: string; code: string }): ClosureSourceRef => ({ kind: "release", releaseId: r.id, code: r.code });

  it("lasciata aperta la card `commit:<sha>`: un rilascio con quel commit (merge o nella nota) non la ripropone; un altro rilascio sì", async () => {
    const tk = await newTask({ role: "open" });
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: { kind: "backfill", code: "commit:abc1234" } }));
    await dismiss((s as { closureId: string }).closureId);
    const byMerge = await release("abc1234ffffffffffffffffffffffffffffffff");
    const byNote = await release("0000000000000000000000000000000000000000", ["1111111", "abc1234deadbeefdeadbeefdeadbeefdeadbeef"]);
    const unrelated = await release("9999999999999999999999999999999999999999", ["8888888"]);
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaRelease(byMerge) }))).toEqual({ ok: false, reason: "dismissed" });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaRelease(byNote) }))).toEqual({ ok: false, reason: "dismissed" });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaRelease(unrelated) }))).toMatchObject({ ok: true, created: true });
  });

  it("lasciata aperta la card di un rilascio: il backfill non ripropone un suo commit; un commit d'altro sì (la fonte backfill non è stata lasciata aperta)", async () => {
    const tk = await newTask({ role: "open" });
    const rel = await release("cafe1234ffffffffffffffffffffffffffffffff", ["beef5678aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
    const s = await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: viaRelease(rel) }));
    await dismiss((s as { closureId: string }).closureId);
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: { kind: "backfill", code: "commit:cafe123" } }))).toEqual({ ok: false, reason: "dismissed" });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: { kind: "backfill", code: "commit:beef567" } }))).toEqual({ ok: false, reason: "dismissed" });
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(tk.id), source: { kind: "backfill", code: "other_thread" } }))).toMatchObject({ ok: true, created: true });
  });
});

describe("i rilasci sulle proposte (proposte superate, parte C): una card sulla proposta, mai una chiusura", () => {
  let relSeq = 500;
  async function release(pid = projectId) {
    const [rel] = await db
      .insert(releases)
      .values({ code: `${projectCode}-V${++relSeq}`, seq: relSeq, projectId: pid, repositoryId, prUrl: "https://x/pr/5", title: "R", mergeSha: `c${relSeq}${randomUUID().slice(0, 8)}`, mergedAt: new Date(), viaStubwise: false })
      .returning({ id: releases.id, code: releases.code });
    return rel!;
  }
  const viaRelease = (r: { id: string; code: string }): ClosureSourceRef => ({ kind: "release", releaseId: r.id, code: r.code });

  it("suggestClosure con fonte release su una proposta aperta: la riga `suggested`", async () => {
    const p = await proposal((await message(randomUUID())).id);
    const rel = await release();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(rel) }));
    expect(s).toMatchObject({ ok: true, created: true });
    const [row] = await db.select().from(closures).where(eq(closures.id, (s as { closureId: string }).closureId));
    expect(row).toMatchObject({ targetKind: "email_proposal", targetId: p, source: "release", sourceRef: rel.id, sourceCode: rel.code, state: "suggested", auto: false });
  });

  it("un rilascio non chiude MAI una proposta: applyClosure, automatica o no, resta `source_mismatch` e la proposta aperta", async () => {
    const p = await proposal((await message(randomUUID())).id);
    const rel = await release();
    expect(await db.transaction((tx) => applyClosure(tx, { target: prop(p), source: viaRelease(rel), auto: true, actorId: null }))).toEqual({ ok: false, reason: "source_mismatch" });
    expect(await db.transaction((tx) => applyClosure(tx, { target: prop(p), source: viaRelease(rel), auto: false, actorId: userId }))).toEqual({ ok: false, reason: "source_mismatch" });
    const [after] = await db.select({ status: emailProposals.status }).from(emailProposals).where(eq(emailProposals.id, p));
    expect(after!.status).toBe("proposed");
    expect(await db.select().from(closures).where(eq(closures.targetId, p))).toEqual([]);
  });

  it("un rilascio di un altro progetto → `other_project`; una proposta già decisa non riceve la card", async () => {
    const p = await proposal((await message(randomUUID())).id);
    const foreign = await release(otherProjectId);
    expect(await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(foreign) }))).toEqual({ ok: false, reason: "other_project" });
    const decided = await proposal((await message(randomUUID())).id, { status: "actioned" });
    const rel = await release();
    expect(await db.transaction((tx) => suggestClosure(tx, { target: prop(decided), source: viaRelease(rel) }))).toEqual({ ok: false, reason: "proposal_not_open" });
    expect(await db.select().from(closures).where(eq(closures.targetId, decided))).toEqual([]);
  });

  it("una proposta con la riga di un rilascio chiusa DA SOLA dalla posta (applyClosure): la riga diventa `applied`, nella stessa chiusura", async () => {
    const threadId = randomUUID();
    const first = await message(threadId);
    const p = await proposal(first.id, { rfc: first.rfc });
    const resolving = await message(threadId);
    const rel = await release();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(rel) }));
    const res = await db.transaction((tx) => applyClosure(tx, { target: prop(p), source: viaEmail(resolving.id), auto: true, actorId: null }));
    expect(res).toMatchObject({ ok: true, closureId: (s as { closureId: string }).closureId });
    const rows = await db.select().from(closures).where(eq(closures.targetId, p));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "applied", auto: true, source: "email", sourceRef: resolving.id });
    expect(await db.select().from(closures).where(and(eq(closures.targetId, p), eq(closures.state, "suggested")))).toEqual([]);
  });

  it("settleProposalSuggestion porta la riga `suggested` allo stato dato, con chi e quando; idempotente, e senza riga non scrive", async () => {
    const p = await proposal((await message(randomUUID())).id);
    const rel = await release();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(rel) }));
    const id = (s as { closureId: string }).closureId;
    expect(await settleProposalSuggestion(db, { proposalId: p, state: "applied", actorId: userId })).toBe(1);
    const [row] = await db.select().from(closures).where(eq(closures.id, id));
    expect(row).toMatchObject({ state: "applied", decidedByUserId: userId });
    expect(row!.decidedAt).not.toBeNull();
    expect(await settleProposalSuggestion(db, { proposalId: p, state: "dismissed", actorId: userId })).toBe(0);
    const [again] = await db.select({ state: closures.state }).from(closures).where(eq(closures.id, id));
    expect(again!.state).toBe("applied");
    expect(await settleProposalSuggestion(db, { proposalId: randomUUID(), state: "dismissed", actorId: null })).toBe(0);
  });

  it("settleProposalSuggestion con `removed` (un'uscita che non decide una persona) CANCELLA la riga: un rilascio successivo la ripropone", async () => {
    const p = await proposal((await message(randomUUID())).id);
    const rel = await release();
    await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(rel) }));
    expect(await db.transaction((tx) => settleProposalSuggestion(tx, { proposalId: p, state: "removed", actorId: null }))).toBe(1);
    expect(await db.select().from(closures).where(eq(closures.targetId, p))).toEqual([]);
    // «Riproponi» la riporta aperta: nessun `dismissed` blocca il rilascio dopo.
    const again = await release();
    expect(await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(again) }))).toMatchObject({ ok: true, created: true });
    // Con `dismissed` (una persona) invece la fonte release non ripropone più.
    expect(await db.transaction((tx) => settleProposalSuggestion(tx, { proposalId: p, state: "dismissed", actorId: userId }))).toBe(1);
    const third = await release();
    expect(await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(third) }))).toEqual({ ok: false, reason: "dismissed" });
  });

  it("settleProposalSuggestion con `dismissed` e attore nullo (una strada automatica); tocca solo la riga di QUELLA proposta", async () => {
    const p = await proposal((await message(randomUUID())).id);
    const other = await proposal((await message(randomUUID())).id);
    const rel = await release();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: prop(p), source: viaRelease(rel) }));
    const o = await db.transaction((tx) => suggestClosure(tx, { target: prop(other), source: viaRelease(rel) }));
    expect(await db.transaction((tx) => settleProposalSuggestion(tx, { proposalId: p, state: "dismissed", actorId: null }))).toBe(1);
    const [row] = await db.select().from(closures).where(eq(closures.id, (s as { closureId: string }).closureId));
    expect(row).toMatchObject({ state: "dismissed", decidedByUserId: null });
    const [untouched] = await db.select({ state: closures.state }).from(closures).where(eq(closures.id, (o as { closureId: string }).closureId));
    expect(untouched!.state).toBe("suggested");
  });
});

describe("fra thread (0263, design chiusure fra thread parte A): una mail INVIATA, successiva, dello stesso progetto, da chi può chiudere", () => {
  /** Una mail della casella di prova in un ALTRO thread: inviata (`SENT`) e attribuita a `scope`, salvo diversa indicazione. */
  async function sentElsewhere(opts: { sent?: boolean; scope?: string[]; at?: Date; admitted?: boolean } = {}) {
    const [m] = await db
      .insert(emailMessages)
      .values({
        accountId,
        gmailMessageId: randomUUID(),
        threadId: randomUUID(),
        fromAddress: "titolare@acme.test",
        receivedAt: opts.at ?? new Date(Date.now() + 60_000),
        rfcMessageId: `<${randomUUID()}@acme.test>`,
        labels: opts.sent === false ? ["INBOX"] : ["SENT"],
        scopeProjectIds: opts.scope ?? [projectId],
        admitted: opts.admitted ?? true,
      })
      .returning({ id: emailMessages.id });
    return m!.id;
  }
  /** Il titolare della casella (`userId`) membro del progetto con un ruolo che ha (o non ha) il permesso. */
  async function ownerRole(preset: "developer" | "viewer", pid = projectId) {
    const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, preset));
    await db.delete(projectMembers).where(and(eq(projectMembers.projectId, pid), eq(projectMembers.userId, userId)));
    await db.insert(projectMembers).values({ projectId: pid, userId, roleId: role!.id });
  }
  /** Una proposta pubblicata in un thread suo, nata da una mail di un'ora fa. */
  async function openProposalElsewhere(withRecipient = true) {
    const threadId = randomUUID();
    const [origin] = await db
      .insert(emailMessages)
      .values({ accountId, gmailMessageId: randomUUID(), threadId, fromAddress: "andrea@acme.test", receivedAt: new Date(Date.now() - 3_600_000), rfcMessageId: `<${randomUUID()}@acme.test>` })
      .returning({ id: emailMessages.id });
    const id = await proposal(origin!.id, { status: "proposed" });
    if (withRecipient) await card(id);
    return id;
  }
  const check = (target: ClosureTarget, emailMessageId: string, auto = true) => db.transaction((tx) => revalidateTarget(tx, target, viaEmail(emailMessageId), { auto }));

  it("una proposta: chiude da sola con l'inviata del destinatario; e la suggerisce", async () => {
    const id = await openProposalElsewhere();
    const mail = await sentElsewhere();
    expect(await check(prop(id), mail)).toEqual({ ok: true });
    expect(await check(prop(id), mail, false)).toEqual({ ok: true });
  });

  it("una task: chiude da sola se il titolare ha `tickets.edit`, non se è solo Viewer", async () => {
    const t1 = await newTask({ role: "open" });
    const mail = await sentElsewhere();
    await ownerRole("developer");
    expect(await check(task(t1.id), mail)).toEqual({ ok: true });
    await ownerRole("viewer");
    expect(await check(task(t1.id), mail)).toEqual({ ok: false, reason: "cannot_close" });
  });

  it("una richiesta: chiude da sola se il titolare ha `backlog.edit`", async () => {
    const r1 = await newRequest();
    const mail = await sentElsewhere();
    await ownerRole("developer");
    expect(await check(request(r1.id), mail)).toEqual({ ok: true });
  });

  it("una mail RICEVUTA di un altro thread non chiude (come prima: `not_in_thread`)", async () => {
    const id = await openProposalElsewhere();
    expect(await check(prop(id), await sentElsewhere({ sent: false }))).toEqual({ ok: false, reason: "not_in_thread" });
  });

  it("il titolare non destinatario della proposta: `cannot_close`", async () => {
    const id = await openProposalElsewhere(false);
    expect(await check(prop(id), await sentElsewhere())).toEqual({ ok: false, reason: "cannot_close" });
  });

  it("un'inviata PRECEDENTE alla nascita: `before_birth` (la mail d'origine per una proposta, la creazione per una task)", async () => {
    const id = await openProposalElsewhere();
    expect(await check(prop(id), await sentElsewhere({ at: new Date(Date.now() - 7_200_000) }))).toEqual({ ok: false, reason: "before_birth" });
    await ownerRole("developer");
    const t1 = await newTask({ role: "open" });
    expect(await check(task(t1.id), await sentElsewhere({ at: new Date(Date.now() - 60_000) }))).toEqual({ ok: false, reason: "before_birth" });
  });

  it("il progetto della voce non è fra quelli della mail: `other_project_scope`", async () => {
    const id = await openProposalElsewhere();
    expect(await check(prop(id), await sentElsewhere({ scope: [otherProjectId] }))).toEqual({ ok: false, reason: "other_project_scope" });
  });

  it("una fonte non ammessa resta `source_not_admitted`", async () => {
    const id = await openProposalElsewhere();
    expect(await check(prop(id), await sentElsewhere({ admitted: false }))).toEqual({ ok: false, reason: "source_not_admitted" });
  });

  it("una task occupata (job vivo) diventa una card, come nel thread", async () => {
    await ownerRole("developer");
    const t1 = await newTask({ role: "open" });
    await db.insert(aiJobs).values({ ticketId: t1.id, status: "fixing" });
    const mail = await sentElsewhere();
    expect(await check(task(t1.id), mail)).toEqual({ ok: false, reason: "job_alive" });
    // Un motivo da card: la card fra thread nasce.
    expect(await db.transaction((tx) => suggestClosure(tx, { target: task(t1.id), source: viaEmail(mail) }))).toMatchObject({ ok: true });
  });

  it("la riga porta `cross_thread`: vera fra thread (chiusura e card), falsa nello stesso thread", async () => {
    await ownerRole("developer");
    const t1 = await newTask({ role: "open" });
    const r1 = await newRequest();
    const mail = await sentElsewhere();
    const closed = await db.transaction((tx) => applyClosure(tx, { target: task(t1.id), source: viaEmail(mail), auto: true, actorId: null }));
    const card = await db.transaction((tx) => suggestClosure(tx, { target: request(r1.id), source: viaEmail(mail) }));
    const flag = async (id: string) => (await db.select({ crossThread: closures.crossThread }).from(closures).where(eq(closures.id, id)))[0]!.crossThread;
    expect(await flag((closed as { closureId: string }).closureId)).toBe(true);
    expect(await flag((card as { closureId: string }).closureId)).toBe(true);
    const th = await threadWithEverything();
    const same = await db.transaction((tx) => applyClosure(tx, { target: task(th.t1.id), source: viaEmail(th.resolving.id), auto: true, actorId: null }));
    expect(same).toMatchObject({ ok: true });
    expect(await flag((same as { closureId: string }).closureId)).toBe(false);
  });

  it("applyClosure chiude una task da un altro thread, e suggestClosure ci scrive una card", async () => {
    await ownerRole("developer");
    const t1 = await newTask({ role: "open" });
    const mail = await sentElsewhere();
    expect(await db.transaction((tx) => applyClosure(tx, { target: task(t1.id), source: viaEmail(mail), auto: true, actorId: null }))).toMatchObject({ ok: true });
    const r1 = await newRequest();
    expect(await db.transaction((tx) => suggestClosure(tx, { target: request(r1.id), source: viaEmail(mail) }))).toMatchObject({ ok: true });
  });
});

describe("le candidate fra thread (0263, design parte A §2): chiuse, ordinate, con un tetto per tipo, solo ciò che il titolare può chiudere", () => {
  async function freshProject(preset: "developer" | "viewer" = "developer", archived = false) {
    const { projectId: pid } = await seedRepository(db);
    if (archived) await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, pid));
    const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, preset));
    await db.insert(projectMembers).values({ projectId: pid, userId, roleId: role!.id });
    return pid;
  }
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
  async function proposalBornAt(pid: string, at: Date, opts: { recipient?: boolean; choose?: boolean; threadId?: string; actions?: unknown[] } = {}) {
    const [origin] = await db
      .insert(emailMessages)
      .values({ accountId, gmailMessageId: randomUUID(), threadId: opts.threadId ?? randomUUID(), fromAddress: "andrea@acme.test", receivedAt: at, rfcMessageId: `<${randomUUID()}@acme.test>` })
      .returning({ id: emailMessages.id });
    const [p] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: origin!.id,
        projectId: pid,
        status: "proposed",
        audience: "mail_recipients",
        classification: { summary: "Inoltro Trustpilot", actions: opts.actions ?? [{ type: "create_task", args: { title: "Fissare il follow-up" } }], ...(opts.choose ? { choose: { projectIds: [pid] } } : {}) },
      })
      .returning({ id: emailProposals.id });
    if (opts.recipient !== false) await card(p!.id);
    return p!.id;
  }
  const load = (pids: string[], extra: { threadId?: string; excludeIds?: string[]; before?: Date } = {}) =>
    crossThreadClosureTargets(db, { ownerUserId: userId, accountId, threadId: extra.threadId ?? randomUUID(), candidateProjectIds: pids, before: extra.before ?? new Date(), excludeIds: extra.excludeIds ?? [] });

  it("le proposte: solo quelle di cui il titolare è destinatario, nate prima della mail e negli ultimi 30 giorni, non «Quale progetto?», non del thread", async () => {
    const pid = await freshProject();
    const thread = randomUUID();
    const ok = await proposalBornAt(pid, hoursAgo(2));
    await proposalBornAt(pid, hoursAgo(2), { recipient: false });
    await proposalBornAt(pid, new Date(Date.now() + 60_000));
    await proposalBornAt(pid, hoursAgo(24 * 31));
    await proposalBornAt(pid, hoursAgo(2), { choose: true });
    await proposalBornAt(pid, hoursAgo(2), { threadId: thread });
    const out = await load([pid], { threadId: thread });
    expect(out.map((t) => t.id)).toEqual([ok]);
    expect(out[0]).toMatchObject({ kind: "email_proposal", crossThread: true, sameMailboxThread: false, open: true, context: "Inoltro Trustpilot", actionLabels: ["task: Fissare il follow-up"] });
  });

  it("le proposte: al più 10, dalla più recente", async () => {
    const pid = await freshProject();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await proposalBornAt(pid, hoursAgo(12 - i)));
    const out = (await load([pid])).filter((t) => t.kind === "email_proposal");
    expect(out.map((t) => t.id)).toEqual(ids.slice(2).reverse());
  });

  it("le task: solo dei progetti in cui il titolare ha `tickets.edit`, aperte, create prima della mail; prima le sue, al più 10", async () => {
    const pid = await freshProject();
    const viewerOnly = await freshProject("viewer");
    const archived = await freshProject("developer", true);
    const mk = async (p: string, opts: { assignee?: string; role?: "open" | "done"; at?: Date } = {}) => {
      const [row] = await db
        .insert(tickets)
        .values({ projectId: p, number: ++ticketSeq, title: `T${ticketSeq}`, type: "task", priority: "medium", source: "manual", assigneeId: opts.assignee ?? null, createdAt: opts.at ?? hoursAgo(1), updatedAt: opts.at ?? hoursAgo(1), ...roleInsert(p, opts.role ?? "open") })
        .returning({ id: tickets.id });
      return row!.id;
    };
    const others: string[] = [];
    for (let i = 0; i < 11; i++) others.push(await mk(pid));
    const mine = await mk(pid, { assignee: userId, at: hoursAgo(5) });
    // Anche assegnate al titolare (andrebbero in cima): una chiusa e una nata dopo la mail restano fuori.
    await mk(pid, { role: "done", assignee: userId });
    await mk(pid, { assignee: userId, at: new Date(Date.now() + 60_000) });
    await mk(viewerOnly);
    await mk(archived);
    const tasks = (await load([pid, viewerOnly, archived])).filter((t) => t.kind === "task");
    expect(tasks).toHaveLength(10);
    expect(tasks[0]!.id).toBe(mine);
    expect(tasks.every((t) => t.projectId === pid && t.open && t.crossThread === true && t.code !== null)).toBe(true);
  });

  it("le richieste: aperte, dei progetti con `backlog.edit`; prima quelle di cui è richiedente, al più 5; `excludeIds` toglie le voci del thread", async () => {
    const pid = await freshProject();
    const items: string[] = [];
    for (let i = 0; i < 6; i++) items.push((await newRequest("new", pid)).id);
    const own = (await newRequest("ready", pid)).id;
    await db.insert(backlogItemRequesters).values({ itemId: own, userId });
    await newRequest("converted", pid);
    const requests = (await load([pid], { excludeIds: [items[5]!] })).filter((t) => t.kind === "request");
    expect(requests).toHaveLength(5);
    expect(requests[0]!.id).toBe(own);
    expect(requests.map((r) => r.id)).not.toContain(items[5]);
  });

  it("le voci del thread portano le azioni una per una, il contesto e le azioni già chiuse da sole", async () => {
    const threadId = randomUUID();
    const m = await message(threadId);
    const id = await proposal(m.id, { status: "proposed", rfc: m.rfc });
    await db
      .update(emailProposals)
      .set({
        classification: { summary: "Riunione MEE", actions: [{ type: "create_task", args: { title: "Uno" } }, { type: "create_backlog_item", args: { title: "Due" } }, { type: "noop", args: {} }] },
        autoDone: [{ index: 0, byEmailMessageId: m.id, at: new Date().toISOString(), closureId: null, result: null }],
      })
      .where(eq(emailProposals.id, id));
    const [t] = (await closureTargetsOfThread(db, { accountId, threadId, projectIds: [projectId] })).filter((x) => x.id === id);
    expect(t).toMatchObject({ actionLabels: ["task: Uno", "request: Due", ""], context: "Riunione MEE", doneActions: [0] });
    expect(proposalActionLabels({ actions: [{ type: "comment_ticket", args: { body: "ok" } }] })).toEqual(["comment on a task: ok"]);
  });
});
