import { randomUUID } from "node:crypto";
import {
  agentRuns,
  aiJobs,
  closures,
  decisionRequests,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projectMembers,
  projectStatuses,
  projects,
  reopenClosure,
  roles,
  ticketEvents,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { deleteAllProjects, roleInsert, startTestDb, type TestDb } from "@stubwise/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AgentRunOptions, AgentRunResult, AgentRunner } from "../agent/runner.js";
import { fakeSelect } from "../providers/select-fake.js";
import { EMAIL_DELIMITER_END, EMAIL_DELIMITER_START } from "./classify.js";
import { buildClassifyV2Prompt, classifyNewMessagesV2, classifyV2OutputSchema, type ClassifyV2Deps } from "./classify-v2.js";
import { closureAudience, CLOSURES_MAX_PER_MAIL, closureTargetLines, resolutionsSchema, shortIdsFor } from "./closures.js";

/**
 * Chiusure automatiche dalla posta (design 2026-11-30 §2.1, §3, §5; pezzo C):
 * le risoluzioni del modello passano dalla mappa degli id corti, dal tetto di
 * 2 automatiche per mail, da `CLOSURES_AUTO` e dalla rivalidazione dello
 * scrittore unico. Contro un Postgres vero, col runner finto.
 */

let testDb: TestDb;
let db: Db;
let developerRole: string;
let leadRole: string;
let viewerRole: string;
let ticketSeq = 0;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  const preset = async (key: string) => (await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, key)))[0]!.id;
  developerRole = await preset("developer");
  leadRole = await preset("project_lead");
  viewerRole = await preset("viewer");
}, 120_000);
afterEach(async () => {
  await db.delete(closures);
  await db.delete(decisionRequests);
  await db.delete(ticketEvents);
  await db.delete(aiJobs);
  await db.delete(emailProposalRecipients);
  await db.delete(notifications);
  await db.delete(agentRuns);
  await db.delete(emailProposals);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
  await db.delete(projectMembers);
  await db.delete(tickets);
  await deleteAllProjects(db);
});
afterAll(async () => {
  await testDb.stop();
});

class FakeRunner implements AgentRunner {
  calls: AgentRunOptions[] = [];
  constructor(private readonly replies: string[]) {}
  async run(opts: AgentRunOptions): Promise<AgentRunResult> {
    this.calls.push(opts);
    return {
      output: this.replies.shift() ?? "{}",
      exitCode: 0,
      usage: { totalCostUsd: 0.002, models: [{ model: "claude-haiku", inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.002 }] },
    };
  }
}

const MAIL_TEXT = "Risolto da Edo il posizionamento di DB Hotel a Verona, è online.";
const MAIL_SUBJECT = "Re: DB Hotel Verona";
const TASK_TITLE = "Spostare DB Hotel a Verona";

async function seedUser(name: string): Promise<string> {
  return (await db.insert(users).values({ email: `${name}-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" } as typeof users.$inferInsert).returning())[0]!.id;
}

/**
 * Un progetto con Ada (casella, Developer), Carla (assegnataria, Developer),
 * Bruno (Developer, estraneo alla mail) e Lea (Project Lead); un thread con
 * una mail già classificata la cui proposta è stata confermata in `taskCount`
 * task, e la mail nuova di risposta, da classificare.
 */
async function scenario(opts: { taskCount?: number; adaRole?: string } = {}) {
  const ada = await seedUser("ada");
  const carla = await seedUser("carla");
  const bruno = await seedUser("bruno");
  const lea = await seedUser("lea");
  const [project] = await db.insert(projects).values({ name: "Negozio", slug: `negozio-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning({ id: projects.id, code: projects.code });
  const projectId = project!.id;
  for (const [userId, roleId] of [
    [ada, opts.adaRole ?? developerRole],
    [carla, developerRole],
    [bruno, developerRole],
    [lea, leadRole],
  ] as const) {
    await db.insert(projectMembers).values({ projectId, userId, roleId });
  }
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [account] = await db.insert(googleAccounts).values({ userId: ada, workspaceId: ws!.id, email: `ada-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const threadId = `t-${randomUUID()}`;
  const first = await mail(account!.id, threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 3_600_000) });
  const taskIds: string[] = [];
  for (let i = 0; i < (opts.taskCount ?? 1); i++) taskIds.push(await task(projectId, i === 0 ? TASK_TITLE : `${TASK_TITLE} ${i + 1}`, carla));
  const proposalId = await proposal(first.id, projectId, first.rfcMessageId, "actioned", taskIds.map((id) => ({ kind: "task", id, code: null })));
  const reply = await mail(account!.id, threadId, { rfcMessageId: `<reply-${randomUUID()}@cliente.com>` });
  return { ada, carla, bruno, lea, projectId, projectCode: project!.code, account: account!, threadId, first, reply, taskIds, proposalId };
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
        subject: MAIL_SUBJECT,
        receivedAt: new Date(),
        textExcerpt: MAIL_TEXT,
        ...overrides,
      })
      .returning()
  )[0]!;
}

async function task(projectId: string, title: string, assigneeId: string | null = null): Promise<string> {
  const [row] = await db
    .insert(tickets)
    // Da fare (famiglia `todo`): una task in lavorazione la posta non la chiude da sola.
    .values({ projectId, number: ++ticketSeq, title, type: "task", priority: "medium", source: "email", assigneeId, ...roleInsert(projectId, "open") })
    .returning({ id: tickets.id });
  return row!.id;
}

async function proposal(
  emailMessageId: string,
  projectId: string,
  rfc: string | null,
  status: "proposed" | "actioned",
  results: { kind: string; id: string; code: string | null }[] | null = null,
): Promise<string> {
  const [p] = await db
    .insert(emailProposals)
    .values({ emailMessageId, projectId, rfcMessageId: rfc, audience: "mail_recipients", status, classification: { version: 2, summary: "Spostare DB Hotel", actions: [] }, results })
    .returning({ id: emailProposals.id });
  return p!.id;
}

function reply(resolutions: unknown): string {
  return JSON.stringify({ importance: "normal", dueDate: null, summary: "Fatto", projects: [], resolutions });
}

function deps(runner: AgentRunner, logs: string[] = [], overrides: Partial<ClassifyV2Deps> = {}): ClassifyV2Deps {
  const log = (line: string) => logs.push(line);
  return {
    db,
    runner,
    lang: "it",
    select: fakeSelect(db, "legacy"),
    logger: { info: log, warn: log, error: log },
    maxPerTick: 10,
    threadCooldownMinutes: 0,
    ...overrides,
  };
}

async function closed(ticketId: string): Promise<boolean> {
  const [row] = await db.select({ family: projectStatuses.family }).from(tickets).innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId)).where(eq(tickets.id, ticketId));
  return row!.family === "closed";
}

async function closureRows() {
  return db.select().from(closures);
}

async function appliedCards(projectId: string): Promise<string[]> {
  const rows = await db.select({ userId: notifications.userId }).from(notifications).where(and(eq(notifications.kind, "closure.applied"), eq(notifications.projectId, projectId)));
  return rows.map((r) => r.userId).sort();
}

describe("lo schema di resolutions: mai la causa di una classificazione fallita", () => {
  const base = { importance: "normal", summary: "", projects: [] };

  it("assente → []; fuori vocabolario → []; più di 5 → troncato ai primi 5", () => {
    expect(classifyV2OutputSchema.parse(base).resolutions).toEqual([]);
    expect(classifyV2OutputSchema.parse({ ...base, resolutions: "chiudi tutto" }).resolutions).toEqual([]);
    expect(classifyV2OutputSchema.parse({ ...base, resolutions: [{ target: "T1", confidence: "certissimo" }] }).resolutions).toEqual([]);
    const many = Array.from({ length: 8 }, (_, i) => ({ target: `T${i + 1}`, confidence: "high" }));
    expect(resolutionsSchema.parse(many)).toEqual(many.slice(0, CLOSURES_MAX_PER_MAIL));
  });

  it("`reason` (10 dic 2026) si accetta e si SCARTA, anche di un tipo sbagliato: non arriva a valle", () => {
    expect(resolutionsSchema.parse([{ target: "T1", reason: "The owner says «fatto»", confidence: "high" }])).toEqual([{ target: "T1", confidence: "high" }]);
    expect(resolutionsSchema.parse([{ target: "T1", reason: 42, confidence: "low" }])).toEqual([{ target: "T1", confidence: "low" }]);
  });
});

describe("il prompt delle risoluzioni", () => {
  const shown = shortIdsFor([
    { kind: "email_proposal", id: "uuid-p", projectId: "p", code: null, title: "Una proposta <<<", status: "proposed", open: true, proposalId: "uuid-p", sameMailboxThread: true },
    { kind: "task", id: "uuid-t", projectId: "p", code: "NEG-1", title: "La task", status: "in_progress", open: true, proposalId: "x", sameMailboxThread: true },
    { kind: "task", id: "uuid-chiusa", projectId: "p", code: "NEG-2", title: "Già chiusa", status: "done", open: false, proposalId: "x", sameMailboxThread: true },
    { kind: "request", id: "uuid-r", projectId: "p", code: "NEG-R1", title: "La richiesta", status: "new", open: true, proposalId: "y", sameMailboxThread: true },
  ]);
  const input = { from: "a@b.c", subject: "s", text: "t", thread: [], candidates: [] };

  it("senza voci del thread il campo non esiste nel prompt", () => {
    expect(buildClassifyV2Prompt("it", input)).not.toContain("resolutions");
  });

  it("con le voci: id corti (mai uuid), solo le aperte, l'elenco FRA i delimitatori, il campo nella forma JSON", () => {
    expect(shown.map((s) => s.shortId)).toEqual(["P1", "T1", "R1"]);
    const prompt = buildClassifyV2Prompt("it", { ...input, closureTargets: shown });
    expect(prompt).toContain('"resolutions": [{"target": "T1", "reason": string, "confidence": "high"|"low"}]');
    // Le regole della confidenza in più (10 dic 2026), senza allentare le non prove.
    expect(prompt).toContain('"organised for Wednesday at 10" for the item "Schedule the follow-up call"');
    expect(prompt).toContain("Scheduling an event or a piece of work");
    // «C'è già» detto dal titolare (10 dic 2026, scelta del maintainer): esplicito solo su QUELLA voce e senza dubbio.
    expect(prompt).toContain("the mailbox owner saying in the first person that what the item or action asks for already exists");
    expect(prompt).toContain('"maybe there is already something like that"');
    expect(prompt.indexOf("already exists")).toBeGreaterThan(prompt.indexOf("organised for Wednesday at 10"));
    expect(prompt.indexOf("already exists")).toBeLessThan(prompt.indexOf("The work done in a different way"));
    // Le regole in più NON restringono a titolare e richiedente (regressione di `resolves`, 10 dic 2026).
    expect(prompt).toContain("Whoever writes it (a colleague, the client, the mailbox owner), a statement that the work is done counts the same.");
    expect(prompt).toContain("only when the description shown in the item explicitly allows that way");
    expect(prompt).toContain("A confirmation THAT IT IS DONE (or working) by the person who asked for it is explicit");
    expect(prompt).toContain("a plan or a promise do NOT resolve anything");
    // `reason` dopo le non prove e «If in doubt»: non spezza la lista delle regole.
    expect(prompt.indexOf("- reason: one short sentence")).toBeGreaterThan(prompt.indexOf("If in doubt, return an empty list"));
    const inside = prompt.slice(prompt.indexOf(EMAIL_DELIMITER_START), prompt.indexOf(EMAIL_DELIMITER_END));
    expect(inside).toContain("- T1 | task NEG-1 | La task | status: in_progress");
    expect(inside).toContain("- R1 | request NEG-R1 | La richiesta | status: new");
    expect(inside).toContain("- P1 | open proposal | Una proposta ‹‹‹ | status: proposed");
    expect(prompt).not.toContain("uuid-");
    expect(prompt).not.toContain("Già chiusa");
  });
});

describe("id per azione e prefisso fra thread (0263)", () => {
  const mee = {
    kind: "email_proposal" as const,
    id: "uuid-mee",
    projectId: "p",
    code: null,
    title: "task: Verificare · request: Link · request: Data — context: Riunione",
    status: "proposed",
    open: true,
    proposalId: "uuid-mee",
    sameMailboxThread: true,
    actionLabels: ["task: Verificare", "request: Link", "request: Data"],
    context: "Riunione",
    doneActions: [0],
  };
  const single = { ...mee, id: "uuid-one", proposalId: "uuid-one", title: "task: Solo", actionLabels: ["task: Solo"], context: "x", doneActions: [] };

  it("una proposta con due o più azioni: un id per azione APERTA (P1.2, P1.3), con l'indice; con una sola azione resta P2", () => {
    const shown = shortIdsFor([mee, single]);
    expect(shown.map((s) => [s.shortId, s.id, s.actionIndex])).toEqual([
      ["P1.2", "uuid-mee", 1],
      ["P1.3", "uuid-mee", 2],
      ["P2", "uuid-one", undefined],
    ]);
    const lines = closureTargetLines(shown, (t) => t);
    expect(lines[0]).toBe("- P1.2 | proposed action | request: Link — context: Riunione | status: proposed");
    expect(lines[2]).toBe("- P2 | open proposal | task: Solo | status: proposed");
  });

  it("le voci di altri thread: prefisso X per ogni tipo, numerazione unica", () => {
    const task = { kind: "task" as const, id: "uuid-t", projectId: "p", code: "WIL-3", title: "Follow-up", status: "open", open: true, proposalId: null, sameMailboxThread: false, crossThread: true };
    const shown = shortIdsFor([{ ...mee, crossThread: true, sameMailboxThread: false }, task], { prefix: "X" });
    expect(shown.map((s) => s.shortId)).toEqual(["X1.2", "X1.3", "X2"]);
  });
});

describe("una proposta si mostra con le sue AZIONI (proposalClosureTitle, 9 dic 2026)", () => {
  it("la classificazione vede il lavoro proposto, non solo il riassunto della mail d'origine", async () => {
    const s = await scenario();
    const earlier = await mail(s.account.id, s.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 1_800_000) });
    await db.insert(emailProposals).values({
      emailMessageId: earlier.id,
      projectId: s.projectId,
      rfcMessageId: earlier.rfcMessageId,
      audience: "mail_recipients",
      status: "proposed",
      classification: {
        version: 2,
        summary: "Elisa Pezzoli conferma che il velo di caricamento non compare più",
        actions: [{ type: "create_task", args: { title: "Caricare reCAPTCHA solo sulle pagine con form", description: "Oppure alla prima interazione con il form.", assigneeId: null, dueDate: null } }],
      },
    });
    const runner = new FakeRunner([reply([])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    const prompt = runner.calls[0]!.prompt;
    const inside = prompt.slice(prompt.indexOf(EMAIL_DELIMITER_START), prompt.indexOf(EMAIL_DELIMITER_END));
    expect(inside).toContain("| open proposal | task: Caricare reCAPTCHA solo sulle pagine con form (Oppure alla prima interazione con il form.) — context: Elisa Pezzoli conferma che il velo di caricamento non compare più | status: proposed");
    expect(prompt).toContain('what follows "context:" describes the email, not work to check');
  });
});

describe("le risoluzioni dopo la classificazione", () => {
  it("high su una task nata da una proposta confermata del thread: chiusa da sola, riga applied/auto, storia con closureId, avviso alle persone giuste", async () => {
    const s = await scenario();
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);
    const logs: string[] = [];

    const stats = await classifyNewMessagesV2(deps(runner, logs), s.account.id);

    // Nessuna proposta nuova («risolto, grazie»): la mail esce ignorata, ma la chiusura c'è.
    expect(stats).toMatchObject({ ignored: 1, failed: 0 });
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain(`T1 | task ${s.projectCode}-`);
    expect(prompt).not.toContain(s.taskIds[0]!);
    expect(await closed(s.taskIds[0]!)).toBe(true);
    const [row] = await closureRows();
    expect(row).toMatchObject({ targetKind: "task", targetId: s.taskIds[0], state: "applied", auto: true, source: "email", sourceRef: s.reply.id, decidedByUserId: null });
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, s.taskIds[0]!));
    expect(events.some((e) => (e.payload as { closureId?: string } | null)?.closureId === row!.id && e.actorId === null)).toBe(true);
    // Ada (la casella: destinataria della mail) e Carla (assegnataria), col permesso; né Bruno né la Lead.
    expect(await appliedCards(s.projectId)).toEqual([s.ada, s.carla].sort());
    const [card] = await db.select().from(notifications).where(eq(notifications.kind, "closure.applied")).limit(1);
    expect(card!.event).toMatchObject({ kind: "closure.applied", closureId: row!.id, targetKind: "task", targetId: s.taskIds[0], targetTitle: TASK_TITLE, source: "email", releaseCode: null });
    // Nei log solo id: né il testo, né l'oggetto, né il mittente della mail, né il titolo.
    expect(logs.some((l) => l.includes(row!.id))).toBe(true);
    for (const line of logs) {
      for (const secret of [MAIL_TEXT, "Risolto", MAIL_SUBJECT, "cliente@cliente.com", TASK_TITLE]) expect(line).not.toContain(secret);
    }
  });

  it("nessuno fra i destinatari ha il permesso: l'avviso va ai Project Lead", async () => {
    const s = await scenario({ adaRole: viewerRole });
    await db.update(tickets).set({ assigneeId: null }).where(eq(tickets.id, s.taskIds[0]!));
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(await closed(s.taskIds[0]!)).toBe(true);
    expect(await appliedCards(s.projectId)).toEqual([s.lea]);
  });

  it("closureAudience: un progetto archiviato non ha pubblico, nemmeno i Project Lead del ripiego", async () => {
    const s = await scenario();
    await db.update(tickets).set({ assigneeId: null }).where(eq(tickets.id, s.taskIds[0]!));
    const target = { kind: "task" as const, id: s.taskIds[0]!, projectId: s.projectId };
    expect(await closureAudience(db, { target, mailRecipientIds: [] })).toEqual([s.lea]);
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, s.projectId));
    expect(await closureAudience(db, { target, mailRecipientIds: [s.ada] })).toEqual([]);
  });

  it("id inventati e voci di ALTRI thread: mai toccate, anche se il modello le nomina (uuid, codice, id corto non mostrato)", async () => {
    const s = await scenario();
    // Un altro thread dello stesso progetto, con la sua task nata da una proposta confermata.
    const otherFirst = await mail(s.account.id, `t-${randomUUID()}`, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 7_200_000) });
    const otherTask = await task(s.projectId, "Task di un altro thread");
    await proposal(otherFirst.id, s.projectId, otherFirst.rfcMessageId, "actioned", [{ kind: "task", id: otherTask, code: null }]);
    const runner = new FakeRunner([
      reply([
        { target: otherTask, confidence: "high" },
        { target: "T2", confidence: "high" },
        { target: `${s.projectCode}-${ticketSeq}`, confidence: "high" },
        { target: "tutto", confidence: "high" },
      ]),
    ]);
    const logs: string[] = [];

    const stats = await classifyNewMessagesV2(deps(runner, logs), s.account.id);

    expect(stats.failed).toBe(0);
    // Fra le task aperte del candidato c'è (è un'altra cosa: `comment_ticket`), fra le voci del thread no.
    const items = runner.calls[0]!.prompt.split("Items of this conversation (id")[1]!.split("Earlier messages")[0]!;
    expect(items).toContain("T1 |");
    expect(items).not.toContain("Task di un altro thread");
    expect(await closed(otherTask)).toBe(false);
    expect(await closed(s.taskIds[0]!)).toBe(false);
    expect(await closureRows()).toEqual([]);
    expect(logs.some((l) => l.includes("4 risoluzioni scartate"))).toBe(true);
    for (const line of logs) expect(line).not.toContain(otherTask);
  });

  it("Message-ID falsificato: una mail di un thread NUOVO col Message-ID di un altro thread, poi «risolto» → nessuna chiusura automatica, solo una card", async () => {
    const s = await scenario();
    // La risposta vera del thread non entra in questo giro.
    await db.update(emailMessages).set({ status: "classified", classificationState: "done" }).where(eq(emailMessages.id, s.reply.id));
    // L'estraneo: un thread nuovo nella casella di Ada, con una mail che porta il Message-ID della prima del thread vero…
    const forgedThread = `t-${randomUUID()}`;
    await mail(s.account.id, forgedThread, { rfcMessageId: s.first.rfcMessageId, status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 600_000) });
    // …e poi «risolto» nello stesso thread nuovo.
    const resolving = await mail(s.account.id, forgedThread);
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    // La task si vede (contesto, e la card la nomina), ma non si chiude da sola.
    expect(runner.calls[0]!.prompt).toContain(`T1 | task ${s.projectCode}-`);
    expect(await closed(s.taskIds[0]!)).toBe(false);
    const rows = await closureRows();
    expect(rows.map((r) => [r.targetId, r.state, r.auto, r.sourceRef])).toEqual([[s.taskIds[0], "suggested", false, resolving.id]]);
    expect(await appliedCards(s.projectId)).toEqual([]);
  });

  it("tetto: 3 high → le prime 2 nell'ordine del modello chiuse da sole, la terza diventa una card", async () => {
    const s = await scenario({ taskCount: 3 });
    const runner = new FakeRunner([reply([{ target: "T3", confidence: "high" }, { target: "T1", confidence: "high" }, { target: "T2", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    const [t1, t2, t3] = s.taskIds as [string, string, string];
    expect(await closed(t3)).toBe(true);
    expect(await closed(t1)).toBe(true);
    expect(await closed(t2)).toBe(false);
    const rows = await closureRows();
    expect(rows.filter((r) => r.state === "applied").map((r) => r.targetId).sort()).toEqual([t1, t3].sort());
    expect(rows.filter((r) => r.state === "suggested").map((r) => r.targetId)).toEqual([t2]);
  });

  it("tetto per thread: dopo 2 chiusure automatiche nel thread nelle ultime 24 ore, una mail nuova dello stesso thread fa solo card", async () => {
    const s = await scenario({ taskCount: 3 });
    const [t1, t2, t3] = s.taskIds as [string, string, string];
    // La prima risposta chiude T1 e T2 (il suo tetto per mail).
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }, { target: "T2", confidence: "high" }])])), s.account.id);
    expect([await closed(t1), await closed(t2)]).toEqual([true, true]);
    // Una seconda mail dello stesso thread: il tetto della mail è vuoto, quello del thread no.
    await mail(s.account.id, s.threadId);
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(runner.calls[0]!.prompt).toContain(`T1 | task ${s.projectCode}-`);
    expect(await closed(t3)).toBe(false);
    expect((await closureRows()).filter((r) => r.targetId === t3).map((r) => [r.state, r.auto])).toEqual([["suggested", false]]);
  });

  it("tetto per thread: le chiusure automatiche di più di 24 ore fa non contano", async () => {
    const s = await scenario({ taskCount: 3 });
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }, { target: "T2", confidence: "high" }])])), s.account.id);
    await db.update(closures).set({ decidedAt: new Date(Date.now() - 25 * 3_600_000) });
    await mail(s.account.id, s.threadId);
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }])])), s.account.id);
    expect(await closed(s.taskIds[2]!)).toBe(true);
  });

  it("una task RIAPERTA da una persona non si richiude da sola: una mail nuova del thread fa una card, entro le 24 ore e dopo (`reopened_before`)", async () => {
    const s = await scenario();
    const t1 = s.taskIds[0]!;
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }])])), s.account.id);
    expect(await closed(t1)).toBe(true);
    const [auto] = await closureRows();
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: auto!.id, actorId: s.ada }))).toMatchObject({ ok: true });
    expect(await closed(t1)).toBe(false);

    // Entro le 24 ore: il tetto del thread (2) avrebbe ancora un posto.
    await mail(s.account.id, s.threadId);
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }])])), s.account.id);
    expect(await closed(t1)).toBe(false);
    expect((await closureRows()).filter((r) => r.targetId === t1).map((r) => [r.state, r.auto]).sort()).toEqual([["reopened", true], ["suggested", false]]);

    // Dopo le 24 ore: il tetto del thread è vuoto, la regola resta.
    await db.update(closures).set({ decidedAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(closures.id, auto!.id));
    await mail(s.account.id, s.threadId);
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }])])), s.account.id);
    expect(await closed(t1)).toBe(false);
    expect((await closureRows()).filter((r) => r.state === "applied")).toEqual([]);
  });

  it("low su una task → card; low su una proposta ancora aperta → «Sembra fatta · mail» sulla sua card (una riga suggested, mai una card a sé; 0263, scelta 2)", async () => {
    const s = await scenario();
    const openFirst = await mail(s.account.id, s.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 1_800_000) });
    const openProposal = await proposal(openFirst.id, s.projectId, openFirst.rfcMessageId, "proposed");
    const runner = new FakeRunner([reply([{ target: "P1", confidence: "low" }, { target: "T1", confidence: "low" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    expect(runner.calls[0]!.prompt).toContain("P1 | open proposal");
    const rows = await closureRows();
    expect(rows.map((r) => [r.targetKind, r.targetId, r.state, r.auto, r.source]).sort()).toEqual([
      ["email_proposal", openProposal, "suggested", false, "email"],
      ["task", s.taskIds[0], "suggested", false, "email"],
    ]);
    expect(await closed(s.taskIds[0]!)).toBe(false);
    const [p] = await db.select({ status: emailProposals.status }).from(emailProposals).where(eq(emailProposals.id, openProposal));
    expect(p!.status).toBe("proposed");
    expect(await appliedCards(s.projectId)).toEqual([]);
  });

  it("high su una proposta aperta del thread: si chiude come risolta dalla mail, senza avviso nel pannello", async () => {
    const s = await scenario();
    const openFirst = await mail(s.account.id, s.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 1_800_000) });
    const openProposal = await proposal(openFirst.id, s.projectId, openFirst.rfcMessageId, "proposed");
    const runner = new FakeRunner([reply([{ target: "P1", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    const [p] = await db.select({ status: emailProposals.status, outcome: emailProposals.outcome }).from(emailProposals).where(eq(emailProposals.id, openProposal));
    expect(p).toMatchObject({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: s.reply.id } });
    expect((await closureRows()).map((r) => [r.targetKind, r.state, r.auto])).toEqual([["email_proposal", "applied", true]]);
    expect(await appliedCards(s.projectId)).toEqual([]);
  });

  it("una proposta aperta high con le chiusure automatiche spente non si chiude: resta aperta col suggerimento «Sembra fatta · mail»", async () => {
    const s = await scenario();
    const openFirst = await mail(s.account.id, s.threadId, { status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 1_800_000) });
    const openProposal = await proposal(openFirst.id, s.projectId, openFirst.rfcMessageId, "proposed");
    const runner = new FakeRunner([reply([{ target: "P1", confidence: "high" }])]);

    await classifyNewMessagesV2({ ...deps(runner), closuresAuto: false }, s.account.id);

    expect((await closureRows()).map((r) => [r.targetKind, r.targetId, r.state, r.source])).toEqual([["email_proposal", openProposal, "suggested", "email"]]);
    const [p] = await db.select({ status: emailProposals.status }).from(emailProposals).where(eq(emailProposals.id, openProposal));
    expect(p!.status).toBe("proposed");
  });

  it("una task occupata (un job dell'agente vivo) non si chiude da sola: diventa una card", async () => {
    const s = await scenario();
    await db.insert(aiJobs).values({ ticketId: s.taskIds[0]!, status: "queued" });
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    expect(await closed(s.taskIds[0]!)).toBe(false);
    expect((await closureRows()).map((r) => [r.targetId, r.state, r.auto])).toEqual([[s.taskIds[0], "suggested", false]]);
    expect(await appliedCards(s.projectId)).toEqual([]);
  });

  it("una task in lavorazione (famiglia `active`) si chiude da sola (3 dic 2026); una con una richiesta di decisione aperta resta una card", async () => {
    const s = await scenario({ taskCount: 2 });
    const [t1, t2] = s.taskIds as [string, string];
    const [active] = await db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, s.projectId), eq(projectStatuses.family, "active"))).limit(1);
    await db.update(tickets).set({ statusId: active!.id }).where(eq(tickets.id, t1));
    await db.insert(decisionRequests).values({ ticketId: t2, askedOfUserId: s.carla, question: "La chiudiamo?" });
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }, { target: "T2", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    expect([await closed(t1), await closed(t2)]).toEqual([true, false]);
    const rows = await closureRows();
    expect(rows.map((r) => [r.targetId, r.state, r.auto]).sort()).toEqual([[t1, "applied", true], [t2, "suggested", false]].sort());
  });

  it("il caso STC-4 (3 dic 2026): il titolare della casella risponde «fatto» nel thread (etichetta SENT), e la task in lavorazione si chiude da sola", async () => {
    const s = await scenario();
    const [t1] = s.taskIds as [string];
    const [active] = await db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, s.projectId), eq(projectStatuses.family, "active"))).limit(1);
    await db.update(tickets).set({ statusId: active!.id }).where(eq(tickets.id, t1));
    // Un messaggio PRECEDENTE del titolare nel thread: porta il segno nel prompt.
    await mail(s.account.id, s.threadId, { fromAddress: s.account.email, labels: ["SENT"], textExcerpt: "Ci guardo io.", status: "classified", classificationState: "done", receivedAt: new Date(Date.now() - 1_800_000) });
    // La risposta è POSTA INVIATA dalla casella (SENT): entra ammessa e si classifica.
    await db.update(emailMessages).set({ fromAddress: s.account.email, fromName: "Ada", labels: ["SENT"] }).where(eq(emailMessages.id, s.reply.id));
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);

    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain("written BY the mailbox owner");
    expect(prompt).toContain(`From: Ada <${s.account.email}> (the mailbox owner)`);
    expect(prompt).toContain(`- ${s.account.email} (the mailbox owner): Ci guardo io.`);
    // Il giudizio «devo rispondere?» non si chiede su una mail scritta da me.
    expect(prompt).not.toContain("needsMyReply");
    expect(await closed(t1)).toBe(true);
    expect((await closureRows()).map((r) => [r.targetId, r.state, r.auto])).toEqual([[t1, "applied", true]]);
  });

  it("una mail mandata da un ALIAS della casella (SENT) è del titolare; un From della casella SENZA SENT (falsificato) è posta ricevuta, col prompt della ricevuta", async () => {
    const s = await scenario();
    await db.update(emailMessages).set({ fromAddress: "supporto@acme.com", labels: ["SENT"] }).where(eq(emailMessages.id, s.reply.id));
    const runner = new FakeRunner([reply([])]);
    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(runner.calls[0]!.prompt).toContain("written BY the mailbox owner");

    const forged = await scenario();
    await db.update(emailMessages).set({ fromAddress: forged.account.email, labels: ["INBOX"] }).where(eq(emailMessages.id, forged.reply.id));
    const runner2 = new FakeRunner([reply([])]);
    await classifyNewMessagesV2(deps(runner2), forged.account.id);
    const prompt = runner2.calls[0]!.prompt;
    expect(prompt).toContain("You classify ONE incoming email");
    expect(prompt).not.toContain("mailbox OWNER");
    expect(prompt).not.toContain("(the mailbox owner)");
  });

  it("gemelli fra caselle, insieme in coda: guida la copia INVIATA di Ada (prompt del titolare, chiude nel suo thread); la RICEVUTA di Bruno aspetta e poi copia, senza run", async () => {
    const s = await scenario();
    const [t1] = s.taskIds as [string];
    await db.update(emailMessages).set({ fromAddress: s.account.email, fromName: "Ada", labels: ["SENT"], ccAddresses: ["bruno@acme.com"] }).where(eq(emailMessages.id, s.reply.id));
    const [ws] = await db.select({ id: googleWorkspaces.id }).from(googleWorkspaces).limit(1);
    const [bruno] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    const brunoCopy = await mail(bruno!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId, fromAddress: s.account.email, fromName: "Ada", labels: ["INBOX"] });

    const brunoRunner = new FakeRunner([]);
    await classifyNewMessagesV2(deps(brunoRunner), bruno!.id);
    expect(brunoRunner.calls).toEqual([]);
    const adaRunner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);
    await classifyNewMessagesV2(deps(adaRunner), s.account.id);
    await classifyNewMessagesV2(deps(brunoRunner), bruno!.id);

    expect(adaRunner.calls).toHaveLength(1);
    expect(adaRunner.calls[0]!.prompt).toContain("written BY the mailbox owner");
    expect(brunoRunner.calls).toEqual([]);
    const [b] = await db.select({ state: emailMessages.classificationState }).from(emailMessages).where(eq(emailMessages.id, brunoCopy.id));
    expect(b!.state).toBe("done");
    expect(await closed(t1)).toBe(true);
    expect((await closureRows()).filter((r) => r.state === "applied").map((r) => r.sourceRef)).toEqual([s.reply.id]);
  });

  it("gemelli fra caselle, la RICEVUTA classificata prima che entri la copia inviata: la copia di Ada fa SOLO le risoluzioni (niente proposte, la lettura di Bruno)", async () => {
    const s = await scenario();
    const [t1] = s.taskIds as [string];
    const [ws] = await db.select({ id: googleWorkspaces.id }).from(googleWorkspaces).limit(1);
    const [bruno] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    // La copia di Ada non è ancora entrata: la riga del test aspetta, fuori coda.
    await db.update(emailMessages).set({ status: "ignored", classificationState: "failed" }).where(eq(emailMessages.id, s.reply.id));
    await mail(bruno!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId, fromAddress: s.account.email, fromName: "Ada", labels: ["INBOX"] });
    const brunoRunner = new FakeRunner([JSON.stringify({ importance: "high", dueDate: null, summary: "Fatto", projects: [] })]);
    await classifyNewMessagesV2(deps(brunoRunner), bruno!.id);
    expect(brunoRunner.calls).toHaveLength(1);

    // Entra la copia inviata di Ada: il suo run propone anche una task, che si scarta.
    await db.update(emailMessages).set({ fromAddress: s.account.email, fromName: "Ada", labels: ["SENT"], status: "new", classificationState: null }).where(eq(emailMessages.id, s.reply.id));
    const adaRunner = new FakeRunner([
      JSON.stringify({
        importance: "low",
        dueDate: null,
        summary: "Fatto",
        projects: [{ projectId: s.projectId, proposals: [{ type: "create_task", title: "Da scartare", description: "" }] }],
        resolutions: [{ target: "T1", confidence: "high" }],
      }),
    ]);
    await classifyNewMessagesV2(deps(adaRunner), s.account.id);

    expect(adaRunner.calls).toHaveLength(1);
    expect(adaRunner.calls[0]!.prompt).toContain("written BY the mailbox owner");
    expect(await closed(t1)).toBe(true);
    const [ada] = await db.select().from(emailMessages).where(eq(emailMessages.id, s.reply.id));
    // La lettura è quella di Bruno (importanza alta), e nessuna proposta nasce dalla copia di Ada.
    expect(ada).toMatchObject({ classificationState: "done", importance: "high" });
    expect(await db.select().from(emailProposals).where(eq(emailProposals.emailMessageId, s.reply.id))).toEqual([]);
  });

  it("in «solo risoluzioni» le mail precedenti del thread NON si chiudono come superate: la richiesta del cliente si legge al giro dopo", async () => {
    const s = await scenario();
    const [ws] = await db.select({ id: googleWorkspaces.id }).from(googleWorkspaces).limit(1);
    const [bruno] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    // La copia ricevuta di Bruno della risposta S, già classificata (con una proposta: `classified`).
    await mail(bruno!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId, labels: ["INBOX"], status: "classified", classificationState: "done" });
    // Nel thread di Ada: la richiesta X del cliente, in coda, e poi la risposta S di Ada.
    const x = await mail(s.account.id, s.threadId, { receivedAt: new Date(Date.now() - 1_800_000), textExcerpt: "Mi servirebbe anche l'export." });
    await db.update(emailMessages).set({ fromAddress: s.account.email, labels: ["SENT"] }).where(eq(emailMessages.id, s.reply.id));
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }]), reply([])]);

    await classifyNewMessagesV2(deps(runner), s.account.id);
    const [afterFirst] = await db.select({ status: emailMessages.status, state: emailMessages.classificationState }).from(emailMessages).where(eq(emailMessages.id, x.id));
    expect(afterFirst).toEqual({ status: "new", state: null });

    await classifyNewMessagesV2(deps(runner), s.account.id);
    expect(runner.calls).toHaveLength(2);
    const [afterSecond] = await db.select({ state: emailMessages.classificationState }).from(emailMessages).where(eq(emailMessages.id, x.id));
    expect(afterSecond!.state).toBe("done");
  });

  it("una ricevuta aspetta la copia inviata in coda al più 30 minuti dal suo ingresso: poi guida lei", async () => {
    const s = await scenario();
    await db.update(emailMessages).set({ fromAddress: s.account.email, labels: ["SENT"], createdAt: new Date(Date.now() - 31 * 60_000) }).where(eq(emailMessages.id, s.reply.id));
    const [ws] = await db.select({ id: googleWorkspaces.id }).from(googleWorkspaces).limit(1);
    const [bruno] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    await mail(bruno!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId, labels: ["INBOX"] });
    const brunoRunner = new FakeRunner([reply([])]);
    await classifyNewMessagesV2(deps(brunoRunner), bruno!.id);
    expect(brunoRunner.calls).toHaveLength(1);
  });

  it("la copia inviata con una lettura già fatta e NESSUNA voce da chiudere nel thread: nessun run, copia e basta", async () => {
    const s = await scenario({ taskCount: 0 });
    const [ws] = await db.select({ id: googleWorkspaces.id }).from(googleWorkspaces).limit(1);
    const [bruno] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    await db.update(emailMessages).set({ status: "ignored", classificationState: "failed" }).where(eq(emailMessages.id, s.reply.id));
    await mail(bruno!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId, labels: ["INBOX"], status: "ignored", classificationState: "done", importance: "normal" });
    await db.update(emailMessages).set({ fromAddress: s.account.email, labels: ["SENT"], status: "new", classificationState: null }).where(eq(emailMessages.id, s.reply.id));
    const adaRunner = new FakeRunner([]);
    await classifyNewMessagesV2(deps(adaRunner), s.account.id);
    expect(adaRunner.calls).toEqual([]);
    const [ada] = await db.select({ state: emailMessages.classificationState }).from(emailMessages).where(eq(emailMessages.id, s.reply.id));
    expect(ada!.state).toBe("done");
  });

  it("gemelli fra caselle: due copie RICEVUTE si copiano ancora (una classificazione sola)", async () => {
    const s = await scenario();
    const [ws] = await db.select({ id: googleWorkspaces.id }).from(googleWorkspaces).limit(1);
    const [bruno] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    await mail(bruno!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId });
    // Guida la copia con l'id più basso (uuid: non si sa quale): due giri per casella.
    const runner = new FakeRunner([reply([]), reply([])]);
    for (const accountId of [s.account.id, bruno!.id, s.account.id, bruno!.id]) await classifyNewMessagesV2(deps(runner), accountId);
    expect(runner.calls).toHaveLength(1);
    const states = await db.select({ state: emailMessages.classificationState }).from(emailMessages).where(eq(emailMessages.rfcMessageId, s.reply.rfcMessageId!));
    expect(states.map((r) => r.state)).toEqual(["done", "done"]);
  });

  it("CLOSURES_AUTO spento: anche una chiusura «certa» diventa solo una card", async () => {
    const s = await scenario();
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner, [], { closuresAuto: false }), s.account.id);

    expect(await closed(s.taskIds[0]!)).toBe(false);
    expect((await closureRows()).map((r) => [r.targetId, r.state, r.auto])).toEqual([[s.taskIds[0], "suggested", false]]);
    expect(await appliedCards(s.projectId)).toEqual([]);
  });

  it("la stessa mail in un'altra casella (gemello): copia la classificazione, nessuna seconda chiusura né avviso", async () => {
    const s = await scenario();
    await classifyNewMessagesV2(deps(new FakeRunner([reply([{ target: "T1", confidence: "high" }])])), s.account.id);
    expect((await closureRows()).length).toBe(1);
    const cardsBefore = await appliedCards(s.projectId);

    // La copia della risposta nella casella di Bruno, stesso Message-ID, stesso thread di Gmail per lui.
    const [ws] = await db.insert(googleWorkspaces).values({ name: "B", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
    const [brunoBox] = await db.insert(googleAccounts).values({ userId: s.bruno, workspaceId: ws!.id, email: `bruno-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    const copy = await mail(brunoBox!.id, `t-${randomUUID()}`, { rfcMessageId: s.reply.rfcMessageId });
    const runner = new FakeRunner([reply([{ target: "T1", confidence: "high" }])]);

    await classifyNewMessagesV2(deps(runner), brunoBox!.id);

    expect(runner.calls).toHaveLength(0);
    const [row] = await db.select({ state: emailMessages.classificationState }).from(emailMessages).where(eq(emailMessages.id, copy.id));
    expect(row!.state).toBe("done");
    expect((await closureRows()).length).toBe(1);
    expect(await appliedCards(s.projectId)).toEqual(cardsBefore);
  });

  it("resolutions malformato: la classificazione riesce lo stesso, nessuna chiusura", async () => {
    const s = await scenario();
    const runner = new FakeRunner([reply({ chiudi: "tutto" })]);

    const stats = await classifyNewMessagesV2(deps(runner), s.account.id);

    expect(stats).toMatchObject({ failed: 0, ignored: 1 });
    const [row] = await db.select({ state: emailMessages.classificationState, status: emailMessages.status }).from(emailMessages).where(eq(emailMessages.id, s.reply.id));
    expect(row).toEqual({ state: "done", status: "ignored" });
    expect(await closureRows()).toEqual([]);
    expect(await closed(s.taskIds[0]!)).toBe(false);
  });
});
