import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  agentRuns,
  applyClosure,
  backlogItems,
  backlogJobs,
  closures,
  commitSummaries,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projectMembers,
  projectStatuses,
  projects,
  releaseNotesWritten,
  releases,
  reopenClosure,
  roles,
  suggestClosure,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { roleInsert, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { mailProposalCloseExecutor } from "@stubwise/notifications";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createModelResolver } from "../agent/model-settings.js";
import type { AgentRunOptions, AgentRunResult, AgentRunner } from "../agent/runner.js";
import { TrackingAgentRunner } from "../agent/tracking-runner.js";
import { EMAIL_DELIMITER_END, EMAIL_DELIMITER_START } from "../google/classify.js";
import { fakeSelect } from "../providers/select-fake.js";
import type { SelectDeps, SelectInput } from "../providers/select.js";
import {
  BACKFILL_CHARS_PER_TOKEN,
  BACKFILL_RUN_OVERHEAD_TOKENS,
  backfillOutputSchema,
  backfillRunner,
  estimateBatch,
  parseBackfillArgs,
  POSTA_INVIATA_AMMESSA_DAL,
  runBackfill,
  type BackfillOptions,
} from "./backfill.js";

/**
 * Il backfill delle chiusure (`docs/plans/2026-11-30-chiusure-backfill-design.md`),
 * contro un Postgres vero col runner finto: il piano e il freno del costo, un
 * run per lotto, le regole della #170 per chiudere da sola (solo la mail del
 * thread della STESSA casella, `high`; nessun tetto dal 10 dic 2026), le card per il resto,
 * nessuna notifica, e `--dry` che non scrive niente.
 */

let testDb: TestDb;
let db: Db;
let seq = 1000;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
}, 120_000);
afterEach(async () => {
  await db.delete(closures);
  await db.delete(notifications);
  await db.delete(agentRuns);
  await db.delete(releaseNotesWritten);
  await db.delete(releases);
  await db.delete(commitSummaries);
  await db.delete(emailProposals);
  await db.delete(backlogJobs);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
  await db.delete(backlogItems);
  await db.delete(tickets);
  await db.delete(projectMembers);
});
afterAll(async () => {
  await testDb.stop();
});

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const SECRET_MAIL_TEXT = "Risolto, il posizionamento di DB Hotel è online (testo riservato).";

/** Risponde in base al prompt: `reply(prompt)` sceglie gli id corti cercandoli per titolo. */
class FakeRunner implements AgentRunner {
  calls: AgentRunOptions[] = [];
  constructor(
    private readonly reply: (prompt: string) => unknown,
    private readonly cost = 0.01,
  ) {}
  async run(opts: AgentRunOptions): Promise<AgentRunResult> {
    this.calls.push(opts);
    return {
      output: JSON.stringify(this.reply(opts.prompt)),
      exitCode: 0,
      usage: { totalCostUsd: this.cost, models: [{ model: "claude-sonnet", inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: this.cost }] },
    };
  }
}

/**
 * L'id corto della voce col titolo `title` nel prompt (`- T1 | task MEE-12 | <title> | …`).
 * Una proposta si mostra con le sue azioni e il riassunto come contesto
 * (`proposalClosureTitle`): basta che la riga della voce contenga il testo.
 */
function itemId(prompt: string, title: string): string {
  // Una proposta con più azioni si mostra per azione (`P1.1`, 0263): l'id di base le vale tutte.
  const line = prompt.split("\n").find((l) => /^- [TRP]\d+(\.\d+)? \|/.test(l) && (l.includes(`| ${title} |`) || l.includes(`context: ${title} |`)));
  if (!line) throw new Error(`voce «${title}» non nel prompt`);
  return /^- ([TRP]\d+)(\.\d+)? \|/.exec(line)![1]!;
}
/** L'id corto della prova la cui riga contiene `marker`. */
function evidenceId(prompt: string, marker: string): string {
  const line = prompt.split("\n").find((l) => /^- [ENC]\d+ \|/.test(l) && l.includes(marker));
  if (!line) throw new Error(`prova «${marker}» non nel prompt`);
  return /^- ([ENC]\d+) \|/.exec(line)![1]!;
}

async function project() {
  const { projectId, repositoryId } = await seedRepository(db);
  const [p] = await db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
  return { projectId, repositoryId, code: p!.code };
}

async function task(projectId: string, title: string, createdAt = ago(10)): Promise<string> {
  const [row] = await db
    .insert(tickets)
    .values({ projectId, number: ++seq, title, type: "task", priority: "medium", source: "email", createdAt, ...roleInsert(projectId, "open") })
    .returning({ id: tickets.id });
  return row!.id;
}

async function request(projectId: string, title: string, createdAt = ago(10)): Promise<string> {
  const [row] = await db.insert(backlogItems).values({ projectId, title, source: "manual", status: "new", createdAt }).returning({ id: backlogItems.id });
  return row!.id;
}

async function family(ticketId: string): Promise<string> {
  const [row] = await db.select({ family: projectStatuses.family }).from(tickets).innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId)).where(eq(tickets.id, ticketId));
  return row!.family;
}

async function mailbox(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `ada-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" } as typeof users.$inferInsert).returning();
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [account] = await db.insert(googleAccounts).values({ userId: u!.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  return account!.id;
}

async function mail(accountId: string, threadId: string, receivedAt: Date, opts: { text?: string; rfc?: string } = {}) {
  const [m] = await db
    .insert(emailMessages)
    .values({
      accountId,
      gmailMessageId: `g-${randomUUID()}`,
      threadId,
      rfcMessageId: opts.rfc ?? `<${randomUUID()}@cliente.com>`,
      fromAddress: "cliente@cliente.com",
      toAddresses: [],
      subject: "Re: DB Hotel",
      receivedAt,
      textExcerpt: opts.text ?? SECRET_MAIL_TEXT,
    })
    .returning();
  return m!;
}

/**
 * Un thread della casella `accountId`: la mail d'origine (prima delle task),
 * la sua proposta CONFERMATA in `taskIds`, e una risposta «risolto» dopo.
 */
async function threadFor(accountId: string, projectId: string, taskIds: string[], opts: { resolved?: boolean } = {}) {
  const threadId = `t-${randomUUID()}`;
  const first = await mail(accountId, threadId, ago(12), { text: "Potete spostare DB Hotel?" });
  await db.insert(emailProposals).values({
    emailMessageId: first.id,
    projectId,
    rfcMessageId: first.rfcMessageId,
    audience: "mail_recipients",
    status: "actioned",
    classification: { version: 2, summary: "Spostare DB Hotel", actions: [] },
    results: taskIds.map((id) => ({ kind: "task", id, code: null })),
  });
  const resolved = opts.resolved === false ? null : await mail(accountId, threadId, ago(1));
  return { threadId, first, resolved };
}

/** Il messaggio `emailMessageId` è a sua volta una proposta CONDIVISA (già decisa) del progetto. */
async function sharedProposal(emailMessageId: string, projectId: string) {
  await db.insert(emailProposals).values({
    emailMessageId,
    projectId,
    audience: "mail_recipients",
    status: "ignored",
    classification: { version: 2, summary: "Altro", actions: [] },
  });
}

async function releaseNote(projectId: string, repositoryId: string, title: string, body: string) {
  const [rel] = await db
    .insert(releases)
    .values({ code: `REL-V${++seq}`, seq, projectId, repositoryId, prUrl: "https://x/pr/1", title: "Rilascio", mergeSha: randomUUID(), mergedAt: ago(2), viaStubwise: false })
    .returning();
  await db.insert(releaseNotesWritten).values({ projectId, repositoryId, releaseId: rel!.id, title, body, source: "release" });
  return rel!;
}

async function commit(repositoryId: string, subject: string, summary: string, committedAt = ago(3)) {
  const sha = randomUUID().replace(/-/g, "") + "abcdefgh";
  await db.insert(commitSummaries).values({ repositoryId, sha, committedAt, authorName: "Edo", authorEmail: "e@x", subject, summary });
  return sha;
}

function options(overrides: Partial<BackfillOptions> = {}): BackfillOptions {
  return { dry: false, maxUsd: 5, batch: 25, ...overrides };
}

function deps(runner: AgentRunner, lines: string[], dry = false) {
  return {
    db,
    runner: backfillRunner(db, runner, dry),
    model: "sonnet",
    select: fakeSelect(db, "legacy"),
    closuresAuto: true,
    out: (line: string) => lines.push(line),
  };
}

describe("parseBackfillArgs e la stima", () => {
  it("i default, i flag, i valori fuori misura", () => {
    expect(parseBackfillArgs([])).toEqual({ dry: false, maxUsd: 5, batch: 25 });
    expect(parseBackfillArgs(["--", "--project", "mee", "--dry", "--max-usd=2.5", "--batch", "10"])).toEqual({ project: "MEE", dry: true, maxUsd: 2.5, batch: 10 });
    expect(() => parseBackfillArgs(["--batch", "0"])).toThrow();
    expect(() => parseBackfillArgs(["--batch", "51"])).toThrow();
    expect(() => parseBackfillArgs(["--max-usd", "-1"])).toThrow();
    expect(() => parseBackfillArgs(["--project", "a;b"])).toThrow();
    expect(() => parseBackfillArgs(["--tutto"])).toThrow();
  });

  it("la formula: caratteri/3,5 + il prompt di sistema in ingresso, 60 per voce + 300 in uscita, coi prezzi della famiglia", () => {
    const e = estimateBatch(35_000, 10, "sonnet");
    expect(e.inputTokens).toBe(35_000 / BACKFILL_CHARS_PER_TOKEN + BACKFILL_RUN_OVERHEAD_TOKENS);
    expect(e.outputTokens).toBe(900);
    expect(e.usd).toBeCloseTo((30_000 * 3 + 900 * 15) / 1e6, 6);
    expect(estimateBatch(35_000, 10, "haiku").usd).toBeLessThan(e.usd);
    // Un modello ignoto prende i prezzi più alti: la stima è un freno.
    expect(estimateBatch(35_000, 10, "claude-misterioso").usd).toBeGreaterThan(estimateBatch(35_000, 10, "opus").usd);
  });

  it("lo schema: una voce fuori forma si scarta da sola, un campo illeggibile vale []", () => {
    expect(backfillOutputSchema.parse({ resolutions: "chiudi tutto" }).resolutions).toEqual([]);
    expect(backfillOutputSchema.parse({}).resolutions).toEqual([]);
    expect(
      backfillOutputSchema.parse({ resolutions: [{ target: "T1", confidence: "certissimo" }, { target: "T2", confidence: "high", evidence: ["E1"] }, { target: "T3", confidence: "low", evidence: "N1" }] }).resolutions,
    ).toEqual([
      { target: "T2", confidence: "high", evidence: ["E1"] },
      { target: "T3", confidence: "low", evidence: [] },
    ]);
    // `reason` (10 dic 2026): accettato e scartato, non arriva a valle né nel log.
    expect(backfillOutputSchema.parse({ resolutions: [{ target: "T1", evidence: ["E1"], reason: "E1 says it is online", confidence: "high" }] }).resolutions).toEqual([
      { target: "T1", confidence: "high", evidence: ["E1"] },
    ]);
  });
});

describe("il piano e il freno del costo", () => {
  it("stampa il piano per progetto e, oltre --max-usd, si ferma SENZA chiamare il modello", async () => {
    const p = await project();
    await task(p.projectId, "Una task aperta");
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options({ maxUsd: 0.0001 }));
    expect(report.aborted).toBe(true);
    expect(runner.calls).toHaveLength(0);
    expect(lines.join("\n")).toContain(`${p.code}: 1 lotti, 1 task, 0 richieste, 0 proposte`);
    expect(lines.join("\n")).toContain("FERMO: la stima");
    expect(await db.select().from(agentRuns)).toHaveLength(0);
  });

  it("il costo VERO si somma lotto per lotto: oltre --max-usd lo script si ferma prima del lotto successivo, e lo stampa", async () => {
    const p = await project();
    for (const title of ["Uno", "Due", "Tre", "Quattro"]) await task(p.projectId, title);
    // La stima di 4 lotti sta sotto il tetto; ogni run costa davvero 1 $.
    const runner = new FakeRunner(() => ({ resolutions: [] }), 1);
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options({ batch: 1, maxUsd: 1.5 }));
    expect(report.estimateUsd).toBeLessThan(1.5);
    expect(runner.calls).toHaveLength(2);
    expect(report).toMatchObject({ stoppedByBudget: true, costUsd: 2 });
    const out = lines.join("\n");
    expect(out).toContain("lotto 1/4: costo $1.0000, finora $1.0000 (tetto $1.5000)");
    expect(out).toContain("FERMO: il costo vero $2.0000 ha superato --max-usd $1.5000; restano 2 lotti non fatti");
    expect(out).toContain("fermo per --max-usd");
  });

  it("le voci con già una card o una decisione (suggested, applied, dismissed, reopened) si saltano PRIMA del modello, e si stampano", async () => {
    const p = await project();
    const states = ["suggested", "applied", "dismissed", "reopened"] as const;
    const decided: string[] = [];
    for (const state of states) {
      const id = await task(p.projectId, `Decisa ${state}`);
      decided.push(id);
      await db.insert(closures).values({ projectId: p.projectId, targetKind: "task", targetId: id, source: "backfill", sourceRef: null, sourceCode: "other_thread", state, auto: false });
    }
    await task(p.projectId, "Mai vista");
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options());
    expect(report).toMatchObject({ items: 1, skipped: 4 });
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain("Mai vista");
    for (const state of states) expect(prompt).not.toContain(`Decisa ${state}`);
    const out = lines.join("\n");
    expect(out).toMatch(/4 saltate — .*\(card aperta\).*\(già chiusa\).*\(lasciata aperta\).*\(riaperta\)/);
    expect(out).toContain("(4 saltate)");

    // Tutte saltate: nessun run.
    await db.delete(tickets).where(eq(tickets.title, "Mai vista"));
    const none = new FakeRunner(() => ({ resolutions: [] }));
    expect(await runBackfill(deps(none, []), options())).toMatchObject({ batches: 0, skipped: 4 });
    expect(none.calls).toHaveLength(0);
  });

  it("i run sono lavoro di SFONDO (la soglia settimanale): con tutti gli account oltre la soglia lo script si ferma senza run", async () => {
    const p = await project();
    await task(p.projectId, "Una");
    const inputs: SelectInput[] = [];
    const select = { ...fakeSelect(db, "legacy"), selectProvidersFn: async (_d: SelectDeps, input: SelectInput) => (inputs.push(input), { candidates: [], legacyAuth: true, emptyReason: null }) };
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    await runBackfill({ ...deps(runner, []), select }, options());
    expect(inputs).toEqual([{ projectId: p.projectId, workClass: "background" }]);

    const over = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    const report = await runBackfill({ ...deps(over, lines), select: fakeSelect(db, { emptyReason: "all_over_threshold" }) }, options());
    expect(over.calls).toHaveLength(0);
    expect(report.stoppedByLimit).toBe(true);
    expect(lines.join("\n")).toContain("all_over_threshold");
  });

  it("--project di un codice che non c'è: niente run", async () => {
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    expect((await runBackfill(deps(runner, lines), options({ project: "ZZZZZZ" }))).aborted).toBe(true);
    expect(runner.calls).toHaveLength(0);
  });
});

describe("un run per lotto", () => {
  it("lotti per progetto e per misura: 3 voci a lotti di 2 → 2 run, più 1 per l'altro progetto; ogni prompt ha solo le voci del suo progetto", async () => {
    const a = await project();
    const b = await project();
    for (const title of ["A uno", "A due", "A tre"]) await task(a.projectId, title);
    await task(b.projectId, "B uno");
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options({ batch: 2 }));
    expect(report).toMatchObject({ batches: 3, items: 4, aborted: false });
    expect(runner.calls).toHaveLength(3);
    const prompts = runner.calls.map((c) => c.prompt);
    const ofA = prompts.filter((pr) => pr.includes("A uno") || pr.includes("A tre"));
    expect(ofA).toHaveLength(2);
    expect(ofA.every((pr) => !pr.includes("B uno"))).toBe(true);
    const ofB = prompts.filter((pr) => pr.includes("B uno"));
    expect(ofB).toHaveLength(1);
    expect(["A uno", "A due", "A tre"].some((title) => ofB[0]!.includes(title))).toBe(false);
    // L'etichetta dell'operazione nuova, col progetto del lotto.
    expect(runner.calls.every((c) => c.usage.operation === "closures_backfill")).toBe(true);
    // Le voci e le prove stanno FRA i delimitatori, con id corti e mai uuid.
    const inside = prompts[0]!.slice(prompts[0]!.indexOf(EMAIL_DELIMITER_START), prompts[0]!.indexOf(EMAIL_DELIMITER_END));
    expect(inside).toMatch(/- T1 \| task [A-Z0-9]+-\d+ \| A uno \|/);
    expect(prompts[0]).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("una voce di un altro progetto non si tocca mai: --project fa un run solo, e l'altro progetto resta com'era", async () => {
    const a = await project();
    const b = await project();
    const ta = await task(a.projectId, "Fatta in A");
    const tb = await task(b.projectId, "Fatta in B");
    await commit(a.repositoryId, "feat: fatta in A", "Consegna la task Fatta in A");
    await commit(b.repositoryId, "feat: fatta in B", "Consegna la task Fatta in B");
    const runner = new FakeRunner(() => ({ resolutions: [{ target: "T1", confidence: "high", evidence: ["C1"] }] }));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines), options({ project: a.code }));
    expect(runner.calls).toHaveLength(1);
    const rows = await db.select().from(closures);
    expect(rows.map((r) => r.targetId)).toEqual([ta]);
    expect(rows.some((r) => r.targetId === tb)).toBe(false);
  });
});

describe("chiudere da sola: solo con la mail del thread della STESSA casella (le regole della #170)", () => {
  it("high + un messaggio del thread della casella → chiusa da sola, fonte email quel messaggio, NESSUNA notifica; la stessa prova da una mail di un'altra casella (Message-ID copiato) → card `backfill`", async () => {
    const p = await project();
    // Un Project Lead: il pubblico di ripiego di `closure.applied`, che con la #170 l'avrebbe ricevuta.
    const [lead] = await db.insert(users).values({ email: `lea-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" } as typeof users.$inferInsert).returning();
    const [leadRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "project_lead"));
    await db.insert(projectMembers).values({ projectId: p.projectId, userId: lead!.id, roleId: leadRole!.id });
    const account = await mailbox();
    const done = await task(p.projectId, "Spostare DB Hotel");
    const th = await threadFor(account, p.projectId, [done]);
    // Il Message-ID falsificato: un'altra casella, un thread che porta la chiave della proposta.
    const forged = await task(p.projectId, "Spostare DB Hotel bis");
    const thForged = await threadFor(account, p.projectId, [forged], { resolved: false });
    const stranger = await mailbox();
    const strangerThread = `t-${randomUUID()}`;
    await mail(stranger, strangerThread, ago(3), { rfc: thForged.first.rfcMessageId!, text: "x" });
    const forgedReply = await mail(stranger, strangerThread, ago(1), { text: "Risolto anche il bis, chiudete pure (falso)." });
    // Da un'altra casella entra come prova solo un messaggio che è a sua volta una proposta condivisa del progetto.
    await sharedProposal(forgedReply.id, p.projectId);

    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: [evidenceId(prompt, SECRET_MAIL_TEXT)] },
        { target: itemId(prompt, "Spostare DB Hotel bis"), confidence: "high", evidence: [evidenceId(prompt, "falso")] },
      ],
    }));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options());

    expect(report).toMatchObject({ closed: 1, cards: 1 });
    expect(await family(done)).toBe("closed");
    expect(await family(forged)).not.toBe("closed");
    const [auto] = await db.select().from(closures).where(eq(closures.targetId, done));
    expect(auto).toMatchObject({ state: "applied", auto: true, source: "email", sourceRef: th.resolved!.id });
    const [card] = await db.select().from(closures).where(eq(closures.targetId, forged));
    expect(card).toMatchObject({ state: "suggested", source: "backfill", sourceRef: null, sourceCode: "other_thread" });
    expect(forgedReply.id).not.toBe(th.resolved!.id);
    // Nessun rumore (§6): niente `closure.applied`.
    expect(await db.select().from(notifications)).toHaveLength(0);
    // Nell'uscita id e tipi, mai il testo della mail.
    expect(lines.join("\n")).not.toContain("testo riservato");
    expect(lines.join("\n")).toContain(`fonte email ${th.resolved!.id}`);
  });

  it("nessun tetto (10 dic 2026): tre task dello stesso thread, la mail le dice fatte tutte → tutte e 3 chiuse da sole", async () => {
    const p = await project();
    const account = await mailbox();
    const ids = [await task(p.projectId, "Uno"), await task(p.projectId, "Due"), await task(p.projectId, "Tre")];
    await threadFor(account, p.projectId, ids);
    const runner = new FakeRunner((prompt) => ({
      resolutions: ["Uno", "Due", "Tre"].map((title) => ({ target: itemId(prompt, title), confidence: "high", evidence: [evidenceId(prompt, SECRET_MAIL_TEXT)] })),
    }));
    const report = await runBackfill(deps(runner, []), options());
    expect(report).toMatchObject({ closed: 3, cards: 0 });
    const rows = await db.select().from(closures);
    expect(rows.filter((r) => r.state === "applied" && r.auto)).toHaveLength(3);
    expect(rows.filter((r) => r.state === "suggested")).toHaveLength(0);
  });

  it("una task chiusa dal backfill e RIAPERTA da una persona: un giro nuovo con la stessa mail non la richiude, subito e più tardi", async () => {
    const p = await project();
    const account = await mailbox();
    const id = await task(p.projectId, "Spostare DB Hotel");
    await threadFor(account, p.projectId, [id]);
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: [evidenceId(prompt, SECRET_MAIL_TEXT)] }] }));
    expect(await runBackfill(deps(runner, []), options())).toMatchObject({ closed: 1 });
    const [auto] = await db.select().from(closures).where(eq(closures.targetId, id));
    expect(await db.transaction((tx) => reopenClosure(tx, { closureId: auto!.id, actorId: null }))).toMatchObject({ ok: true });

    // Subito dopo.
    const again = await runBackfill(deps(runner, []), options());
    expect(again.closed).toBe(0);
    expect(await family(id)).not.toBe("closed");
    // E più tardi: la regola resta.
    await db.update(closures).set({ decidedAt: ago(2) }).where(eq(closures.id, auto!.id));
    const later = await runBackfill(deps(runner, []), options());
    expect(later.closed).toBe(0);
    expect(await family(id)).not.toBe("closed");
    expect((await db.select().from(closures).where(eq(closures.targetId, id))).filter((r) => r.state === "applied")).toEqual([]);
  });

  it("low con la mail del thread: una card con fonte email, la task resta aperta", async () => {
    const p = await project();
    const account = await mailbox();
    const id = await task(p.projectId, "Forse fatta");
    const th = await threadFor(account, p.projectId, [id]);
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Forse fatta"), confidence: "low", evidence: [evidenceId(prompt, SECRET_MAIL_TEXT)] }] }));
    await runBackfill(deps(runner, []), options());
    expect(await family(id)).not.toBe("closed");
    const [row] = await db.select().from(closures);
    expect(row).toMatchObject({ state: "suggested", source: "email", sourceRef: th.resolved!.id });
  });
});

describe("quale posta entra fra le prove (il contesto e le altre caselle)", () => {
  it("una mail di CONTESTO del thread (`admitted = false`, es. mandata dalla casella) non entra nel prompt e non chiude niente; una ammessa sì", async () => {
    const p = await project();
    const account = await mailbox();
    const id = await task(p.projectId, "Spostare DB Hotel");
    const th = await threadFor(account, p.projectId, [id], { resolved: false });
    const context = await mail(account, th.threadId, ago(1), { text: "Contesto: risolto, l'abbiamo messo online noi." });
    await db.update(emailMessages).set({ admitted: false }).where(eq(emailMessages.id, context.id));
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: ["E1"] }] }));
    const report = await runBackfill(deps(runner, []), options());
    expect(runner.calls[0]!.prompt).not.toContain("Contesto: risolto");
    expect(report).toMatchObject({ closed: 0, cards: 0 });
    expect(await family(id)).not.toBe("closed");
    expect(await db.select().from(closures)).toHaveLength(0);

    // La stessa mail, ammessa: entra, e chiude.
    await db.update(emailMessages).set({ admitted: true }).where(eq(emailMessages.id, context.id));
    const second = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: [evidenceId(prompt, "Contesto: risolto")] }] }));
    expect(await runBackfill(deps(second, []), options())).toMatchObject({ closed: 1 });
  });

  it("un'ALTRA casella legata per Message-ID: entra solo un messaggio che è una proposta condivisa del progetto; il resto (anche personale) e le proposte di altri progetti no", async () => {
    const p = await project();
    const other = await project();
    const account = await mailbox();
    const id = await task(p.projectId, "Spostare DB Hotel");
    const th = await threadFor(account, p.projectId, [id], { resolved: false });
    const personal = await mailbox();
    const personalThread = `t-${randomUUID()}`;
    await mail(personal, personalThread, ago(3), { rfc: th.first.rfcMessageId!, text: "Copia" });
    await mail(personal, personalThread, ago(2), { text: "Messaggio personale riservato." });
    const ofOther = await mail(personal, personalThread, ago(1.5), { text: "Proposta di un altro progetto." });
    await sharedProposal(ofOther.id, other.projectId);
    const shared = await mail(personal, personalThread, ago(1), { text: "Proposta condivisa del progetto." });
    await sharedProposal(shared.id, p.projectId);
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    await runBackfill(deps(runner, []), options({ project: p.code }));
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain("Proposta condivisa del progetto.");
    expect(prompt).not.toContain("Messaggio personale riservato");
    expect(prompt).not.toContain("Proposta di un altro progetto");
    expect(prompt).not.toContain("| Copia");
  });
});

describe("le card dai rilasci e dai commit", () => {
  it("una nota di rilascio → card con fonte `release` e il suo codice; un commit solo → card `backfill` con lo sha corto; mai chiusa da sola", async () => {
    const p = await project();
    const shipped = await request(p.projectId, "Export in CSV");
    const committed = await request(p.projectId, "Filtro per data");
    const rel = await releaseNote(p.projectId, p.repositoryId, "Export in CSV", "Consegnato l'export in CSV richiesto.");
    const sha = await commit(p.repositoryId, "feat: filtro per data", "Aggiunge il filtro per data.");
    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: itemId(prompt, "Export in CSV"), confidence: "high", evidence: [evidenceId(prompt, "Consegnato l'export")] },
        { target: itemId(prompt, "Filtro per data"), confidence: "high", evidence: [evidenceId(prompt, "filtro per data")] },
      ],
    }));
    const report = await runBackfill(deps(runner, []), options());
    expect(report).toMatchObject({ closed: 0, cards: 2 });
    const [a] = await db.select().from(closures).where(eq(closures.targetId, shipped));
    expect(a).toMatchObject({ state: "suggested", auto: false, source: "release", sourceRef: rel.id, sourceCode: rel.code });
    const [b] = await db.select().from(closures).where(eq(closures.targetId, committed));
    expect(b).toMatchObject({ state: "suggested", auto: false, source: "backfill", sourceRef: null, sourceCode: `commit:${sha.slice(0, 7)}` });
    const [stillOpen] = await db.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, shipped));
    expect(stillOpen!.status).toBe("new");
  });

  it("gli id inventati si scartano, e così una prova di PRIMA della nascita della voce: niente scritto", async () => {
    const p = await project();
    await request(p.projectId, "Nuova", ago(1));
    await commit(p.repositoryId, "feat: vecchio", "Commit di prima della richiesta.", ago(5));
    await commit(p.repositoryId, "feat: altro", "Un commit qualunque.", ago(0.5));
    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: "T99", confidence: "high", evidence: ["C1"] },
        { target: itemId(prompt, "Nuova"), confidence: "high", evidence: ["E42", "N7"] },
      ],
    }));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options());
    expect(report.dropped).toBe(2);
    expect(await db.select().from(closures)).toHaveLength(0);
    // Il commit di prima della richiesta non entra nemmeno fra le prove del lotto.
    expect(runner.calls[0]!.prompt).not.toContain("Commit di prima della richiesta");
    expect(lines.join("\n")).toContain("2 risoluzioni scartate");
  });
});

describe("le note STORICHE valgono con il loro `written_at`", () => {
  it("una nota storica di prima della richiesta non entra fra le prove, una di dopo sì (la 0251 ha messo in `written_at` la data della pagina Docs)", async () => {
    const p = await project();
    await request(p.projectId, "Nuova", ago(5));
    const historical = (title: string, writtenAt: Date) =>
      db.insert(releaseNotesWritten).values({ projectId: p.projectId, repositoryId: p.repositoryId, releaseId: null, legacyDocPageId: randomUUID(), title, body: `Consegnata la ${title}.`, source: "nightly_history", writtenAt });
    await historical("Nota vecchia", ago(30));
    await historical("Nota recente", ago(2));
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    await runBackfill(deps(runner, []), options());
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain("Nota recente");
    expect(prompt).not.toContain("Nota vecchia");
  });
});

describe("il marcatore del giro (0255) e il rollback del deploy-log", () => {
  it("le righe del giro portano `backfill_run_id`, quelle della posta (#170) no; il rollback del deploy-log riapre e toglie SOLO il lavoro del giro", async () => {
    const marker = async (targetId: string) => (await db.select({ m: closures.backfillRunId }).from(closures).where(eq(closures.targetId, targetId)))[0]!.m;
    const p = await project();
    const account = await mailbox();
    const byBackfill = await task(p.projectId, "Spostare DB Hotel");
    await threadFor(account, p.projectId, [byBackfill]);
    const cardByBackfill = await request(p.projectId, "Filtro per data");
    await commit(p.repositoryId, "feat: filtro per data", "Aggiunge il filtro per data.");
    const by170 = await task(p.projectId, "Chiusa dalla posta");
    const card170 = await task(p.projectId, "Card dalla posta");
    // Una proposta APERTA del thread, che il giro chiude: dal 3 dic 2026 esegue le sue azioni.
    const propThread = `t-${randomUUID()}`;
    const propFirst = await mail(account, propThread, ago(12), { text: "Potete esportare il catalogo?" });
    const [openProposal] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: propFirst.id,
        projectId: p.projectId,
        rfcMessageId: propFirst.rfcMessageId,
        audience: "mail_recipients",
        status: "proposed",
        createdAt: ago(12),
        classification: { version: 2, summary: "Esportare il catalogo", actions: [{ type: "create_task", args: { title: "Catalogo esportato" } }, { type: "create_backlog_item", args: { title: "Esportazione periodica" } }] },
      })
      .returning({ id: emailProposals.id });
    await mail(account, propThread, ago(1), { text: "Catalogo esportato, è tutto online." });
    const inizio = new Date(Date.now() - 60_000);
    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: [evidenceId(prompt, SECRET_MAIL_TEXT)] },
        { target: itemId(prompt, "Filtro per data"), confidence: "high", evidence: [evidenceId(prompt, "filtro per data")] },
        { target: itemId(prompt, "Esportare il catalogo"), confidence: "high", evidence: [evidenceId(prompt, "Catalogo esportato")] },
      ],
    }));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options());
    // La proposta ha due azioni: si mostra per azione (0263) e «P1» le chiude entrambe, una chiusura per azione.
    expect(report).toMatchObject({ closed: 3, cards: 1 });
    const [executed] = await db.select().from(emailProposals).where(eq(emailProposals.id, openProposal!.id));
    expect(executed).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true } });
    const bornTask = executed!.results!.find((r) => r.kind === "task")!.id;
    const bornRequest = executed!.results!.find((r) => r.kind === "request")!.id;
    expect(await family(bornTask)).toBe("closed");
    expect(await marker(bornTask)).toBe(report.runId);
    expect(lines.join("\n")).toContain(`Giro ${report.runId}`);
    // Nella stessa finestra, la posta della #170 chiude una task e ne propone un'altra.
    const th170 = await threadFor(account, p.projectId, [by170]);
    expect(await db.transaction((tx) => applyClosure(tx, { target: { kind: "task", id: by170, projectId: p.projectId }, source: { kind: "email", emailMessageId: th170.resolved!.id }, auto: true, actorId: null }))).toMatchObject({ ok: true });
    const thCard = await threadFor(account, p.projectId, [card170]);
    expect(await db.transaction((tx) => suggestClosure(tx, { target: { kind: "task", id: card170, projectId: p.projectId }, source: { kind: "email", emailMessageId: thCard.resolved!.id } }))).toMatchObject({ ok: true });

    expect(await marker(byBackfill)).toBe(report.runId);
    expect(await marker(cardByBackfill)).toBe(report.runId);
    expect(await marker(by170)).toBeNull();
    expect(await marker(card170)).toBeNull();

    // La SQL della voce «Backfill delle chiusure», com'è scritta.
    const log = readFileSync(new URL("../../../../docs/operations/deploy-log.md", import.meta.url), "utf8");
    const from = log.indexOf("-- ROLLBACK DEL GIRO DEL BACKFILL");
    expect(from).toBeGreaterThan(0);
    const block = log.slice(from, log.indexOf("```", from)).replaceAll("<giro>", report.runId).replaceAll("<inizio>", inizio.toISOString());
    const statements = block.split(/;\s*$/m).map((st) => st.trim()).filter((st) => st.replace(/--.*$/gm, "").trim() !== "");
    expect(statements).toHaveLength(7);
    for (const st of statements) await db.execute(sql.raw(st));

    // La proposta eseguita dal giro: le voci nate NON si riaprono (task scartata, richiesta archiviata,
    // nessuna riga di chiusura), e la proposta torna chiusa da una mail come prima.
    const [taskAfter] = await db.select({ family: projectStatuses.family, role: projectStatuses.legacyStatus }).from(tickets).innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId)).where(eq(tickets.id, bornTask));
    expect(taskAfter).toEqual({ family: "closed", role: "closed" });
    const [requestAfter] = await db.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, bornRequest));
    expect(requestAfter!.status).toBe("archived");
    expect(await db.select().from(closures).where(eq(closures.targetId, bornTask))).toEqual([]);
    expect(await db.select().from(closures).where(eq(closures.targetId, bornRequest))).toEqual([]);
    const [proposalAfter] = await db.select().from(emailProposals).where(eq(emailProposals.id, openProposal!.id));
    expect(proposalAfter).toMatchObject({ status: "ignored", results: null, outcome: { type: "resolved_by_message" } });

    expect(await family(byBackfill)).not.toBe("closed");
    expect((await db.select().from(closures).where(eq(closures.targetId, byBackfill)))[0]).toMatchObject({ state: "reopened" });
    expect(await db.select().from(closures).where(eq(closures.targetId, cardByBackfill))).toEqual([]);
    expect(await family(by170)).toBe("closed");
    expect((await db.select().from(closures).where(eq(closures.targetId, by170)))[0]).toMatchObject({ state: "applied" });
    expect((await db.select().from(closures).where(eq(closures.targetId, card170)))[0]).toMatchObject({ state: "suggested" });
  });

  it("una prova MANDATA dal titolare (etichetta SENT) porta il segno «(the mailbox owner)» nel prompt, come nella classificazione; una ricevuta no", async () => {
    const p = await project();
    const account = await mailbox();
    const t = await task(p.projectId, "Spostare DB Hotel");
    const th = await threadFor(account, p.projectId, [t]);
    await db.update(emailMessages).set({ labels: ["SENT"], fromAddress: "box@acme.com" }).where(eq(emailMessages.id, th.resolved!.id));
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    await runBackfill(deps(runner, [], true), options({ dry: true }));
    const line = runner.calls[0]!.prompt.split("\n").find((l) => l.includes(SECRET_MAIL_TEXT))!;
    expect(line).toContain("From: box@acme.com (the mailbox owner)");
    expect(runner.calls[0]!.prompt.split("\n").filter((l) => l.includes("(the mailbox owner)"))).toHaveLength(1);
  });

  it("--dry su una proposta che si chiuderebbe da sola dice quali azioni eseguirebbe (3 dic 2026), senza scrivere niente", async () => {
    const p = await project();
    const account = await mailbox();
    const thread = `t-${randomUUID()}`;
    const first = await mail(account, thread, ago(12), { text: "Potete esportare il catalogo?" });
    await db.insert(emailProposals).values({
      emailMessageId: first.id,
      projectId: p.projectId,
      rfcMessageId: first.rfcMessageId,
      audience: "mail_recipients",
      status: "proposed",
      createdAt: ago(12),
      classification: { version: 2, summary: "Esportare il catalogo", actions: [{ type: "create_task", args: { title: "TITOLO DEL MODELLO" } }, { type: "comment_ticket", args: { ticketId: randomUUID(), body: "x" } }] },
    });
    await mail(account, thread, ago(1), { text: "Catalogo esportato, è tutto online." });
    const runner = new FakeRunner((prompt) => ({
      resolutions: [{ target: itemId(prompt, "Esportare il catalogo"), confidence: "high", evidence: [evidenceId(prompt, "Catalogo esportato")] }],
    }));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines, true), options({ dry: true }));
    const out = lines.join("\n");
    // Le due azioni sono due voci (P1.1, P1.2): ciascuna dice la SUA azione (0263).
    expect(out).toContain("chiuderebbe da sola (eseguirebbe create_task×1)");
    expect(out).toContain("chiuderebbe da sola (eseguirebbe comment_ticket×1)");
    expect(out).not.toContain("TITOLO DEL MODELLO");
    expect(await db.select().from(closures)).toHaveLength(0);
  });

  it("--dry non scrive righe, quindi nessun marcatore; il giro non lo stampa", async () => {
    const p = await project();
    await task(p.projectId, "Qualcosa");
    const lines: string[] = [];
    await runBackfill(deps(new FakeRunner(() => ({ resolutions: [] })), lines, true), options({ dry: true }));
    expect(lines.join("\n")).not.toContain("Giro ");
  });
});

describe("--dry e agent_runs", () => {
  it("--dry chiama il modello ma NON scrive niente (né chiusure, né voci, né agent_runs, anche con il runner avvolto), e stampa per voce cosa farebbe con le prove", async () => {
    const p = await project();
    const account = await mailbox();
    const done = await task(p.projectId, "Spostare DB Hotel");
    const th = await threadFor(account, p.projectId, [done]);
    const shipped = await request(p.projectId, "Export in CSV");
    await releaseNote(p.projectId, p.repositoryId, "Export in CSV", "Consegnato l'export in CSV richiesto.");
    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: [evidenceId(prompt, SECRET_MAIL_TEXT)] },
        { target: itemId(prompt, "Export in CSV"), confidence: "high", evidence: [evidenceId(prompt, "Consegnato l'export")] },
      ],
    }));
    const lines: string[] = [];
    // Anche avvolto nel TrackingAgentRunner, il tag `record: false` non scrive la riga.
    const tracked = new TrackingAgentRunner({ inner: runner, db, models: createModelResolver(db, console) });
    const report = await runBackfill({ ...deps(tracked, lines, true) }, options({ dry: true }));

    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]!.usage).toMatchObject({ operation: "closures_backfill", record: false });
    expect(report).toMatchObject({ closed: 1, cards: 1 });
    expect(await db.select().from(closures)).toHaveLength(0);
    expect(await db.select().from(agentRuns)).toHaveLength(0);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(await family(done)).not.toBe("closed");
    const [item] = await db.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, shipped));
    expect(item!.status).toBe("new");
    const out = lines.join("\n");
    expect(out).toContain("(--dry: niente sarà scritto)");
    expect(out).toContain(`(T1, task, high): chiuderebbe da sola — fonte email ${th.resolved!.id}; prove E1(mail ${th.resolved!.id})`);
    expect(out).toMatch(/\(R1, request, high\): card — fonte release REL-V\d+; prove N1\(nota /);
    expect(out).not.toContain("testo riservato");
    expect(out).not.toContain("Consegnato l'export");
    expect(out).toContain("Costo vero $0.0100");
  });

  it("un giro vero scrive una riga di agent_runs con l'operazione `closures_backfill` per run", async () => {
    const p = await project();
    await task(p.projectId, "Qualcosa");
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines), options());
    const rows = await db.select().from(agentRuns);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ operation: "closures_backfill", projectId: p.projectId });
    expect(lines.at(-1)).toContain("Costo vero $0.0100");
  });
});

describe("le proposte nate tardi e la posta inviata prima della #188 («Proposte superate», 9 dic 2026)", () => {
  const at = (iso: string) => new Date(iso);

  /** Una proposta APERTA la cui riga nasce `createdAt`, sulla mail d'origine ricevuta `receivedAt`. */
  async function openProposal(accountId: string, projectId: string, receivedAt: Date, createdAt: Date, summary = "Follow-up Wilco in calendario") {
    const threadId = `t-${randomUUID()}`;
    const origin = await mail(accountId, threadId, receivedAt, { text: "Potete mettere il follow-up in calendario?" });
    const [row] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: origin.id,
        projectId,
        rfcMessageId: origin.rfcMessageId,
        audience: "mail_recipients",
        status: "proposed",
        createdAt,
        classification: { version: 2, summary, actions: [{ type: "create_task", args: { title: "Follow-up Wilco", description: "Giovedì" } }] },
      })
      .returning({ id: emailProposals.id });
    return { threadId, origin, proposalId: row!.id };
  }

  const resolveBy = (marker: string) => (prompt: string) => {
    const line = prompt.split("\n").find((l) => /^- E\d+ \|/.test(l) && l.includes(marker));
    return { resolutions: line ? [{ target: itemId(prompt, "Follow-up Wilco in calendario"), confidence: "high", evidence: [/^- (E\d+) \|/.exec(line)![1]!] }] : [] };
  };

  it("la nascita di una proposta è la sua mail d'origine: la risposta «fatto» arrivata PRIMA della riga è una prova, e con --dry compare fra quelle che chiuderebbe", async () => {
    const p = await project();
    const account = await mailbox();
    const pr = await openProposal(account, p.projectId, ago(12), ago(1));
    await mail(account, pr.threadId, ago(5), { text: "Fatto, il follow-up è in calendario." });
    const runner = new FakeRunner(resolveBy("Fatto, il follow-up"));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines, true), options({ dry: true }));
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain("Fatto, il follow-up è in calendario.");
    // `created:` dice la nascita vera (la mail), non il giorno della riga.
    expect(prompt).toContain(`| created: ${ago(12).toISOString().slice(0, 10)}`);
    expect(lines.join("\n")).toMatch(new RegExp(`proposta ${pr.proposalId} \\(P1, email_proposal, high\\): chiuderebbe da sola`));
    expect(await db.select().from(closures)).toHaveLength(0);
  });

  it("una mail di PRIMA della mail d'origine non è una prova", async () => {
    const p = await project();
    const account = await mailbox();
    const pr = await openProposal(account, p.projectId, ago(5), ago(1));
    await mail(account, pr.threadId, ago(8), { text: "Fatto, il follow-up è in calendario." });
    const runner = new FakeRunner(resolveBy("Fatto, il follow-up"));
    await runBackfill(deps(runner, [], true), options({ dry: true }));
    expect(runner.calls[0]!.prompt).not.toContain("Fatto, il follow-up");
  });

  it("le inviate prima della #188 non ammesse: --dry le elenca e non scrive; il giro vero le ammette (fuori dalla coda) e chiude. Dopo la costante, o in arrivo, non si toccano", async () => {
    const p = await project();
    const account = await mailbox();
    const pr = await openProposal(account, p.projectId, at("2026-12-02T09:00:00Z"), at("2026-12-07T10:00:00Z"));
    const sent = await mail(account, pr.threadId, at("2026-12-03T10:00:00Z"), { text: "Fatto, il follow-up è in calendario." });
    const late = await mail(account, pr.threadId, new Date(POSTA_INVIATA_AMMESSA_DAL.getTime() + 60_000), { text: "Inviata dopo la #188." });
    const inbound = await mail(account, pr.threadId, at("2026-12-03T11:00:00Z"), { text: "In arrivo, non ammessa." });
    await db.update(emailMessages).set({ admitted: false, labels: ["SENT"], fromAddress: "box@acme.com" }).where(sql`${emailMessages.id} in (${sent.id}, ${late.id})`);
    await db.update(emailMessages).set({ admitted: false, labels: ["INBOX"] }).where(eq(emailMessages.id, inbound.id));
    const row = async (id: string) => (await db.select().from(emailMessages).where(eq(emailMessages.id, id)))[0]!;

    // --dry: dice quale ammetterebbe e non scrive niente (il resto lo prova il test accanto).
    const dryLines: string[] = [];
    await runBackfill(deps(new FakeRunner(resolveBy("Fatto, il follow-up")), dryLines, true), options({ dry: true }));
    expect(dryLines.join("\n")).toContain(`ammetterebbe 1 mail inviate prima della #188 (${sent.id})`);
    expect(await row(sent.id)).toMatchObject({ admitted: false, classificationState: null, status: "new" });
    expect(await db.select().from(closures)).toHaveLength(0);

    // Il giro vero: ammessa, fuori dalla coda, prova e fonte della chiusura.
    const runner = new FakeRunner(resolveBy("Fatto, il follow-up"));
    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options());
    expect(lines.join("\n")).toContain(`Ammesse 1 mail inviate prima della #188 (${sent.id})`);
    // Il segno del rollback: l'esito col giro.
    expect(await row(sent.id)).toMatchObject({ admitted: true, classificationState: "done", status: "ignored", outcome: { type: "admitted_by_backfill", backfillRunId: report.runId } });
    expect(runner.calls[0]!.prompt).toContain("Fatto, il follow-up è in calendario.");
    const [proposal] = await db.select().from(emailProposals).where(eq(emailProposals.id, pr.proposalId));
    expect(proposal!.status).toBe("actioned");
    const [closure] = (await db.select().from(closures)).filter((c) => c.targetKind === "email_proposal");
    expect(closure).toMatchObject({ targetId: pr.proposalId, state: "applied", auto: true, source: "email", sourceRef: sent.id });

    // Dopo la costante e in arrivo: mai toccate, mai prove.
    expect(await row(late.id)).toMatchObject({ admitted: false, classificationState: null });
    expect(await row(inbound.id)).toMatchObject({ admitted: false, classificationState: null });
    expect(runner.calls[0]!.prompt).not.toContain("Inviata dopo la #188.");
    expect(runner.calls[0]!.prompt).not.toContain("In arrivo, non ammessa.");
  });

  it("--dry: l'inviata prima della #188 vale già come prova e fonte, la chiusura compare con «dipende dall'ammissione», e niente è scritto; un'inviata DOPO la costante non compare", async () => {
    const p = await project();
    const account = await mailbox();
    const pr = await openProposal(account, p.projectId, at("2026-12-02T09:00:00Z"), at("2026-12-07T10:00:00Z"));
    const sent = await mail(account, pr.threadId, at("2026-12-03T10:00:00Z"), { text: "Fatto, il follow-up è in calendario." });
    await db.update(emailMessages).set({ admitted: false, labels: ["SENT"], fromAddress: "box@acme.com" }).where(eq(emailMessages.id, sent.id));
    const runner = new FakeRunner(resolveBy("Fatto, il follow-up"));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines, true), options({ dry: true }));
    expect(runner.calls[0]!.prompt).toContain("Fatto, il follow-up è in calendario.");
    const line = lines.find((l) => l.includes(`proposta ${pr.proposalId}`))!;
    expect(line).toContain("chiuderebbe da sola");
    expect(line).toContain("dipende dall'ammissione della mail inviata prima della #188");
    // Niente scritto: né l'ammissione (la transazione della rivalidazione si annulla), né closures, né la proposta.
    const [after] = await db.select().from(emailMessages).where(eq(emailMessages.id, sent.id));
    expect(after).toMatchObject({ admitted: false, classificationState: null, status: "new" });
    expect(await db.select().from(closures)).toHaveLength(0);
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, pr.proposalId)))[0]!.status).toBe("proposed");

    // Controllo: la stessa scena con l'inviata DOPO la costante, non ammessa → non è una prova, nessuna chiusura.
    await db.update(emailMessages).set({ receivedAt: new Date(POSTA_INVIATA_AMMESSA_DAL.getTime() + 60_000) }).where(eq(emailMessages.id, sent.id));
    const control = new FakeRunner(resolveBy("Fatto, il follow-up"));
    const controlLines: string[] = [];
    await runBackfill(deps(control, controlLines, true), options({ dry: true }));
    expect(control.calls[0]!.prompt).not.toContain("Fatto, il follow-up");
    expect(controlLines.join("\n")).not.toContain("ammetterebbe");
    expect(controlLines.some((l) => l.includes(`proposta ${pr.proposalId} (`))).toBe(false);
  });

  it("il freno --max-usd superato: nessun run e nessuna mail ammessa", async () => {
    const p = await project();
    const account = await mailbox();
    const pr = await openProposal(account, p.projectId, at("2026-12-02T09:00:00Z"), at("2026-12-07T10:00:00Z"));
    const sent = await mail(account, pr.threadId, at("2026-12-03T10:00:00Z"), { text: "Fatto, il follow-up è in calendario." });
    await db.update(emailMessages).set({ admitted: false, labels: ["SENT"] }).where(eq(emailMessages.id, sent.id));
    const runner = new FakeRunner(resolveBy("Fatto, il follow-up"));
    const report = await runBackfill(deps(runner, []), options({ maxUsd: 0.000001 }));
    expect(report.aborted).toBe(true);
    expect(runner.calls).toHaveLength(0);
    const [after] = await db.select().from(emailMessages).where(eq(emailMessages.id, sent.id));
    expect(after).toMatchObject({ admitted: false, classificationState: null, status: "new", outcome: null });
  });

  it("un'inviata prima della #188 di un ALTRO thread, di PRIMA della mail d'origine, o di una proposta già decisa, non si ammette", async () => {
    const p = await project();
    const account = await mailbox();
    const pr = await openProposal(account, p.projectId, at("2026-12-02T09:00:00Z"), at("2026-12-07T10:00:00Z"));
    const elsewhere = await mail(account, `t-${randomUUID()}`, at("2026-12-03T10:00:00Z"), { text: "Altro thread." });
    const before = await mail(account, pr.threadId, at("2026-12-01T10:00:00Z"), { text: "Prima della richiesta." });
    const decided = await openProposal(account, p.projectId, at("2026-12-02T09:00:00Z"), at("2026-12-07T10:00:00Z"), "Già decisa");
    const decidedSent = await mail(account, decided.threadId, at("2026-12-03T10:00:00Z"), { text: "Fatto." });
    await db.update(emailMessages).set({ admitted: false, labels: ["SENT"] }).where(sql`${emailMessages.id} in (${elsewhere.id}, ${before.id}, ${decidedSent.id})`);
    await db.insert(closures).values({ projectId: p.projectId, targetKind: "email_proposal", targetId: decided.proposalId, source: "email", sourceRef: randomUUID(), state: "dismissed" });
    await runBackfill(deps(new FakeRunner(() => ({ resolutions: [] })), []), options());
    const admitted = await db.select({ id: emailMessages.id }).from(emailMessages).where(eq(emailMessages.admitted, false));
    expect(admitted.map((m) => m.id).sort()).toEqual([elsewhere.id, before.id, decidedSent.id].sort());
  });

  it("una riga `suggested` di un RILASCIO sulla proposta non la salta (non è una decisione); una `suggested` della posta sì, come prima", async () => {
    const p = await project();
    const account = await mailbox();
    const fromRelease = await openProposal(account, p.projectId, ago(12), ago(12), "Proposta col rilascio");
    const fromMail = await openProposal(account, p.projectId, ago(12), ago(12), "Proposta con la posta");
    await db.insert(closures).values({ projectId: p.projectId, targetKind: "email_proposal", targetId: fromRelease.proposalId, source: "release", sourceRef: randomUUID(), sourceCode: "MEE-V3", state: "suggested" });
    await db.insert(closures).values({ projectId: p.projectId, targetKind: "email_proposal", targetId: fromMail.proposalId, source: "email", sourceRef: randomUUID(), state: "suggested" });
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines, true), options({ dry: true }));
    expect(runner.calls[0]!.prompt).toContain("Proposta col rilascio");
    expect(runner.calls[0]!.prompt).not.toContain("Proposta con la posta");
    expect(lines.join("\n")).toContain(`proposta ${fromMail.proposalId} (card aperta)`);
  });
});

describe("una proposta si mostra con le sue AZIONI (proposalClosureTitle, 9 dic 2026)", () => {
  it("il prompt del backfill porta il lavoro proposto, con il riassunto della mail come contesto", async () => {
    const p = await project();
    const account = await mailbox();
    const first = await mail(account, `t-${randomUUID()}`, ago(12), { text: "Ciao, il velo non compare più." });
    await db.insert(emailProposals).values({
      emailMessageId: first.id,
      projectId: p.projectId,
      rfcMessageId: first.rfcMessageId,
      audience: "mail_recipients",
      status: "proposed",
      classification: {
        version: 2,
        summary: "Elisa Pezzoli conferma che il velo di caricamento non compare più",
        actions: [
          { type: "create_task", args: { title: "Caricare reCAPTCHA solo sulle pagine con form", description: "Oppure alla prima interazione con il form." } },
          { type: "create_task", args: { title: "Risposta vuota dello schema CF7 e CSS 404" } },
        ],
      },
    });
    const runner = new FakeRunner(() => ({ resolutions: [] }));
    await runBackfill(deps(runner, [], true), options({ dry: true }));
    // Due azioni: una riga per azione (0263), ognuna col contesto della mail.
    expect(runner.calls[0]!.prompt).toContain(
      "| proposed action | task: Caricare reCAPTCHA solo sulle pagine con form (Oppure alla prima interazione con il form.) — context: Elisa Pezzoli conferma che il velo di caricamento non compare più | status: proposed",
    );
    expect(runner.calls[0]!.prompt).toContain("| proposed action | task: Risposta vuota dello schema CF7 e CSS 404 — context: Elisa Pezzoli conferma");
    expect(runner.calls[0]!.prompt).toContain('what follows "context:" describes the email, not work to check');
  });
});

describe("fra thread e per azione (0263, Task 7)", () => {
  /** La casella e il suo titolare, Developer del progetto. */
  async function ownerOf(projectId: string) {
    const account = await mailbox();
    const [row] = await db.select({ userId: googleAccounts.userId }).from(googleAccounts).where(eq(googleAccounts.id, account));
    const [dev] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer"));
    await db.insert(projectMembers).values({ projectId, userId: row!.userId, roleId: dev!.id });
    return { account, userId: row!.userId };
  }
  /** Un'inviata del titolare in un ALTRO thread, attribuita a `scope`. */
  async function sentElsewhere(accountId: string, scope: string[], text: string, receivedAt = ago(1)) {
    const [m] = await db
      .insert(emailMessages)
      .values({ accountId, gmailMessageId: `g-${randomUUID()}`, threadId: `t-${randomUUID()}`, rfcMessageId: `<${randomUUID()}@acme.com>`, fromAddress: "titolare@acme.com", toAddresses: ["sandretti@cliente.com"], subject: "Re: follow-up", receivedAt, textExcerpt: text, labels: ["SENT"], scopeProjectIds: scope, classificationState: "done", status: "ignored" })
      .returning();
    return m!;
  }
  async function openProposal(accountId: string, projectId: string, summary: string, actions: unknown[], recipient: string) {
    const origin = await mail(accountId, `t-${randomUUID()}`, ago(5), { text: "Fwd: Follow-Up Meeting" });
    const [p] = await db.insert(emailProposals).values({ emailMessageId: origin.id, projectId, rfcMessageId: origin.rfcMessageId, audience: "mail_recipients", status: "proposed", classification: { version: 2, summary, actions } }).returning({ id: emailProposals.id });
    await db.insert(emailProposalRecipients).values({ proposalId: p!.id, userId: recipient });
    return { proposalId: p!.id, origin };
  }

  it("il caso Trustpilot: l'inviata di un altro thread è una prova «(another conversation)» e chiude da sola la proposta, fonte quella mail", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const { proposalId } = await openProposal(owner.account, p.projectId, "Inoltro Trustpilot", [{ type: "create_task", args: { title: "Fissare incontro di follow-up con Trustpilot" } }], owner.userId);
    const reply = await sentElsewhere(owner.account, [p.projectId], "Organizzato per Mercoledì alle 10.");
    await sentElsewhere(owner.account, [randomUUID()], "ALTRO PROGETTO");
    let seen = "";
    const runner = new FakeRunner((prompt) => {
      seen = prompt;
      return { resolutions: [{ target: itemId(prompt, "Inoltro Trustpilot"), confidence: "high", evidence: [evidenceId(prompt, "Organizzato")] }] };
    });

    const report = await runBackfill(deps(runner, []), options());

    expect(seen).toContain("(another conversation)");
    expect(seen).not.toContain("ALTRO PROGETTO");
    expect(report).toMatchObject({ closed: 1 });
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId));
    expect(row).toMatchObject({ status: "actioned", outcome: { type: "already_done", auto: true, byEmailMessageId: reply.id } });
  });

  it("una task del progetto chiusa da un'inviata di un altro thread (il titolare ha `tickets.edit`)", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const done = await task(p.projectId, "Organizzare il follow-up");
    await sentElsewhere(owner.account, [p.projectId], "Il follow-up è organizzato, fatto.");
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Organizzare il follow-up"), confidence: "high", evidence: [evidenceId(prompt, "organizzato, fatto")] }] }));

    await runBackfill(deps(runner, []), options());

    expect(await family(done)).toBe("closed");
  });

  it("nessun freno fra thread (10 dic 2026): due task di altri thread `high` dalla stessa inviata → tutte e 2 chiuse, e il --dry è d'accordo", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const one = await task(p.projectId, "Organizzare il follow-up");
    const two = await task(p.projectId, "Mandare il preventivo");
    await sentElsewhere(owner.account, [p.projectId], "Follow-up organizzato e preventivo mandato, fatto.");
    const runner = new FakeRunner((prompt) => ({
      resolutions: ["Organizzare il follow-up", "Mandare il preventivo"].map((title) => ({ target: itemId(prompt, title), confidence: "high", evidence: [evidenceId(prompt, "preventivo mandato")] })),
    }));

    const dryLines: string[] = [];
    expect(await runBackfill(deps(runner, dryLines, true), options({ dry: true }))).toMatchObject({ closed: 2, cards: 0 });
    expect(await db.select().from(closures)).toHaveLength(0);

    expect(await runBackfill(deps(runner, []), options())).toMatchObject({ closed: 2, cards: 0 });
    expect([await family(one), await family(two)]).toEqual(["closed", "closed"]);
    expect((await db.select().from(closures)).map((r) => [r.state, r.auto, r.crossThread])).toEqual([
      ["applied", true, true],
      ["applied", true, true],
    ]);
  });

  it("per azione: una proposta con due azioni è P1.1 e P1.2, e una prova chiude solo l'azione che cita", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const { proposalId } = await openProposal(
      owner.account,
      p.projectId,
      "Riunione MEE",
      [
        { type: "create_task", args: { title: "Verificare invio mail automatica" } },
        { type: "create_task", args: { title: "Data inizio pacchetto" } },
      ],
      owner.userId,
    );
    await sentElsewhere(owner.account, [p.projectId], "Verificato: la mail automatica parte.");
    let seen = "";
    const runner = new FakeRunner((prompt) => {
      seen = prompt;
      const line = prompt.split("\n").find((l) => l.includes("Verificare invio mail automatica"))!;
      return { resolutions: [{ target: /^- (P\d+\.\d+) \|/.exec(line)![1], confidence: "high", evidence: [evidenceId(prompt, "Verificato")] }] };
    });

    await runBackfill(deps(runner, []), options());

    expect(seen).toMatch(/- P1\.1 \| proposed action \| task: Verificare invio mail automatica/);
    expect(seen).toMatch(/- P1\.2 \| proposed action \| task: Data inizio pacchetto/);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId));
    expect(row!.status).toBe("proposed");
    expect(row!.autoDone!.map((d) => d.index)).toEqual([0]);
  });

  it("low su una proposta con la mail del thread: «Sembra fatta · mail» (riga `suggested`, fonte la mail), la proposta resta aperta; il --dry dice lo stesso senza scrivere", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const thread = `t-${randomUUID()}`;
    const origin = await mail(owner.account, thread, ago(5), { text: "Potete esportare il catalogo?" });
    const [prop] = await db.insert(emailProposals).values({ emailMessageId: origin.id, projectId: p.projectId, rfcMessageId: origin.rfcMessageId, audience: "mail_recipients", status: "proposed", classification: { version: 2, summary: "Esportare il catalogo", actions: [{ type: "create_task", args: { title: "Esportare il catalogo" } }] } }).returning({ id: emailProposals.id });
    const reply = await mail(owner.account, thread, ago(1), { text: "Forse il catalogo è già esportato." });
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Esportare il catalogo"), confidence: "low", evidence: [evidenceId(prompt, "già esportato")] }] }));

    const dryLines: string[] = [];
    await runBackfill(deps(runner, dryLines, true), options({ dry: true }));
    expect(dryLines.join("\n")).toContain("«Sembra fatta · mail» sulla proposta");
    expect(await db.select().from(closures)).toHaveLength(0);

    const lines: string[] = [];
    const report = await runBackfill(deps(runner, lines), options());
    expect(report).toMatchObject({ closed: 0, cards: 1 });
    expect(lines.join("\n")).toContain(`«Sembra fatta · mail» sulla proposta — fonte email ${reply.id}`);
    const [row] = await db.select().from(closures);
    expect(row).toMatchObject({ targetKind: "email_proposal", targetId: prop!.id, state: "suggested", source: "email", sourceRef: reply.id, crossThread: false });
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, prop!.id)))[0]!.status).toBe("proposed");
  });

  it("il caso Trustpilot con `low`: l'inviata di un altro thread fa «Sembra fatta · mail» con `cross_thread`, niente chiusura", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const { proposalId } = await openProposal(owner.account, p.projectId, "Inoltro Trustpilot", [{ type: "create_task", args: { title: "Fissare incontro di follow-up con Trustpilot" } }], owner.userId);
    const reply = await sentElsewhere(owner.account, [p.projectId], "Organizzato per Mercoledì alle 10.");
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Inoltro Trustpilot"), confidence: "low", evidence: [evidenceId(prompt, "Organizzato")] }] }));

    await runBackfill(deps(runner, []), options());

    const [row] = await db.select().from(closures);
    expect(row).toMatchObject({ targetId: proposalId, state: "suggested", source: "email", sourceRef: reply.id, crossThread: true });
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId)))[0]!.status).toBe("proposed");
  });

  it("high su una proposta da una mail di un'ALTRA casella (Message-ID): non si chiude, «Sembra fatta · mail»; il --dry dice lo stesso", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const thread = `t-${randomUUID()}`;
    const origin = await mail(owner.account, thread, ago(5), { text: "Potete spostare DB Hotel?" });
    const [prop] = await db.insert(emailProposals).values({ emailMessageId: origin.id, projectId: p.projectId, rfcMessageId: origin.rfcMessageId, audience: "mail_recipients", status: "proposed", classification: { version: 2, summary: "Spostare DB Hotel", actions: [{ type: "create_task", args: { title: "Spostare DB Hotel" } }] } }).returning({ id: emailProposals.id });
    const stranger = await mailbox();
    const strangerThread = `t-${randomUUID()}`;
    await mail(stranger, strangerThread, ago(3), { rfc: origin.rfcMessageId!, text: "x" });
    const forged = await mail(stranger, strangerThread, ago(1), { text: "Spostato, fatto (altra casella)." });
    await sharedProposal(forged.id, p.projectId);
    const runner = new FakeRunner((prompt) => ({ resolutions: [{ target: itemId(prompt, "Spostare DB Hotel"), confidence: "high", evidence: [evidenceId(prompt, "altra casella")] }] }));

    const dryLines: string[] = [];
    await runBackfill(deps(runner, dryLines, true), options({ dry: true }));
    expect(dryLines.join("\n")).toContain("«Sembra fatta · mail» sulla proposta");
    expect(dryLines.join("\n")).not.toContain("proposta_mai_card");

    await runBackfill(deps(runner, []), options());
    const [row] = await db.select().from(closures);
    expect(row).toMatchObject({ targetId: prop!.id, state: "suggested", source: "email", sourceRef: forged.id });
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, prop!.id)))[0]!.status).toBe("proposed");
  });

  it("per azione: P1.1 `high` esegue SOLO la sua azione, e il --dry conta solo quella", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const { proposalId } = await openProposal(
      owner.account,
      p.projectId,
      "Riunione MEE",
      [
        { type: "create_task", args: { title: "Verificare invio mail automatica" } },
        { type: "create_backlog_item", args: { title: "Mail col link", description: "x" } },
        { type: "create_backlog_item", args: { title: "Data inizio pacchetto", description: "y" } },
      ],
      owner.userId,
    );
    await sentElsewhere(owner.account, [p.projectId], "Verificato: la mail automatica parte.");
    const runner = new FakeRunner((prompt) => {
      const line = prompt.split("\n").find((l) => l.includes("Verificare invio mail automatica"))!;
      return { resolutions: [{ target: /^- (P\d+\.\d+) \|/.exec(line)![1], confidence: "high", evidence: [evidenceId(prompt, "Verificato")] }] };
    });

    const dryLines: string[] = [];
    await runBackfill(deps(runner, dryLines, true), options({ dry: true }));
    expect(dryLines.join("\n")).toContain("chiuderebbe da sola (eseguirebbe create_task×1)");
    expect(dryLines.join("\n")).not.toContain("create_backlog_item");

    await runBackfill(deps(runner, []), options());
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId));
    expect(row!.status).toBe("proposed");
    expect(row!.results!.map((r) => r.kind)).toEqual(["task"]);
  });

  it("nessun tetto per thread (10 dic 2026): due azioni chiuse da due mail del thread e una terza voce del thread si chiudono tutte nello stesso giro", async () => {
    const p = await project();
    const owner = await ownerOf(p.projectId);
    const thread = `t-${randomUUID()}`;
    const origin = await mail(owner.account, thread, ago(5), { text: "Riunione MEE" });
    const [prop] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: origin.id,
        projectId: p.projectId,
        rfcMessageId: origin.rfcMessageId,
        audience: "mail_recipients",
        status: "proposed",
        classification: { version: 2, summary: "Riunione MEE", actions: [{ type: "create_task", args: { title: "Prima cosa" } }, { type: "create_task", args: { title: "Seconda cosa" } }] },
      })
      .returning({ id: emailProposals.id });
    // Una task aperta dello stesso thread, nata da una proposta confermata prima.
    const done = await task(p.projectId, "Terza cosa", ago(6));
    const earlier = await mail(owner.account, thread, ago(7), { text: "Serve la terza cosa" });
    await db.insert(emailProposals).values({ emailMessageId: earlier.id, projectId: p.projectId, rfcMessageId: earlier.rfcMessageId, audience: "mail_recipients", status: "actioned", classification: { version: 2, summary: "Terza", actions: [] }, results: [{ kind: "task", id: done, code: null }] });
    await mail(owner.account, thread, ago(2), { text: "La prima cosa è fatta." });
    await mail(owner.account, thread, ago(1), { text: "Fatte la seconda e la terza." });
    const action = (prompt: string, title: string) => /^- (P\d+\.\d+) \|/.exec(prompt.split("\n").find((l) => l.includes(title))!)![1]!;
    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: action(prompt, "Prima cosa"), confidence: "high", evidence: [evidenceId(prompt, "prima cosa è fatta")] },
        { target: action(prompt, "Seconda cosa"), confidence: "high", evidence: [evidenceId(prompt, "seconda e la terza")] },
        { target: itemId(prompt, "Terza cosa"), confidence: "high", evidence: [evidenceId(prompt, "seconda e la terza")] },
      ],
    }));

    const report = await runBackfill(deps(runner, []), options());

    expect(report).toMatchObject({ closed: 3, cards: 0 });
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, prop!.id)))[0]!.status).toBe("actioned");
    expect(await family(done)).toBe("closed");
  });
});

describe("rollback del giro con una chiusura PARZIALE (0263)", () => {
  it("la proposta chiusa in parte dal giro resta aperta e torna com'era: auto_done e results ripuliti, righe via, task nata scartata", async () => {
    const p = await project();
    const account = await mailbox();
    const thread = `t-${randomUUID()}`;
    const first = await mail(account, thread, ago(12), { text: "Riunione" });
    const [prop] = await db
      .insert(emailProposals)
      .values({ emailMessageId: first.id, projectId: p.projectId, rfcMessageId: first.rfcMessageId, audience: "mail_recipients", status: "proposed", createdAt: ago(12), classification: { version: 2, summary: "Riunione MEE", actions: [{ type: "create_task", args: { title: "Verificare invio" } }, { type: "create_task", args: { title: "Data inizio" } }] } })
      .returning({ id: emailProposals.id });
    await mail(account, thread, ago(1), { text: "Verificato, l'invio funziona." });
    const inizio = new Date(Date.now() - 60_000);
    const runner = new FakeRunner((prompt) => {
      const line = prompt.split("\n").find((l) => l.includes("Verificare invio"))!;
      return { resolutions: [{ target: /^- (P\d+\.\d+) \|/.exec(line)![1], confidence: "high", evidence: [evidenceId(prompt, "Verificato")] }] };
    });
    const report = await runBackfill(deps(runner, []), options());
    const [mid] = await db.select().from(emailProposals).where(eq(emailProposals.id, prop!.id));
    expect(mid!.autoDone!.map((d) => d.index)).toEqual([0]);
    const born = mid!.results![0]!.id;

    const log = readFileSync(new URL("../../../../docs/operations/deploy-log.md", import.meta.url), "utf8");
    const from = log.indexOf("-- ROLLBACK DEL GIRO DEL BACKFILL");
    const block = log.slice(from, log.indexOf("```", from)).replaceAll("<giro>", report.runId).replaceAll("<inizio>", inizio.toISOString());
    for (const st of block.split(/;\s*$/m).map((x) => x.trim()).filter((x) => x.replace(/--.*$/gm, "").trim() !== "")) await db.execute(sql.raw(st));

    const [after] = await db.select().from(emailProposals).where(eq(emailProposals.id, prop!.id));
    expect(after).toMatchObject({ status: "proposed", autoDone: null, results: null });
    expect(await db.select().from(closures)).toEqual([]);
    expect(await family(born)).toBe("closed");
  });
});

describe("la confidenza con un perché (10 dic 2026)", () => {
  it("il prompt chiede `reason` PRIMA di `confidence` e porta le regole in più; un `reason` del modello non finisce nell'uscita", async () => {
    const p = await project();
    const t = await task(p.projectId, "Spostare DB Hotel");
    const account = await mailbox();
    await threadFor(account, p.projectId, [t]);
    const runner = new FakeRunner((prompt) => ({
      resolutions: [{ target: itemId(prompt, "Spostare DB Hotel"), evidence: [evidenceId(prompt, "posizionamento")], reason: "REASON SEGRETO DEL MODELLO", confidence: "high" }],
    }));
    const lines: string[] = [];
    await runBackfill(deps(runner, lines, true), options({ dry: true }));
    const prompt = runner.calls[0]!.prompt;
    expect(prompt).toContain('{"target": "T1", "evidence": ["E3", "N2"], "reason": string, "confidence": "high"|"low"}');
    expect(prompt).toContain('"organised for Wednesday at 10" for the item "Schedule the follow-up call"');
    // «C'è già» detto dal titolare (10 dic 2026, scelta del maintainer): esplicito solo su QUELLA voce e senza dubbio.
    expect(prompt).toContain("the mailbox owner saying in the first person that what the item or action asks for already exists");
    expect(prompt).toContain('"maybe there is already something like that"');
    expect(prompt.indexOf("already exists")).toBeGreaterThan(prompt.indexOf("organised for Wednesday at 10"));
    expect(prompt.indexOf("already exists")).toBeLessThan(prompt.indexOf("The work done in a different way"));
    expect(prompt.indexOf("- reason: one short sentence")).toBeGreaterThan(prompt.indexOf("confidence low when it is likely but not explicit"));
    expect(prompt).toContain("a plan, a promise,");
    expect(lines.join("\n")).toContain("chiuderebbe da sola");
    expect(lines.join("\n")).not.toContain("REASON SEGRETO");
  });
});

describe("rollback del giro: la chiusura FINALE dopo un parziale (review della #201)", () => {
  async function meeProposal(projectId: string, account: string) {
    const thread = `t-${randomUUID()}`;
    const first = await mail(account, thread, ago(12), { text: "Riunione" });
    const [prop] = await db
      .insert(emailProposals)
      .values({ emailMessageId: first.id, projectId, rfcMessageId: first.rfcMessageId, audience: "mail_recipients", status: "proposed", createdAt: ago(12), classification: { version: 2, summary: "Riunione MEE", actions: [{ type: "create_task", args: { title: "Verificare invio" } }, { type: "create_task", args: { title: "Data inizio" } }] } })
      .returning({ id: emailProposals.id });
    return { proposalId: prop!.id, thread };
  }
  async function rollback(runId: string, inizio: Date) {
    const log = readFileSync(new URL("../../../../docs/operations/deploy-log.md", import.meta.url), "utf8");
    const from = log.indexOf("-- ROLLBACK DEL GIRO DEL BACKFILL");
    const block = log.slice(from, log.indexOf("```", from)).replaceAll("<giro>", runId).replaceAll("<inizio>", inizio.toISOString());
    for (const st of block.split(/;\s*$/m).map((x) => x.trim()).filter((x) => x.replace(/--.*$/gm, "").trim() !== "")) await db.execute(sql.raw(st));
  }
  const lineId = (prompt: string, needle: string) => /^- (P\d+\.\d+) \|/.exec(prompt.split("\n").find((l) => l.includes(needle))!)![1];

  it("parziale e finale entrambi del giro: la proposta torna «risolta da una mail» e la riga della chiusura finale RESTA (Riapri, recupero)", async () => {
    const p = await project();
    const account = await mailbox();
    const { proposalId, thread } = await meeProposal(p.projectId, account);
    await mail(account, thread, ago(1), { text: "Verificato l'invio e sistemata la data, è tutto online." });
    const inizio = new Date(Date.now() - 60_000);
    const runner = new FakeRunner((prompt) => ({
      resolutions: [
        { target: lineId(prompt, "Verificare invio"), confidence: "high", evidence: [evidenceId(prompt, "Verificato")] },
        { target: lineId(prompt, "Data inizio"), confidence: "high", evidence: [evidenceId(prompt, "Verificato")] },
      ],
    }));
    const report = await runBackfill(deps(runner, []), options());
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId)))[0]!.status).toBe("actioned");

    await rollback(report.runId, inizio);

    const [after] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId));
    expect(after).toMatchObject({ status: "ignored", autoDone: null, results: null, outcome: { type: "resolved_by_message" } });
    const own = (await db.select().from(closures).where(eq(closures.targetId, proposalId))).filter((r) => r.targetKind === "email_proposal");
    expect(own.map((r) => [r.state, r.actionIndices])).toEqual([["applied", [1]]]);
  });

  it("parziale della POSTA, poi finale del giro: il rollback lascia il lavoro della posta (auto_done, results, righe) e toglie solo quello del giro", async () => {
    const p = await project();
    const account = await mailbox();
    const { proposalId, thread } = await meeProposal(p.projectId, account);
    const byMail = await mail(account, thread, ago(2), { text: "Verificato l'invio, funziona." });
    const partial = await db.transaction((tx) =>
      applyClosure(tx, { target: { kind: "email_proposal", id: proposalId, projectId: p.projectId, actionIndices: [0] }, source: { kind: "email", emailMessageId: byMail.id }, auto: true, actorId: null, executeProposal: mailProposalCloseExecutor("it") }),
    );
    expect(partial).toMatchObject({ ok: true });
    const mailTask = (await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId)))[0]!.results![0]!;
    const byRun = await mail(account, thread, ago(1), { text: "Sistemata anche la data di inizio, è online." });
    const inizio = new Date(Date.now() - 60_000);
    // Il giro salta una proposta che ha già una riga: lo stato nasce quando la posta chiude in parte MENTRE il giro
    // è in corso. Lo si costruisce con la stessa chiamata del giro (applyClosure col suo `backfillRunId`).
    const report = { runId: randomUUID() };
    const final = await db.transaction((tx) =>
      applyClosure(tx, { target: { kind: "email_proposal", id: proposalId, projectId: p.projectId, actionIndices: [1] }, source: { kind: "email", emailMessageId: byRun.id }, auto: true, actorId: null, backfillRunId: report.runId, executeProposal: mailProposalCloseExecutor("it") }),
    );
    expect(final).toMatchObject({ ok: true });
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId)))[0]!.status).toBe("actioned");

    await rollback(report.runId, inizio);

    const [after] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposalId));
    expect(after!.status).toBe("ignored");
    expect(after!.autoDone!.map((d) => d.index)).toEqual([0]);
    expect(after!.results).toEqual([mailTask]);
    expect(await family(mailTask.id)).toBe("closed");
    const rows = await db.select().from(closures);
    expect(rows.some((r) => r.targetId === mailTask.id && r.state === "applied")).toBe(true);
    expect(rows.filter((r) => r.targetKind === "email_proposal" && r.targetId === proposalId).map((r) => [r.backfillRunId === report.runId, r.state]).sort()).toEqual([
      [false, "applied"],
      [true, "applied"],
    ]);
  });
});
