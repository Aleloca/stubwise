import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aiProviders, projects, tickets, type Db } from "@stubwise/db";
import { t } from "@stubwise/i18n";
import { agentUserId, aiBudgetState, type AiBudgetState } from "@stubwise/notifications";
import { filterAnalysisOutput, oneLine, parseAnalysisOutput, type AnalysisFilterResult } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import { NATIVE_TOOLS } from "../agent/native-tools.js";
import { AgentRunCancelledError, type AgentRunner, type AgentRunResult, type AgentToolEvent } from "../agent/runner.js";
import { textFromRun } from "../agent/text.js";
import { CHAT_DENIED_BUILTIN_TOOLS } from "../claude-chat/turn.js";
import { RunCancelRequestedError } from "../pipeline/cancel.js";
import { DEFAULT_SUMMARY_TIMEOUT_MS, holdForBudget, recordRunCancelledSafely } from "../pipeline/job-outcomes.js";
import { ticketUrl, type NotifyDeps } from "../pipeline/notify.js";
import { truncateForLog } from "../pipeline/repo-steps.js";
import type { ResolvedProvider } from "../providers/chain.js";
import { isLimitError } from "../providers/limit.js";
import { appendLog, completeJob, failJob, markFixing, type AiJob } from "../queue.js";
import { getContentLanguage } from "../settings.js";
import { analysisComment, analysisNoDataComment } from "./comment.js";
import { buildAnalysisContext, type AnalysisContext } from "./context.js";
import { AnalysisJobLostError, finishAnalysis, startAnalysis } from "./finish.js";
import { buildAnalysisPrompt } from "./prompt.js";
import { GUARD_ENTRY, guardReady } from "./guard-selfcheck.js";
import { GUARD_DENIED_PREFIX, GUARD_HOOK_TIMEOUT_S } from "./webfetch-guard.js";
import { comments } from "@stubwise/db";

/**
 * Il lavoro di analisi di Claude su una task senza codice (sviluppo prodotti,
 * fetta 4b; piano `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`,
 * invariante `docs/invariants/task-analysis.md`).
 *
 * Il PERIMETRO sta tutto in `ANALYSIS_RUN` qui sotto, ed è ciò che il test sul
 * sorgente tiene fermo: solo WebSearch e WebFetch (`--tools` e
 * `--allowedTools`), la bretella dei negati, nessun MCP (`--strict-mcp-config`
 * lo mette sempre il runner), nessun plugin, nessuna sorgente di settings
 * (`--setting-sources ""`) tranne il file del run con la guardia di WebFetch,
 * una cwd vuota tolta sempre. Il modello non scrive niente: il suo JSON lo
 * filtra `filterAnalysisOutput`, e scrive `finishAnalysis`.
 */
export const ANALYSIS_MAX_TURNS = 40;
export const ANALYSIS_TIMEOUT_MS = 20 * 60_000;

/** I nativi negati: tutti quelli della chat, meno i due del web. */
export const ANALYSIS_DENIED_TOOLS: string[] = CHAT_DENIED_BUILTIN_TOOLS.filter((tool) => tool !== "WebSearch" && tool !== "WebFetch");

/** Le opzioni fisse del run (la parte che il test sul sorgente controlla). */
export const ANALYSIS_RUN = {
  builtinTools: NATIVE_TOOLS.web,
  allowedTools: ["WebSearch", "WebFetch"],
  disallowedTools: ANALYSIS_DENIED_TOOLS,
  settingSources: "",
  permissionMode: "default",
  maxTurns: ANALYSIS_MAX_TURNS,
  timeoutMs: ANALYSIS_TIMEOUT_MS,
} as const;

/** Il file di settings del run: SOLO l'hook della guardia su WebFetch, col suo timeout. */
export function analysisSettings(nodePath: string = process.execPath, guardEntry: string = GUARD_ENTRY): string {
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "WebFetch", hooks: [{ type: "command", command: `${quote(nodePath)} ${quote(guardEntry)}`, timeout: GUARD_HOOK_TIMEOUT_S }] }] },
  });
}

export interface AnalysisDeps extends NotifyDeps {
  db: Db;
  runner: AgentRunner;
  provider?: ResolvedProvider;
  /** La guardia supera l'autocontrollo (A3, `guardReady`); iniettabile nei test, che girano dai sorgenti. */
  guardPresent?: () => boolean | Promise<boolean>;
  /** Il budget mensile (`aiBudgetState`, la regola di `startRun`); iniettabile nei test. */
  budgetState?: (db: Db) => Promise<AiBudgetState>;
}

export type AnalysisOutcome = "completed" | "failed" | "skipped" | "held" | "lost" | { kind: "limit"; text: string };

export async function runAnalysis(deps: AnalysisDeps, job: AiJob): Promise<AnalysisOutcome> {
  const { db } = deps;
  if (!(await markFixing(db, job.id))) {
    await appendLog(db, job.id, "[analysis] ownership persa, mi fermo");
    return "lost";
  }
  // Review della 4b (A2): un lavoro non avviato a mano (un'automazione) rispetta il
  // budget mensile ANCHE all'avvio, come fix e correzione: accodati insieme prima
  // che il budget finisse, non partono tutti.
  if (!job.manualTrigger) {
    const budget = await (deps.budgetState ?? aiBudgetState)(db);
    // Verifica della review (A2): lo STESSO percorso del fix (`holdForBudget`): commento,
    // notifica `job.budget_held`, e gli esiti `cancelled` (chiuso skipped) e `lost`.
    if (budget.exhausted) return (await holdAnalysisForBudget(deps, job, budget.limitUsd ?? 0, budget.spentUsd)) === "cancelled" ? "skipped" : "held";
  }
  const lang = await getContentLanguage(db);
  const ctx = await buildAnalysisContext(db, job.ticketId);
  if (!ctx) {
    // Il tipo è cambiato mentre il job era in coda: niente da fare, niente toccato.
    await completeJob(db, job.id, { status: "skipped", log: "[analysis] type_changed: la task non è più di un tipo «analisi», lavoro saltato" });
    return "skipped";
  }
  // Review della 4b (A3): senza una guardia che NEGA davvero (l'autocontrollo la esegue) l'analisi NON parte.
  if (!(await (deps.guardPresent ?? guardReady)())) {
    return fail(db, job, "analysis_guard_missing", `[analysis] analysis_guard_missing: la guardia di WebFetch (${GUARD_ENTRY}) non nega un indirizzo interno; l'analisi non parte senza`);
  }
  const claudeId = await agentUserId(db);
  if (!claudeId) return fail(db, job, "analysis_no_agent", "[analysis] l'utente di sistema Claude non c'è");
  await startAnalysis(db, job.ticketId, claudeId, job.automationRunId);
  await appendLog(db, job.id, `[analysis] lavoro di analisi su ${ctx.code}: ${ctx.fields.length} campi del tipo «${ctx.typeName}»`);

  const watch = toolWatch();
  const cwd = await mkdtemp(join(tmpdir(), "stubwise-analysis-"));
  let result: AgentRunResult;
  try {
    const settingsFile = join(cwd, "..", `${cwd.split("/").at(-1)}-settings.json`);
    await writeFile(settingsFile, analysisSettings(), "utf8");
    try {
      result = await deps.runner.run({
        ...ANALYSIS_RUN,
        builtinTools: [...ANALYSIS_RUN.builtinTools],
        allowedTools: [...ANALYSIS_RUN.allowedTools],
        disallowedTools: [...ANALYSIS_RUN.disallowedTools],
        cwd,
        settingsFile,
        prompt: buildAnalysisPrompt(ctx, lang),
        usage: { operation: "task_analysis", projectId: ctx.projectId, jobId: job.id, phase: "analysis" },
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
        onToolEvent: watch.observe,
      });
    } finally {
      await rm(settingsFile, { force: true });
    }
  } catch (error) {
    if (error instanceof AgentRunCancelledError) {
      const asked = error instanceof RunCancelRequestedError;
      const closed = await completeJob(db, job.id, {
        status: "skipped",
        log: `[analysis] output prima dell'arresto:\n${truncateForLog(error.partialOutput)}\n[analysis] ${asked ? "lavoro annullato da una persona" : "agente fermato"}: niente scritto`,
      });
      if (closed && asked) await recordRunCancelledSafely(db, { ticketId: job.ticketId, jobId: job.id, kind: "fix", lang });
      return "skipped";
    }
    return fail(db, job, "analysis_run_failed", `[analysis] il run non è riuscito: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  for (const line of watch.deniedLines()) await appendLog(db, job.id, line);

  if (isLimitError(result)) {
    await appendLog(db, job.id, "[analysis] provider AI al limite di rate/usage: failover");
    return { kind: "limit", text: result.output };
  }
  if (watch.webSearchUnavailable()) {
    const label = await providerLabel(db, deps.provider);
    await comment(db, job.ticketId, t(lang, "comment.analysisWebUnavailable", { provider: label }));
    return fail(db, job, "web_search_unavailable", `[analysis] web_search_unavailable: WebSearch non disponibile col fornitore «${label}»`);
  }

  const text = textFromRun(result);
  const output = text === null ? null : parseAnalysisOutput(text);
  const labels = new Map(ctx.fields.map((f) => [f.key, f.label]));
  if (!output) {
    await comment(db, job.ticketId, analysisNoDataComment(lang, labels, null));
    return fail(db, job, "analysis_unreadable", `[analysis] analysis_unreadable: nessun JSON leggibile nell'uscita\n${truncateForLog(result.output)}`);
  }
  return finishWithRetry(deps, job, ctx, claudeId, lang, labels, output);
}

async function finishWithRetry(
  deps: AnalysisDeps,
  job: AiJob,
  firstCtx: AnalysisContext,
  claudeId: string,
  lang: "it" | "en",
  labels: Map<string, string>,
  output: NonNullable<ReturnType<typeof parseAnalysisOutput>>,
): Promise<AnalysisOutcome> {
  const { db } = deps;
  let ctx: AnalysisContext | null = firstCtx;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (!ctx) {
      await completeJob(db, job.id, { status: "skipped", log: "[analysis] type_changed: il tipo è cambiato durante il lavoro, niente scritto" });
      return "skipped";
    }
    const filtered: AnalysisFilterResult = filterAnalysisOutput(ctx.fields, output);
    for (const d of filtered.dropped) await appendLog(db, job.id, `[analysis] scartato «${oneLine(d.key, 80)}»: ${d.reason}`);
    if (filtered.drafts.length === 0) {
      await comment(db, job.ticketId, analysisNoDataComment(lang, labels, filtered));
      return fail(db, job, "analysis_no_data", "[analysis] analysis_no_data: nessun dato utilizzabile, niente scritto");
    }
    try {
      await finishAnalysis(db, {
        job,
        projectId: ctx.projectId,
        taskTypeId: ctx.taskTypeId,
        claudeId,
        drafts: filtered.drafts,
        comment: analysisComment(lang, labels, filtered.drafts, filtered),
        log: ({ reviewerId, touched }) =>
          `[analysis] ${filtered.drafts.length} bozze scritte, ${filtered.dropped.length} scartate; ` +
          (touched ? `task in revisione${reviewerId ? "" : ", senza assegnatario"}` : "la task era già chiusa o di un'altra persona: stato e assegnatario non toccati"),
      });
      return "completed";
    } catch (error) {
      if (error instanceof AnalysisJobLostError) return "lost";
      await appendLog(db, job.id, `[analysis] fine non riuscita (tentativo ${attempt}): ${error instanceof Error ? error.message : String(error)}`);
      // Un campo archiviato o un'opzione tolta nel frattempo: si rilegge il contesto e si rifiltra, una volta.
      ctx = await buildAnalysisContext(db, job.ticketId);
    }
  }
  return fail(db, job, "analysis_finish_failed", "[analysis] la fine non è riuscita due volte: niente scritto");
}

/** Il `held` per budget dell'analisi: il contesto degli esiti del fix, con il prefisso `[analysis]`. */
async function holdAnalysisForBudget(deps: AnalysisDeps, job: AiJob, limitUsd: number, spentUsd: number) {
  const { db } = deps;
  const [row] = await db
    .select({ id: tickets.id, number: tickets.number, title: tickets.title, projectId: tickets.projectId, projectName: projects.name })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(eq(tickets.id, job.ticketId));
  const projectName = deps.projectName ?? row?.projectName ?? "";
  return holdForBudget(
    {
      db,
      jobId: job.id,
      ticket: { id: job.ticketId, number: row?.number ?? 0, title: row?.title ?? "" },
      projectName,
      lang: await getContentLanguage(db),
      url: await ticketUrl(db, deps.publicUrl, job.ticketId),
      notifyDeps: { ...(deps.publicUrl !== undefined ? { publicUrl: deps.publicUrl } : {}), projectName, ...(deps.publish !== undefined ? { publish: deps.publish } : {}) },
      notifyRefs: { projectId: row?.projectId ?? "", ticketId: job.ticketId, jobId: job.id },
      runner: deps.runner,
      ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
      summaryTimeoutMs: DEFAULT_SUMMARY_TIMEOUT_MS,
      logPrefix: "[analysis]",
    },
    "monthly",
    limitUsd,
    spentUsd,
  );
}

async function fail(db: Db, job: AiJob, error: string, log: string): Promise<"failed"> {
  await failJob(db, job.id, { error, log });
  return "failed";
}

async function comment(db: Db, ticketId: string, body: string): Promise<void> {
  await db.insert(comments).values({ ticketId, authorType: "ai", body });
}

async function providerLabel(db: Db, provider: ResolvedProvider | undefined): Promise<string> {
  if (!provider) return "auth storica";
  const [row] = await db.select({ label: aiProviders.label }).from(aiProviders).where(eq(aiProviders.id, provider.id));
  return row?.label ?? provider.kind;
}

/**
 * Cosa succede agli strumenti durante il run: gli host che la guardia ha
 * negato (solo il motivo, mai l'URL) e se il PRIMO WebSearch è tornato in
 * errore senza un limite (lo strumento non c'è per quell'account).
 */
/**
 * I testi di un WebSearch che non c'è o non è concesso per l'account: lo
 * STRUMENTO non disponibile (nominato) o il permesso non concesso. Tutto il
 * resto è transitorio, anche un «Service temporarily unavailable» (un 503):
 * verifica della review della 4b, A6.
 */
export const WEB_SEARCH_UNAVAILABLE =
  /\bweb ?search\b[^.\n]{0,40}\b(is )?not (available|enabled|supported|allowed)\b|\bricerca (web|sul web)\b[^.\n]{0,40}\bnon (è )?(disponibile|abilitata|consentita)\b|\b(haven't|have not|not been) granted\b|\bpermissions? to use\b|\bnon (hai |è stat[oa] )?concess/i;

export function toolWatch() {
  const denied: string[] = [];
  let firstSearch: { isError: boolean; text: string } | null = null;
  return {
    observe(event: AgentToolEvent): void {
      if (event.kind !== "result") return;
      if (event.name === "WebFetch" && event.isError && event.text.includes(GUARD_DENIED_PREFIX)) {
        const reason = event.text.slice(event.text.indexOf(GUARD_DENIED_PREFIX) + GUARD_DENIED_PREFIX.length).split("\n")[0]!.trim();
        denied.push(`[analysis] fetch negato dalla guardia: ${oneLine(reason)}`);
      }
      if (event.name === "WebSearch" && firstSearch === null) firstSearch = { isError: event.isError, text: event.text };
    },
    deniedLines: (): readonly string[] => denied,
    // Review A6: solo «strumento non disponibile o non concesso» ferma il lavoro; un errore
    // transitorio del primo WebSearch (rete, timeout) lascia proseguire il modello.
    webSearchUnavailable: (): boolean => firstSearch !== null && firstSearch.isError && WEB_SEARCH_UNAVAILABLE.test(firstSearch.text),
  };
}
