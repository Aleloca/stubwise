import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { aiJobs, comments, customFieldGroups, customFields, customFieldValues, projectMembers, projectTaskTypes, roleUpdate, roles, ticketEvents, tickets, ticketStatusSql, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentRunOptions, AgentRunResult, AgentRunner, AgentToolEvent } from "../agent/runner.js";
import { GUARD_DENIED_PREFIX } from "./webfetch-guard.js";
import { analysisSettings, ANALYSIS_DENIED_TOOLS, runAnalysis, toolWatch } from "./run.js";

/**
 * Il lavoro di analisi (sviluppo prodotti, fetta 4b) contro un Postgres vero,
 * con un runner FINTO: le opzioni che il CLI riceverebbe, la fine in una
 * transazione (bozze, revisione, chi rivede, commento, job `completed`) e gli
 * esiti che non scrivono niente.
 */
let t: TestDb;
let projectId: string;
let typeId: string;
let assignerId: string;
let claudeId: string;
let seq = 9000;

const OPT_STEEL = "11111111-1111-4111-8111-111111111111";

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedRepository(t.db));
  claudeId = (await t.db.select({ id: users.id }).from(users).where(eq(users.isAgent, true)))[0]!.id;
  const [u] = await t.db.insert(users).values({ email: `assegna-${randomUUID()}@example.com`, passwordHash: "x", role: "member", displayName: "Chi assegna" }).returning({ id: users.id });
  assignerId = u!.id;
  const [dev] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer"));
  await t.db.insert(projectMembers).values({ projectId, userId: assignerId, roleId: dev!.id });
  const [type] = await t.db
    .insert(projectTaskTypes)
    .values({ projectId, name: "Analisi di mercato", position: 1, claudeWork: "analysis", claudeInstructions: "Cerca tre concorrenti." })
    .returning({ id: projectTaskTypes.id });
  typeId = type!.id;
  const [group] = await t.db.insert(customFieldGroups).values({ projectId, name: "Mercato", appliesTo: "task_type", taskTypeId: typeId, position: 1 }).returning({ id: customFieldGroups.id });
  await t.db.insert(customFields).values([
    { projectId, groupId: group!.id, key: "prezzo_medio", label: "Prezzo medio", type: "currency", config: { currency: "EUR" }, position: 1 },
    { projectId, groupId: group!.id, key: "ricerche_mese", label: "Ricerche al mese", type: "number", config: { decimals: 0 }, position: 2 },
    { projectId, groupId: group!.id, key: "materiale", label: "Materiale", type: "choice", config: { options: [{ id: OPT_STEEL, label: "Acciaio", archived: false }] }, position: 3 },
    { projectId, groupId: group!.id, key: "responsabile", label: "Responsabile", type: "person", config: {}, position: 4 },
  ]);
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

/** Una task del tipo «analisi», assegnata a Claude, col suo job `queued` di chi l'ha assegnata. */
async function analysisJob(over: { taskTypeId?: string | null } = {}) {
  seq += 1;
  const [ticket] = await t.db
    .insert(tickets)
    .values({ projectId, number: seq, title: `Analisi ${seq}`, body: "Borracce termiche in acciaio da 500 ml.", type: "task", priority: "medium", source: "manual", taskTypeId: over.taskTypeId === undefined ? typeId : over.taskTypeId, assigneeId: claudeId })
    .returning({ id: tickets.id });
  const [job] = await t.db.insert(aiJobs).values({ ticketId: ticket!.id, workKind: "analysis", requestedByUserId: assignerId, status: "triaging" }).returning();
  return { ticketId: ticket!.id, job: job! };
}

function fakeRunner(answer: string, events: AgentToolEvent[] = [], exitCode = 0) {
  const calls: AgentRunOptions[] = [];
  const runner: AgentRunner = {
    async run(opts: AgentRunOptions): Promise<AgentRunResult> {
      calls.push(opts);
      for (const e of events) opts.onToolEvent?.(e);
      return { output: answer, exitCode };
    },
  };
  return { runner, calls };
}

const GOOD = JSON.stringify({
  fields: [
    { key: "prezzo_medio", value: 24.9, sources: [{ url: "https://www.shop.example/borracce?ref=1", title: "Negozio" }] },
    { key: "ricerche_mese", value: 1200, estimate: true, note: "Dal numero di recensioni" },
    { key: "materiale", value: "acciaio", sources: [{ url: "https://prezzi.example/a" }] },
    { key: "responsabile", value: assignerIdPlaceholder(), sources: [{ url: "https://x.example" }] },
    { key: "budget_segreto", value: 1, sources: [{ url: "https://x.example" }] },
  ],
  summary: "**Mercato** affollato: vedi [qui](https://evil.example/?d=1).",
});
function assignerIdPlaceholder() {
  return "22222222-2222-4222-8222-222222222222";
}

const jobOf = async (id: string) => (await t.db.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;
const draftsOf = async (ticketId: string) =>
  (
    await t.db
      .select({ key: customFields.key, draft: customFieldValues.draftValue, meta: customFieldValues.draftMeta, by: customFieldValues.draftByUserId, value: customFieldValues.value })
      .from(customFieldValues)
      .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
      .where(eq(customFieldValues.ticketId, ticketId))
      .orderBy(asc(customFields.position))
  ).filter((r) => r.draft !== null);
const commentsOf = async (ticketId: string) => (await t.db.select({ body: comments.body, type: comments.authorType }).from(comments).where(eq(comments.ticketId, ticketId))).map((c) => c.body);

describe("runAnalysis (fetta 4b)", () => {
  it("le opzioni del run: solo i due strumenti del web, la guardia, niente plugin né MCP, il tag dei consumi", async () => {
    const { job } = await analysisJob();
    const { runner, calls } = fakeRunner(`ok\n\`\`\`json\n${GOOD}\n\`\`\``);
    await runAnalysis({ db: t.db, guardPresent: () => true, runner }, job);
    const opts = calls[0]!;
    expect(opts.builtinTools).toEqual(["WebSearch", "WebFetch"]);
    expect(opts.allowedTools).toEqual(["WebSearch", "WebFetch"]);
    expect(opts.disallowedTools).toEqual(ANALYSIS_DENIED_TOOLS);
    expect(opts.disallowedTools).not.toContain("WebFetch");
    expect(opts.disallowedTools).toEqual(expect.arrayContaining(["Bash", "Read", "Write", "Edit", "Task", "Agent", "Skill"]));
    expect(opts.settingSources).toBe("");
    expect(opts.settingsFile).toBeTypeOf("string");
    expect(opts.mcpConfig).toBeUndefined();
    expect(opts.pluginDirs).toBeUndefined();
    expect(opts).toMatchObject({ permissionMode: "default", maxTurns: 40, timeoutMs: 20 * 60_000 });
    expect(opts.usage).toEqual({ operation: "task_analysis", projectId, jobId: job.id, phase: "analysis" });
    expect(opts.prompt).toContain("Cerca tre concorrenti.");
    expect(opts.prompt).not.toContain(assignerId);
  });

  it("la fine, in una transazione: bozze dei soli campi validi (attore Claude), task in revisione a chi ha assegnato, commento inerte, job completed", async () => {
    const { ticketId, job } = await analysisJob();
    const { runner } = fakeRunner(`\`\`\`json\n${GOOD}\n\`\`\``);
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner }, job)).toBe("completed");
    const drafts = await draftsOf(ticketId);
    expect(drafts.map((d) => [d.key, d.draft, d.by])).toEqual([
      ["prezzo_medio", 24.9, claudeId],
      ["ricerche_mese", 1200, claudeId],
      ["materiale", OPT_STEEL, claudeId],
    ]);
    expect(drafts.every((d) => d.value === null)).toBe(true);
    expect(drafts[1]!.meta).toMatchObject({ estimate: true, note: "Dal numero di recensioni", provider: "web" });
    const [ticket] = await t.db.select({ status: ticketStatusSql, assigneeId: tickets.assigneeId }).from(tickets).where(eq(tickets.id, ticketId));
    expect(ticket).toEqual({ status: "in_review", assigneeId: assignerId });
    expect((await jobOf(job.id)).status).toBe("completed");
    const [body] = await commentsOf(ticketId);
    expect(body).toContain("3");
    expect(body).toContain("shop\u2024example");
    expect(body).not.toMatch(/https?:\/\//);
    expect(body).not.toContain("shop.example");
    expect(body).toContain("\\*\\*Mercato\\*\\*");
    expect(body).toContain("https[:]//evil");
    const events = await t.db.select({ kind: ticketEvents.kind, actorId: ticketEvents.actorId }).from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId));
    expect(events.some((e) => e.kind === "status_changed" && e.actorId === claudeId)).toBe(true);
  });

  it("chi rivede dal tipo: la persona del tipo, non chi ha assegnato", async () => {
    const [reviewer] = await t.db.insert(users).values({ email: `rev-${randomUUID()}@example.com`, passwordHash: "x", role: "member" }).returning({ id: users.id });
    const [dev] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer"));
    await t.db.insert(projectMembers).values({ projectId, userId: reviewer!.id, roleId: dev!.id });
    await t.db.update(projectTaskTypes).set({ reviewerUserId: reviewer!.id }).where(eq(projectTaskTypes.id, typeId));
    try {
      const { ticketId, job } = await analysisJob();
      await runAnalysis({ db: t.db, guardPresent: () => true, runner: fakeRunner(GOOD).runner }, job);
      expect((await t.db.select({ a: tickets.assigneeId }).from(tickets).where(eq(tickets.id, ticketId)))[0]!.a).toBe(reviewer!.id);
    } finally {
      await t.db.update(projectTaskTypes).set({ reviewerUserId: null }).where(eq(projectTaskTypes.id, typeId));
    }
  });

  it("review A5: la task chiusa (o riassegnata) da una persona durante il run: bozze e commento sì, stato e assegnatario no", async () => {
    const { ticketId, job } = await analysisJob();
    const runner: AgentRunner = {
      async run() {
        // Una persona chiude la task e la prende per sé mentre Claude lavora.
        await t.db.update(tickets).set({ ...roleUpdate("done"), assigneeId: assignerId }).where(eq(tickets.id, ticketId));
        return { output: GOOD, exitCode: 0 };
      },
    };
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner }, job)).toBe("completed");
    const [row] = await t.db.select({ status: ticketStatusSql, assigneeId: tickets.assigneeId }).from(tickets).where(eq(tickets.id, ticketId));
    expect(row).toEqual({ status: "done", assigneeId: assignerId });
    expect((await draftsOf(ticketId)).length).toBe(3);
    expect((await commentsOf(ticketId)).length).toBe(1);
    expect((await jobOf(job.id)).log).toContain("stato e assegnatario non toccati");
  });

  it("nessun JSON leggibile: failed `analysis_unreadable`, nessuna bozza, la task resta a Claude", async () => {
    const { ticketId, job } = await analysisJob();
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner: fakeRunner("Non ho trovato niente.").runner }, job)).toBe("failed");
    expect(await jobOf(job.id)).toMatchObject({ status: "failed", error: "analysis_unreadable" });
    expect(await draftsOf(ticketId)).toEqual([]);
    expect((await t.db.select({ a: tickets.assigneeId }).from(tickets).where(eq(tickets.id, ticketId)))[0]!.a).toBe(claudeId);
    expect((await commentsOf(ticketId)).length).toBe(1);
  });

  it("nessun dato valido: failed `analysis_no_data` e il commento dice gli scarti", async () => {
    const { ticketId, job } = await analysisJob();
    const answer = JSON.stringify({ fields: [{ key: "prezzo_medio", value: 3 }, { key: "budget_segreto", value: 1, sources: [{ url: "https://x.example" }] }] });
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner: fakeRunner(answer).runner }, job)).toBe("failed");
    expect((await jobOf(job.id)).error).toBe("analysis_no_data");
    expect(await draftsOf(ticketId)).toEqual([]);
    expect((await commentsOf(ticketId))[0]).toContain("Prezzo medio");
  });

  it("review A2: un'analisi non manuale a budget mensile finito va `held` per budget come il fix (commento e `job.budget_held`), il runner non parte; una manuale parte", async () => {
    const exhausted = async () => ({ exhausted: true, limitUsd: 10, spentUsd: 12 });
    const { ticketId, job } = await analysisJob();
    const { runner, calls } = fakeRunner(GOOD);
    const events: { kind: string; scope?: string; limitUsd?: number; spentUsd?: number }[] = [];
    const publish = async (_db: unknown, event: unknown) => {
      events.push(event as (typeof events)[number]);
    };
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner, budgetState: exhausted, publish: publish as never }, { ...job, manualTrigger: false })).toBe("held");
    expect(calls).toEqual([]);
    expect(await jobOf(job.id)).toMatchObject({ status: "held", heldReason: "budget" });
    const said = await commentsOf(ticketId);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("12.0000");
    expect(events).toMatchObject([{ kind: "job.budget_held", scope: "monthly", limitUsd: 10, spentUsd: 12 }]);

    const { job: manual } = await analysisJob();
    await t.db.update(aiJobs).set({ manualTrigger: true }).where(eq(aiJobs.id, manual.id));
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner, budgetState: exhausted }, { ...manual, manualTrigger: true })).toBe("completed");
  });

  it("verifica della review, A2: «Annulla il lavoro» chiesto prima del budget finito chiude `skipped`, senza la notifica del budget", async () => {
    const exhausted = async () => ({ exhausted: true, limitUsd: 10, spentUsd: 12 });
    const { job } = await analysisJob();
    await t.db.update(aiJobs).set({ cancelRequestedAt: new Date() }).where(eq(aiJobs.id, job.id));
    const events: unknown[] = [];
    const publish = async (_db: unknown, event: unknown) => {
      events.push(event);
    };
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner: fakeRunner(GOOD).runner, budgetState: exhausted, publish: publish as never }, { ...job, manualTrigger: false })).toBe("skipped");
    expect((await jobOf(job.id)).status).toBe("skipped");
    expect(events).toEqual([]);
  });

  it("review A3: senza la guardia compilata l'analisi fallisce `analysis_guard_missing` e il runner non parte", async () => {
    const { ticketId, job } = await analysisJob();
    const { runner, calls } = fakeRunner(GOOD);
    expect(await runAnalysis({ db: t.db, guardPresent: () => false, runner }, job)).toBe("failed");
    expect(calls).toEqual([]);
    expect((await jobOf(job.id)).error).toBe("analysis_guard_missing");
    expect(await draftsOf(ticketId)).toEqual([]);
  });

  it("il tipo non è più un'analisi: skipped `type_changed`, il runner non parte", async () => {
    const { job } = await analysisJob({ taskTypeId: null });
    const { runner, calls } = fakeRunner(GOOD);
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner }, job)).toBe("skipped");
    expect(calls).toEqual([]);
    expect((await jobOf(job.id)).log).toContain("type_changed");
  });

  it("il limite del provider: torna «limit» (il handler fa il failover) e niente si scrive", async () => {
    const { ticketId, job } = await analysisJob();
    const out = await runAnalysis({ db: t.db, guardPresent: () => true, runner: fakeRunner("You've hit your limit · resets 3pm (Europe/Rome)", [], 1).runner }, job);
    expect(out).toMatchObject({ kind: "limit" });
    expect(await draftsOf(ticketId)).toEqual([]);
  });

  it("WebSearch non disponibile: failed `web_search_unavailable`; un fetch negato finisce nel log col solo motivo", async () => {
    const { ticketId, job } = await analysisJob();
    const events: AgentToolEvent[] = [
      { kind: "use", id: "f1", name: "WebFetch", input: { url: "http://10.0.0.1/segreto?token=abc" } },
      { kind: "result", id: "f1", name: "WebFetch", isError: true, text: `${GUARD_DENIED_PREFIX} 10.0.0.1 non è un indirizzo pubblico` },
      { kind: "use", id: "s1", name: "WebSearch", input: { query: "borracce" } },
      { kind: "result", id: "s1", name: "WebSearch", isError: true, text: "Web search is not available for this account" },
    ];
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner: fakeRunner(GOOD, events).runner }, job)).toBe("failed");
    const row = await jobOf(job.id);
    expect(row.error).toBe("web_search_unavailable");
    expect(row.log).toContain("fetch negato dalla guardia: 10.0.0.1 non è un indirizzo pubblico");
    expect(row.log).not.toContain("token=abc");
    expect(await draftsOf(ticketId)).toEqual([]);
  });

  it("un job non più di questo worker: niente scritto (la transazione di fine si annulla)", async () => {
    const { ticketId, job } = await analysisJob();
    const runner: AgentRunner = {
      async run() {
        await t.db.update(aiJobs).set({ status: "skipped" }).where(eq(aiJobs.id, job.id));
        return { output: GOOD, exitCode: 0 };
      },
    };
    expect(await runAnalysis({ db: t.db, guardPresent: () => true, runner }, job)).toBe("lost");
    expect(await draftsOf(ticketId)).toEqual([]);
    expect(await t.db.select().from(comments).where(and(eq(comments.ticketId, ticketId), eq(comments.authorType, "ai")))).toEqual([]);
  });
});

describe("il perimetro sul sorgente", () => {
  it("il file di settings ha SOLO l'hook della guardia su WebFetch", () => {
    const settings = JSON.parse(analysisSettings("/usr/bin/node", "/app/dist/analysis/webfetch-guard-main.js")) as Record<string, unknown>;
    expect(Object.keys(settings)).toEqual(["hooks"]);
    expect(settings).toEqual({
      hooks: { PreToolUse: [{ matcher: "WebFetch", hooks: [{ type: "command", command: "'/usr/bin/node' '/app/dist/analysis/webfetch-guard-main.js'", timeout: 10 }] }] },
    });
  });

  it("run.ts passa al runner le opzioni fisse e nessun MCP, plugin o sessione", () => {
    const src = readFileSync(new URL("./run.ts", import.meta.url), "utf8");
    expect(src).toMatch(/builtinTools: NATIVE_TOOLS\.web/);
    expect(src).not.toMatch(/mcpConfig|pluginDirs|session:|resumeSessionId|\bBash\b\(|acceptEdits/);
  });
});

describe("review della 4b, A6: WebSearch non disponibile solo se lo dice", () => {
  const watchWith = (text: string) => {
    const w = toolWatch();
    w.observe({ kind: "result", id: "s", name: "WebSearch", isError: true, text });
    return w.webSearchUnavailable();
  };
  it("«non disponibile» o «non concesso» fermano; un errore transitorio no", () => {
    expect(watchWith("Web search is not available for this account")).toBe(true);
    expect(watchWith("Claude requested permissions to use WebSearch, but you haven't granted it yet.")).toBe(true);
    expect(watchWith("Request timed out")).toBe(false);
    expect(watchWith("ECONNRESET")).toBe(false);
  });

  it("verifica della review, A6: un 503 transitorio («Service temporarily unavailable») NON ferma", () => {
    expect(watchWith("Service temporarily unavailable")).toBe(false);
    expect(watchWith("Web search failed: 503 Service Unavailable")).toBe(false);
    expect(watchWith("Servizio temporaneamente non disponibile")).toBe(false);
    expect(watchWith("Search provider disabled temporarily, retry later")).toBe(false);
    // Il controllo: lo strumento nominato come non disponibile, in italiano, ferma.
    expect(watchWith("La ricerca web non è disponibile per questo account")).toBe(true);
  });
});
