import {
  agentQuestions,
  automationRules,
  comments,
  decrypt,
  gitAccounts,
  monthlyCostUsd,
  projects,
  recordTicketStatusChange,
  repositories,
  ticketCostUsd,
  ticketRepositories,
  tickets,
  type Db, ticketStatusSql, roleUpdate, allowBlockedTransitions } from "@stubwise/db";
import { getProvider, parsePrNumberFromUrl, type GitProvider } from "@stubwise/git";
import { t, type Language } from "@stubwise/i18n";
import { prHasOpenCorrection, promotePendingForTicket } from "@stubwise/notifications";
import type { AgentSegmentLabel, GitProviderKind } from "@stubwise/shared";
import { and, asc, count, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { execa } from "execa";
import { rm } from "node:fs/promises";
import { z } from "zod";
import {
  AgentRunCancelledError,
  AgentRunError,
  AgentTimeoutError,
  type AgentRunner,
  type AgentRunResult,
  type AgentRunUsage,
  type UsageTag,
} from "../agent/runner.js";
import type { ModelResolver } from "../agent/model-settings.js";
import { aiJobSession, envSecretsOf, sessionOption } from "../sessions/owners.js";
import { mirrorSlug, MirrorManager, type MirrorProject } from "../git/mirrors.js";
import { GRAPHIFY_AGENT_ALLOWED_TOOLS, resolveRepoGraphJson } from "../graph/agent-hint.js";
import type { ResolvedProvider } from "../providers/chain.js";
import { isLimitError, ProviderLimitError } from "../providers/limit.js";
import { generatePlanSummary } from "../summaries/plan-summary.js";
import { openRunPlugins } from "../plugins/materialize-run.js";
import {
  appendLog,
  clearCliSessionId,
  completeJob,
  failJob,
  parkForInput,
  parkForPlanApproval,
  recordUsage,
  touchJob,
  type AiJob,
} from "../queue.js";
import { enqueuePrReviewNow, type EnqueuePrReviewNowInput } from "../review/enqueue.js";
import { getContentLanguage } from "../settings.js";
import {
  DEFAULT_AGENT_QUESTION_MAX_ROUNDS,
  askUserServerPath,
  buildAskUserRunConfig,
  readAskUserQuestion,
  type AskUserPayload,
} from "./ask-user.js";
import { notify, ticketUrl, type NotifyDeps } from "./notify.js";
import { assertNotCancelled, RunCancelRequestedError } from "./cancel.js";
import {
  buildFixExecutePrompt,
  buildFixPlanContinuePrompt,
  buildFixPlanPrompt,
  buildFixPrompt,
  buildFixRepairPrompt,
  planHasRequiredShape,
  REPORT_FILENAME,
  toSingleLine,
} from "./prompts.js";
import { resolveInstallCommand } from "./install-command.js";
import { resolveTestCommand, type TestCommand } from "./test-command.js";
import {
  loadProjectEnvFiles,
  materializeEnvFiles,
  type LoadedEnvFile,
} from "./env-files.js";
import { computeReleaseRisk } from "./release-risk.js";
import { NATIVE_TOOLS, nativeToolsWith } from "../agent/native-tools.js";
import {
  checkBudgetsBeforeRun,
  DEFAULT_SUMMARY_TIMEOUT_MS,
  holdForBudget,
  notifyJobFailed,
  recordAgentStopExpired,
  recordRunCancelled,
  recordRunCancelledSafely,
  type JobOutcomeContext,
} from "./job-outcomes.js";
import {
  AgentExitError,
  BudgetExceededError,
  NoChangesError,
  SelfRepairFailedError,
  commitAsStubwise,
  gitIn,
  materializeEnvAndInstall,
  newRepoState,
  readAndRemoveReport,
  runSelfRepairLoop,
  truncateForLog,
  type RepoState,
  type RepoStepsDeps,
  type TestRunResult,
} from "./repo-steps.js";

/**
 * La pianificazione ha ricevuto un intervento del maintainer e il suo output
 * non ha la forma del piano (vedi `assertPlanNotReplaced` in runFix): il
 * messaggio è il template i18n `fix.planReplacedByIntervention`, l'output
 * resta solo nel log del job.
 */
class PlanReplacedByInterventionError extends Error {
  constructor(
    message: string,
    readonly agentOutput: string,
  ) {
    super(message);
    this.name = "PlanReplacedByInterventionError";
  }
}

/**
 * Fase 2 della pipeline: il fix, PER PROGETTO (Fase 3). Il job è già in stato
 * `fixing` (markFixing dal triage). L'agente lavora alla RADICE di una cartella
 * progetto che contiene un worktree per OGNI repo del progetto (sottocartelle,
 * come in un monorepo), tutti sul branch `stubwise/ticket-<numero>` (numero di
 * progetto). L'agente decide da sé quali repo toccare; il worker (NON l'agente)
 * committa i repo modificati con autore `Stubwise AI <ai@stubwise>`, pusha il
 * branch e apre UNA PR per repo modificato (report come corpo), inserisce una riga
 * `ticket_repositories` per ciascuna e porta il ticket in `in_review`. Un progetto
 * a 1 repo degrada naturalmente al comportamento storico (una PR, una riga).
 *
 * SERIALIZZAZIONE PER PROGETTO (requisito review): runFix non si difende da un
 * secondo runFix CONCORRENTE sullo stesso progetto — il `fetch --prune` di
 * ensureMirror cancellerebbe i ref stubwise/* non ancora pushati dell'altro job
 * (vedi docblock di mirrors.ts). runFix è progettato per essere chiamato
 * SERIALMENTE per progetto: è il wiring del worker (handler.ts) a garantirlo con
 * una catena di promise per projectId; progetti diversi procedono in parallelo
 * senza rischi (mirror e ref indipendenti).
 *
 * Permessi dell'agente (requisito review): in headless `--permission-mode
 * acceptEdits` consente le modifiche ai file ma NEGA Bash, mentre il prompt
 * di fix chiede di ESEGUIRE i test esistenti. Per questo si passa
 * `allowedTools` al runner con i pattern dei comandi di test più comuni
 * (default qui sotto, configurabile via deps): tutto il resto di Bash resta
 * negato, l'agente non può fare `git push` né altro.
 */

/** Tool extra consentiti all'agente di fix oltre ad acceptEdits: SOLO i
 * comandi di test più comuni. Configurabile via FixDeps.allowedTools. */
export const DEFAULT_FIX_ALLOWED_TOOLS = [
  "Bash(npm test:*)",
  "Bash(npm run test:*)",
  "Bash(pnpm test:*)",
  "Bash(pnpm run test:*)",
  "Bash(npx vitest:*)",
  "Bash(npx jest:*)",
];

/** Timeout di default del fix (30'): la fase lunga. Esportato per l'invariante
 * di staleness verificata all'avvio del worker (vedi index.ts). */
export const DEFAULT_FIX_TIMEOUT_MS = 1_800_000;

/** Timeout di default del run di PIANIFICAZIONE (10'): sola analisi, più corto
 * del fix. Esportato per l'invariante di staleness (vedi index.ts), che con il
 * fix in due fasi conta plan + execute invece di 2× execute. */
export const DEFAULT_FIX_PLAN_TIMEOUT_MS = 600_000;

/** Turni di default del run di pianificazione: meno del fix (sola analisi). */
const DEFAULT_PLAN_MAX_TURNS = 40;

/** RE-tentativi di default del loop di self-repair (Task 5): dopo il run di
 * esecuzione iniziale, fino a N riparazioni con feedback dei test. 0 =
 * disattivato. Esportato per l'invariante di staleness (vedi index.ts). */
export const DEFAULT_SELF_REPAIR_MAX_ATTEMPTS = 2;

/** Timeout di default di OGNI esecuzione del comando di test nel self-repair
 * (5'). Esportato per l'invariante di staleness (vedi index.ts). */
export const DEFAULT_SELF_REPAIR_TEST_TIMEOUT_MS = 300_000;

/** Timeout di default dell'install delle dipendenze nel worktree (10'):
 * l'install di un repo grande può essere lento. Tenuto in sync con
 * `installTimeoutMs` del WorkerConfig (vedi invariante di staleness). */
export const DEFAULT_INSTALL_TIMEOUT_MS = 600_000;

/** Output del comando di test eseguito dal worker: vive in repo-steps.ts,
 * ri-esportato per i chiamanti storici. */
export type { TestRunResult };

/** Tetto per l'output del comando di test (stdout+stderr) catturato: i runner
 * possono produrre log enormi; per la riparazione e il log bastano i primi
 * caratteri. */
const TEST_RUN_OUTPUT_MAX_CHARS = 16_000;

/**
 * Esegue un comando nel worktree catturandone l'output (helper condivisa dai
 * default iniettabili di FixDeps per test e install). Un exit non-zero NON è un
 * errore (reject:false): per i test è il segnale che sono rossi, per l'install
 * è un dato che il chiamante logga e con cui prosegue; in entrambi i casi è il
 * chiamante a decidere. stdout+stderr combinati e troncati a
 * TEST_RUN_OUTPUT_MAX_CHARS per non gonfiare prompt/log. Eredita l'env del
 * worker (NON l'env ristretto dell'agente): l'install ha bisogno dell'ambiente
 * reale del container (PATH, registri, ecc.).
 *
 * UNICA eccezione: NODE_ENV viene NEUTRALIZZATO per il sottoprocesso. L'immagine
 * runtime del worker ha NODE_ENV=production (apps/worker/Dockerfile), giusto per
 * il worker stesso; ma install e test del repo TARGET devono girare come un
 * normale checkout di CI. Sotto NODE_ENV=production tutti i package manager
 * OMETTONO le devDependencies (npm ci/install, pnpm == --prod, yarn): i runner di
 * test (vitest/jest) SONO devDependencies, quindi l'install riuscirebbe ma il
 * binario di test mancherebbe (exit 127 "vitest: not found"). execa ha
 * extendEnv:true di default (eredita process.env); passare NODE_ENV: undefined
 * RIMUOVE la chiave per il figlio (verificato dal test: il figlio vede UNSET),
 * lasciando intatto il resto dell'env reale del container. */
async function runCommandCaptured(
  cmd: TestCommand,
  dir: string,
  timeoutMs: number,
  extraEnv: Record<string, string> = {},
): Promise<TestRunResult> {
  const result = await execa(cmd.cmd, cmd.args, {
    cwd: dir,
    timeout: timeoutMs,
    reject: false,
    all: true,
    // Le variabili d'ambiente del progetto (extraEnv) sono iniettate per
    // install/test; NODE_ENV resta PER ULTIMO così la neutralizzazione (vedi
    // sopra) non è sovrascrivibile dalle var utente.
    env: { ...extraEnv, NODE_ENV: undefined },
  });
  const combined = result.all ?? `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const output =
    combined.length > TEST_RUN_OUTPUT_MAX_CHARS
      ? `${combined.slice(0, TEST_RUN_OUTPUT_MAX_CHARS)}\n[output troncato]`
      : combined;
  return { exitCode: result.exitCode ?? 1, output };
}

/**
 * Esegue il comando di test nel worktree (default iniettabile di FixDeps). Un
 * exit non-zero NON è un errore: è il segnale che i test sono rossi (reject:
 * false). Delega a runCommandCaptured (stdout+stderr combinati e troncati). */
export async function defaultRunTestCommand(
  cmd: TestCommand,
  dir: string,
  timeoutMs: number,
  extraEnv: Record<string, string> = {},
): Promise<TestRunResult> {
  return runCommandCaptured(cmd, dir, timeoutMs, extraEnv);
}

/**
 * Esegue l'install delle dipendenze nel worktree (default iniettabile di
 * FixDeps), speculare a defaultRunTestCommand. Un exit non-zero NON è un errore
 * (reject:false): è un dato che il chiamante logga e con cui prosegue comunque.
 * Delega a runCommandCaptured, che eredita l'env del worker (NON l'env ristretto
 * dell'agente: l'install ha bisogno dell'ambiente reale del container) e tronca
 * l'output per non gonfiare il log. */
export async function defaultRunInstallCommand(
  cmd: TestCommand,
  dir: string,
  timeoutMs: number,
  extraEnv: Record<string, string> = {},
): Promise<TestRunResult> {
  return runCommandCaptured(cmd, dir, timeoutMs, extraEnv);
}

export interface FixDeps extends NotifyDeps {
  db: Db;
  runner: AgentRunner;
  /**
   * «Annulla il lavoro» in esecuzione (area 3, 3b.1-bis, `pipeline/cancel.ts`):
   * il segnale del job. Il runner lo riceve già avvolto (`withCancelSignal`);
   * qui serve al controllo fra i passi, prima di commit e push.
   */
  cancelSignal?: AbortSignal;
  mirrors: MirrorManager;
  /** Chiave AES-256 per decifrare projects.encryptedCredentials. */
  encryptionKey: Buffer;
  /** Iniettabile nei test: provider FINTO senza HTTP. Default: getProvider. */
  getProviderFn?: (kind: GitProviderKind) => Pick<GitProvider, "openPullRequest">;
  /** Modello per il fix monolitico (FIX_TWO_PHASE=false); omesso = default del
   * CLI. Nel percorso a due fasi i modelli sono planModel/executeModel. */
  model?: string;
  /** Fix in DUE FASI: pianificazione (planModel, read-only) + esecuzione
   * (executeModel). Default true. */
  twoPhase?: boolean;
  /** Modello del run di pianificazione (forte, read-only; default "opus"). */
  planModel?: string;
  /** Modello del run di esecuzione (economico; default "sonnet"). */
  executeModel?: string;
  /** Modello per operazione scelto dall'admin (`ai_model_settings`, design
   * 2026-10-21-modelli-e-consumi). Il fix — e la correzione, che riusa questi
   * deps — lo risolve UNA volta per job, PRIMA della riga di log, e passa il
   * modello risolto ai run con `modelLocked`: log e run concordano per
   * costruzione. Assente (test) = i modelli qui sopra. */
  models?: ModelResolver;
  /** Timeout del run di pianificazione (default 10 minuti). */
  planTimeoutMs?: number;
  /** Riassunto "in breve" del piano (fase 5): false = nessun run, la colonna
   * `plan_summary` resta NULL. Default true (SUMMARIES_ENABLED). */
  summariesEnabled?: boolean;
  /** Modello del run di riassunto (default: quello della PR review). */
  summaryModel?: string;
  /** Timeout del run di riassunto in ms (default DEFAULT_SUMMARY_TIMEOUT_MS). */
  summaryTimeoutMs?: number;
  /** Turni agentici massimi del run di esecuzione/fix (default 80). */
  maxTurns?: number;
  /** Timeout complessivo del run di esecuzione/fix (default 30 minuti). */
  timeoutMs?: number;
  /** Override dei tool extra consentiti (default DEFAULT_FIX_ALLOWED_TOOLS). */
  allowedTools?: string[];
  /** Radice del volume dei knowledge graph (GRAPHS_DIR): quando presente, i
   * repo con un grafo costruito ricevono nel prompt il blocco CODE GRAPH e
   * nell'allowlist i comandi read-only di graphify. Assente nei test legacy. */
  graphsDir?: string;
  /** Intervallo dell'heartbeat in ms (default HEARTBEAT_INTERVAL_MS).
   * Iniettabile nei test per verificare il bump senza attendere 60s. */
  heartbeatIntervalMs?: number;
  /** Loop di self-repair: RE-tentativi massimi dopo il run di esecuzione
   * iniziale (default 2; 0 = disattivato). Vedi DEFAULT_SELF_REPAIR_MAX_ATTEMPTS. */
  selfRepairMaxAttempts?: number;
  /** Timeout di ogni esecuzione del comando di test nel self-repair (default
   * 300000 = 5'). */
  testTimeoutMs?: number;
  /** Risolve il comando di test del repo nel worktree (iniettabile nei test).
   * Default: resolveTestCommand da ./test-command.js. */
  resolveTestCommandFn?: (
    project: { testCommand: string | null },
    dir: string,
  ) => Promise<TestCommand | null>;
  /** Esegue il comando di test nel worktree (iniettabile nei test). Default:
   * spawn con execa (reject:false). extraEnv = variabili d'ambiente del progetto
   * iniettate nel sottoprocesso (NODE_ENV resta neutralizzato). */
  runTestCommand?: (
    cmd: TestCommand,
    dir: string,
    timeoutMs: number,
    extraEnv?: Record<string, string>,
  ) => Promise<TestRunResult>;
  /** Risolve il comando di install del repo nel worktree (iniettabile nei
   * test). Default: resolveInstallCommand da ./install-command.js. */
  resolveInstallCommandFn?: (
    project: { installCommand: string | null },
    dir: string,
  ) => Promise<TestCommand | null>;
  /** Esegue l'install delle dipendenze nel worktree (iniettabile nei test).
   * Default: spawn con execa (reject:false). extraEnv = variabili d'ambiente del
   * progetto iniettate nel sottoprocesso (NODE_ENV resta neutralizzato). */
  runInstallCommand?: (
    cmd: TestCommand,
    dir: string,
    timeoutMs: number,
    extraEnv?: Record<string, string>,
  ) => Promise<TestRunResult>;
  /** Timeout dell'install delle dipendenze (default 600000 = 10'). */
  installTimeoutMs?: number;
  /** Carica i file d'ambiente del repository decifrati (iniettabile nei test).
   * Default: loadProjectEnvFiles da ./env-files.js. `environment` è fisso su
   * "test": la pipeline di fix non materializza MAI staging/produzione
   * (l'invariante della fase 8, vedi il docblock di loadProjectEnvFiles). */
  loadEnvFilesFn?: (
    db: Db,
    repositoryId: string,
    encryptionKey: Buffer,
    environment: "test",
  ) => Promise<LoadedEnvFile[]>;
  /** Materializza i file d'ambiente nel worktree e costruisce la mappa env
   * (iniettabile nei test). Default: materializeEnvFiles da ./env-files.js. */
  materializeEnvFilesFn?: (
    dir: string,
    files: LoadedEnvFile[],
  ) => Promise<{ writtenPaths: string[]; env: Record<string, string> }>;
  /** Costo USD storico già registrato per il ticket (iniettabile nei test;
   * default ticketCostUsd da @stubwise/db). Usato dai controlli di budget. */
  ticketCostUsdFn?: (db: Db, ticketId: string) => Promise<number>;
  /** Costo USD del mese corrente d'istanza (iniettabile nei test; default
   * monthlyCostUsd da @stubwise/db). Usato dal controllo di budget mensile. */
  monthlyCostUsdFn?: (db: Db) => Promise<number>;
  /** Credenziale del provider AI selezionata per il job (catena, prima voce):
   * passata a ogni runner.run (plan/execute/repair) per l'iniezione dell'auth.
   * Assente = auth storica (env del container / OAuth del volume). */
  provider?: ResolvedProvider;
  /** Entry del server MCP `ask_user` da lanciare con `node` (iniettabile nei
   * test). Default: risolta accanto al modulo (vedi ./ask-user.ts). Se il file
   * non esiste il tool viene DISATTIVATO con una riga nel log del job. */
  askUserServerPath?: string;
  /** Tetto di round di domanda per job: in esercizio arriva dalla env
   * `AGENT_QUESTION_MAX_ROUNDS` (config del worker); omesso, vale il default di
   * ./ask-user.ts (5). */
  questionMaxRounds?: number;
  /** Radice del volume dei plugin del registro d'istanza (`PLUGINS_DIR`):
   * quando presente, i plugin abilitati sul progetto vengono copiati filtrati
   * nella dir temporanea del run e passati a TUTTI i suoi run (plan, ripresa,
   * esecuzione, self-repair). Assente = nessun plugin, argv storico. */
  pluginsDir?: string;
}

export type FixOutcome =
  | "pr_opened"
  | "failed"
  | "awaiting_approval"
  /** La pianificazione si è fermata su una domanda all'umano: il job è
   * parcheggiato in `awaiting_input` (NON chiuso) e riprenderà dalla risposta.
   * Come "awaiting_approval" per il chiamante: nessun failover, niente retry. */
  | "awaiting_input"
  | "held"
  /** Un maintainer ha fermato l'agente («Ferma» senza testo) e la pausa è
   * scaduta: job chiuso `skipped`, niente PR, nessuna notifica di fallimento. */
  | "skipped"
  /** Il provider AI ha risposto con un limite di rate/usage PRIMA di qualunque
   * effetto osservabile (push/PR): il job NON è stato chiuso (niente failJob),
   * il chiamante (handler.ts) farà failover sulla credenziale successiva o
   * metterà il job in held se la catena è esaurita. `text` è l'output
   * dell'agente al limite: l'handler ci legge l'ora del reset per marcare
   * l'account (markProviderLimited). */
  | { kind: "limit"; text: string };

/** Modalità di esecuzione del fix, risolta PRIMA di toccare il repo. */
type FixMode = "full" | "plan-only" | "execute-only";

/** Riga `tickets` (campi usati per risolvere la modalità). */
type Ticket = typeof tickets.$inferSelect;

/** Esito di {@link resolveFixMode}: la modalità e, ortogonale, la ripresa. */
interface ResolvedFixMode {
  mode: FixMode;
  /**
   * Il job sta RIPRENDENDO una pianificazione interrotta da una domanda
   * (`resume_mode='plan_continue'`), non iniziandone una nuova.
   */
  planContinue: boolean;
}

/**
 * Risolve la modalità del fix dal job e dalle regole di automazione del tipo
 * del ticket:
 * - `execute-only`: il piano è già stato approvato (resumeMode="execute" con un
 *   planText): si salta la pianificazione e si esegue direttamente dal piano.
 * - `plan-only`: il job porta il gate `plan_approval_required` (chiesto da un
 *   operatore, o nato da una proposta del pulse — vedi sotto) OPPURE per il
 *   tipo del ticket è impostata una soglia di approvazione del piano
 *   (`plan_approval_min_effort`) e l'effort stimato la raggiunge: si pianifica
 *   e ci si ferma in attesa dell'ok umano.
 * - `full`: comportamento storico (plan + execute in fila).
 *
 * NOTA: il gate di approvazione del piano è ORTOGONALE a `manualTrigger`. Un
 * avvio a mano NON aggira l'approvazione: un fix rischioso (effort alto,
 * chiesto da un operatore, o accettato da una proposta) deve comunque proporre
 * un piano e attendere l'ok umano prima di toccare il codice.
 *
 * `plan_continue` (la ripresa da una risposta umana) NON è una quarta modalità:
 * è un ASSE ORTOGONALE, e per questo non compare nei rami qui sotto. Passa
 * "prima del gate" nel senso che non ne AGGIUNGE uno — ma non ne toglie
 * nemmeno: dopo la risposta il run riprende il REGIME CHE AVEVA, cioè prosegue
 * esattamente come sarebbe proseguito se la domanda non fosse mai stata posta.
 * Un run `plan-only` (gate sul job, o effort sopra soglia) torna in
 * `awaiting_plan_approval`; un run `full` (maintainer, nessuna soglia) prosegue
 * con l'esecuzione. Introdurre un'approvazione solo perché è stata posta una
 * domanda darebbe a quel run un gate che non avrebbe mai avuto — e il regime si
 * ricalcola da sé, perché dipende da `planApprovalRequired` (persistito sul
 * job) e dalla soglia del tipo, entrambi invariati fra la domanda e la
 * risposta. Il ramo `execute-only` non può scattare su un job in ripresa
 * (`resumeMode` è `plan_continue`, non `execute`), quindi l'ordine dei rami
 * resta quello di sempre.
 *
 * QUESTA è la funzione da aggiornare quando si aggiunge un valore all'enum
 * `resume_mode`: il handler manda al fix ogni job con un resumeMode non nullo
 * (catch-all deliberato, vedi handler.ts), quindi un valore che non trova un
 * ramo qui non fallisce — degrada a `full` in silenzio.
 */
async function resolveFixMode(db: Db, job: AiJob, ticket: Ticket): Promise<ResolvedFixMode> {
  const planContinue = job.resumeMode === "plan_continue";
  if (job.resumeMode === "execute" && job.planText) {
    return { mode: "execute-only", planContinue: false };
  }
  // Il server ha acceso `planApprovalRequired` perché il piano va approvato da
  // un maintainer, QUALUNQUE sia l'effort del ticket e la soglia del tipo. Due
  // origini, entrambe in `startRun` (`apps/server/src/services/jobs.ts`): un
  // job lanciato da un utente `member` (operatore), e un run nato da una
  // PROPOSTA del pulse accettata (`requirePlanApproval: true`, fase 2) — lì il
  // gate vale anche per un maintainer, perché chi clicca accetta una proposta,
  // non ha letto un piano. Qui le due origini non si distinguono: il gate è
  // uno solo, persistito sul job. Il ramo sta DOPO execute-only di proposito:
  // se il job arriva con resumeMode="execute" e un planText è perché quel
  // piano è GIÀ passato dall'approvazione del maintainer (resolvePlan), e
  // ri-pianificare sarebbe un ciclo infinito.
  if (job.planApprovalRequired) return { mode: "plan-only", planContinue };
  const [rule] = await db
    .select({ minEffort: automationRules.planApprovalMinEffort })
    .from(automationRules)
    .where(eq(automationRules.type, ticket.type));
  const minEffort = rule?.minEffort ?? null;
  if (minEffort !== null && ticket.effort !== null && ticket.effort >= minEffort) {
    return { mode: "plan-only", planContinue };
  }
  return { mode: "full", planContinue };
}

/** Tetto per il titolo del ticket dentro titolo PR / messaggio di commit. */
const TITLE_MAX_CHARS = 200;

/**
 * Intervallo dell'heartbeat durante il run dell'agente. Il fix può durare fino
 * a 30' (DEFAULT_FIX_TIMEOUT_MS) ma non scrive nel log mentre l'agente lavora:
 * senza heartbeat requeueStale lo crederebbe orfano e lo riporterebbe in coda,
 * generando una PR DUPLICATA sullo stesso progetto. Un touchJob ogni 60s tiene
 * fresco lastActivityAt; 60s è << della soglia di staleness (≥ 30 min), così
 * un job davvero stuck (interval morto col processo) viene comunque recuperato. */
const HEARTBEAT_INTERVAL_MS = 60_000;

/** Forma attesa delle credenziali git decifrate (vedi routes/projects.ts). */
const credentialsSchema = z.object({
  username: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
  token: z.string().min(1),
});

/** Input di {@link parkAgentQuestion}: il contesto del run che serve a
 * registrare la domanda, parcheggiare il job e notificarlo. */
interface ParkAgentQuestionInput {
  db: Db;
  job: AiJob;
  ticket: Ticket;
  lang: Language;
  /** Round della domanda: quello annunciato al tool in `ASK_USER_ROUND`. */
  round: number;
  /** Domanda già rivalidata con lo schema del tool. */
  payload: AskUserPayload;
  /** Sessione CLI da riprendere; assente = la ripresa ripianificherà da zero. */
  cliSessionId?: string;
  notifyDeps: NotifyDeps;
  notifyRefs: { projectId: string; ticketId: string; jobId: string };
  projectName: string;
  ticketUrl: string;
  /** Notifica `job.failed` del run (già legata a ticket e riferimenti). */
  notifyFailed: (error: string) => Promise<void>;
}

/**
 * Parcheggia il job su una domanda dell'agente: riga `agent_questions` +
 * commento nel feed, `awaiting_input`, notifica azionabile.
 *
 * Ordine: (1) transazione domanda + commento, (2) parcheggio, (3) notifica.
 * In transazione stanno le due SCRITTURE DI CONTENUTO: la riga
 * `agent_questions` — che è l'ancora su cui si risponde — e il commento AI che
 * la rende visibile nel feed del ticket. O ci sono entrambi o nessuno: un
 * commento "l'AI ha una domanda" senza la riga su cui rispondere sarebbe un
 * vicolo cieco. Il parcheggio resta FUORI (è status-guarded e deve poter dire
 * "ownership persa" senza abortire le scritture, come parkForPlanApproval) e
 * la notifica pure — best-effort, e va emessa DOPO che lo stato è committato.
 *
 * L'indice unico parziale ammette UNA sola domanda aperta per job, e una può
 * esserci davvero: fra il commit della transazione qui sotto e `parkForInput`
 * c'è una finestra in cui un worker che muore lascia il job `fixing` con la
 * domanda già scritta; `requeueStale` lo riaccoda, il run rifà la domanda e
 * l'insert sbatterebbe sul vincolo — job `failed` PERMANENTE, con nel feed una
 * domanda che invita a rispondere ma non è più rispondibile (rispondere
 * richiede lo stato `awaiting_input`). Per questo la transazione CANCELLA
 * prima le domande ancora aperte del job: una domanda aperta su un job che è
 * di nuovo in lavorazione è stale per definizione — nessuno potrà mai
 * risponderle. Se l'insert fallisce lo stesso — resta solo la corsa teorica
 * con un insert concorrente fra DELETE e INSERT, che il claim esclude — il
 * job va in `failed` con l'errore in chiaro invece di restare `fixing` per
 * sempre: è un catch difensivo, non un percorso atteso.
 *
 * Il `round` NON viene ricalcolato dopo la cancellazione: è lo stesso valore
 * annunciato al tool in `ASK_USER_ROUND` (il conteggio pre-run includeva la
 * riga stale), e un round bruciato da un run perso resta bruciato.
 */
async function parkAgentQuestion(input: ParkAgentQuestionInput): Promise<FixOutcome> {
  const {
    db,
    job,
    ticket,
    lang,
    round,
    payload,
    cliSessionId,
    notifyDeps,
    notifyRefs,
    projectName,
    ticketUrl: url,
    notifyFailed,
  } = input;
  const optionLines = payload.options
    .map((option, index) => {
      const consequence = option.consequence ? ` — ${option.consequence}` : "";
      const recommended =
        payload.recommendedIndex === index
          ? ` _(${t(lang, "comment.agentQuestionRecommended")})_`
          : "";
      return `${index + 1}. **${option.label}**${consequence}${recommended}`;
    })
    .join("\n");
  let questionId: string;
  try {
    questionId = await db.transaction(async (tx) => {
      // Domande rimaste aperte da un run precedente perso: stale per
      // definizione (vedi sopra), vanno via prima dell'insert.
      await tx
        .delete(agentQuestions)
        .where(and(eq(agentQuestions.jobId, job.id), isNull(agentQuestions.answeredAt)));
      const [row] = await tx
        .insert(agentQuestions)
        .values({
          jobId: job.id,
          ticketId: ticket.id,
          round,
          question: payload.question,
          options: payload.options,
          recommendedIndex: payload.recommendedIndex ?? null,
          allowFreeText: payload.allowFreeText,
        })
        .returning({ id: agentQuestions.id });
      if (!row) throw new Error("insert della domanda non ha restituito la riga");
      await tx.insert(comments).values({
        ticketId: ticket.id,
        authorType: "ai",
        body:
          `${t(lang, "comment.agentQuestion", { round: String(round) })}\n\n` +
          `${payload.question}\n\n${optionLines}`,
      });
      return row.id;
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await failJob(db, job.id, {
      log: `[fix] impossibile registrare la domanda dell'agente (round ${round}): ${message}`,
      error: `registrazione della domanda fallita: ${message}`,
    });
    await notifyFailed(`registrazione della domanda fallita: ${message}`);
    return "failed";
  }
  const parked = await parkForInput(db, job.id, {
    cliSessionId: cliSessionId ?? null,
    log:
      `[fix] domanda registrata (round ${round}), job in attesa di risposta` +
      (cliSessionId === undefined
        ? " (nessuna sessione CLI da riprendere: la ripresa ripianificherà da zero)"
        : ""),
  });
  if (parked === "cancelled") {
    // «Annulla il lavoro» chiesto mentre pianificava (review dell'area 3,
    // punto 2): il job è chiuso skipped invece di parcheggiarsi; la domanda
    // resta nel ticket ma nessuno la deve più rispondere.
    await recordRunCancelledSafely(db, { ticketId: ticket.id, jobId: job.id, kind: "fix", lang });
    return "skipped";
  }
  if (parked === "lost") {
    // Ownership persa: la domanda e il commento restano veri (sono contenuto
    // del ticket); solo una riga di log, nessun overwrite dello stato.
    await appendLog(db, job.id, "[fix] ownership persa dopo la registrazione della domanda");
  }
  await notify(
    notifyDeps,
    db,
    {
      kind: "job.awaiting_input",
      ticketNumber: ticket.number,
      ticketTitle: ticket.title,
      projectName,
      ticketUrl: url,
      questionId,
      round,
      question: payload.question,
      options: payload.options,
      ...(payload.recommendedIndex !== undefined
        ? { recommendedIndex: payload.recommendedIndex }
        : {}),
      allowFreeText: payload.allowFreeText,
    },
    notifyRefs,
  );
  return "awaiting_input";
}

/**
 * Esegue la fase di fix del job (già `fixing`). Il job viene SEMPRE chiuso
 * qui dentro (completeJob/failJob); se la ownership è persa al momento della
 * chiusura non si sovrascrive nulla (solo una riga di log in append).
 * DA CHIAMARE serialmente per progetto: vedi docblock del modulo.
 */
export async function runFix(deps: FixDeps, job: AiJob): Promise<FixOutcome> {
  const { db, runner, mirrors } = deps;
  const maxTurns = deps.maxTurns ?? 80;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_FIX_TIMEOUT_MS;
  const allowedTools = deps.allowedTools ?? DEFAULT_FIX_ALLOWED_TOOLS;
  const getProviderFn = deps.getProviderFn ?? getProvider;
  const twoPhase = deps.twoPhase ?? true;
  const envPlanModel = deps.planModel ?? "opus";
  const envExecuteModel = deps.executeModel ?? "sonnet";
  const planTimeoutMs = deps.planTimeoutMs ?? DEFAULT_FIX_PLAN_TIMEOUT_MS;
  const selfRepairMaxAttempts = deps.selfRepairMaxAttempts ?? DEFAULT_SELF_REPAIR_MAX_ATTEMPTS;
  const testTimeoutMs = deps.testTimeoutMs ?? DEFAULT_SELF_REPAIR_TEST_TIMEOUT_MS;
  const resolveTestCommandFn = deps.resolveTestCommandFn ?? resolveTestCommand;
  const runTestCommand = deps.runTestCommand ?? defaultRunTestCommand;
  const resolveInstallCommandFn = deps.resolveInstallCommandFn ?? resolveInstallCommand;
  const runInstallCommand = deps.runInstallCommand ?? defaultRunInstallCommand;
  const installTimeoutMs = deps.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
  const loadEnvFilesFn = deps.loadEnvFilesFn ?? loadProjectEnvFiles;
  const materializeEnvFilesFn = deps.materializeEnvFilesFn ?? materializeEnvFiles;
  const ticketCostUsdFn = deps.ticketCostUsdFn ?? ticketCostUsd;
  const monthlyCostUsdFn = deps.monthlyCostUsdFn ?? monthlyCostUsd;
  // Credenziale del provider per QUESTO job: spread in ogni runner.run così
  // l'auth è iniettata per kind (vedi buildAgentEnv). Assente = auth storica.
  const providerOpt = deps.provider !== undefined ? { provider: deps.provider } : {};

  // Lingua dei contenuti generati (report nel prompt + commenti AI sul ticket),
  // risolta UNA VOLTA per job: tutti i prompt e i `t(lang, ...)` di seguito la
  // condividono, così il fix parla una sola lingua anche se l'impostazione
  // d'istanza cambia a metà.
  const lang = await getContentLanguage(db);

  const [ticket] = await db.select().from(tickets).where(eq(tickets.id, job.ticketId));
  if (!ticket) {
    await failJob(db, job.id, {
      log: `[fix] ticket ${job.ticketId} non trovato`,
      error: "ticket del job non trovato",
    });
    return "failed";
  }
  // Carica il PROGETTO del ticket (nome, per le notifiche) e TUTTI i suoi
  // repository con l'account git collegato: il fix (Fase 3) gira sull'intera
  // cartella progetto, con un worktree per ogni repo del progetto. Le credenziali
  // vivono sull'account (riutilizzabile tra repository), non sul repo.
  const [projectRow] = await db
    .select({ name: projects.name })
    .from(projects)
    .where(eq(projects.id, ticket.projectId));
  if (!projectRow) {
    await failJob(db, job.id, {
      log: `[fix] progetto ${ticket.projectId} del ticket non trovato`,
      error: "progetto del ticket non trovato",
    });
    return "failed";
  }
  const projectName = projectRow.name;
  const repoRows = await db
    .select({ repository: repositories, account: gitAccounts })
    .from(repositories)
    .innerJoin(gitAccounts, eq(repositories.gitAccountId, gitAccounts.id))
    .where(eq(repositories.projectId, ticket.projectId))
    .orderBy(asc(repositories.slug));
  // Un fix richiede almeno un repository nel progetto: senza repo non c'è nulla
  // su cui lavorare. Non dovrebbe accadere (un progetto operativo ha ≥ 1 repo).
  if (repoRows.length === 0) {
    await failJob(db, job.id, {
      log: `[fix] il progetto ${ticket.projectId} non ha repository: impossibile eseguire il fix`,
      error: "progetto senza repository",
    });
    return "failed";
  }
  // Contesto comune alle notifiche di QUESTA fase (best-effort, post-commit).
  const notifyDeps: NotifyDeps = {
    ...(deps.publicUrl !== undefined ? { publicUrl: deps.publicUrl } : {}),
    projectName,
    ...(deps.publish !== undefined ? { publish: deps.publish } : {}),
  };
  const url = await ticketUrl(deps.db, deps.publicUrl, ticket.id);
  /** Riferimenti comuni a TUTTE le notifiche di questa fase: il fix conosce
   * progetto, ticket e job del run, e li porta su ogni evento. */
  const notifyRefs = { projectId: ticket.projectId, ticketId: ticket.id, jobId: job.id };
  /**
   * Valori dei .env materializzati in TUTTI i repo del run, da oscurare negli
   * eventi della sessione (design §5.5). Vuoto finché niente è materializzato
   * (plan-only): le closure (e il riassunto del
   * fallimento) lo leggono al momento del run.
   */
  let worktreeSecrets: string[] = [];
  /** Contesto degli esiti del job (budget-held, job.failed + riassunto): lo
   * stesso che usa la correzione post-PR, vedi job-outcomes.ts. */
  const outcomeCtx: JobOutcomeContext = {
    db,
    jobId: job.id,
    ticket: { id: ticket.id, number: ticket.number, title: ticket.title },
    projectName,
    lang,
    url,
    notifyDeps,
    notifyRefs,
    runner: deps.runner,
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.summariesEnabled !== undefined ? { summariesEnabled: deps.summariesEnabled } : {}),
    ...(deps.summaryModel !== undefined ? { summaryModel: deps.summaryModel } : {}),
    summaryTimeoutMs: deps.summaryTimeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS,
    logPrefix: "[fix]",
    worktreeSecrets: () => worktreeSecrets,
  };
  const notifyFailed = (error: string): Promise<void> => notifyJobFailed(outcomeCtx, error);

  /** Percorso budget-held: vedi holdForBudget. */
  const budgetHeld = async (
    scope: "ticket" | "monthly",
    limitUsd: number,
    spentUsd: number,
  ): Promise<FixOutcome> => {
    // Annullato in questo tentativo: chiuso skipped, non in pausa (punto 2 della review).
    return (await holdForBudget(outcomeCtx, scope, limitUsd, spentUsd)) === "cancelled" ? "skipped" : "held";
  };

  // Tetti di spesa (Task 6), PRIMA di toccare il repo: vedi checkBudgetsBeforeRun.
  // `maxCostUsd`/`ticketCostBaseline` servono anche al check in-loop del
  // self-repair; con un avvio manuale valgono null/0 (nessun controllo).
  const budget = await checkBudgetsBeforeRun(db, {
    ticketId: ticket.id,
    ticketType: ticket.type,
    manualTrigger: job.manualTrigger,
    ticketCostUsdFn,
    monthlyCostUsdFn,
  });
  if (budget.kind === "held") return budgetHeld(budget.scope, budget.limitUsd, budget.spentUsd);
  const { maxCostUsd, ticketCostBaseline } = budget;

  // Prepara OGNI repository del progetto: decifra le credenziali del suo account
  // git e costruisce il MirrorProject. Un fallimento qui (chiave sbagliata,
  // payload manomesso, JSON inatteso su un repo) è un errore di configurazione,
  // non dell'agente: messaggio esplicito (nomina il repo), MAI il payload.
  // `repositoryId`/`installCommand`/`testCommand` restano per-repo per la
  // materializzazione env, l'install e il self-repair mirati alla sottocartella.
  interface PreparedRepo {
    repositoryId: string;
    name: string;
    installCommand: string | null;
    testCommand: string | null;
    mirrorProject: MirrorProject;
  }
  const preparedRepos: PreparedRepo[] = [];
  for (const { repository, account } of repoRows) {
    let credentials: z.infer<typeof credentialsSchema>;
    try {
      credentials = credentialsSchema.parse(
        JSON.parse(decrypt(account.encryptedCredentials, deps.encryptionKey)),
      );
    } catch {
      await failJob(db, job.id, {
        log: `[fix] impossibile decifrare le credenziali dell'account git del repository '${repository.name}' (ENCRYPTION_KEY errata o payload non valido)`,
        error: "credenziali dell'account git non decifrabili",
      });
      return "failed";
    }
    preparedRepos.push({
      repositoryId: repository.id,
      name: repository.name,
      installCommand: repository.installCommand,
      testCommand: repository.testCommand,
      mirrorProject: {
        provider: repository.provider,
        repoUrl: repository.repoUrl,
        defaultBranch: repository.defaultBranch,
        credentials,
      },
    });
  }
  // Sottocartella deterministica di ogni repo dentro la cartella progetto: la
  // stessa che withProjectWorktrees usa (mirrorSlug del repoUrl). Ci serve per
  // costruire la cornice del prompt (elenco dei repo) e, dentro la callback, per
  // ritrovare la `dir` di ciascun worktree via il suo project. La mappa è
  // repoUrl → prepared, così la callback riabbina worktree ↔ repo preparato.
  const repoByUrl = new Map(preparedRepos.map((r) => [r.mirrorProject.repoUrl, r]));
  // Etichette dei repo per il prompt (sottocartella + nome leggibile). Con un solo
  // repo renderProjectReposBlock ritorna comunque vuoto → cornice classica.
  const promptRepos = preparedRepos.map((r) => {
    // Grafo del repo sul volume (fase 2a graphify): quando esiste, il prompt
    // riceve il blocco CODE GRAPH e l'allowlist i comandi di interrogazione.
    const graphJsonPath =
      deps.graphsDir !== undefined
        ? resolveRepoGraphJson(deps.graphsDir, r.repositoryId)
        : null;
    return {
      dir: mirrorSlug(r.mirrorProject.repoUrl),
      name: r.name,
      ...(graphJsonPath !== null ? { graphJsonPath } : {}),
    };
  });
  // Allowlist dei run: i comandi read-only di graphify si aggiungono SOLO se
  // almeno un repo ha un grafo (i pattern non citati nel prompt sono rumore).
  const hasCodeGraph = promptRepos.some((r) => r.graphJsonPath !== undefined);
  const executeAllowedTools = hasCodeGraph
    ? [...allowedTools, ...GRAPHIFY_AGENT_ALLOWED_TOOLS]
    : allowedTools;
  // I run di PIANIFICAZIONE sono read-only e oggi senza Bash: si apre SOLO
  // graphify (niente comandi di test in plan mode). Il tool ask_user si
  // aggiunge più sotto, quando è davvero disponibile.
  const planGraphTools = hasCodeGraph ? GRAPHIFY_AGENT_ALLOWED_TOOLS : [];
  const branch = `stubwise/ticket-${ticket.number}`;
  const titleLine = toSingleLine(ticket.title, TITLE_MAX_CHARS);
  const prTitle = `fix: ${titleLine} (#${ticket.number})`;

  // Modalità del fix risolta PRIMA di toccare il repo: decide se pianificare e
  // basta (plan-only), riprendere dal piano approvato (execute-only) o fare
  // tutto in fila (full). Vedi resolveFixMode per il gate di approvazione e per
  // il perché `planContinue` è un asse a parte e non una quarta modalità.
  const { mode: fixMode, planContinue } = await resolveFixMode(db, job, ticket);

  // Modelli del job, risolti UNA volta e PRIMA del log (revisione finale,
  // Important 1): l'impostazione dell'admin vince sull'env, e lo stesso valore
  // va nel log e nei run (tag con `modelLocked`, il decoratore non lo
  // ririsolve). Piano e ripresa del piano usano `planModel`; esecuzione e
  // self-repair `executeModel`; il fix a fase singola il suo `model`.
  const planModel = (await deps.models?.resolve("fix_plan", envPlanModel)) ?? envPlanModel;
  const executeModel = (await deps.models?.resolve("fix_execute", envExecuteModel)) ?? envExecuteModel;
  const singlePhaseModel =
    !twoPhase && deps.models ? await deps.models.resolve("fix_execute", deps.model) : deps.model;

  await appendLog(
    db,
    job.id,
    `[fix] avviato per il ticket #${ticket.number} (branch ${branch}, modalità ${fixMode}` +
      `${planContinue ? ", ripresa dalla risposta" : ""}` +
      `${twoPhase ? `, plan ${planModel} + execute ${executeModel}` : `, fase singola`})`,
  );

  // Indicazioni del team: i commenti UTENTE lasciati sul ticket (gli ultimi
  // ~10, dal più recente) entrano nei prompt di fix come input NON fidato.
  // Solo authorType 'user': i commenti AI (col piano) e gli avvisi di sistema
  // non sono indicazioni del team. Un commento ELIMINATO (0084) resta come
  // segnaposto con `body = ''`: si esclude NELLA query, prima del `limit`,
  // altrimenti entrerebbe come voce vuota `[N] ` e ruberebbe uno dei 10 posti.
  // Un commento modificato entra col testo attuale (è l'indicazione di oggi).
  const teamCommentRows = await db
    .select({ body: comments.body })
    .from(comments)
    .where(
      and(
        eq(comments.ticketId, ticket.id),
        eq(comments.authorType, "user"),
        isNull(comments.deletedAt),
      ),
    )
    .orderBy(desc(comments.createdAt))
    .limit(10);
  const teamComments = teamCommentRows.map((r) => r.body);

  // --- PIANIFICAZIONE INTERATTIVA (tool ask_user) ---------------------------
  // Un run di pianificazione c'è in plan-only e nella fase 1 del flusso a due
  // fasi; in execute-only (piano già approvato) e a fase singola no. Solo quei
  // run possono fermarsi su una domanda, e solo loro pagano la cornice qui
  // sotto: parent dir deterministica, server MCP, blocco di prompt.
  const hasPlanRun = fixMode === "plan-only" || (fixMode !== "execute-only" && twoPhase);
  // Round della PROSSIMA domanda: le domande già poste su questo job (di
  // qualunque round e già risposte o meno) più uno. Serve sia al tool (che
  // oltre il tetto smette di registrare) sia alla riga `agent_questions`.
  // Interrogato SOLO quando c'è una fase plan: in execute-only e a fase singola
  // nessuno può fare domande e la query sarebbe un giro a vuoto per ogni fix.
  const questionRound = hasPlanRun
    ? ((
        await db
          .select({ value: count() })
          .from(agentQuestions)
          .where(eq(agentQuestions.jobId, job.id))
      )[0]?.value ?? 0) + 1
    : 1;
  const questionMaxRounds = deps.questionMaxRounds ?? DEFAULT_AGENT_QUESTION_MAX_ROUNDS;
  // Cablaggio del tool per QUESTO run: dir deterministica (la ripresa `--resume`
  // deve ritrovare la stessa cwd; withProjectWorktrees la ripulisce a ogni
  // ingresso, così il file-bridge di un round precedente non blocca il
  // successivo), config del server MCP, allowlist e blocco di prompt. Null
  // quando non c'è una fase di piano: gli altri percorsi restano su mkdtemp.
  const askUser = hasPlanRun
    ? buildAskUserRunConfig({
        jobId: job.id,
        serverPath: deps.askUserServerPath ?? askUserServerPath(),
        round: questionRound,
        maxRounds: questionMaxRounds,
      })
    : null;
  // Entry del server MCP assente — sviluppo con tsx, build parziale: il tool NON
  // si configura. Un server MCP fantasma fallirebbe in SILENZIO (l'agente non
  // troverebbe il tool e produrrebbe comunque un piano), quindi lo diciamo nel
  // log del job.
  if (askUser && !askUser.enabled) {
    await appendLog(
      db,
      job.id,
      `[fix] tool ask_user non disponibile (entry '${askUser.serverPath}' assente): la pianificazione non potrà fare domande`,
    );
  }
  const worktreeOptions = askUser ? askUser.worktreeOptions : {};
  const askUserOpt = askUser ? askUser.mcpOpt : {};
  const planAskUserPromptOpt = askUser ? askUser.promptOpt : {};
  // Allowlist dei run di pianificazione: graphify (se c'è un grafo) + il tool
  // ask_user (se il server MCP è configurato). Vuota → nessuna opzione, come
  // prima.
  const planTools = [...planGraphTools, ...(askUser?.tools ?? [])];
  const planAllowedToolsOpt = planTools.length > 0 ? { allowedTools: planTools } : {};
  // I nativi del piano (`native-tools.ts`): letture, skill, sottoagenti; Bash
  // solo coi comandi del grafo.
  const planBuiltinTools = nativeToolsWith(NATIVE_TOOLS.fixPlan, planTools);
  // STORICO Q&A del job, solo le domande già RISPOSTE e in ordine di round. È
  // ciò che rende la ripresa possibile: il turno di `--resume` porta l'ultima
  // risposta (le precedenti sono già nel contesto della sessione), e il run di
  // pianificazione pieno le porta tutte, così il modello riparte da capo sul
  // codice ma non sulle decisioni.
  //
  // Caricato per OGNI run che pianifica, non solo in ripresa: un rilancio
  // manuale riusa la riga dell'ultimo job (`startRun`), quindi eredita le sue
  // Q&A anche con `resumeMode` `fix`/null, e senza questo caricamento
  // l'agente ri-porrebbe domande a cui un umano ha già risposto (voce di
  // backlog `8931d96d`, chiusa in fase 2). Sulla prima pianificazione la
  // query torna vuota e nessun blocco entra nel prompt. In execute-only e a
  // fase singola non si pianifica: la query sarebbe un giro a vuoto.
  const answeredQuestions = hasPlanRun
    ? await db
        .select({
          round: agentQuestions.round,
          question: agentQuestions.question,
          options: agentQuestions.options,
          answer: agentQuestions.answer,
        })
        .from(agentQuestions)
        .where(and(eq(agentQuestions.jobId, job.id), isNotNull(agentQuestions.answeredAt)))
        .orderBy(asc(agentQuestions.round))
    : [];
  // Ripresa EFFETTIVA: serve una fase di piano da continuare e almeno una
  // risposta da portare. Entrambe dovrebbero esserci sempre (il job è arrivato
  // qui perché qualcuno ha risposto), ma non sono garantite dal tipo: un
  // FIX_TWO_PHASE spento fra la domanda e la risposta toglie la fase di piano,
  // e una riga di risposta mancante lascerebbe un prompt di continuazione che
  // annuncia una risposta inesistente. In quei casi si degrada al flusso
  // normale invece di costruire un turno incoerente.
  //
  // ⚠️ Il degrado per FIX_TWO_PHASE spento (nessuna fase di piano) resta il
  // caso in cui la risposta umana NON raggiunge il modello per NESSUN canale:
  // non c'è un prompt di pianificazione in cui iniettarla, e il commento che
  // `answerQuestion` lascia sul ticket è `authorType='system'`, quindi resta
  // fuori dai `<indicazioni_del_team>` per costruzione (la query filtra
  // `user`). È leggibile agli UMANI nel feed del ticket, non al modello. Si
  // accetta perché il trigger è un flip di configurazione a domanda aperta,
  // non un percorso normale — ma se `FIX_TWO_PHASE` diventasse una manopola
  // che si gira spesso, questo è il punto da chiudere. L'altro degrado
  // (nessuna risposta da cui riprendere) non perde nulla: non ci sono
  // decisioni prese da portare.
  const resumingPlan = planContinue && hasPlanRun && answeredQuestions.length > 0;
  if (planContinue && !resumingPlan) {
    await appendLog(
      db,
      job.id,
      "[fix] ripresa richiesta ma non applicabile" +
        `${hasPlanRun ? "" : " (nessuna fase di pianificazione in questa modalità)"}` +
        `${answeredQuestions.length === 0 ? " (nessuna domanda risposta da cui riprendere)" : ""}` +
        ": proseguo con il flusso normale",
    );
  }

  // PLUGIN DEL PROGETTO: preparati UNA VOLTA per run e passati a tutti e quattro
  // i run dell'agente (pianificazione, ripresa `--resume`, esecuzione,
  // self-repair) — un plugin che compare a metà run cambierebbe le regole del
  // gioco fra il piano e la sua esecuzione. Le copie filtrate vivono in una dir
  // temporanea di sistema, FUORI dalla cwd (che nei run multi-repo è la parent
  // dir dei worktree: qualunque cosa ci finisse dentro l'agente la vedrebbe come
  // file del progetto, fino a un `git add`), e sono liberate nel `finally` del
  // blocco che avvolge tutti i run. `pluginOpt` è VUOTA quando non c'è nessun
  // plugin abilitato: l'argv resta identico a quello di prima.
  //
  // NB: la preparazione sta QUI, subito prima del blocco che la ripulisce, e non
  // fra le altre "opt": in mezzo non deve poterci essere nessun `await` capace di
  // lanciare, o la dir temporanea resterebbe in giro.
  const runPlugins = await openRunPlugins(db, {
    projectId: ticket.projectId,
    ...(deps.pluginsDir !== undefined ? { pluginsDir: deps.pluginsDir } : {}),
    // Il log del degrado va nel log del JOB: è lì che si guarda quando un run
    // "non ha usato" un plugin che invece risultava abilitato.
    log: (message) => appendLog(db, job.id, message),
  });
  const pluginOpt = runPlugins.options;

  // Un repo effettivamente MODIFICATO dall'agente e già pushato: raccoglie ciò che
  // serve, FUORI dalla callback, per aprire la PR e inserire la riga
  // `ticket_repositories`. Il push avviene DENTRO la callback (il ref vive nel
  // mirror e sparisce all'uscita da withProjectWorktrees).
  interface ChangedRepo {
    repositoryId: string;
    name: string;
    mirrorProject: MirrorProject;
    /**
     * Fase 8, Task 6: l'esito dei test PRIMA dell'apertura della PR di questo
     * repo — "passed" solo se un comando di test si è risolto E ha girato
     * verde (self-repair compreso); "skipped" se non c'era un comando
     * risolvibile o il self-repair è disattivato. Mai "failed" qui: un test
     * rosso non arriva mai a questo punto (la PR non si apre, vedi
     * SelfRepairFailedError sopra) — il campo esiste per rendere
     * INTERROGABILE ciò che finiva solo nel log del job come testo.
     */
    testStatus: "passed" | "skipped";
    /** Fase 8, Task 7: i path modificati in questo repo — l'input del rischio. */
    changedFiles: string[];
    /** Sha del commit pushato su questo repo (completo): la head che la prima
     * review della PR deve leggere, accodata dal fix stesso. */
    headSha: string;
  }
  // Esito della callback withProjectWorktrees, discriminato sulla modalità: in
  // plan-only la callback produce SOLO il piano (niente report/commit/push); in
  // full/execute-only produce il fix eseguito (report + output dell'agente + i
  // repo modificati, uno per PR).
  type WorktreeResult =
    | { kind: "executed"; report: string | null; agentOutput: string; changedRepos: ChangedRepo[] }
    | { kind: "planned"; planText: string }
    /** La pianificazione si è fermata su una domanda: il payload è già stato
     * rivalidato, `cliSessionId` è la sessione CLI da riprendere. Assente
     * quando il run è riuscito ma il CLI non ha esposto un sessionId parsabile
     * (un timeout non arriva qui: lancia AgentTimeoutError prima) → la ripresa
     * userà il fallback. */
    | { kind: "question"; payload: AskUserPayload; cliSessionId?: string };
  /** Esito "domanda all'umano", il solo che la fase di piano può produrre oltre al piano. */
  type PlanQuestion = Extract<WorktreeResult, { kind: "question" }>;
  /** Esito della fase di pianificazione: una domanda oppure il piano. */
  type PlanPhaseResult = PlanQuestion | Extract<WorktreeResult, { kind: "planned" }>;
  let worktreeResult: WorktreeResult;
  // Consumi dei run dell'agente: ogni run (plan ed execute, o l'unico run nella
  // modalità a fase singola) registra le PROPRIE righe sotto phase 'fix' così i
  // costi dei due modelli restano separati. Si accumulano qui e si registrano
  // DOPO la chiusura del worktree (best-effort, fuori dal percorso critico).
  //
  // Il fix è un writer storico (design 2026-10-21-modelli-e-consumi): ogni run
  // porta `record: false` e le righe le scrive `recordAllUsages`, con l'id del
  // run assegnato dal TrackingAgentRunner e il provider del job. Piano e
  // ripresa del piano sono `fix_plan`; esecuzione e self-repair `fix_execute`.
  const usageTag = (operation: "fix_plan" | "fix_execute"): UsageTag => ({
    operation,
    projectId: ticket.projectId,
    jobId: job.id,
    phase: "fix",
    record: false,
    // Il modello l'ha già risolto il fix (sopra, prima del log).
    modelLocked: true,
  });
  const planUsageTag = usageTag("fix_plan");
  const executeUsageTag = usageTag("fix_execute");
  const fixUsages: Array<{ tag: UsageTag; usage: AgentRunUsage | undefined; runId: string | null }> = [];
  const trackUsage = (tag: UsageTag, result: AgentRunResult): void => {
    fixUsages.push({ tag, usage: result.usage, runId: result.runId ?? null });
  };
  // Registra tutti i consumi accumulati: una chiamata a recordUsage per run
  // (best-effort, non fa mai fallire il job).
  const recordAllUsages = async (): Promise<void> => {
    for (const { tag, usage, runId } of fixUsages) {
      await recordUsage(db, {
        ...(usage !== undefined ? { usage } : {}),
        tag,
        runId,
        providerId: deps.provider?.id ?? null,
      });
    }
  };
  /**
   * Legge il file-bridge dopo un run di pianificazione riuscito e, se c'è una
   * domanda valida, la trasforma nell'esito `question`.
   *
   * Due decisioni di comportamento, entrambe conservative:
   * - file MALFORMATO (JSON rotto, schema violato) → si logga e si prosegue col
   *   piano: un file corrotto non deve buttare via un run altrimenti riuscito;
   * - domanda + testo del piano nello STESSO turno → vince la DOMANDA. Il
   *   modello ha ignorato l'istruzione "termina il turno ORA": il suo piano è
   *   stato scritto senza la risposta che stava chiedendo, quindi è proprio il
   *   piano da non tenere. Il testo scartato resta nel log.
   */
  const captureQuestion = async (result: AgentRunResult): Promise<PlanQuestion | null> => {
    if (!askUser?.enabled) return null;
    const read = await readAskUserQuestion(askUser.filePath);
    if (read.kind === "absent") return null;
    if (read.kind === "malformed") {
      await appendLog(
        db,
        job.id,
        `[fix] domanda dell'agente ignorata, file-bridge non valido (${read.reason}): proseguo con il piano`,
      ).catch(() => {
        // Log best-effort.
      });
      return null;
    }
    if (result.output.trim() !== "") {
      await appendLog(
        db,
        job.id,
        "[fix] l'agente ha registrato una domanda E prodotto testo nello stesso turno: vince la domanda, il testo del turno viene scartato\n" +
          truncateForLog(result.output),
      ).catch(() => {
        // Log best-effort.
      });
    }
    return {
      kind: "question",
      payload: read.payload,
      ...(result.sessionId !== undefined ? { cliSessionId: result.sessionId } : {}),
    };
  };
  /**
   * Un intervento del maintainer arrivato alla pianificazione (sessioni degli
   * agenti) può aver fatto dell'ultimo `result` la risposta al maintainer
   * invece del piano: in quel caso, e SOLO in quel caso, il piano deve avere
   * la sua forma (`planHasRequiredShape`). Se non ce l'ha il job fallisce con
   * un messaggio da template (mai l'output del modello come piano da
   * approvare o da eseguire): `plan_text` non si scrive, e il riassunto del
   * fallimento procede come per ogni altro fallimento.
   */
  const assertPlanNotReplaced = (result: AgentRunResult): void => {
    if ((result.inputsDelivered ?? 0) === 0) return;
    if (planHasRequiredShape(result.output, lang)) return;
    throw new PlanReplacedByInterventionError(
      t(lang, "fix.planReplacedByIntervention"),
      result.output,
    );
  };
  /**
   * Sessione del job per il segmento `label` (tutti i run di un job ne
   * condividono una). Creata SOLO se il runner registra le sessioni
   * (AGENT_STREAMING): col runner storico niente riga in `agent_sessions`.
   * Fail-open: `undefined` e il run parte senza sessione.
   */
  const sessionOpt = (label: AgentSegmentLabel) =>
    sessionOption(runner, () =>
      aiJobSession(db, { id: job.id, ticketId: job.ticketId, startedAt: job.startedAt }, label, worktreeSecrets),
    );
  /**
   * Turno di RIPRESA (`--resume`): continua la sessione CLI in cui l'agente ha
   * esplorato il codice e posto la domanda, portandogli la risposta. Torna
   * l'esito della fase di piano, oppure `null` per dire "ripianifica da zero".
   *
   * COSA CONTA COME RESUME FALLITO: un `exitCode` diverso da zero, punto. Non
   * si prova a salvare l'output di un run morto — questo file non si fida mai
   * del piano di un run non-zero (vedi runPlanPhase) e non c'è motivo di
   * fidarsi di più qui. La causa di gran lunga più probabile è che la sessione
   * non ci sia più: scaduta, oppure vissuta sul volume `claude-config` di un
   * altro host o di un container ricreato. Una risposta umana è già stata data:
   * far fallire il job invece di ripianificare butterebbe via quel lavoro e
   * chiederebbe alla persona di ricominciare. Un fallimento VERO (provider giù,
   * repo illeggibile) non viene mascherato: si ripresenta identico nel run di
   * fallback, che questa volta chiude il job come qualunque altra
   * pianificazione fallita. Al più si paga un run in più.
   *
   * NON ricadono qui: il limite di rate/usage (controllato PRIMA, deve fare
   * failover sulla credenziale successiva, non bruciare un secondo run sulla
   * stessa) e il timeout (lancia dal runner: la sessione era viva e ha lavorato
   * per tutto il tempo concesso — ripianificare da zero costerebbe altrettanto
   * senza motivo di riuscire meglio).
   *
   * CONSEGUENZA NOTA del timeout escluso: il job va in `failed` e se ne esce
   * con un rilancio manuale. Quel rilancio NON è un job nuovo — `startRun`
   * (`apps/server/src/services/jobs.ts`) RIUSA la riga dell'ultimo job del
   * ticket quando non è più in volo — quindi le Q&A, scopate per `job_id`,
   * restano attaccate anche se `resumeMode` è `execute`/`fix`/null e non
   * `plan_continue`. Le due metà sono allineate (voce di backlog `8931d96d`,
   * chiusa in fase 2, opzione 1): il conteggio dei round le vede
   * (`questionRound` = domande già registrate sul job + 1) E le decisioni
   * prese entrano nel prompt, perché lo storico è caricato per ogni run che
   * pianifica, non solo in ripresa. Il budget resta deliberatamente PER-JOB:
   * un rilancio non azzera i round già spesi, altrimenti si aprirebbe la
   * porta al ping-pong di domande a spese di chi risponde.
   */
  const runPlanResume = async (
    parentDir: string,
    cliSessionId: string,
    answered: (typeof answeredQuestions)[number],
  ): Promise<PlanPhaseResult | null> => {
    const resumeResult = await runner.run({
      usage: planUsageTag,
      cwd: parentDir,
      prompt: buildFixPlanContinuePrompt({ answered, ...planAskUserPromptOpt }, lang),
      model: planModel,
      permissionMode: "plan",
      maxTurns: DEFAULT_PLAN_MAX_TURNS,
      timeoutMs: planTimeoutMs,
      resumeSessionId: cliSessionId,
      ...planAllowedToolsOpt,
      builtinTools: planBuiltinTools,
      ...askUserOpt,
      ...providerOpt,
      ...pluginOpt,
      ...(await sessionOpt("plan_resume")),
    });
    trackUsage(planUsageTag, resumeResult);
    if (isLimitError(resumeResult)) throw new ProviderLimitError(resumeResult.output);
    if (resumeResult.exitCode === 0) {
      const question = await captureQuestion(resumeResult);
      if (question) return question;
      assertPlanNotReplaced(resumeResult);
      return { kind: "planned", planText: resumeResult.output };
    }
    await appendLog(
      db,
      job.id,
      `[fix] ripresa della sessione CLI '${cliSessionId}' fallita (exit ${resumeResult.exitCode}): ripianifico da zero con le decisioni già prese\n` +
        truncateForLog(resumeResult.output),
    );
    // La sessione non è più riprendibile: il campo va azzerato perché nessuno
    // ci riprovi. Il run di fallback ne apre una nuova, che verrà salvata dal
    // parcheggio se anche quello si fermerà su una domanda.
    await clearCliSessionId(db, job.id);
    // Il file-bridge che il resume morto potrebbe aver scritto va via PRIMA del
    // run di fallback: la dir è la stessa (non si passa da withProjectWorktrees
    // fra i due run) e quel file bloccherebbe due volte — il worker leggerebbe
    // una domanda di un run inaffidabile, e il tool si rifiuterebbe di
    // sovrascriverla se il fallback volesse farne una sua.
    if (askUser) await rm(askUser.filePath, { force: true });
    return null;
  };
  /**
   * FASE DI PIANIFICAZIONE, unico punto in cui gira il modello di piano: sia in
   * `plan-only` (dove è tutto il fix) sia come fase 1 del flusso a due fasi.
   * Torna la domanda all'umano oppure il piano; il chiamante decide cosa farne.
   *
   * In RIPRESA prova prima a continuare la sessione CLI; se non c'è (nessun
   * sessionId parsato al turno della domanda) o se il `--resume` fallisce, si
   * ricade sul run pieno qui sotto, che porta però le decisioni già prese: si
   * ricomincia sul codice, non sulle risposte.
   */
  const runPlanPhase = async (parentDir: string): Promise<PlanPhaseResult> => {
    if (resumingPlan) {
      const answered = answeredQuestions[answeredQuestions.length - 1]!;
      if (job.cliSessionId) {
        const resumed = await runPlanResume(parentDir, job.cliSessionId, answered);
        if (resumed) return resumed;
      } else {
        await appendLog(
          db,
          job.id,
          "[fix] nessuna sessione CLI da riprendere: ripianifico da zero con le decisioni già prese",
        );
      }
    }
    const planResult = await runner.run({
      usage: planUsageTag,
      cwd: parentDir,
      prompt: buildFixPlanPrompt(
        {
          ticket,
          teamComments,
          repos: promptRepos,
          ...planAskUserPromptOpt,
          // UNICO punto in cui il blocco `<decisioni_prese>` entra in un
          // prompt di pianificazione: ci passano sia il fallback della ripresa
          // sia il rilancio manuale, quindi non c'è modo di iniettarlo due
          // volte. Il turno `--resume` ha un prompt suo
          // (buildFixPlanContinuePrompt: solo l'ultima risposta, le
          // precedenti sono già nel contesto della sessione).
          ...(answeredQuestions.length > 0 ? { answeredQuestions } : {}),
        },
        lang,
      ),
      model: planModel,
      permissionMode: "plan",
      maxTurns: DEFAULT_PLAN_MAX_TURNS,
      timeoutMs: planTimeoutMs,
      ...planAllowedToolsOpt,
      builtinTools: planBuiltinTools,
      ...askUserOpt,
      ...providerOpt,
      ...pluginOpt,
      ...(await sessionOpt("plan")),
    });
    trackUsage(planUsageTag, planResult);
    // LIMITE di rate/usage (best-effort), PRIMA di qualunque effetto: la
    // pianificazione è read-only, nessun push/PR ancora. Failover.
    if (isLimitError(planResult)) throw new ProviderLimitError(planResult.output);
    // Un exit non-zero della pianificazione è un fallimento del fix (gestito nel
    // catch → failJob): niente parcheggio, niente piano, niente esecuzione.
    // SCELTA DELIBERATA: il check precede captureQuestion, quindi una domanda
    // che il tool avesse fatto in tempo a scrivere viene IGNORATA. Un run morto
    // male (o andato in timeout, che lancia prima ancora) è inaffidabile per
    // intero: non ci si fida del suo piano, non ci si fida nemmeno della sua
    // domanda — che potrebbe essere mezza formulata o già superata da ciò che il
    // modello ha scoperto dopo. Nessun recupero da fare a valle: la dir
    // deterministica viene ripulita al retry e il file sparisce.
    if (planResult.exitCode !== 0) {
      throw new AgentExitError(planResult.exitCode, planResult.output);
    }
    const question = await captureQuestion(planResult);
    if (question) return question;
    assertPlanNotReplaced(planResult);
    return { kind: "planned", planText: planResult.output };
  };
  // Dipendenze dei passi per-repo (repo-steps.ts), risolte UNA volta: le stesse
  // che la correzione post-PR usa per i suoi worktree.
  const steps: RepoStepsDeps = {
    db,
    jobId: job.id,
    encryptionKey: deps.encryptionKey,
    logPrefix: "[fix]",
    loadEnvFilesFn,
    materializeEnvFilesFn,
    resolveInstallCommandFn,
    runInstallCommand,
    installTimeoutMs,
    resolveTestCommandFn,
    runTestCommand,
    testTimeoutMs,
  };
  try {
    worktreeResult = await mirrors.withProjectWorktrees(
      preparedRepos.map((r) => r.mirrorProject),
      branch,
      async ({ parentDir, worktrees }): Promise<WorktreeResult> => {
        // Heartbeat: il fix può durare a lungo (plan + execute) senza scrivere
        // nel log. Senza questo touchJob periodico, requeueStale crederebbe il
        // job orfano e ne aprirebbe un duplicato. L'interval avvolge il/i run
        // (anche il solo plan run in plan-only) ed è cancellato in finally.
        const heartbeat = setInterval(() => {
          void touchJob(db, job.id).catch(() => {
            // Un bump fallito (DB transitorio) non deve uccidere il fix: il
            // prossimo battito riproverà.
          });
        }, deps.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);
        // unref: l'heartbeat da solo non deve tenere vivo l'event loop.
        heartbeat.unref();
        let output: string;
        let exitCode: number;
        // Stato PER-REPO (vedi RepoState in repo-steps.ts): `prepared` riabbina il
        // worktree al repo preparato (credenziali/comandi) via il repoUrl.
        const repoStates: RepoState<PreparedRepo>[] = worktrees.map(({ project: mp, dir }) => {
          const prepared = repoByUrl.get(mp.repoUrl);
          if (!prepared) {
            // Non dovrebbe accadere: withProjectWorktrees monta esattamente i repo
            // che gli passiamo. Un mismatch è un errore di programmazione.
            throw new Error(`worktree senza repo preparato per ${mp.repoUrl}`);
          }
          return newRepoState(prepared, dir);
        });
        try {
          // FILE D'AMBIENTE + INSTALL, PER OGNI REPO, PRIMA dell'agente. SALTATI in
          // plan-only (read-only). Vedi materializeEnvAndInstall.
          if (fixMode !== "plan-only") {
            await materializeEnvAndInstall(steps, repoStates);
            worktreeSecrets = envSecretsOf(repoStates);
          }
          // PLAN-ONLY: solo il run di pianificazione (Opus, sola lettura) SULLA
          // RADICE del progetto. Si cattura il piano, NON si esegue il fix, NON si
          // committa/pusha. Il plan run gira QUI perché l'agente deve esplorare i
          // repo reali (tutti, come sottocartelle di parentDir).
          if (fixMode === "plan-only") {
            // Domanda all'umano o piano: in entrambi i casi il fix si ferma qui
            // (il parcheggio avviene FUORI, a worktree già smontati).
            return await runPlanPhase(parentDir);
          }

          // FASE 1 — pianificazione (full + twoPhase): modello forte in sola
          // lettura (permission-mode "plan") sulla RADICE del progetto. In
          // execute-only si SALTA: il piano è già stato approvato (job.planText).
          let executePrompt: string;
          if (fixMode === "execute-only") {
            // job.planText è garantito non-null/non-vuoto da resolveFixMode.
            executePrompt = buildFixExecutePrompt(
              { ticket, plan: job.planText!, teamComments, repos: promptRepos },
              lang,
            );
          } else if (twoPhase) {
            const planPhase = await runPlanPhase(parentDir);
            // Domanda all'umano: si esce PRIMA di eseguire (niente commit,
            // niente PR); il fix riprenderà dalla risposta.
            if (planPhase.kind === "question") return planPhase;
            executePrompt = buildFixExecutePrompt(
              { ticket, plan: planPhase.planText, teamComments, repos: promptRepos },
              lang,
            );
          } else {
            // Fase singola (FIX_TWO_PHASE=false): un solo run con il prompt
            // monolitico storico, come prima dell'introduzione delle due fasi.
            executePrompt = buildFixPrompt({ ticket, teamComments, repos: promptRepos }, lang);
          }

          // FASE 2 — esecuzione: modello economico, acceptEdits + allowedTools di
          // test, turni/timeout pieni, SULLA RADICE del progetto. Implementa il fix
          // e scrive il report (nella radice del progetto). In execute-only il piano
          // è già stato approvato: si usa executeModel.
          const result = await runner.run({
            usage: executeUsageTag,
            cwd: parentDir,
            prompt: executePrompt,
            ...(twoPhase || fixMode === "execute-only"
              ? { model: executeModel }
              : singlePhaseModel !== undefined
                ? { model: singlePhaseModel }
                : {}),
            permissionMode: "acceptEdits",
            maxTurns,
            timeoutMs,
            allowedTools: executeAllowedTools,
            builtinTools: nativeToolsWith(NATIVE_TOOLS.fixExecute, executeAllowedTools),
            ...providerOpt,
            ...pluginOpt,
            ...(await sessionOpt("execute")),
          });
          output = result.output;
          exitCode = result.exitCode;
          // Catturato anche su exit non-zero (il CLI riporta usage comunque):
          // registrato dopo la chiusura del worktree, qualunque sia l'esito.
          trackUsage(executeUsageTag, result);

          // LIMITE di rate/usage (best-effort): qui non è ancora stato fatto né
          // git add né commit né push — nessun effetto osservabile. Failover
          // sicuro (niente PR duplicate). Il check è PRIMA dell'AgentExitError.
          if (isLimitError(result)) throw new ProviderLimitError(output);

          if (exitCode !== 0) throw new AgentExitError(exitCode, output);

          // LOOP di self-repair esteso al multi-repo (vedi runSelfRepairLoop): solo
          // con TUTTI i test verdi si procede a commit/push. Il check del budget del
          // ticket gira prima di ogni riparazione e porta al percorso budget-held.
          const loop = await runSelfRepairLoop(steps, {
            states: repoStates,
            maxAttempts: selfRepairMaxAttempts,
            initialOutput: output,
            beforeRepair: () => {
              // CHECK BUDGET-TICKET in-loop (Task 6): stessa logica di oggi, prima di
              // spendere su una ri-riparazione. Esce da withProjectWorktrees con
              // BudgetExceededError → percorso budget-held (NON failJob).
              if (!job.manualTrigger && maxCostUsd != null) {
                const runCost = fixUsages.reduce((sum, u) => sum + (u.usage?.totalCostUsd ?? 0), 0);
                const estimated = ticketCostBaseline + runCost;
                if (estimated >= maxCostUsd) {
                  throw new BudgetExceededError("ticket", maxCostUsd, estimated);
                }
              }
            },
            repair: async (redOutput) => {
              const repair = await runner.run({
                usage: executeUsageTag,
                cwd: parentDir,
                prompt: buildFixRepairPrompt(
                  { ticket, teamComments, testOutput: redOutput },
                  lang,
                ),
                model: executeModel,
                permissionMode: "acceptEdits",
                maxTurns,
                timeoutMs,
                allowedTools,
                builtinTools: nativeToolsWith(NATIVE_TOOLS.fixExecute, allowedTools),
                ...providerOpt,
                ...pluginOpt,
                ...(await sessionOpt("self_repair")),
              });
              trackUsage(executeUsageTag, repair);
              // LIMITE di rate/usage (best-effort): PRIMA del commit/push finale.
              if (isLimitError(repair)) throw new ProviderLimitError(repair.output);
              if (repair.exitCode !== 0) throw new AgentExitError(repair.exitCode, repair.output);
              return repair.output;
            },
          });
          output = loop.output;

          // Test verdi (o nessun test): legge+rimuove il report (è il corpo delle PR
          // e non deve MAI finire nei commit) e committa+pusha OGNI repo modificato.
          // Un commit per repo (autore Stubwise AI), poi il push del branch sul
          // rispettivo mirror. Il ref del branch vive nel mirror e sparisce
          // all'uscita da withProjectWorktrees, quindi il push è QUI.
          const reportContent = await readAndRemoveReport(
            parentDir,
            repoStates.map((state) => state.dir),
          );
          const changedRepos: ChangedRepo[] = [];
          // «Annulla il lavoro» arrivato a CLI già uscito: niente commit né push.
          assertNotCancelled(deps.cancelSignal);
          for (const state of loop.changed) {
            await commitAsStubwise(
              state,
              `${prTitle}\n\nTicket #${ticket.number} — fix automatico di Stubwise AI`,
            );
            // La head si legge QUI, dal worktree: all'uscita da withProjectWorktrees
            // il ref sparisce dal mirror (e mirrors.resolveCommitSha, che fa
            // ensureMirror/fetch --prune, non va chiamata dentro la callback).
            const headSha = (await gitIn(state.dir, ["rev-parse", "HEAD"])).trim();
            await mirrors.pushBranch(state.prepared.mirrorProject, branch);
            changedRepos.push({
              repositoryId: state.prepared.repositoryId,
              name: state.prepared.name,
              mirrorProject: state.prepared.mirrorProject,
              testStatus: loop.testStatusByRepo.get(state.prepared.repositoryId) ?? "skipped",
              changedFiles: state.changedFiles,
              headSha,
            });
          }
          return { kind: "executed", report: reportContent, agentOutput: output, changedRepos };
        } finally {
          // L'heartbeat avvolge TUTTO il lavoro nei worktree: plan, esecuzione,
          // loop di self-repair (ri-esecuzioni dell'agente + run dei test),
          // commit e push. Cancellato qui, qualunque sia l'esito (return/throw).
          clearInterval(heartbeat);
        }
      },
      worktreeOptions,
    );
  } catch (err) {
    // Qualunque sia l'errore, il worktree è già stato rimosso da withWorktree.
    // Consumi dei run di fix (best-effort): se l'agente ha prodotto usage prima
    // di fallire (es. plan riuscito ma execute in errore, nessuna modifica) li
    // registriamo comunque — il lavoro AI è stato speso anche se il job fallisce.
    await recordAllUsages();
    if (err instanceof ProviderLimitError) {
      // LIMITE di rate/usage: NON è un fallimento e NON ci sono effetti
      // osservabili (il limite scatta sempre PRIMA di push/PR — vedi i check
      // dopo ogni runner.run). Il job NON viene chiuso: si torna "limit" così
      // handler.ts fa failover sulla credenziale successiva o, se la catena è
      // esaurita, mette il job in held. Una riga di log per la diagnosi (mai il
      // segreto). I consumi del run sono già stati registrati sopra.
      await appendLog(db, job.id, "[fix] provider AI al limite di rate/usage: failover");
      return { kind: "limit", text: err.agentOutput };
    }
    if (err instanceof BudgetExceededError) {
      // Budget-ticket sforato durante il self-repair: NON è un fallimento. Il
      // worktree è già rimosso; ora (fuori da withWorktree) si applica il
      // percorso budget-held — holdJob + commento + notifica — invece di
      // failJob/notifyFailed. I consumi del run sono già stati registrati sopra.
      return budgetHeld(err.scope, err.limitUsd, err.spentUsd);
    }
    if (err instanceof RunCancelRequestedError) {
      // «Annulla il lavoro» (area 3, 3b.1-bis): come l'annullamento qui sotto
      // — skipped, niente commit, push né PR, niente job.failed, stato del
      // ticket intatto — ma chiesto da una persona, e il commento lo dice.
      const closed = await completeJob(db, job.id, {
        status: "skipped",
        log: `[fix] output prima dell'annullamento:\n${truncateForLog(err.partialOutput)}\n[fix] lavoro annullato da una persona: niente commit, push né PR`,
      });
      if (closed) {
        await recordRunCancelled(db, { ticketId: ticket.id, jobId: job.id, kind: "fix", lang }).catch(async (e: unknown) => {
          await appendLog(db, job.id, `[fix] commento dell'annullamento non scritto: ${e instanceof Error ? e.message : String(e)}`).catch(
            () => undefined,
          );
        });
      }
      return "skipped";
    }
    if (err instanceof AgentRunCancelledError) {
      // ANNULLAMENTO, non fallimento: un maintainer ha fermato l'agente e
      // nessuno gli ha scritto entro il tetto della pausa. Il worktree è già
      // rimosso (niente commit, push né PR); niente job.failed; lo stato del
      // ticket non si tocca. Solo il commento di sistema (job-outcomes.ts).
      const closed = await completeJob(db, job.id, {
        status: "skipped",
        log: `[fix] output prima dell'arresto:\n${truncateForLog(err.partialOutput)}\n[fix] agente fermato da un maintainer, pausa scaduta: lavoro annullato`,
      });
      if (closed) {
        await recordAgentStopExpired(db, { ticketId: ticket.id, kind: "fix", lang, error: err }).catch(
          async (e: unknown) => {
            await appendLog(
              db,
              job.id,
              `[fix] commento dell'annullamento non scritto: ${e instanceof Error ? e.message : String(e)}`,
            ).catch(() => undefined);
          },
        );
      }
      return "skipped";
    }
    if (err instanceof NoChangesError) {
      await failJob(db, job.id, {
        log: `[fix] output agente:\n${truncateForLog(err.agentOutput)}\n[fix] nessuna modifica prodotta: niente PR`,
        error: err.message,
      });
      await notifyFailed(err.message);
      return "failed";
    }
    if (err instanceof PlanReplacedByInterventionError) {
      await failJob(db, job.id, {
        log: `[fix] output della pianificazione dopo un intervento del maintainer:\n${truncateForLog(err.agentOutput)}\n[fix] senza la forma del piano: niente parcheggio né esecuzione`,
        error: err.message,
      });
      await notifyFailed(err.message);
      return "failed";
    }
    if (err instanceof AgentExitError) {
      await failJob(db, job.id, {
        log: `[fix] output agente (exit ${err.exitCode}):\n${truncateForLog(err.agentOutput)}\n[fix] exit non-zero: per prudenza nessuna PR anche se ci fossero modifiche`,
        error: err.message,
      });
      await notifyFailed(err.message);
      return "failed";
    }
    if (err instanceof SelfRepairFailedError) {
      // Fallimento conservativo: i test del repo restano rossi dopo i tentativi
      // di riparazione → niente PR. L'output dei test (troncato) e l'ultimo
      // output dell'agente finiscono nel log per il debug.
      await failJob(db, job.id, {
        log:
          `[fix] output agente:\n${truncateForLog(err.agentOutput)}\n` +
          `[fix] test ancora falliti dopo ${selfRepairMaxAttempts} tentativi di riparazione:\n${truncateForLog(err.testOutput)}\n` +
          `[fix] test rossi: per prudenza nessuna PR`,
        error: err.message,
      });
      await notifyFailed(err.message);
      return "failed";
    }
    if (err instanceof AgentTimeoutError) {
      const message = `fix interrotto per timeout dopo ${err.timeoutMs}ms`;
      await failJob(db, job.id, {
        log: `[fix] output parziale prima del timeout:\n${truncateForLog(err.partialOutput)}`,
        error: message,
      });
      await notifyFailed(message);
      return "failed";
    }
    if (err instanceof AgentRunError) {
      await failJob(db, job.id, {
        log: `[fix] agente non eseguibile: ${err.message}`,
        error: err.message,
      });
      await notifyFailed(err.message);
      return "failed";
    }
    // Errori git/mirror (GitCommandError redige già i segreti) o imprevisti.
    const message = err instanceof Error ? err.message : String(err);
    await failJob(db, job.id, { log: `[fix] errore: ${message}`, error: message });
    await notifyFailed(message);
    return "failed";
  } finally {
    // Le copie filtrate dei plugin servono a TUTTI i run dell'agente, che stanno
    // tutti dentro il blocco qui sopra: qui il loro lavoro è finito, qualunque
    // sia l'esito (piano, esecuzione, domanda, limite, fallimento). La dir
    // temporanea sparisce col run, come il file di config MCP del runner.
    await runPlugins.cleanup();
  }

  // Run riusciti: registra i consumi di TUTTI i run (best-effort) prima di
  // proseguire. Non fa mai fallire il job. Vale sia per plan-only sia per
  // l'esecuzione.
  await recordAllUsages();

  // DOMANDA ALL'UMANO: la pianificazione si è fermata su un bivio (vedi
  // parkAgentQuestion, che fa tutto il lavoro). I worktree sono già smontati
  // (siamo fuori da withProjectWorktrees, come per il parcheggio del piano),
  // quindi l'attesa non tiene aperto nulla sul disco né sul mirror.
  if (worktreeResult.kind === "question") {
    return await parkAgentQuestion({
      db,
      job,
      ticket,
      lang,
      round: questionRound,
      payload: worktreeResult.payload,
      ...(worktreeResult.cliSessionId !== undefined
        ? { cliSessionId: worktreeResult.cliSessionId }
        : {}),
      notifyDeps,
      notifyRefs,
      projectName,
      ticketUrl: url,
      notifyFailed,
    });
  }

  // PLAN-ONLY: la pianificazione è andata a buon fine. Niente PR: si persiste
  // il piano (commento AI + ticket in_progress), si parcheggia il job in
  // awaiting_plan_approval (NON terminale) e si notifica la richiesta di
  // revisione. La ripresa avverrà con un job resumeMode="execute" (execute-only).
  if (worktreeResult.kind === "planned") {
    const { planText } = worktreeResult;
    await db.transaction(async (tx) => {
      await tx.insert(comments).values({
        ticketId: ticket.id,
        authorType: "ai",
        body: `${t(lang, "comment.planProposed")}\n\n${planText}`,
      });
      // Stato precedente riletto DENTRO la transazione: `ticket` è stato
      // caricato all'inizio del run, che può essere durato a lungo.
      const [before] = await tx
        .select({ status: ticketStatusSql })
        .from(tickets)
        .where(eq(tickets.id, ticket.id));
      // Sviluppo prodotti, fetta 2 (D4): il lavoro è già partito (il claim ha guardato il blocco): il suo passo è un FATTO.
      await allowBlockedTransitions(tx);
      const [reached] = await tx
        .update(tickets)
        .set(roleUpdate("in_progress"))
        .where(eq(tickets.id, ticket.id))
        .returning({ status: ticketStatusSql });
      // Audit della transizione: actorId null, la pipeline non è una persona.
      // Senza questo evento la timeline di progetto non saprebbe DA QUANDO il
      // ticket è in lavorazione.
      if (before) {
        await recordTicketStatusChange(tx, {
          ticketId: ticket.id,
          from: before.status,
          to: reached?.status ?? "in_progress",
          actorId: null,
        });
      }
    });
    // Riassunto "in breve" del piano PRIMA del parcheggio, e FUORI da ogni
    // transazione: i worktree del fix sono già smontati (siamo fuori da
    // withProjectWorktrees), quindi questo run non tiene aperto nulla sul disco
    // né sul mirror, e nessuna transazione resta aperta per la sua durata.
    //
    // L'ORDINE È VINCOLANTE. Il riassunto entra nello STESSO UPDATE guardato di
    // parkForPlanApproval, non in una scrittura successiva: solo così la
    // scrittura è protetta dallo stesso guard sulla ownership. Se il riassunto
    // arrivasse dopo — o da un poller che rilegge `awaiting_plan_approval` —
    // potrebbe atterrare su un job nel frattempo riaccodato e reclamato da un
    // altro worker, e competerebbe per giunta sul serializer per-progetto.
    // Fallisce → null → si parcheggia lo stesso: il piano vale, il riassunto è
    // un extra.
    const planSummary = await generatePlanSummary(
      {
        runner: deps.runner,
        usage: { projectId: ticket.projectId, jobId: job.id, phase: "fix" },
        timeoutMs: deps.summaryTimeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS,
        ...(deps.summaryModel !== undefined ? { model: deps.summaryModel } : {}),
        ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
        ...(deps.summariesEnabled !== undefined ? { enabled: deps.summariesEnabled } : {}),
        ...(deps.summariesEnabled !== false ? await sessionOpt("plan_summary") : {}),
      },
      { lang, ticketTitle: ticket.title, planText },
    );

    const parked = await parkForPlanApproval(db, job.id, {
      planText,
      planSummary,
      log: "[fix] piano pronto, in attesa di approvazione",
    });
    if (parked === "cancelled") {
      // «Annulla il lavoro» chiesto mentre pianificava (review dell'area 3,
      // punto 2): chiuso skipped invece del gate; niente job.plan_review.
      await recordRunCancelledSafely(db, { ticketId: ticket.id, jobId: job.id, kind: "fix", lang });
      return "skipped";
    }
    if (parked === "lost") {
      // Ownership persa dopo la pianificazione: il commento e lo stato del
      // ticket sono comunque veri; solo una riga di log, niente overwrite.
      await appendLog(db, job.id, "[fix] ownership persa dopo la pianificazione");
    }
    await notify(
      notifyDeps,
      db,
      {
        kind: "job.plan_review",
        ticketNumber: ticket.number,
        ticketTitle: ticket.title,
        projectName,
        ticketUrl: url,
        // Il riassunto viaggia NELL'EVENTO oltre che in colonna: webhook e DM
        // Slack si consegnano a partire dal payload pubblicato e non rileggono
        // il DB, quindi senza questo campo il riassunto resterebbe confinato
        // alla card web.
        ...(planSummary !== null ? { summary: planSummary } : {}),
      },
      notifyRefs,
    );
    return "awaiting_approval";
  }

  const { report, agentOutput, changedRepos } = worktreeResult;
  const logLines: string[] = [`[fix] output agente:\n${truncateForLog(agentOutput)}`];
  let reportBody: string;
  if (report === null) {
    // Documentato: un diff valido senza report ha comunque valore — si apre
    // la PR con un corpo di cortesia e si lascia traccia nel log.
    reportBody = t(lang, "comment.reportMissing", { filename: REPORT_FILENAME });
    logLines.push(
      `[fix] attenzione: ${REPORT_FILENAME} non trovato, PR aperte con body di fallback`,
    );
  } else {
    reportBody = report.trim();
  }
  const prBody = `${reportBody}\n\n---\n${t(lang, "comment.reportFooter", { number: ticket.number })}`;

  // APERTURA PR MULTIPLA (Fase 3): una PR per OGNI repo modificato, ciascuna via il
  // provider di QUEL repo. Ogni PR aperta produce una riga `ticket_repositories`
  // (branch/prUrl/prState=open) — la fonte di verità dello stato per-repo. Il push
  // è già avvenuto dentro la callback; qui apriamo le PR sull'upstream reale. Un
  // fallimento su un repo è terminale `failed` (i push sono già atterrati): il log
  // nomina branch/upstream per il recupero manuale. `ticket_repositories` viene
  // popolata mano a mano: le righe dei repo già andati a buon fine restano (utili a
  // capire quali PR esistono già in caso di re-run manuale).
  //
  // RISCHIO (fase 8, Task 7): calcolato UNA VOLTA per l'intero fix, sull'unione
  // dei file cambiati in TUTTI i repo toccati — è un rischio del FIX (un fix
  // multi-repo porta il suo rischio di coordinamento a prescindere dal diff),
  // non del singolo repo, e la STESSA valutazione finisce su ogni riga aperta.
  const risk = computeReleaseRisk(
    changedRepos.flatMap((r) => r.changedFiles),
    changedRepos.length,
  );
  const openedPrs: {
    name: string;
    prUrl: string;
    /** Numero della PR letto dall'URL (una volta sola), null se non riconosciuto. */
    prNumber: number | null;
    repositoryId: string;
    headSha: string;
    targetBranch: string;
  }[] = [];
  for (const repo of changedRepos) {
    let prUrl: string;
    try {
      ({ url: prUrl } = await getProviderFn(repo.mirrorProject.provider).openPullRequest(
        repo.mirrorProject,
        { branch, title: prTitle, body: prBody },
      ));
    } catch (err) {
      // Multi-repo con una PR aperta e un'altra fallita: il fix fallisce e NON
      // accoda nessuna review (l'accodamento è l'ultimo passo di un fix riuscito);
      // la PR già aperta la prende il webhook del provider.
      const message = err instanceof Error ? err.message : String(err);
      await failJob(db, job.id, {
        log:
          `${logLines.join("\n")}\n` +
          `[fix] '${repo.name}': branch '${branch}' pushato su ${repo.mirrorProject.repoUrl} ma apertura PR fallita: ${message}\n` +
          `[fix] recupero manuale: elimina il branch '${branch}' sull'upstream (es. git push ${repo.mirrorProject.repoUrl} --delete ${branch}) ` +
          `prima di aprire la PR a mano o ri-accodare il job (un re-run riparte da un branch pulito).` +
          (openedPrs.length > 0
            ? `\n[fix] PR già aperte su questo ticket: ${openedPrs.map((p) => `${p.name} ${p.prUrl}`).join(", ")}`
            : ""),
        error: `apertura PR fallita (${repo.name}): ${message}`,
      });
      await notifyFailed(`apertura PR fallita (${repo.name}): ${message}`);
      return "failed";
    }
    const prNumber = parsePrNumberFromUrl(prUrl);
    // Riga per-repo: branch + PR + stato open. UPSERT sul vincolo (ticketId,
    // repositoryId) così un re-run del fix aggiorna la riga invece di duplicarla.
    await db
      .insert(ticketRepositories)
      .values({
        ticketId: ticket.id,
        repositoryId: repo.repositoryId,
        branch,
        prUrl,
        prState: "open",
        // Numero della PR (Tappa A): la chiave con cui il ciclo di correzione
        // ritrova la PR. null se l'URL è in un formato che non riconosciamo.
        prNumber,
        testStatus: repo.testStatus,
        risk: risk.level,
        riskReason: risk.reason,
      })
      .onConflictDoUpdate({
        target: [ticketRepositories.ticketId, ticketRepositories.repositoryId],
        set: {
          branch,
          prUrl,
          prState: "open",
          prNumber,
          testStatus: repo.testStatus,
          risk: risk.level,
          riskReason: risk.reason,
        },
      });
    openedPrs.push({
      name: repo.name,
      prUrl,
      prNumber,
      repositoryId: repo.repositoryId,
      headSha: repo.headSha,
      targetBranch: repo.mirrorProject.defaultBranch,
    });
    logLines.push(`[fix] '${repo.name}': PR aperta: ${prUrl}`);
  }

  // PR primaria (retro-compatibilità di ai_jobs.prUrl e delle notifiche): la prima
  // aperta. La fonte di verità delle PR resta `ticket_repositories`.
  const primaryPrUrl = openedPrs[0]!.prUrl;
  // Riepilogo delle PR per il commento AI: una riga per repo con il link.
  const prSummary = openedPrs.map((p) => `- ${p.name}: ${p.prUrl}`).join("\n");

  // Commento AI + transizione in_review nella stessa transazione: o il ticket
  // risulta in review CON i link alle PR, o niente. `comment.fixReady` cita la PR
  // primaria; se le PR sono più d'una elenchiamo tutte le sottostanti.
  await db.transaction(async (tx) => {
    await tx.insert(comments).values({
      ticketId: ticket.id,
      authorType: "ai",
      body:
        `${t(lang, "comment.fixReady", { url: primaryPrUrl })}\n\n` +
        (openedPrs.length > 1 ? `${prSummary}\n\n` : "") +
        reportBody,
    });
    // Stato precedente riletto dentro la transazione (vedi sopra: il run può
    // essere durato a lungo dopo il caricamento di `ticket`).
    const [before] = await tx
      .select({ status: ticketStatusSql })
      .from(tickets)
      .where(eq(tickets.id, ticket.id));
    // Sviluppo prodotti, fetta 2 (D4): il lavoro è già partito (il claim ha guardato il blocco): il suo passo è un FATTO.
    await allowBlockedTransitions(tx);
    const [reached] = await tx
      .update(tickets)
      .set(roleUpdate("in_review"))
      .where(eq(tickets.id, ticket.id))
      .returning({ status: ticketStatusSql });
    if (before) {
      await recordTicketStatusChange(tx, {
        ticketId: ticket.id,
        from: before.status,
        to: reached?.status ?? "in_review",
        actorId: null,
      });
    }
  });

  const closed = await completeJob(db, job.id, {
    status: "pr_opened",
    log: logLines.join("\n"),
    prUrl: primaryPrUrl,
  });
  // Ciò che segue una chiusura parte solo se la chiusura è AVVENUTA: con
  // l'ownership persa (es. requeueStale) il job è di chi l'ha ripreso, che sta
  // per cambiare la head — una review accodata qui leggerebbe una head vecchia
  // e, con un verdetto request_changes, consumerebbe un giro del tetto.
  const reviewsToEnqueue: EnqueuePrReviewNowInput[] = [];
  if (!closed) {
    // Le PR esistono e il commento pure (informazione vera comunque); solo una
    // riga di log, niente overwrite, niente promozione né review.
    await appendLog(
      db,
      job.id,
      `[fix] ownership persa dopo l'apertura delle PR (${openedPrs.length}): niente promozione né review, sono di chi ha ripreso il job`,
    ).catch(() => {});
  } else {
    // DOPO L'APERTURA DELLE PR (ciclo review → correzione). Se durante il fix è
    // arrivato un "Request changes" dal provider, è stato salvato come `pending`
    // (non si può rifiutare a chi l'ha premuto) e parte ORA, al posto della
    // review — è una richiesta umana. La promozione è per TICKET
    // (promotePendingForTicket): il job vivo blocca per ticket, e promuovere solo
    // le PR appena aperte lascerebbe ferma la pending di un'altra PR del ticket.
    // Il fix qui è GIÀ terminale: dentro la sua transazione hasJobInFlight lo
    // vedrebbe e non partirebbe niente. Poi, per ogni PR, la PRIMA REVIEW si
    // accoda subito (vedi enqueuePrReviewNow per l'idempotenza) — tranne sulle
    // PR con una correzione aperta, appena promossa o in attesa del suo turno:
    // la review arriverà dopo il suo push. Tutto best-effort: il fix è chiuso.
    // Qui si DECIDE quali PR vanno rivedute; l'accodamento è l'ULTIMO passo del
    // job, dopo la notifica: vedi in fondo.
    const promoted = await promotePendingForTicket(db, job.ticketId).catch(async (err: unknown) => {
      await appendLog(
        db,
        job.id,
        `[fix] promozione delle richieste di correzione in attesa fallita (${err instanceof Error ? err.message : String(err)})`,
      ).catch(() => {});
      return [] as string[];
    });
    for (const id of promoted) {
      await appendLog(db, job.id, `[fix] richiesta di correzione in attesa avviata (${id}) al posto della review`).catch(
        () => {},
      );
    }
    for (const pr of openedPrs) {
      const prNumber = pr.prNumber;
      if (prNumber === null) {
        await appendLog(
          db,
          job.id,
          `[fix] '${pr.name}': numero della PR non leggibile da ${pr.prUrl}: review non accodata`,
        ).catch(() => {});
        continue;
      }
      // Errore della lettura → si accoda la review: una review in più è innocua
      // (la correzione che poi pusha la riaccoda sulla head nuova).
      const hasOpen = await prHasOpenCorrection(db, { repositoryId: pr.repositoryId, prNumber }).catch(() => false);
      if (hasOpen) {
        await appendLog(
          db,
          job.id,
          `[fix] '${pr.name}': richiesta di correzione aperta, la review arriverà dopo il suo push`,
        ).catch(() => {});
        continue;
      }
      reviewsToEnqueue.push({
        repositoryId: pr.repositoryId,
        prNumber,
        prUrl: pr.prUrl,
        prTitle,
        prBody,
        sourceBranch: branch,
        targetBranch: pr.targetBranch,
        headSha: pr.headSha,
      });
    }
  }

  // Notifica job.pr_opened best-effort, DOPO la chiusura del job (stato committato).
  // Cita la PR primaria (payload invariato); il dettaglio per-repo è sul ticket.
  await notify(
    notifyDeps,
    db,
    {
      kind: "job.pr_opened",
      ticketNumber: ticket.number,
      ticketTitle: ticket.title,
      projectName,
      prUrl: primaryPrUrl,
      ticketUrl: url,
      costUsd: null,
    },
    notifyRefs,
  );
  // ULTIMO passo del job, dopo TUTTI i repository e la notifica. Dal claim il
  // poller crea già la riga `pr_reviews` in attesa (C10): accodare a metà
  // (dentro il ciclo dei repo, o prima di una scrittura che segue) farebbe
  // nascere la review di una PR mentre il fix sta ancora aprendo/scrivendo le
  // altre. Chi aggiunge un passo al fix lo mette PRIMA di questo ciclo.
  for (const review of reviewsToEnqueue) {
    await enqueuePrReviewNow(db, review);
  }
  return "pr_opened";
}
