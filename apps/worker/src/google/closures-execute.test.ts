import { randomUUID } from "node:crypto";
import {
  agentRuns,
  applyClosure,
  backlogItemRequesters,
  backlogItems,
  backlogJobs,
  closures,
  comments,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projectDecisions,
  projectMembers,
  projectStatuses,
  projects,
  reopenClosure,
  suggestClosure,
  roles,
  ticketEvents,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { deleteAllProjects, roleInsert, startTestDb, type TestDb } from "@stubwise/db/testing";
import { mailProposalCloseExecutor } from "@stubwise/notifications";
import { and, eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AgentRunResult, AgentRunner } from "../agent/runner.js";
import { runExecuteResolved, parseExecuteResolvedArgs } from "../closures/execute-resolved.js";
import { fakeSelect } from "../providers/select-fake.js";
import { classifyNewMessagesV2, type ClassifyV2Deps } from "./classify-v2.js";
import { applyResolutions, type ShownClosureTarget } from "./closures.js";

/**
 * Una proposta della posta chiusa da sola perché una mail del thread la dice
 * fatta ESEGUE le sue azioni come «Già fatta» (3 dic 2026, decisione del
 * maintainer): ciò che nasce nasce chiuso, senza persona, con la sua riga
 * `closures` per «Riapri»; il ripiego sull'esito di prima quando non si può.
 * Contro un Postgres vero, col runner finto. Più lo script di recupero.
 */

let testDb: TestDb;
let db: Db;
let developerRole: string;
let ticketSeq = 1000;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  developerRole = (await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer")))[0]!.id;
}, 120_000);
afterEach(async () => {
  await db.delete(closures);
  await db.delete(projectDecisions);
  await db.delete(comments);
  await db.delete(ticketEvents);
  await db.delete(emailProposalRecipients);
  await db.delete(notifications);
  await db.delete(agentRuns);
  await db.delete(emailProposals);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
  await db.delete(backlogItemRequesters);
  await db.delete(backlogJobs);
  await db.delete(backlogItems);
  await db.delete(projectMembers);
  await db.delete(tickets);
  await deleteAllProjects(db);
});
afterAll(async () => {
  await testDb.stop();
});

class FakeRunner implements AgentRunner {
  constructor(private readonly replies: string[]) {}
  async run(): Promise<AgentRunResult> {
    return { output: this.replies.shift() ?? "{}", exitCode: 0, usage: { totalCostUsd: 0, models: [] } };
  }
}

/** Come `FakeRunner`, e tiene i prompt. */
class RecordingRunner implements AgentRunner {
  readonly prompts: string[] = [];
  constructor(private readonly replies: string[]) {}
  async run(input: { prompt: string }): Promise<AgentRunResult> {
    this.prompts.push(input.prompt);
    return { output: this.replies.shift() ?? "{}", exitCode: 0, usage: { totalCostUsd: 0, models: [] } };
  }
}

async function seedUser(name: string): Promise<string> {
  return (await db.insert(users).values({ email: `${name}-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" } as typeof users.$inferInsert).returning())[0]!.id;
}

/**
 * Un progetto con Ada (titolare della casella, Developer); nel thread una mail
 * già classificata con una proposta APERTA con `actions`, una task esistente
 * (per commento e patch) e la risposta da classificare, che la dice fatta.
 */
async function scenario(actionsOf: (existingTaskId: string) => { type: string; args: Record<string, unknown> }[], opts: { archived?: boolean; choose?: boolean } = {}) {
  const ada = await seedUser("ada");
  const [project] = await db
    .insert(projects)
    .values({ name: "Negozio", slug: `negozio-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID(), ...(opts.archived ? { archivedAt: new Date() } : {}) })
    .returning({ id: projects.id, code: projects.code });
  const projectId = project!.id;
  await db.insert(projectMembers).values({ projectId, userId: ada, roleId: developerRole });
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [account] = await db.insert(googleAccounts).values({ userId: ada, workspaceId: ws!.id, email: `ada-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const threadId = `t-${randomUUID()}`;
  const first = await mail(account!.id, threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 3_600_000) });
  const [existing] = await db
    .insert(tickets)
    .values({ projectId, number: ++ticketSeq, title: "Esistente", type: "task", priority: "medium", source: "manual", ...roleInsert(projectId, "open") })
    .returning({ id: tickets.id, number: tickets.number });
  const [p] = await db
    .insert(emailProposals)
    .values({
      emailMessageId: first.id,
      projectId,
      rfcMessageId: first.rfcMessageId,
      audience: "mail_recipients",
      status: "proposed",
      classification: { version: 2, summary: "Spostare DB Hotel", actions: actionsOf(existing!.id), ...(opts.choose ? { choose: { projectIds: [projectId] } } : {}) },
    })
    .returning({ id: emailProposals.id });
  const reply = await mail(account!.id, threadId, { rfcMessageId: `<reply-${randomUUID()}@cliente.com>` });
  return { ada, projectId, projectCode: project!.code, account: account!, proposalId: p!.id, reply, existingTaskId: existing!.id, existingNumber: existing!.number };
}

async function mail(accountId: string, threadId: string, overrides: Partial<typeof emailMessages.$inferInsert> = {}) {
  return (
    await db
      .insert(emailMessages)
      .values({
        accountId,
        gmailMessageId: `g-${randomUUID()}`,
        threadId,
        rfcMessageId: `<${randomUUID()}@cliente.com>`,
        fromAddress: "cliente@cliente.com",
        toAddresses: [],
        subject: "Re: DB Hotel Verona",
        receivedAt: new Date(),
        textExcerpt: "Fatto, è online.",
        ...overrides,
      })
      .returning()
  )[0]!;
}

function deps(runner: AgentRunner, logs: string[] = []): ClassifyV2Deps {
  const log = (line: string) => logs.push(line);
  return { db, runner, lang: "it", select: fakeSelect(db, "legacy"), logger: { info: log, warn: log, error: log }, maxPerTick: 10, threadCooldownMinutes: 0 };
}

/** Il modello dice fatte le voci `targets` (id corti), con certezza. */
async function classifyDone(accountId: string, targets: string[] = ["P1"], logs: string[] = []): Promise<void> {
  const out = JSON.stringify({ importance: "normal", dueDate: null, summary: "Fatto", projects: [], resolutions: targets.map((target) => ({ target, confidence: "high" })) });
  await classifyNewMessagesV2(deps(new FakeRunner([out]), logs), accountId);
}

async function proposalRow(id: string) {
  return (await db.select().from(emailProposals).where(eq(emailProposals.id, id)))[0]!;
}

async function family(ticketId: string): Promise<string> {
  const [row] = await db.select({ family: projectStatuses.family }).from(tickets).innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId)).where(eq(tickets.id, ticketId));
  return row!.family;
}

describe("una proposta chiusa da una mail esegue le sue azioni come «Già fatta»", () => {
  it("task nata chiusa, commento, decisione da template: senza persona, esito «già fatta» automatico, riga di chiusura per la task, nessun avviso", async () => {
    const s = await scenario((existing) => [
      { type: "create_task", args: { title: "Spostare DB Hotel a Verona", description: "Da fare" } },
      { type: "comment_ticket", args: { ticketId: existing, body: "Il cliente conferma" } },
      { type: "record_decision", args: { title: "TITOLO DEL MODELLO", decision: "TESTO DEL MODELLO" } },
    ]);

    await classifyDone(s.account.id);

    const p = await proposalRow(s.proposalId);
    expect(p).toMatchObject({ status: "actioned", decidedByUserId: null, outcome: { type: "already_done", auto: true, byEmailMessageId: s.reply.id } });
    expect(p.results!.map((r) => r.kind)).toEqual(["task", "comment", "decision"]);
    const taskResult = p.results![0]!;
    expect(taskResult.code).toMatch(new RegExp(`^${s.projectCode}-\\d+$`));

    // La task: nata nello stato «done», richiesta dal titolare della casella, chiusa senza persona.
    const [task] = await db.select().from(tickets).where(eq(tickets.id, taskResult.id));
    expect(task).toMatchObject({ requestedByUserId: s.ada, source: "email" });
    expect(await family(task!.id)).toBe("closed");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, task!.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "status_changed", actorId: null });

    // Le righe: la proposta e la task nata chiusa, entrambe automatiche.
    const rows = await db.select().from(closures);
    const byKind = Object.fromEntries(rows.map((r) => [r.targetKind, r]));
    expect(byKind.email_proposal).toMatchObject({ state: "applied", auto: true, sourceCode: null, sourceRef: s.reply.id });
    expect(byKind.task).toMatchObject({ targetId: task!.id, state: "applied", auto: true, source: "email", sourceRef: s.reply.id, sourceCode: `proposal:${s.proposalId}`, decidedByUserId: null });
    expect((events[0]!.payload as { closureId?: string }).closureId).toBe(byKind.task!.id);

    // Il commento sulla task esistente, di sistema.
    const [comment] = await db.select().from(comments).where(eq(comments.ticketId, s.existingTaskId));
    expect(comment).toMatchObject({ authorType: "system" });

    // Il registro: la sola riga del `record_decision`, senza persona, col segno automatico, testo da template.
    const decisions = await db.select().from(projectDecisions).where(eq(projectDecisions.projectId, s.projectId));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ source: "email", decidedByUserId: null, sourceRef: { proposalId: s.proposalId, auto: true, byEmailMessageId: s.reply.id } });
    expect(JSON.stringify(decisions[0])).not.toContain("DEL MODELLO");
    expect(await db.select().from(projectDecisions).where(like(projectDecisions.sourceKey, "email:already_done:%"))).toEqual([]);

    // Nessun avviso di chiusura.
    expect(await db.select().from(notifications).where(eq(notifications.kind, "closure.applied"))).toEqual([]);
  });

  it("richiesta nata archiviata col titolare della casella fra i richiedenti; «Riapri» la rimette `new`", async () => {
    const s = await scenario(() => [{ type: "create_backlog_item", args: { title: "Esportazione CSV", description: "Serve l'esportazione" } }]);

    await classifyDone(s.account.id);

    const p = await proposalRow(s.proposalId);
    expect(p.status).toBe("actioned");
    const requestId = p.results![0]!.id;
    const [item] = await db.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, requestId));
    expect(item!.status).toBe("archived");
    expect((await db.select().from(backlogItemRequesters).where(eq(backlogItemRequesters.itemId, requestId))).map((r) => r.userId)).toEqual([s.ada]);
    expect(await db.select().from(backlogJobs)).toEqual([]);

    const [row] = await db.select().from(closures).where(and(eq(closures.targetKind, "request"), eq(closures.targetId, requestId)));
    const reopened = await db.transaction((tx) => reopenClosure(tx, { closureId: row!.id, actorId: s.ada }));
    expect(reopened).toMatchObject({ ok: true });
    const [after] = await db.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, requestId));
    expect(after!.status).toBe("new");
    expect((await proposalRow(s.proposalId)).status).toBe("actioned");
  });

  it("«Riapri» sulla task nata chiusa la rimette nello stato aperto del progetto (To do); la proposta resta confermata", async () => {
    const s = await scenario(() => [{ type: "create_task", args: { title: "Spostare DB Hotel" } }]);
    await classifyDone(s.account.id);
    const taskId = (await proposalRow(s.proposalId)).results![0]!.id;
    const [row] = await db.select().from(closures).where(and(eq(closures.targetKind, "task"), eq(closures.targetId, taskId)));

    const reopened = await db.transaction((tx) => reopenClosure(tx, { closureId: row!.id, actorId: s.ada }));

    expect(reopened).toMatchObject({ ok: true });
    expect(await family(taskId)).toBe("todo");
    const [state] = await db.select({ state: closures.state }).from(closures).where(eq(closures.id, row!.id));
    expect(state!.state).toBe("reopened");
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true } });
  });

  it("una proposta con due task e una task del thread si chiudono con la stessa mail", async () => {
    const s = await scenario(() => [
      { type: "create_task", args: { title: "Uno" } },
      { type: "create_task", args: { title: "Due" } },
    ]);
    // Una seconda proposta, CONFERMATA prima in una task aperta del thread: anche lei «fatta» dalla stessa mail.
    const [account] = await db.select().from(googleAccounts).where(eq(googleAccounts.id, s.account.id));
    const earlier = await mail(account!.id, s.reply.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 7_200_000) });
    const [openTask] = await db
      .insert(tickets)
      .values({ projectId: s.projectId, number: ++ticketSeq, title: "Già aperta", type: "task", priority: "medium", source: "email", ...roleInsert(s.projectId, "open") })
      .returning({ id: tickets.id });
    await db.insert(emailProposals).values({
      emailMessageId: earlier.id,
      projectId: s.projectId,
      rfcMessageId: earlier.rfcMessageId,
      audience: "mail_recipients",
      status: "actioned",
      classification: { version: 2, summary: "x", actions: [] },
      results: [{ kind: "task", id: openTask!.id, code: null }],
    });

    await classifyDone(s.account.id, ["P1", "T1"]);

    expect((await proposalRow(s.proposalId)).status).toBe("actioned");
    expect(await family(openTask!.id)).toBe("closed");
    expect((await db.select().from(closures)).length).toBe(4);
  });
});

describe("revisione della #186", () => {
  it("nella stessa mail la proposta va PRIMA della task: la sua patch porta la task in lavorazione, POI la chiusura della task la chiude, coerente con la sua riga `applied`", async () => {
    const s = await scenario((existing) => [{ type: "update_ticket", args: { ticketId: existing, patch: { status: "in_progress" } } }]);
    // La task esistente è anche una voce del thread: nata da una proposta confermata prima.
    const earlier = await mail(s.account.id, s.reply.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 7_200_000) });
    await db.insert(emailProposals).values({
      emailMessageId: earlier.id,
      projectId: s.projectId,
      rfcMessageId: earlier.rfcMessageId,
      audience: "mail_recipients",
      status: "actioned",
      classification: { version: 2, summary: "x", actions: [] },
      results: [{ kind: "task", id: s.existingTaskId, code: null }],
    });

    // Il modello nomina PRIMA la task, poi la proposta.
    await classifyDone(s.account.id, ["T1", "P1"]);

    expect((await proposalRow(s.proposalId)).status).toBe("actioned");
    // Dalla #188 una task in lavorazione si chiude da sola come una da fare (niente più `task_active`):
    // con la proposta davanti la task finisce chiusa E con la sua riga `applied`. Nell'ordine
    // sbagliato la patch della proposta la riaprirebbe DOPO la chiusura: `applied` su una task attiva.
    expect(await family(s.existingTaskId)).toBe("closed");
    const rows = await db.select().from(closures).where(eq(closures.targetId, s.existingTaskId));
    expect(rows.filter((r) => r.state === "applied")).toHaveLength(1);
  });

  it("il limite di 5 voci per mail vale nell'ordine del modello, PRIMA di mettere davanti le proposte: 5 proposte low non tolgono il posto alla task", async () => {
    const s = await scenario(() => []);
    const fakeProposal = (n: number): ShownClosureTarget => ({
      kind: "email_proposal",
      id: randomUUID(),
      projectId: s.projectId,
      code: null,
      title: `p${n}`,
      status: "proposed",
      open: true,
      proposalId: randomUUID(),
      sameMailboxThread: true,
      shortId: `P${n}`,
    });
    // La task del thread: nata da una proposta confermata prima.
    const earlier = await mail(s.account.id, s.reply.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 7_200_000) });
    await db.insert(emailProposals).values({
      emailMessageId: earlier.id,
      projectId: s.projectId,
      rfcMessageId: earlier.rfcMessageId,
      audience: "mail_recipients",
      status: "actioned",
      classification: { version: 2, summary: "x", actions: [] },
      results: [{ kind: "task", id: s.existingTaskId, code: null }],
    });
    const taskShown: ShownClosureTarget = { kind: "task", id: s.existingTaskId, projectId: s.projectId, code: null, title: "Esistente", status: "open", open: true, proposalId: randomUUID(), sameMailboxThread: true, shortId: "T1" };

    const stats = await applyResolutions(db, {
      emailMessageId: s.reply.id,
      resolutions: [{ target: "T1", confidence: "high" }, ...[1, 2, 3, 4, 5].map((n) => ({ target: `P${n}`, confidence: "low" as const }))],
      shown: [taskShown, ...[1, 2, 3, 4, 5].map(fakeProposal)],
      mailRecipientIds: [],
      closuresAuto: true,
      notify: false,
    });

    expect(stats.applied).toBe(1);
    expect(await family(s.existingTaskId)).toBe("closed");
  });

  it("un suggerimento rifiutato (la proposta ha già «Lascia aperta» da questa mail) riporta il motivo in `stats.rejected`", async () => {
    const s = await scenario(() => [{ type: "create_task", args: { title: "x" } }]);
    const hint = await db.transaction((tx) => suggestClosure(tx, { target: { kind: "email_proposal", id: s.proposalId, projectId: s.projectId }, source: { kind: "email", emailMessageId: s.reply.id } }));
    await db.update(closures).set({ state: "dismissed" }).where(eq(closures.id, (hint as { closureId: string }).closureId));
    const shown: ShownClosureTarget = { kind: "email_proposal", id: s.proposalId, projectId: s.projectId, code: null, title: "x", status: "proposed", open: true, proposalId: s.proposalId, sameMailboxThread: true, shortId: "P1" };

    const stats = await applyResolutions(db, { emailMessageId: s.reply.id, resolutions: [{ target: "P1", confidence: "low" }], shown: [shown], mailRecipientIds: [], closuresAuto: true, notify: false });

    expect(stats).toMatchObject({ applied: 0, suggested: 0, rejected: ["dismissed"] });
  });

  it("una chiusura che LANCIA (qui un id che il DB rifiuta) finisce in `stats.rejected` come `error`, e non ferma le altre voci", async () => {
    const s = await scenario(() => [{ type: "create_task", args: { title: "x" } }]);
    const broken: ShownClosureTarget = { kind: "task", id: "non-un-uuid", projectId: s.projectId, code: null, title: "Rotta", status: "open", open: true, proposalId: null, sameMailboxThread: true, shortId: "T1" };
    const logs: string[] = [];

    const stats = await applyResolutions(db, { emailMessageId: s.reply.id, resolutions: [{ target: "T1", confidence: "high" }], shown: [broken], mailRecipientIds: [], closuresAuto: true, notify: false, logger: { info: () => {}, warn: () => {}, error: (l) => logs.push(l) } });

    expect(stats).toMatchObject({ applied: 0, suggested: 0, rejected: ["error"] });
    expect(logs.some((l) => l.includes("fallita"))).toBe(true);
  });

  it("un errore TRANSITORIO del DB nell'esecutore (deadlock, anche avvolto) rilancia: niente chiusura, la proposta resta aperta", async () => {
    const s = await scenario(() => [{ type: "create_task", args: { title: "x" } }]);
    for (const err of [Object.assign(new Error("deadlock detected"), { code: "40P01" }), Object.assign(new Error("query failed"), { cause: Object.assign(new Error("timeout"), { code: "57014" }) })]) {
      await expect(
        db.transaction((tx) =>
          applyClosure(tx, {
            target: { kind: "email_proposal", id: s.proposalId, projectId: s.projectId },
            source: { kind: "email", emailMessageId: s.reply.id },
            auto: true,
            actorId: null,
            executeProposal: async () => {
              throw err;
            },
          }),
        ),
      ).rejects.toBe(err);
    }
    expect((await proposalRow(s.proposalId)).status).toBe("proposed");
    expect(await db.select().from(closures)).toEqual([]);
    // Un errore NON transitorio invece ripiega, come prima.
    const r = await db.transaction((tx) =>
      applyClosure(tx, {
        target: { kind: "email_proposal", id: s.proposalId, projectId: s.projectId },
        source: { kind: "email", emailMessageId: s.reply.id },
        auto: true,
        actorId: null,
        executeProposal: async () => {
          throw Object.assign(new Error("duplicate key value"), { code: "23505" });
        },
      }),
    );
    expect(r).toMatchObject({ ok: true, execution: { executed: false, reason: "action_failed" } });
  });
});

describe("chiusura per azione (0263, design chiusure fra thread parte B)", () => {
  /** Il caso MEE: una task fatta, una richiesta che c'è già, una richiesta ancora aperta. */
  const meeActions = () => [
    { type: "create_task", args: { title: "Verificare invio mail automatica al publisher" } },
    { type: "create_backlog_item", args: { title: "Mail col link anche in pubblicazione manuale", description: "x" } },
    { type: "create_backlog_item", args: { title: "Data inizio pacchetto = data di promozione", description: "y" } },
  ];
  const close = (s: { proposalId: string; projectId: string }, emailMessageId: string, actionIndices?: number[]) =>
    db.transaction((tx) =>
      applyClosure(tx, {
        target: { kind: "email_proposal", id: s.proposalId, projectId: s.projectId, ...(actionIndices ? { actionIndices } : {}) },
        source: { kind: "email", emailMessageId },
        auto: true,
        actorId: null,
        executeProposal: mailProposalCloseExecutor("it"),
      }),
    );

  it("chiude solo le azioni indicate: la proposta resta aperta con `auto_done`, ciò che nasce ha la sua riga, la terza non nasce", async () => {
    const s = await scenario(meeActions);

    const result = await close(s, s.reply.id, [0, 1]);

    expect(result).toMatchObject({ ok: true, execution: { executed: true, bornClosed: 2 } });
    const p = await proposalRow(s.proposalId);
    expect(p.status).toBe("proposed");
    expect(p.outcome).toBeNull();
    expect(p.results!.map((r) => r.kind)).toEqual(["task", "request"]);
    expect(p.autoDone!.map((d) => ({ index: d.index, by: d.byEmailMessageId, kind: d.result?.kind }))).toEqual([
      { index: 0, by: s.reply.id, kind: "task" },
      { index: 1, by: s.reply.id, kind: "request" },
    ]);
    const rows = await db.select().from(closures);
    const own = rows.find((r) => r.targetKind === "email_proposal")!;
    expect(own).toMatchObject({ state: "applied", auto: true, actionIndices: [0, 1], sourceRef: s.reply.id });
    expect(p.autoDone!.every((d) => d.closureId === own.id)).toBe(true);
    expect(rows.filter((r) => r.sourceCode === `proposal:${s.proposalId}`).map((r) => r.targetKind).sort()).toEqual(["request", "task"]);
    expect(await db.select().from(backlogItems).where(eq(backlogItems.title, "Data inizio pacchetto = data di promozione"))).toEqual([]);
    expect(await family(p.results![0]!.id)).toBe("closed");
  });

  it("un'azione già chiusa da sola non si richiude (`action_closed`), e un indice inesistente nemmeno", async () => {
    const s = await scenario(meeActions);
    await close(s, s.reply.id, [0]);

    expect(await close(s, s.reply.id, [0])).toEqual({ ok: false, reason: "action_closed" });
    expect(await close(s, s.reply.id, [7])).toEqual({ ok: false, reason: "action_closed" });
    expect((await proposalRow(s.proposalId)).results).toHaveLength(1);
  });

  it("l'ultima azione aperta chiude la proposta: `actioned`, esito automatico, risultati accumulati, `auto_done` resta quello di prima", async () => {
    const s = await scenario(meeActions);
    await close(s, s.reply.id, [0, 1]);
    const later = await mail(s.account.id, s.reply.threadId, { rfcMessageId: `<later-${randomUUID()}@cliente.com>` });

    const result = await close(s, later.id, [2]);

    expect(result).toMatchObject({ ok: true, execution: { executed: true } });
    const p = await proposalRow(s.proposalId);
    expect(p).toMatchObject({ status: "actioned", decidedByUserId: null, outcome: { type: "already_done", auto: true, byEmailMessageId: later.id } });
    expect(p.results!.map((r) => r.kind)).toEqual(["task", "request", "request"]);
    expect(p.autoDone!.map((d) => d.index)).toEqual([0, 1]);
  });

  it("senza indici, dopo una chiusura parziale, si eseguono solo le azioni ancora aperte", async () => {
    const s = await scenario(meeActions);
    await close(s, s.reply.id, [0]);
    const later = await mail(s.account.id, s.reply.threadId, { rfcMessageId: `<later-${randomUUID()}@cliente.com>` });

    await close(s, later.id);

    const p = await proposalRow(s.proposalId);
    expect(p.status).toBe("actioned");
    expect(p.results!.map((r) => r.kind)).toEqual(["task", "request", "request"]);
    expect(await db.select().from(tickets).where(eq(tickets.title, "Verificare invio mail automatica al publisher"))).toHaveLength(1);
  });

  it("una chiusura parziale che fallisce non ripiega su `ignored`: la proposta resta com'era, niente righe", async () => {
    const s = await scenario(() => [
      { type: "create_task", args: { title: "Nata e poi annullata" } },
      { type: "update_ticket", args: { ticketId: randomUUID(), patch: { priority: "high" } } },
      { type: "create_task", args: { title: "Resta da fare" } },
    ]);

    expect(await close(s, s.reply.id, [0, 1])).toEqual({ ok: false, reason: "action_failed" });

    const p = await proposalRow(s.proposalId);
    expect(p).toMatchObject({ status: "proposed", outcome: null, results: null, autoDone: null });
    expect(await db.select().from(closures)).toEqual([]);
    expect(await db.select().from(tickets).where(eq(tickets.title, "Nata e poi annullata"))).toEqual([]);
  });

  it("nessun tetto per thread (10 dic 2026): due azioni della stessa proposta chiuse da due mail del thread non bloccano una terza voce del thread", async () => {
    const s = await scenario(meeActions);
    // Una task aperta del thread, nata da una proposta confermata prima.
    const earlier = await mail(s.account.id, s.reply.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 7_200_000) });
    const [openTask] = await db
      .insert(tickets)
      .values({ projectId: s.projectId, number: ++ticketSeq, title: "Già aperta", type: "task", priority: "medium", source: "email", ...roleInsert(s.projectId, "open") })
      .returning({ id: tickets.id });
    await db.insert(emailProposals).values({
      emailMessageId: earlier.id,
      projectId: s.projectId,
      rfcMessageId: earlier.rfcMessageId,
      audience: "mail_recipients",
      status: "actioned",
      classification: { version: 2, summary: "x", actions: [] },
      results: [{ kind: "task", id: openTask!.id, code: null }],
    });

    await classifyDone(s.account.id, ["P1.1"]);
    await mail(s.account.id, s.reply.threadId, { rfcMessageId: `<second-${randomUUID()}@cliente.com>` });
    await classifyDone(s.account.id, ["P1.2"]);
    await mail(s.account.id, s.reply.threadId, { rfcMessageId: `<third-${randomUUID()}@cliente.com>` });
    await classifyDone(s.account.id, ["T1"]);

    expect((await proposalRow(s.proposalId)).autoDone!.map((d) => d.index)).toEqual([0, 1]);
    expect(await family(openTask!.id)).toBe("closed");
    expect((await db.select().from(closures)).filter((r) => r.targetId === openTask!.id).map((r) => [r.state, r.auto])).toEqual([["applied", true]]);
  });

  it("un parziale toglie dalla card «Sembra fatta» le azioni appena chiuse; senza più azioni la card si cancella", async () => {
    const s = await scenario(meeActions);
    const hint = await db.transaction((tx) =>
      suggestClosure(tx, { target: { kind: "email_proposal", id: s.proposalId, projectId: s.projectId, actionIndices: [0, 1] }, source: { kind: "email", emailMessageId: s.reply.id } }),
    );
    expect(hint).toMatchObject({ ok: true });
    const suggested = async () => (await db.select().from(closures)).filter((r) => r.state === "suggested");

    await close(s, s.reply.id, [0]);
    expect((await suggested()).map((r) => r.actionIndices)).toEqual([[1]]);

    await close(s, s.reply.id, [1]);
    expect(await suggested()).toEqual([]);
  });

  it("«Riapri» sulla voce nata da un'azione la rimette aperta e la proposta resta com'è; la riga parziale della proposta non si riapre", async () => {
    const s = await scenario(meeActions);
    await close(s, s.reply.id, [0]);
    const taskId = (await proposalRow(s.proposalId)).results![0]!.id;
    const rows = await db.select().from(closures);
    const born = rows.find((r) => r.targetKind === "task")!;
    const own = rows.find((r) => r.targetKind === "email_proposal")!;

    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: born.id, actorId: s.ada }))).toMatchObject({ ok: true });
    expect(await family(taskId)).toBe("todo");
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
    expect((await proposalRow(s.proposalId)).autoDone!.map((d) => d.index)).toEqual([0]);

    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: own.id, actorId: s.ada }))).toEqual({ ok: false, error: "not_applied" });
  });
});

describe("la classificazione di una inviata chiude anche fra thread e per azione (0263, Task 5)", () => {
  /**
   * Il caso Trustpilot: una proposta pubblicata (Ada destinataria) nata da un
   * inoltro in un suo thread, più eventualmente una task del progetto; Ada
   * scrive in un ALTRO thread, con altri destinatari, «Organizzato per
   * mercoledì alle 10.». La mail da classificare è sua (`SENT`).
   */
  async function crossScenario(opts: { actions?: { type: string; args: Record<string, unknown> }[]; sent?: boolean } = {}) {
    const s = await scenario(() => opts.actions ?? [{ type: "create_task", args: { title: "Fissare incontro di follow-up con Trustpilot" } }]);
    await db.insert(emailProposalRecipients).values({ proposalId: s.proposalId, userId: s.ada });
    // La risposta dello scenario sta nel thread della proposta: la si sposta in un altro thread, inviata da Ada.
    await db
      .update(emailMessages)
      .set({ threadId: `t-${randomUUID()}`, labels: opts.sent === false ? ["INBOX"] : ["SENT"], fromAddress: s.account.email, toAddresses: ["sandretti@cliente.com"], textExcerpt: "Organizzato per mercoledì alle 10." })
      .where(eq(emailMessages.id, s.reply.id));
    return s;
  }
  const out = (projectId: string, resolutions: { target: string; confidence: "high" | "low" }[]) =>
    JSON.stringify({ importance: "normal", dueDate: null, summary: "Fatto", projects: [{ projectId, proposals: [] }], resolutions });

  it("l'inviata vede la proposta dell'altro thread fra le voci X e la chiude da sola (esegue le azioni)", async () => {
    const s = await crossScenario();
    const runner = new RecordingRunner([out(s.projectId, [{ target: "X1", confidence: "high" }])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    const prompt = runner.prompts[0]!;
    expect(prompt).toContain("Open items of other conversations");
    expect(prompt).toContain("- X1 | open proposal | task: Fissare incontro di follow-up con Trustpilot");
    const p = await proposalRow(s.proposalId);
    expect(p).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true, byEmailMessageId: s.reply.id } });
  });

  it("una mail RICEVUTA non vede le voci di altri thread", async () => {
    const s = await crossScenario({ sent: false });
    const runner = new RecordingRunner([out(s.projectId, [])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(runner.prompts[0]).not.toContain("Open items of other conversations");
  });

  it("la task del progetto in un altro thread: chiusa da sola con `tickets.edit`", async () => {
    const s = await crossScenario();
    const runner = new RecordingRunner([out(s.projectId, [{ target: "X2", confidence: "high" }])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(runner.prompts[0]).toContain(`- X2 | task ${s.projectCode}-${s.existingNumber} | Esistente`);
    expect(await family(s.existingTaskId)).toBe("closed");
    expect((await proposalRow(s.proposalId)).status).toBe("proposed");
  });

  it("nessun freno fra thread (10 dic 2026): due voci X diverse `high` nella stessa mail → tutte e 2 chiuse da sole", async () => {
    const s = await crossScenario();
    const runner = new RecordingRunner([out(s.projectId, [{ target: "X1", confidence: "high" }, { target: "X2", confidence: "high" }])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true, byEmailMessageId: s.reply.id } });
    expect(await family(s.existingTaskId)).toBe("closed");
    const rows = (await db.select().from(closures)).filter((r) => r.sourceCode === null);
    expect(rows.map((r) => [r.targetKind, r.state, r.auto, r.crossThread]).sort()).toEqual([
      ["email_proposal", "applied", true, true],
      ["task", "applied", true, true],
    ]);
    expect((await db.select().from(closures)).filter((r) => r.state === "suggested")).toEqual([]);
  });

  it("per azione: le azioni 1 e 2 `high` si chiudono, la 3 `low` diventa «Sembra fatta» su quell'azione; la proposta resta aperta", async () => {
    const s = await scenario(() => [
      { type: "create_task", args: { title: "Verificare invio mail automatica al publisher" } },
      { type: "create_backlog_item", args: { title: "Mail col link anche in pubblicazione manuale", description: "x" } },
      { type: "create_backlog_item", args: { title: "Data inizio pacchetto = data di promozione", description: "y" } },
    ]);
    const runner = new RecordingRunner([
      JSON.stringify({ importance: "normal", dueDate: null, summary: "x", projects: [], resolutions: [
        { target: "P1.1", confidence: "high" },
        { target: "P1.2", confidence: "high" },
        { target: "P1.3", confidence: "low" },
      ] }),
    ]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(runner.prompts[0]).toContain("- P1.3 | proposed action | request: Data inizio pacchetto = data di promozione (y)");
    const p = await proposalRow(s.proposalId);
    expect(p.status).toBe("proposed");
    expect(p.autoDone!.map((d) => d.index)).toEqual([0, 1]);
    const suggested = (await db.select().from(closures)).filter((r) => r.state === "suggested");
    expect(suggested).toHaveLength(1);
    expect(suggested[0]).toMatchObject({ targetKind: "email_proposal", targetId: s.proposalId, source: "email", actionIndices: [2] });
  });
});

describe("il ripiego: la proposta si chiude come prima, `ignored` + `resolved_by_message`", () => {
  const expectFallback = async (s: Awaited<ReturnType<typeof scenario>>, logs: string[], reason: string) => {
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: s.reply.id } });
    expect((await db.select().from(closures)).map((r) => r.targetKind)).toEqual(["email_proposal"]);
    const line = logs.find((l) => l.includes("senza eseguire le azioni"));
    expect(line).toContain(`(${reason}`);
    expect(line).toContain(s.proposalId);
  };

  it("un'azione che fallisce annulla anche ciò che le azioni prima avevano creato", async () => {
    const s = await scenario(() => [
      { type: "create_task", args: { title: "Nata e poi annullata" } },
      { type: "update_ticket", args: { ticketId: randomUUID(), patch: { priority: "high" } } },
    ]);
    const logs: string[] = [];
    await classifyDone(s.account.id, ["P1"], logs);
    await expectFallback(s, logs, "action_failed:target_gone");
    expect(await db.select().from(tickets).where(eq(tickets.title, "Nata e poi annullata"))).toEqual([]);
  });

  it("una proposta senza progetto («Quale progetto?»)", async () => {
    const s = await scenario(() => [{ type: "create_task", args: { title: "x" } }], { choose: true });
    const logs: string[] = [];
    await classifyDone(s.account.id, ["P1"], logs);
    await expectFallback(s, logs, "choose_project");
  });

  it("un incaricato che non vede il progetto", async () => {
    const outsider = await seedUser("fuori");
    const s = await scenario(() => [{ type: "create_task", args: { title: "x", assigneeId: outsider } }]);
    const logs: string[] = [];
    await classifyDone(s.account.id, ["P1"], logs);
    await expectFallback(s, logs, "invalid_assignee");
  });
});

describe("lo script di recupero (`execute-resolved`)", () => {
  /** Una proposta chiusa da sola PRIMA del 3 dic 2026: `ignored` + `resolved_by_message`, con la sua riga `applied`. */
  async function legacyResolved(actionsOf: (existing: string) => { type: string; args: Record<string, unknown> }[] = () => [{ type: "create_task", args: { title: "Lavoro fatto" } }], crossThread = false) {
    const s = await scenario(actionsOf);
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: s.reply.id } }).where(eq(emailProposals.id, s.proposalId));
    await db.insert(closures).values({
      projectId: s.projectId,
      targetKind: "email_proposal",
      targetId: s.proposalId,
      source: "email",
      sourceRef: s.reply.id,
      state: "applied",
      auto: true,
      previous: { status: "proposed", outcome: null, notificationIds: [] },
      decidedAt: new Date(),
      crossThread,
    });
    return s;
  }

  it("una proposta chiusa da una mail di un ALTRO thread: le voci nate dal recupero portano `cross_thread` (review della #201)", async () => {
    const s = await legacyResolved(undefined, true);
    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, () => {})).toBe(0);
    const [born] = await db.select().from(closures).where(eq(closures.targetKind, "task"));
    expect(born).toMatchObject({ sourceCode: `proposal:${s.proposalId}`, crossThread: true });
  });

  it("argomenti: --proposal obbligatorio e uuid, --dry", () => {
    expect(() => parseExecuteResolvedArgs([])).toThrow();
    expect(() => parseExecuteResolvedArgs(["--proposal", "nope"])).toThrow();
    const id = randomUUID();
    expect(parseExecuteResolvedArgs(["--proposal", id, "--dry"])).toEqual({ proposalIds: [id], dry: true });
  });

  it("--dry dice cosa nascerebbe e non scrive niente", async () => {
    const s = await legacyResolved();
    const out: string[] = [];
    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: true }, (l) => out.push(l))).toBe(0);
    expect(out[0]).toContain("(dry) eseguirebbe: task");
    expect((await proposalRow(s.proposalId)).status).toBe("ignored");
    expect(await db.select().from(tickets).where(eq(tickets.title, "Lavoro fatto"))).toEqual([]);
  });

  it("esegue come una chiusura di oggi, e la seconda volta non fa niente (idempotente)", async () => {
    const s = await legacyResolved();
    const out: string[] = [];
    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, (l) => out.push(l))).toBe(0);
    const p = await proposalRow(s.proposalId);
    expect(p).toMatchObject({ status: "actioned", decidedByUserId: null, outcome: { type: "already_done", auto: true, byEmailMessageId: s.reply.id } });
    const taskId = p.results![0]!.id;
    expect(await family(taskId)).toBe("closed");
    expect(out[0]).toContain(`${s.proposalId}: eseguita: task ${s.projectCode}-`);
    const [born] = await db.select().from(closures).where(eq(closures.targetKind, "task"));
    expect(born).toMatchObject({ targetId: taskId, state: "applied", auto: true, sourceCode: `proposal:${s.proposalId}` });

    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, (l) => out.push(l))).toBe(0);
    expect(out[1]).toContain("già eseguita");
    expect(await db.select().from(tickets).where(eq(tickets.title, "Lavoro fatto"))).toHaveLength(1);
    expect(await db.select().from(closures)).toHaveLength(2);
  });

  it("salta l'`update_ticket` su una task toccata dopo la proposta (lo stampa fra le saltate), il commento lo aggiunge", async () => {
    const s = await legacyResolved((existing) => [
      { type: "update_ticket", args: { ticketId: existing, patch: { priority: "high" } } },
      { type: "comment_ticket", args: { ticketId: existing, body: "Fatto" } },
    ]);
    await db.insert(ticketEvents).values({ ticketId: s.existingTaskId, actorId: s.ada, kind: "priority_changed", payload: { from: "medium", to: "low" } });
    await db.update(tickets).set({ priority: "low" }).where(eq(tickets.id, s.existingTaskId));
    const out: string[] = [];

    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: true }, (l) => out.push(l))).toBe(0);
    expect(out[0]).toContain(`saltate (task toccata dopo la proposta): ticket_update ${s.projectCode}-${s.existingNumber}`);
    expect(out[0]).toContain(`comment ${s.projectCode}-${s.existingNumber}`);

    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, (l) => out.push(l))).toBe(0);
    const [t] = await db.select({ priority: tickets.priority }).from(tickets).where(eq(tickets.id, s.existingTaskId));
    expect(t!.priority).toBe("low");
    expect(await db.select().from(comments).where(eq(comments.ticketId, s.existingTaskId))).toHaveLength(1);
    expect((await proposalRow(s.proposalId)).results!.map((r) => r.kind)).toEqual(["comment"]);
  });

  it("due `update_ticket` della stessa proposta sulla stessa task: il primo non fa saltare il secondo («toccata dopo» si fotografa prima)", async () => {
    const s = await legacyResolved((existing) => [
      { type: "update_ticket", args: { ticketId: existing, patch: { priority: "high" } } },
      { type: "update_ticket", args: { ticketId: existing, patch: { status: "in_progress" } } },
    ]);
    const out: string[] = [];
    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, (l) => out.push(l))).toBe(0);
    expect(out[0]).not.toContain("saltate");
    expect((await proposalRow(s.proposalId)).results!.map((r) => r.kind)).toEqual(["ticket_update", "ticket_update"]);
    const [t] = await db.select({ priority: tickets.priority }).from(tickets).where(eq(tickets.id, s.existingTaskId));
    expect(t!.priority).toBe("high");
    expect(await family(s.existingTaskId)).toBe("active");
  });

  it("una task NON toccata dopo la proposta prende la patch", async () => {
    const s = await legacyResolved((existing) => [{ type: "update_ticket", args: { ticketId: existing, patch: { priority: "high" } } }]);
    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, () => {})).toBe(0);
    const [t] = await db.select({ priority: tickets.priority }).from(tickets).where(eq(tickets.id, s.existingTaskId));
    expect(t!.priority).toBe("high");
  });

  it("una proposta non chiusa da una mail non si tocca", async () => {
    const s = await scenario(() => [{ type: "create_task", args: { title: "x" } }]);
    const out: string[] = [];
    expect(await runExecuteResolved(db, { proposalIds: [s.proposalId], dry: false }, (l) => out.push(l))).toBe(1);
    expect(out[0]).toContain("NON eseguita (not_resolved)");
    expect((await proposalRow(s.proposalId)).status).toBe("proposed");
  });
});
