import {
  automationRules,
  backlogJobs,
  comments,
  projects,
  recordTicketStatusChange,
  tickets,
  type Db, ticketStatusSql, roleUpdate, openBlockerOf } from "@stubwise/db";
import { t } from "@stubwise/i18n";
import type { AgentSegmentLabel, TicketType } from "@stubwise/shared";
import { and, desc, eq, ne } from "drizzle-orm";
import {
  AgentRunError,
  AgentTimeoutError,
  type AgentRunner,
  type AgentRunUsage,
  type UsageTag,
} from "../agent/runner.js";
import type { ModelResolver } from "../agent/model-settings.js";
import {
  appendLog,
  completeJob,
  failJob,
  getJobLog,
  holdJob,
  markFixing,
  recordUsage,
  writeFailureSummary,
  type AiJob,
} from "../queue.js";
import type { ResolvedProvider } from "../providers/chain.js";
import { isLimitError, ProviderLimitError } from "../providers/limit.js";
import { getContentLanguage } from "../settings.js";
import { RunCancelRequestedError } from "./cancel.js";
import { recordRunCancelled, recordRunCancelledSafely } from "./job-outcomes.js";
import { notify, ticketUrl, type NotifyDeps } from "./notify.js";
import { generateFailureSummary } from "../summaries/failure-summary.js";
import { aiJobSession, sessionOption } from "../sessions/owners.js";
import { buildTriagePrompt, parseTriageDecision, type TriageDecision } from "./prompts.js";
import { NATIVE_TOOLS } from "../agent/native-tools.js";

/**
 * Default difensivo del gate quando manca la riga automation_rules del tipo
 * (non dovrebbe accadere: la migrazione seeda tutti i tipi). Conservativo
 * ma non bloccante: auto-fix attivo fino a effort medio, come per i bug.
 * ECCEZIONE: per il tipo `review` il fallback ha auto-fix SPENTO (anti-loop):
 * il ticket creato dall'automazione PR Review non deve innescare la pipeline
 * di fix nemmeno su un DB pre-seed.
 */
const DEFAULT_AUTOMATION_RULE = { autoFix: true, maxEffort: 3 } as const;

const defaultAutomationRuleFor = (type: TicketType): { autoFix: boolean; maxEffort: number } =>
  type === "review" ? { ...DEFAULT_AUTOMATION_RULE, autoFix: false } : DEFAULT_AUTOMATION_RULE;

/**
 * Fase 1 della pipeline: il triage. Economica (model haiku, pochi turni),
 * decide se vale la pena spendere quota sul fix: `fix` fa avanzare il job a
 * `fixing`, `skip` chiude il job con un commento AI sul ticket, `duplicate`
 * chiude il ticket come duplicato di uno recente.
 *
 * Il triage NON tocca il repository: ragiona solo su ticket + lista dei
 * ticket recenti. Per questo `workDir` è una directory vuota e innocua
 * (es. una tmpdir), non un worktree: anche se il modello provasse a leggere
 * o scrivere file, non troverebbe niente.
 */
/** Timeout di default del triage (2'). Esportato per l'invariante di staleness
 * verificata all'avvio del worker (vedi index.ts). Il triage può ritentare
 * una volta, quindi nel caso pessimo vale ~2× questo valore. */
export const DEFAULT_TRIAGE_TIMEOUT_MS = 120_000;

export interface TriageDeps extends NotifyDeps {
  db: Db;
  runner: AgentRunner;
  /** Modello per il triage (default "haiku": è la fase economica). */
  model?: string;
  /** Modello per operazione scelto dall'admin (`ai_model_settings`, design
   * 2026-10-21-modelli-e-consumi): risolto UNA volta per job, prima della
   * riga di log, e passato ai run con `modelLocked` — log e run concordano
   * per costruzione. Assente (test) = `model`. */
  models?: ModelResolver;
  /** Turni agentici massimi (default 10: il triage non deve esplorare). */
  maxTurns?: number;
  /** Timeout complessivo (default 120s). */
  timeoutMs?: number;
  /** Directory innocua (vuota) usata come cwd dell'agente. */
  workDir: string;
  /** Credenziale del provider AI selezionata per il job (catena, prima voce):
   * passata a ogni runner.run per l'iniezione dell'auth. Assente = auth storica
   * (env del container / OAuth del volume). */
  provider?: ResolvedProvider;
  /** Riassunto "in breve" del fallimento (fase 7, Task 9): false = nessun run,
   * `failure_summary` resta NULL. Default true (SUMMARIES_ENABLED), stesso
   * interruttore di `plan_summary`/`pr_summary`. */
  summariesEnabled?: boolean;
  /** Modello del run di riassunto (default: quello della PR review). */
  summaryModel?: string;
  /** Timeout del run di riassunto in ms (default DEFAULT_SUMMARY_TIMEOUT_MS). */
  summaryTimeoutMs?: number;
}

export type TriageOutcome =
  | "fixing"
  | "held"
  | "skipped"
  | "closed_duplicate"
  | "failed"
  /** Il provider AI ha risposto con un limite di rate/usage: il job NON è stato
   * chiuso (niente failJob), il chiamante (handler.ts) farà failover sulla
   * credenziale successiva o metterà il job in held se la catena è esaurita.
   * `text` è l'output dell'agente al limite (ora del reset per l'account). */
  | { kind: "limit"; text: string };

/** Quanti ticket recenti del progetto mostrare al modello per i duplicati. */
const RECENT_TICKETS_LIMIT = 30;

/** Tetto per gli output dell'agente accodati al log del job. */
const LOG_OUTPUT_MAX_CHARS = 4000;

/** Timeout del run di riassunto del fallimento (fase 7, Task 9). Stesso
 * valore di `pipeline/fix.ts`: un run di solo testo, senza tool, che gira
 * DOPO la notifica del fallimento — corto per non trattenere il worker. */
const DEFAULT_SUMMARY_TIMEOUT_MS = 120_000;

function truncateForLog(output: string): string {
  return output.length > LOG_OUTPUT_MAX_CHARS
    ? `${output.slice(0, LOG_OUTPUT_MAX_CHARS)}\n[output troncato]`
    : output;
}

type Ticket = typeof tickets.$inferSelect;

/**
 * Esegue il triage del job (già reclamato come `triaging`). Restituisce
 * l'esito; il job viene SEMPRE chiuso o fatto avanzare qui dentro, tranne
 * quando la ownership è persa (markFixing/completeJob false): in quel caso
 * non si sovrascrive nulla — il job è di un altro worker — e si restituisce
 * "failed" per dire al chiamante di fermarsi.
 */
export async function runTriage(deps: TriageDeps, job: AiJob): Promise<TriageOutcome> {
  const { db, runner, workDir } = deps;
  const envModel = deps.model ?? "haiku";
  const maxTurns = deps.maxTurns ?? 10;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TRIAGE_TIMEOUT_MS;

  // Lingua dei contenuti generati (prompt che chiede il `reason` nella lingua
  // d'istanza + commenti AI held/skip/duplicate), risolta UNA VOLTA per job.
  const lang = await getContentLanguage(db);
  // Sessione del job (vedi sessions/owners.ts): solo col runner in streaming,
  // fail-open. Nessun .env è materializzato al triage: nessun segreto.
  const sessionOpt = (label: AgentSegmentLabel) =>
    sessionOption(runner, () => aiJobSession(db, { id: job.id, ticketId: job.ticketId, startedAt: job.startedAt }, label));

  const [ticket] = await db.select().from(tickets).where(eq(tickets.id, job.ticketId));
  if (!ticket) {
    // Impossibile finché vale la FK (il job cade in cascata col ticket), ma
    // se succede il job va chiuso, non lasciato appeso.
    await failJob(db, job.id, {
      log: `[triage] ticket ${job.ticketId} non trovato`,
      error: "ticket del job non trovato",
    });
    return "failed";
  }

  // Contesto per le notifiche di QUESTA fase (best-effort, post-commit).
  const notifyDeps: NotifyDeps = {
    ...(deps.publicUrl !== undefined ? { publicUrl: deps.publicUrl } : {}),
    ...(deps.projectName !== undefined ? { projectName: deps.projectName } : {}),
    ...(deps.publish !== undefined ? { publish: deps.publish } : {}),
  };
  const url = await ticketUrl(deps.db, deps.publicUrl, ticket.id);
  const projectName = deps.projectName ?? "";
  /** Riferimenti comuni a TUTTE le notifiche di questa fase: il triage conosce
   * progetto, ticket e job del run, e li porta su ogni evento. */
  const notifyRefs = { projectId: ticket.projectId, ticketId: ticket.id, jobId: job.id };
  /**
   * Notifica job.failed best-effort dopo il failJob (stato già committato),
   * poi — SEMPRE DOPO — il riassunto del fallimento (fase 7, Task 9): stessa
   * forma di `pipeline/fix.ts`, vedi il docblock di
   * `summaries/failure-summary.ts` per il perché del disaccoppiamento.
   */
  const notifyFailed = async (error: string): Promise<void> => {
    await notify(
      notifyDeps,
      db,
      {
        kind: "job.failed",
        ticketNumber: ticket.number,
        ticketTitle: ticket.title,
        projectName,
        error,
        ticketUrl: url,
      },
      notifyRefs,
    );
    try {
      const log = await getJobLog(db, job.id);
      const summary = await generateFailureSummary(
        {
          runner: deps.runner,
          usage: { projectId: ticket.projectId, jobId: job.id, phase: "triage" },
          timeoutMs: deps.summaryTimeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS,
          ...(deps.summaryModel !== undefined ? { model: deps.summaryModel } : {}),
          ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
          ...(deps.summariesEnabled !== undefined ? { enabled: deps.summariesEnabled } : {}),
          ...(deps.summariesEnabled !== false ? await sessionOpt("failure_summary") : {}),
        },
        { lang, ticketTitle: ticket.title, error, log },
      );
      if (summary) await writeFailureSummary(db, job.id, summary);
    } catch {
      // Best-effort: vedi il docblock sopra.
    }
  };

  const recentTickets = await db
    .select({ number: tickets.number, title: tickets.title, status: ticketStatusSql })
    .from(tickets)
    .where(and(eq(tickets.projectId, ticket.projectId), ne(tickets.id, ticket.id)))
    .orderBy(desc(tickets.createdAt))
    .limit(RECENT_TICKETS_LIMIT);

  // Risolto UNA volta e PRIMA del log (revisione finale, Important 1): vale
  // per entrambi i tentativi, e il log nomina il modello che gira davvero.
  const model = (await deps.models?.resolve("triage", envModel)) ?? envModel;
  await appendLog(db, job.id, `[triage] avviato per il ticket #${ticket.number} (model ${model})`);

  const prompt = buildTriagePrompt({ ticket, recentTickets }, lang);

  // Un solo retry: se il modello non emette un JSON valido (o indica un
  // duplicato inesistente) si riprova una volta con lo stesso prompt, poi
  // il job fallisce con entrambi gli output nel log.
  const invalidOutputs: { output: string; exitCode: number }[] = [];
  let decision: TriageDecision | null = null;
  let duplicateOf: Ticket | null = null;
  // Consumi di OGNI tentativo che ha prodotto un risultato (output non
  // valido, decisione, limite), ciascuno col suo id di run (lo assegna il
  // TrackingAgentRunner: raggruppa le righe per-modello dello stesso run).
  // Prima si registrava solo l'ultimo, e il primo tentativo di un retry
  // spariva dal conteggio (revisione finale, Minor 3). I timeout/spawn falliti
  // lanciano senza risultato e non producono usage: nulla da registrare.
  const triageUsages: Array<{ usage: AgentRunUsage | undefined; runId: string | null }> = [];
  // Tag dei consumi: il triage è un writer storico, scrive le sue righe da sé
  // (`recordTriageUsage`) e chiede al decoratore di non registrarle — le due
  // strade insieme conterebbero il consumo due volte.
  const usageTag: UsageTag = {
    operation: "triage",
    projectId: ticket.projectId,
    jobId: job.id,
    phase: "triage",
    record: false,
    // Il modello l'ha già risolto il triage (sopra, prima del log).
    modelLocked: true,
  };
  // Una chiamata a recordUsage per tentativo (best-effort, non fa mai
  // fallire il job). Chiamata una volta sola per esito: limite o fine ciclo.
  const recordTriageUsage = async (): Promise<void> => {
    for (const { usage, runId } of triageUsages) {
      await recordUsage(db, {
        ...(usage !== undefined ? { usage } : {}),
        tag: usageTag,
        runId,
        providerId: deps.provider?.id ?? null,
      });
    }
  };

  // Gli output invalidi dei tentativi precedenti vanno SEMPRE nel log di
  // fallimento, anche quando è il retry a esplodere (timeout/spawn): sono
  // l'unico indizio per capire perché il primo tentativo non è bastato.
  // L'exit code accanto al tentativo distingue "il modello ha divagato"
  // (exit 0) da "il CLI è morto male" (exit non-zero).
  const renderInvalidOutputs = (): string =>
    invalidOutputs
      .map(
        (attempt, i) =>
          `[triage] output non valido (tentativo ${i + 1}, exit ${attempt.exitCode}):\n${truncateForLog(attempt.output)}`,
      )
      .join("\n");
  const invalidOutputsPrefix = (): string =>
    invalidOutputs.length > 0 ? `${renderInvalidOutputs()}\n` : "";

  for (let attempt = 1; attempt <= 2 && !decision; attempt++) {
    if (attempt > 1) {
      await appendLog(db, job.id, "[triage] output non valido, ritento una volta");
    }

    let output: string;
    let exitCode: number;
    try {
      const result = await runner.run({
        usage: usageTag,
        cwd: workDir,
        prompt,
        model,
        maxTurns,
        timeoutMs,
        // Solo testo (cwd vuota): nessun tool nativo (`native-tools.ts`).
        builtinTools: NATIVE_TOOLS.text,
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
        ...(await sessionOpt("triage")),
      });
      triageUsages.push({ usage: result.usage, runId: result.runId ?? null });
      // LIMITE di rate/usage (best-effort): il triage non ha effetti osservabili
      // (nessun repo, nessuna PR), quindi un limite a qualunque tentativo è
      // sicuro da gestire come failover. Si lancia ProviderLimitError, catturato
      // sotto, che torna "limit" SENZA chiudere il job: handler.ts proverà la
      // credenziale successiva o metterà il job in held.
      if (isLimitError(result)) {
        throw new ProviderLimitError(result.output);
      }
      output = result.output;
      exitCode = result.exitCode;
    } catch (err) {
      if (err instanceof RunCancelRequestedError) {
        // «Annulla il lavoro» durante il triage (area 3, 3b.1-bis): skipped,
        // non failed; nessun repo toccato. Lo stesso commento del fix.
        await recordTriageUsage();
        const closed = await completeJob(db, job.id, {
          status: "skipped",
          log: `${invalidOutputsPrefix()}[triage] lavoro annullato da una persona`,
        });
        if (closed) {
          await recordRunCancelled(db, { ticketId: job.ticketId, jobId: job.id, kind: "fix", lang }).catch(() => undefined);
        }
        return "skipped";
      }
      if (err instanceof ProviderLimitError) {
        // Best-effort i consumi del run-limite prima di propagare: l'agente può
        // aver speso qualcosa prima di sbattere sul limite.
        await recordTriageUsage();
        await appendLog(db, job.id, "[triage] provider AI al limite di rate/usage: failover");
        return { kind: "limit", text: err.agentOutput };
      }
      if (err instanceof AgentTimeoutError) {
        // I tentativi PRECEDENTI (output non valido) hanno speso: si registrano
        // anche qui, prima di chiudere il job.
        await recordTriageUsage();
        const message = `triage interrotto per timeout dopo ${err.timeoutMs}ms`;
        await failJob(db, job.id, {
          log: `${invalidOutputsPrefix()}[triage] output parziale prima del timeout:\n${truncateForLog(err.partialOutput)}`,
          error: message,
        });
        await notifyFailed(message);
        return "failed";
      }
      if (err instanceof AgentRunError) {
        await recordTriageUsage();
        await failJob(db, job.id, {
          log: `${invalidOutputsPrefix()}[triage] agente non eseguibile: ${err.message}`,
          error: err.message,
        });
        await notifyFailed(err.message);
        return "failed";
      }
      throw err;
    }

    const parsed = parseTriageDecision(output);
    if (!parsed) {
      invalidOutputs.push({ output, exitCode });
      continue;
    }

    if (parsed.decision === "duplicate") {
      // Il numero indicato deve esistere nel progetto e non essere il
      // ticket stesso: altrimenti il modello ha allucinato, è output
      // invalido come un JSON malformato (stesso percorso di retry).
      // La lookup è volutamente su TUTTO il progetto, non ristretta alla
      // lista dei recenti mostrata nel prompt: un duplicato vero resta
      // valido anche se più vecchio dei 30 ticket elencati.
      const [target] = await db
        .select()
        .from(tickets)
        .where(
          and(
            eq(tickets.projectId, ticket.projectId),
            eq(tickets.number, parsed.of),
            ne(tickets.id, ticket.id),
          ),
        );
      if (!target) {
        invalidOutputs.push({ output, exitCode });
        continue;
      }
      duplicateOf = target;
    }

    decision = parsed;
  }

  // Consumi del triage (best-effort): tutti i tentativi, qualunque sia poi
  // l'esito della decisione. Non fa mai fallire il job.
  await recordTriageUsage();

  if (!decision) {
    await failJob(db, job.id, { log: renderInvalidOutputs(), error: "triage output non valido" });
    await notifyFailed("triage output non valido");
    return "failed";
  }

  // SEMPRE, prima di agire sulla decisione: il triage ha (ri)validato il tipo
  // e stimato l'effort, e questi vanno salvati sul ticket a prescindere
  // dall'esito (fix/skip/duplicate). Il tipo può cambiare rispetto a quello in
  // ingresso (un "bug" riclassificato "feature"), ed è il tipo riclassificato
  // a guidare il gate di automazione qui sotto.
  await db
    .update(tickets)
    .set({ type: decision.type, effort: decision.effort })
    .where(eq(tickets.id, ticket.id));

  // DEVIAZIONE BACKLOG: se il triage (ri)classifica il ticket come feedback o
  // feature e il progetto ha il backlog di discovery abilitato, il ticket NON
  // entra nella pipeline di fix — si accoda un intake nel backlog e il job di fix
  // si chiude `skipped`. Il ticket verrà chiuso dall'intake (a dedup/generazione
  // riuscita), non qui, così un intake fallito lo lascia aperto (fail-safe). Lo
  // stesso helper server (maybeEnqueueBacklogIntake) devia i ticket ALL'INGRESSO;
  // questo copre il caso in cui è il triage a scoprire il tipo (es. un "bug"
  // riclassificato "feature"). L'avvio MANUALE scavalca (un umano ha deciso di
  // lanciare il fix), coerente col gate di automazione.
  if ((decision.type === "feedback" || decision.type === "feature") && !job.manualTrigger) {
    const [project] = await db
      .select({ backlogEnabled: projects.backlogEnabled })
      .from(projects)
      .where(eq(projects.id, ticket.projectId));
    if (project?.backlogEnabled) {
      // Intake + commento in transazione (deviazione e spiegazione atomiche);
      // completeJob è il commit point separato come gli altri esiti del triage.
      await db.transaction(async (tx) => {
        await tx.insert(backlogJobs).values({
          projectId: ticket.projectId,
          kind: "intake",
          payload: { ticketId: ticket.id },
        });
        await tx.insert(comments).values({
          ticketId: ticket.id,
          authorType: "ai",
          body: t(lang, "comment.backlogDeviated", { type: decision.type }),
        });
      });
      const skipped = await completeJob(db, job.id, {
        status: "skipped",
        log: `[triage] tipo ${decision.type}: deviato al backlog di discovery, job saltato`,
      });
      if (!skipped) {
        await appendLog(db, job.id, "[triage] ownership persa dopo la deviazione al backlog");
      }
      return "skipped";
    }
  }

  switch (decision.decision) {
    case "fix": {
      await appendLog(db, job.id, "[triage] decisione: fix");

      // Gate di automazione: per il tipo riclassificato, l'auto-fix parte solo
      // se la regola lo consente E l'effort è entro la soglia. L'avvio manuale
      // (manualTrigger) scavalca il gate: un umano ha già deciso di lanciare.
      const [rule] = await db
        .select({ autoFix: automationRules.autoFix, maxEffort: automationRules.maxEffort })
        .from(automationRules)
        .where(eq(automationRules.type, decision.type));
      const effectiveRule = rule ?? defaultAutomationRuleFor(decision.type);
      const allowAuto = effectiveRule.autoFix && decision.effort <= effectiveRule.maxEffort;

      if (job.manualTrigger || allowAuto) {
        const owned = await markFixing(db, job.id);
        if (!owned) {
          // Ownership persa (job requeued e reclamato altrove): non si tocca
          // più nulla, l'altro worker procede. Solo una riga di log (append,
          // non sovrascrive) per spiegare cosa è successo.
          await appendLog(db, job.id, "[triage] ownership persa, mi fermo senza toccare il job");
          return "failed";
        }
        return "fixing";
      }

      // HOLD: il gate non consente l'auto-fix. Il job resta in attesa di un
      // avvio manuale; il ticket torna "triaged" (triagiato ma non in fix) e
      // un commento AI spiega il perché. Il commento sta in transazione con la
      // chiusura del ticket; holdJob è il commit point separato (come gli
      // altri esiti): se la ownership è persa il commento resta, accettabile.
      const effortLabel = t(lang, `effort.${decision.effort}`);
      await db.transaction(async (tx) => {
        await tx.insert(comments).values({
          ticketId: ticket.id,
          authorType: "ai",
          body: t(lang, "comment.triageHeld", {
            type: decision.type,
            effortLabel,
            effort: decision.effort,
            threshold: effectiveRule.maxEffort,
          }),
        });
        const [before] = await tx
          .select({ status: ticketStatusSql })
          .from(tickets)
          .where(eq(tickets.id, ticket.id));
        const [reached] = await tx
          .update(tickets)
          .set(roleUpdate("triaged"))
          .where(eq(tickets.id, ticket.id))
          .returning({ status: ticketStatusSql });
        // Audit della transizione: actorId null, il triage non è una persona.
        if (before) {
          await recordTicketStatusChange(tx, {
            ticketId: ticket.id,
            from: before.status,
            to: reached?.status ?? "triaged",
            actorId: null,
          });
        }
      });
      const held = await holdJob(db, job.id, {
        log: `[triage] decisione: fix, ma automazione in attesa (tipo=${decision.type}, effort=${decision.effort}/5, soglia=${effectiveRule.maxEffort}, auto-fix=${effectiveRule.autoFix})`,
        // "other": gate di automazione (auto-fix off o effort sopra soglia),
        // serve un avvio umano — non è né un limite né un budget.
        heldReason: "other",
      });
      if (held === "cancelled") {
        // «Annulla il lavoro» durante il triage (review dell'area 3, punto 2):
        // chiuso skipped invece di fermarsi sul gate dell'automazione.
        await recordRunCancelledSafely(db, { ticketId: job.ticketId, jobId: job.id, kind: "fix", lang });
        return "skipped";
      }
      if (held === "lost") {
        await appendLog(db, job.id, "[triage] ownership persa dopo il hold");
      }
      // Notifica job.held best-effort, DOPO holdJob (stato committato). Il tipo
      // è quello riclassificato dal triage.
      await notify(
        notifyDeps,
        db,
        {
          kind: "job.held",
          ticketNumber: ticket.number,
          ticketTitle: ticket.title,
          projectName,
          type: decision.type,
          effort: decision.effort,
          ticketUrl: url,
        },
        notifyRefs,
      );
      return "held";
    }

    case "skip": {
      // Commento AI in transazione (qui è una scrittura sola, ma tiene la
      // forma uniforme col caso duplicate); completeJob è il commit point
      // separato: se restituisce false (ownership persa) il commento resta,
      // accettabile — è informazione vera comunque.
      await db.transaction(async (tx) => {
        await tx.insert(comments).values({
          ticketId: ticket.id,
          authorType: "ai",
          body: t(lang, "comment.triageSkip", { reason: decision.reason }),
        });
      });
      const closed = await completeJob(db, job.id, {
        status: "skipped",
        log: `[triage] decisione: skip — ${decision.reason}`,
      });
      if (!closed) {
        await appendLog(db, job.id, "[triage] ownership persa dopo il commento di skip");
      }
      return "skipped";
    }

    case "duplicate": {
      // duplicateOf è sempre valorizzato qui (validato nel loop sopra).
      const target = duplicateOf as Ticket;
      // Commento + chiusura del ticket nella stessa transazione: o il
      // ticket risulta chiuso CON la spiegazione, o niente. Sviluppo prodotti, fetta 2 (review
      // della #220, B5): PRIMA si guarda il blocco vero; con un bloccante
      // aperto il duplicato resta aperto, senza il commento «duplicato di»,
      // e lo dice il log del job col motivo.
      const blocked = await db.transaction(async (tx) => {
        const blocker = await openBlockerOf(tx, ticket.id);
        if (blocker) return blocker;
        const [before] = await tx
          .select({ status: ticketStatusSql })
          .from(tickets)
          .where(eq(tickets.id, ticket.id));
        const [reached] = await tx
          .update(tickets)
          .set(roleUpdate("closed"))
          .where(eq(tickets.id, ticket.id))
          .returning({ status: ticketStatusSql });
        if (before) {
          await recordTicketStatusChange(tx, {
            ticketId: ticket.id,
            from: before.status,
            to: reached?.status ?? "closed",
            actorId: null,
          });
        }
        await tx.insert(comments).values({
          ticketId: ticket.id,
          authorType: "ai",
          body: t(lang, "comment.triageDuplicate", { number: target.number, title: target.title }),
        });
        return null;
      });
      const closed = await completeJob(db, job.id, {
        status: "skipped",
        log: blocked
          ? `[triage] decisione: duplicato di #${target.number}, ma il ticket ha un bloccante aperto (${blocked.blockerId}) e resta aperto`
          : `[triage] decisione: duplicato di #${target.number}, ticket chiuso`,
      });
      if (!closed) {
        await appendLog(db, job.id, "[triage] ownership persa dopo la chiusura del duplicato");
      }
      return "closed_duplicate";
    }
  }
}
