import { randomUUID } from "node:crypto";
import {
  agentRuns,
  closures,
  decisionRequests,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projectDecisions,
  projectMembers,
  projects,
  roles,
  ticketEvents,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { deleteAllProjects, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { AgentRunOptions, AgentRunResult, AgentRunner } from "../agent/runner.js";
import { fakeSelect } from "../providers/select-fake.js";
import { EMAIL_DELIMITER_END, EMAIL_DELIMITER_START } from "./classify.js";
import { publishSharedProposals } from "./publish-shared.js";
import { rereadLaterReplies, rereadOutputSchema, type RereadDeps } from "./reread.js";

/**
 * La rilettura delle risposte già lette («Proposte superate», parte A): una
 * proposta nata tardi e già fatta da una risposta classificata prima di lei si
 * chiude da sola, passando dalle regole della posta (`applyResolutions`).
 * Contro un Postgres vero, col runner finto.
 */

let testDb: TestDb;
let db: Db;
let developerRole: string;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  developerRole = (await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer")))[0]!.id;
}, 120_000);
afterEach(async () => {
  await db.delete(closures);
  await db.delete(decisionRequests);
  await db.delete(ticketEvents);
  await db.delete(projectDecisions);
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
  constructor(private readonly replies: (string | Error)[]) {}
  async run(opts: AgentRunOptions): Promise<AgentRunResult> {
    this.calls.push(opts);
    const next = this.replies.shift() ?? "{}";
    if (next instanceof Error) throw next;
    return { output: next, exitCode: 0, usage: { totalCostUsd: 0.001, models: [] } };
  }
}

const ORIGIN_TEXT = "Ciao, potete aggiungere il follow-up Brevia al calendario di giovedì?";
const REPLY_TEXT = "Fatto, il follow-up è in calendario.";

async function seedUser(email: string): Promise<string> {
  return (await db.insert(users).values({ email, passwordHash: "x", role: "member" } as typeof users.$inferInsert).returning())[0]!.id;
}

/**
 * Ada (titolare della casella, Developer del progetto); la mail d'origine,
 * ricevuta un'ora fa e classificata ADESSO (la proposta nata tardi), e la
 * risposta del titolare di mezz'ora fa, già classificata.
 */
async function scenario(opts: { replyState?: "done" | null; replyAdmitted?: boolean; proposalStatus?: "classified" | "proposed" } = {}) {
  const tag = randomUUID().slice(0, 8);
  const adaEmail = `ada-${tag}@acme.com`;
  const ada = await seedUser(adaEmail);
  const [project] = await db.insert(projects).values({ name: "Brevia", slug: `brevia-${tag}`, ingestionKey: randomUUID() }).returning({ id: projects.id });
  await db.insert(projectMembers).values({ projectId: project!.id, userId: ada, roleId: developerRole });
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [account] = await db.insert(googleAccounts).values({ userId: ada, workspaceId: ws!.id, email: adaEmail, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const threadId = `t-${randomUUID()}`;
  const origin = await mail(account!.id, threadId, {
    fromAddress: "cliente@example.com",
    toAddresses: [adaEmail],
    textExcerpt: ORIGIN_TEXT,
    receivedAt: new Date(Date.now() - 3_600_000),
    status: "classified",
    classificationState: "done",
  });
  const reply = await mail(account!.id, threadId, {
    fromAddress: adaEmail,
    toAddresses: ["cliente@example.com"],
    labels: ["SENT"],
    textExcerpt: REPLY_TEXT,
    receivedAt: new Date(Date.now() - 1_800_000),
    status: "ignored",
    classificationState: opts.replyState === undefined ? "done" : opts.replyState,
    admitted: opts.replyAdmitted ?? true,
  });
  const proposalId = await proposal(origin.id, project!.id, origin.rfcMessageId, opts.proposalStatus ?? "proposed");
  return { ada, adaEmail, projectId: project!.id, account: account!, threadId, origin, reply, proposalId };
}

async function mail(accountId: string, threadId: string, overrides: Partial<typeof emailMessages.$inferInsert> = {}) {
  return (
    await db
      .insert(emailMessages)
      .values({
        accountId,
        gmailMessageId: `g-${randomUUID()}`,
        threadId,
        rfcMessageId: `<${randomUUID()}@example.com>`,
        fromAddress: "cliente@example.com",
        toAddresses: [],
        subject: "Follow-up Brevia",
        receivedAt: new Date(),
        admitted: true,
        ...overrides,
      })
      .returning()
  )[0]!;
}

async function proposal(emailMessageId: string, projectId: string, rfc: string | null, status: "classified" | "proposed", extra: Record<string, unknown> = {}): Promise<string> {
  const [p] = await db
    .insert(emailProposals)
    .values({
      emailMessageId,
      projectId,
      rfcMessageId: rfc,
      audience: "mail_recipients",
      status,
      classification: { version: 2, summary: "Follow-up Brevia in calendario", actions: [{ type: "create_task", args: { title: "Follow-up Brevia", description: "Giovedì" } }], ...extra },
    })
    .returning({ id: emailProposals.id });
  return p!.id;
}

function deps(runner: AgentRunner, logs: string[] = [], overrides: Partial<RereadDeps> = {}): RereadDeps {
  const log = (line: string) => logs.push(line);
  return { db, runner, lang: "it", select: fakeSelect(db, "legacy"), closuresAuto: true, logger: { info: log, warn: log, error: log }, ...overrides };
}

const out = (resolutions: unknown) => JSON.stringify({ resolutions });

async function proposalRow(id: string) {
  return (await db.select().from(emailProposals).where(eq(emailProposals.id, id)))[0]!;
}

describe("rereadLaterReplies", () => {
  it("una risposta «fatto» del titolare già classificata chiude da sola la proposta nata tardi: «Già fatta» automatica, fonte la risposta", async () => {
    const s = await scenario();
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);

    const res = await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });

    expect(res).toEqual({ ran: true, closed: 1 });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "actioned", decidedByUserId: null, outcome: { type: "already_done", auto: true, byEmailMessageId: s.reply.id } });
    const [row] = (await db.select().from(closures)).filter((r) => r.targetKind === "email_proposal");
    expect(row).toMatchObject({ targetId: s.proposalId, state: "applied", auto: true, source: "email", sourceRef: s.reply.id });
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]!.usage).toMatchObject({ operation: "mail_reread", projectId: s.projectId, emailMessageId: s.origin.id });
    expect(runner.calls[0]!.usage.record).toBeUndefined();
    expect(runner.calls[0]!.usage.phase).toBeUndefined();
  });

  it("il prompt: voci e risposte fra i delimitatori, il segno del titolare, nessun uuid", async () => {
    const s = await scenario();
    const runner = new FakeRunner([out([])]);
    await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });
    const prompt = runner.calls[0]!.prompt;
    const start = prompt.indexOf(EMAIL_DELIMITER_START);
    const end = prompt.indexOf(EMAIL_DELIMITER_END);
    expect(start).toBeGreaterThan(0);
    const inside = prompt.slice(start, end);
    // Le azioni della proposta, col riassunto della mail come contesto (`proposalClosureTitle`), e l'avviso che il contesto non è lavoro.
    expect(prompt.slice(0, start)).toContain('what follows "context:" describes the email, not work to check');
    expect(inside).toContain("Open proposals (id | item | proposed work (then the email's context) | status):");
    expect(inside).toContain("- P1 | open proposal | task: Follow-up Brevia (Giovedì) — context: Follow-up Brevia in calendario | status: proposed");
    expect(inside).toContain(`- E1 | ${s.adaEmail} (the mailbox owner): ${REPLY_TEXT}`);
    expect(prompt.slice(0, start)).not.toContain(REPLY_TEXT);
    expect(prompt).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    // `reason` prima di `confidence`, e le regole della confidenza in più (10 dic 2026).
    expect(prompt).toContain('"by": "E1", "reason": string, "confidence": "high"|"low"');
    expect(prompt).toContain('"organised for Wednesday at 10" for the item "Schedule the follow-up call"');
    // «C'è già» detto dal titolare (10 dic 2026, scelta del maintainer): esplicito solo su QUELLA voce e senza dubbio.
    expect(prompt).toContain("the mailbox owner saying in the first person that what the item or action asks for already exists");
    expect(prompt).toContain('"maybe there is already something like that"');
    expect(prompt.indexOf("already exists")).toBeGreaterThan(prompt.indexOf("organised for Wednesday at 10"));
    expect(prompt.indexOf("already exists")).toBeLessThan(prompt.indexOf("The work done in a different way"));
    expect(prompt.indexOf("- reason: one short sentence")).toBeGreaterThan(prompt.indexOf("If in doubt, return an empty list"));
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
  });

  it("`reason` si accetta e si scarta (anche di un tipo sbagliato)", () => {
    expect(rereadOutputSchema.parse({ resolutions: [{ target: "P1", by: "E1", reason: "Owner: «organizzato»", confidence: "high" }] }).resolutions).toEqual([{ target: "P1", by: "E1", confidence: "high" }]);
    expect(rereadOutputSchema.parse({ resolutions: [{ target: "P1", by: "E1", reason: 7, confidence: "low" }] }).resolutions).toEqual([{ target: "P1", by: "E1", confidence: "low" }]);
  });

  it("nessuna risposta successiva: nessun run", async () => {
    const s = await scenario();
    await db.delete(emailMessages).where(eq(emailMessages.id, s.reply.id));
    const runner = new FakeRunner([]);
    expect(await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: false, closed: 0 });
    expect(runner.calls).toHaveLength(0);
  });

  it("una risposta ancora da classificare (`classification_state` null) o non ammessa non entra: nessun run", async () => {
    for (const opts of [{ replyState: null }, { replyAdmitted: false }] as const) {
      const s = await scenario(opts);
      const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);
      expect(await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: false, closed: 0 });
      expect(runner.calls).toHaveLength(0);
      expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
    }
  });

  it("una risposta in attesa resta fuori dal prompt mentre una già classificata entra", async () => {
    const s = await scenario();
    await mail(s.account.id, s.threadId, { textExcerpt: "ANCORA IN CODA", receivedAt: new Date(Date.now() - 600_000), classificationState: null });
    const runner = new FakeRunner([out([])]);
    await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });
    expect(runner.calls[0]!.prompt).toContain(REPLY_TEXT);
    expect(runner.calls[0]!.prompt).not.toContain("ANCORA IN CODA");
    expect(runner.calls[0]!.prompt).not.toContain("- E2 |");
  });

  it("un `target` o un `by` inventati si scartano: nessuna chiusura", async () => {
    const s = await scenario();
    const logs: string[] = [];
    const runner = new FakeRunner([out([{ target: "P9", by: "E1", confidence: "high" }, { target: "P1", by: "E7", confidence: "high" }, { target: s.proposalId, by: s.reply.id, confidence: "high" }])]);
    expect(await rereadLaterReplies(deps(runner, logs), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: true, closed: 0 });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
    expect(await db.select().from(closures)).toEqual([]);
    // Nei log solo id e conteggi, mai ciò che ha scritto il modello.
    expect(logs.join("\n")).not.toContain(REPLY_TEXT);
  });

  it("`low` non chiude: «Sembra fatta · mail» sulla card della proposta (una riga suggested, mai una card a sé; 0263, scelta 2)", async () => {
    const s = await scenario();
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "low" }])]);
    expect(await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: true, closed: 0 });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
    expect((await db.select().from(closures)).map((r) => [r.targetKind, r.targetId, r.state, r.source, r.sourceRef])).toEqual([["email_proposal", s.proposalId, "suggested", "email", s.reply.id]]);
  });

  it("`CLOSURES_AUTO` spento: nessuna chiusura, solo il suggerimento «Sembra fatta · mail»", async () => {
    const s = await scenario();
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);
    expect(await rereadLaterReplies(deps(runner, [], { closuresAuto: false }), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: true, closed: 0 });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
    expect((await db.select().from(closures)).map((r) => [r.targetKind, r.state])).toEqual([["email_proposal", "suggested"]]);
  });

  it("una proposta di un'ALTRA casella (la mail di un'altra copia) non si mostra né si rilegge da qui", async () => {
    const s = await scenario();
    // La stessa proposta, chiesta con la mail della risposta: non è sua (`email_message_id` diverso).
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);
    expect(await rereadLaterReplies(deps(runner), { emailMessageId: s.reply.id, proposalIds: [s.proposalId] })).toEqual({ ran: false, closed: 0 });
    // E una proposta della stessa email nata in un'altra casella, sul thread dell'altra casella.
    const tag = randomUUID().slice(0, 8);
    const [ws] = await db.insert(googleWorkspaces).values({ name: "B", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
    const [other] = await db.insert(googleAccounts).values({ userId: s.ada, workspaceId: ws!.id, email: `box-${tag}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    const otherCopy = await mail(other!.id, `t-${randomUUID()}`, { rfcMessageId: `<x-${tag}@example.com>`, receivedAt: new Date(Date.now() - 7_200_000), classificationState: "done" });
    const foreign = await proposal(otherCopy.id, s.projectId, otherCopy.rfcMessageId, "proposed");
    await db.update(emailMessages).set({ rfcMessageId: otherCopy.rfcMessageId }).where(eq(emailMessages.id, s.origin.id));
    expect(await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [foreign] })).toEqual({ ran: false, closed: 0 });
    expect(runner.calls).toHaveLength(0);
    expect(await proposalRow(foreign)).toMatchObject({ status: "proposed" });
  });

  it("le proposte più vecchie del thread restano fuori: solo quelle passate", async () => {
    const s = await scenario();
    const earlier = await mail(s.account.id, s.threadId, { receivedAt: new Date(Date.now() - 7_200_000), status: "classified", classificationState: "done" });
    const older = await proposal(earlier.id, s.projectId, earlier.rfcMessageId, "proposed", { summary: "PROPOSTA VECCHIA" });
    // P1: se la vecchia fosse mostrata sarebbe lei P1 (ordine di nascita), e si chiuderebbe.
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);
    await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });
    expect(runner.calls[0]!.prompt).not.toContain("PROPOSTA VECCHIA");
    expect(await proposalRow(older)).toMatchObject({ status: "proposed" });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "actioned" });
  });

  it("con più risposte del tetto entrano le più RECENTI (la «fatto» è l'ultima), mostrate dalla più vecchia", async () => {
    const s = await scenario();
    await db.update(emailMessages).set({ textExcerpt: "RISPOSTA 1" }).where(eq(emailMessages.id, s.reply.id));
    let last = s.reply;
    for (let i = 2; i <= 6; i++) {
      last = await mail(s.account.id, s.threadId, { textExcerpt: i === 6 ? REPLY_TEXT : `RISPOSTA ${i}`, receivedAt: new Date(Date.now() - 1_800_000 + i * 60_000), classificationState: "done" });
    }
    const runner = new FakeRunner([out([{ target: "P1", by: "E5", confidence: "high" }])]);
    await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).not.toContain("RISPOSTA 1");
    expect(prompt).toContain(`- E1 | cliente@example.com: RISPOSTA 2`);
    expect(prompt).toContain(`- E5 | cliente@example.com: ${REPLY_TEXT}`);
    const [row] = (await db.select().from(closures)).filter((r) => r.targetKind === "email_proposal");
    expect(row).toMatchObject({ state: "applied", sourceRef: last.id });
  });

  it("il tetto giornaliero della casella conta le riletture: raggiunto, nessun run", async () => {
    const s = await scenario();
    await db.insert(agentRuns).values({ operation: "mail_reread", model: "haiku", emailMessageId: s.origin.id } as typeof agentRuns.$inferInsert);
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);
    const logs: string[] = [];
    expect(await rereadLaterReplies(deps(runner, logs, { maxPerDay: 1 }), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: false, closed: 0 });
    expect(runner.calls).toHaveLength(0);
    expect(logs.some((l) => l.includes("tetto giornaliero"))).toBe(true);
    // Sotto il tetto gira.
    expect((await rereadLaterReplies(deps(runner, [], { maxPerDay: 2 }), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).ran).toBe(true);
  });

  it("un run che lancia: la proposta resta aperta e la rilettura non lancia", async () => {
    const s = await scenario();
    const logs: string[] = [];
    const runner = new FakeRunner([new Error("provider giù")]);
    await expect(rereadLaterReplies(deps(runner, logs), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).resolves.toEqual({ ran: false, closed: 0 });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
    expect(logs.some((l) => l.includes(s.origin.id) && l.includes("fallita"))).toBe(true);
  });

  it("un'uscita fuori schema: nessuna chiusura, la diagnosi nel log", async () => {
    const s = await scenario();
    const logs: string[] = [];
    const runner = new FakeRunner(["non è json"]);
    expect(await rereadLaterReplies(deps(runner, logs), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: true, closed: 0 });
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "proposed" });
  });
});

describe("la rilettura guarda anche le inviate di altri thread e chiude per azione (0263, Task 6)", () => {
  /** Ada destinataria della proposta; la sua «fatto» è in un ALTRO thread, inviata, attribuita al progetto. */
  async function crossReply(s: Awaited<ReturnType<typeof scenario>>, overrides: Partial<typeof emailMessages.$inferInsert> = {}) {
    await db.insert(emailProposalRecipients).values({ proposalId: s.proposalId, userId: s.ada });
    return mail(s.account.id, `t-${randomUUID()}`, {
      fromAddress: s.adaEmail,
      toAddresses: ["lanzi@cliente.com"],
      labels: ["SENT"],
      textExcerpt: "Organizzato per mercoledì alle 10.",
      receivedAt: new Date(Date.now() - 1_200_000),
      status: "ignored",
      classificationState: "done",
      scopeProjectIds: [s.projectId],
      ...overrides,
    });
  }

  it("l'inviata di un altro thread entra fra le risposte, col suo segno, e chiude la proposta con quella mail come fonte", async () => {
    const s = await scenario();
    const other = await crossReply(s);
    const runner = new FakeRunner([out([{ target: "P1", by: "E2", confidence: "high" }])]);

    expect(await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] })).toEqual({ ran: true, closed: 1 });

    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain("- E2 | (another conversation, sent by the mailbox owner)");
    expect(prompt).toContain("Organizzato per mercoledì alle 10.");
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true, byEmailMessageId: other.id } });
  });

  it("restano fuori un'inviata di un altro thread con un altro progetto, una RICEVUTA e una precedente alla mail d'origine", async () => {
    const s = await scenario();
    await crossReply(s, { scopeProjectIds: [randomUUID()], textExcerpt: "ALTRO PROGETTO" });
    await mail(s.account.id, `t-${randomUUID()}`, { labels: ["INBOX"], textExcerpt: "RICEVUTA", classificationState: "done", scopeProjectIds: [s.projectId], receivedAt: new Date(Date.now() - 600_000) });
    await mail(s.account.id, `t-${randomUUID()}`, { fromAddress: s.adaEmail, labels: ["SENT"], textExcerpt: "PRIMA", classificationState: "done", scopeProjectIds: [s.projectId], receivedAt: new Date(Date.now() - 7_200_000) });
    const runner = new FakeRunner([out([])]);

    await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });

    const prompt = runner.calls[0]!.prompt;
    expect(prompt).not.toContain("ALTRO PROGETTO");
    expect(prompt).not.toContain("RICEVUTA");
    expect(prompt).not.toContain("PRIMA");
  });

  it("per azione: una proposta con due azioni si mostra P1.1/P1.2, e la risposta chiude solo la prima", async () => {
    const s = await scenario();
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "Brevia", actions: [{ type: "create_task", args: { title: "Follow-up Brevia" } }, { type: "create_task", args: { title: "Mandare il preventivo" } }] } })
      .where(eq(emailProposals.id, s.proposalId));
    const runner = new FakeRunner([out([{ target: "P1.1", by: "E1", confidence: "high" }])]);

    await rereadLaterReplies(deps(runner), { emailMessageId: s.origin.id, proposalIds: [s.proposalId] });

    expect(runner.calls[0]!.prompt).toContain("- P1.2 | proposed action | task: Mandare il preventivo");
    const p = await proposalRow(s.proposalId);
    expect(p.status).toBe("proposed");
    expect(p.autoDone!.map((d) => d.index)).toEqual([0]);
  });
});

describe("la rilettura dopo la pubblicazione", () => {
  it("la pubblicazione passa alla rilettura le proposte appena pubblicate, e la proposta già fatta si chiude dopo la card", async () => {
    const s = await scenario({ proposalStatus: "classified" });
    const runner = new FakeRunner([out([{ target: "P1", by: "E1", confidence: "high" }])]);
    const calls: { emailMessageId: string; proposalIds: string[] }[] = [];
    const published = await publishSharedProposals(
      {
        db,
        lang: "it",
        reread: (input) => {
          calls.push(input);
          return rereadLaterReplies(deps(runner), input);
        },
      },
      s.account.id,
    );
    expect(published).toBe(1);
    expect(calls).toEqual([{ emailMessageId: s.origin.id, proposalIds: [s.proposalId] }]);
    expect(await db.select().from(emailProposalRecipients).where(eq(emailProposalRecipients.proposalId, s.proposalId))).toHaveLength(1);
    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true, byEmailMessageId: s.reply.id } });
  });

  it("una «Quale progetto?» non si rilegge", async () => {
    const s = await scenario({ proposalStatus: "classified" });
    await db.update(emailProposals).set({ classification: { version: 2, summary: "?", actions: [], choose: { projectIds: [s.projectId] } } }).where(eq(emailProposals.id, s.proposalId));
    const calls: unknown[] = [];
    const published = await publishSharedProposals({ db, lang: "it", reread: async (input) => void calls.push(input) }, s.account.id);
    expect(published).toBe(1);
    expect(calls).toEqual([]);
    expect((await proposalRow(s.proposalId)).status).toBe("proposed");
  });

  it("allo spegnimento (signal) le riletture si fermano", async () => {
    const s = await scenario({ proposalStatus: "classified" });
    const controller = new AbortController();
    controller.abort();
    const calls: unknown[] = [];
    const published = await publishSharedProposals({ db, lang: "it", signal: controller.signal, reread: async (input) => void calls.push(input) }, s.account.id);
    expect(published).toBe(1);
    expect(calls).toEqual([]);
  });

  it("una rilettura che lancia non ferma la pubblicazione delle altre", async () => {
    const s = await scenario({ proposalStatus: "classified" });
    const second = await mail(s.account.id, `t-${randomUUID()}`, { toAddresses: [s.adaEmail], status: "classified", classificationState: "done" });
    const p2 = await proposal(second.id, s.projectId, second.rfcMessageId, "classified");
    const calls: string[] = [];
    await publishSharedProposals(
      {
        db,
        lang: "it",
        reread: async (input) => {
          calls.push(input.emailMessageId);
          throw new Error("boom");
        },
      },
      s.account.id,
    );
    expect(calls.sort()).toEqual([s.origin.id, second.id].sort());
    expect((await proposalRow(p2)).status).toBe("proposed");
  });
});
