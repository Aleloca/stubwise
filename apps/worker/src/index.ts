import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@stubwise/db";
import { createEmbeddingClient } from "@stubwise/embeddings";
import { createPushRelayClient } from "@stubwise/notifications";
import { executeDueRuns } from "./automations/executor.js";
import { startAutomationsPoller } from "./automations/poller.js";
import { ClaudeCliRunner } from "./agent/claude-cli.js";
import type { AgentRunner } from "./agent/runner.js";
import { AGENT_PAUSE_BUDGET_MS } from "./agent/pause-budget.js";
import { StreamingClaudeRunner } from "./agent/streaming-cli.js";
import { startBacklogPoller } from "./backlog/poller.js";
import { startRefineBridge } from "./backlog/refine/bridge.js";
import { RefineScheduler } from "./backlog/refine/scheduler.js";
import { runRefineTurn } from "./backlog/refine/turn.js";
import { createRefineWorktreeRegistry } from "./backlog/refine/worktrees.js";
import { startChatBridge } from "./claude-chat/bridge.js";
import { startServerAnalysisPoller, type ServerAnalysisPoller } from "./server-ops/analysis.js";
import { startServerOpsBridge } from "./server-ops/bridge.js";
import { startServerFixPoller, type ServerFixPoller } from "./server-ops/fix-run.js";
import { askChatQuestion } from "./claude-chat/mention.js";
import { askConversationQuestion } from "./claude-chat/conversation-question.js";
import { writeCapabilities, writeStalledAside } from "./claude-chat/aside.js";
import { ChatScheduler } from "./claude-chat/scheduler.js";
import { turnDispatcher } from "./sessions/turn-dispatch.js";
import { runChatTurn } from "./claude-chat/turn.js";
import { startCredentialTester } from "./agent/credential-tester.js";
import { startUsagePoller } from "./agent/usage-poller.js";
import { effectiveModelDefaults, loadWorkerConfig, modelEnvOperations, type WorkerConfig } from "./config.js";
import { createModelResolver, writeWorkerModelDefaults } from "./agent/model-settings.js";
import { TrackingAgentRunner } from "./agent/tracking-runner.js";
import { requeueWaitingReviewsAtStartup, startPrReviewPoller } from "./review/poller.js";
import { createDocHandler, failDocJobOnError } from "./docs/handler.js";
import { dispatchNode } from "./docs/recursive/node-dispatch.js";
import { createGenerationWorktreeRegistry } from "./docs/recursive/registry.js";
import { startHeartbeat } from "./heartbeat.js";
import { MirrorManager } from "./git/mirrors.js";
import { createGraphifyRunner } from "./graph/graphify-cli.js";
import { startGraphPoller } from "./graph/poller.js";
import { startDriveContentPoller } from "./drive/content-job.js";
import { startFolderSyncPoller } from "./drive/folder-sync.js";
import { createGoogleDriveSource } from "./drive/google-source.js";
import { createExec } from "./drive/extract/exec.js";
import { sweepStaleJobTmps } from "./drive/extract/tmp.js";
import { createDriveReaderCache, loadDriveS3Config } from "./drive/storage-read.js";
import { createHandler, createProjectSerializer } from "./handler.js";
import { createCancelRegistry, startCancelWatch } from "./pipeline/cancel.js";
import { startMonitorAlertPoller } from "./monitor/alerts.js";
import { startReleasePoller } from "./releases/poller.js";
import { startTriageCheckPoller } from "./support/triage-check.js";
import { startProductDocsPoller } from "./product-docs/job.js";
import { PUSH_RELAY_TIMEOUT_MS, startDeliveriesPoller } from "./notify/deliveries-poller.js";
import { startKeyWebhooksPoller } from "./key-webhooks/poller.js";
import { startPluginPoller } from "./plugins/poller.js";
import { startMonitorRollupPoller } from "./monitor/rollup.js";
import { startLimitResumePoller } from "./providers/limit-resume-poller.js";
import type { SelectDeps } from "./providers/select.js";
import { MAX_SNAPSHOT_AGE_MS } from "./providers/usage-window.js";
import { startBriefPoller } from "./briefs/poller.js";
import { startGooglePoller } from "./google/poller.js";
import { startMailSender } from "./google/mail-sender.js";
import { startPulsePoller } from "./pulse/poller.js";
import { startDailyReportPoller } from "./reports/daily-report-poller.js";
import { startNightlyScheduler } from "./nightly/orchestrator.js";
import { DEFAULT_FIX_PLAN_TIMEOUT_MS, DEFAULT_FIX_TIMEOUT_MS } from "./pipeline/fix.js";
import { DEFAULT_TRIAGE_TIMEOUT_MS } from "./pipeline/triage.js";
import { runWorker } from "./queue.js";
import { GUARD_ENTRY, guardReady } from "./analysis/guard-selfcheck.js";
import { resetLiveSegmentsAtStartup, SessionInputRelay } from "./sessions/relay.js";

/**
 * Margine di sicurezza sopra triage+fix prima che un job sia dichiarato
 * orfano: copre il tempo non-agentico del job (clone/worktree, push, apertura
 * PR) e la latenza del poll di requeueStale.
 */
const STALE_MARGIN_MS = 5 * 60_000;

/**
 * INVARIANTE: la soglia di staleness deve superare il tempo MASSIMO che un job
 * legittimo può impiegare, altrimenti requeueStale lo riporterebbe in coda
 * mentre è ancora in corso → PR duplicata sullo stesso progetto. Il triage può
 * ritentare una volta (≈ 2× il suo timeout). Con il fix in DUE FASI il fix gira
 * pianificazione + esecuzione back-to-back, e la PIANIFICAZIONE può girare DUE
 * volte nello stesso job: la ripresa da una risposta umana (`plan_continue`)
 * lancia il run con `--resume` e, se quello muore con exit non-zero — sessione
 * scaduta o di un altro host — ricade su un run di pianificazione pieno (vedi
 * runPlanResume in pipeline/fix.ts). Ognuno dei due è limitato dal plan
 * timeout, quindi il caso peggiore è 2× plan timeout + fix timeout (con la fase
 * singola basta il solo fix). In più il loop di self-repair (Task 5) può
 * aggiungere, dopo l'esecuzione iniziale, fino a SELF_REPAIR_MAX_ATTEMPTS
 * esecuzioni extra dell'agente (ciascuna fino al timeout di fix) e altrettante
 * esecuzioni del comando di test (ciascuna fino a
 * SELF_REPAIR_TEST_TIMEOUT_MS). Inoltre l'install delle dipendenze nel worktree
 * gira UNA SOLA VOLTA prima dell'agente (fino a installTimeoutMs), quindi entra
 * come addendo unico (non per tentativo). L'heartbeat in runFix è la difesa
 * primaria; questa è la rete di sicurezza contro una config rotta.
 *
 * La CORREZIONE post-PR (pipeline/correction.ts) non ha un termine suo: niente
 * triage, niente piano, un solo run di esecuzione + lo stesso install e lo
 * stesso self-repair del fix — cioè un sottoinsieme stretto dei termini qui
 * sopra, sugli STESSI parametri (handler.ts le passa lo stesso `deps.fix`). Coi
 * default: 10' + 30' + 2×(30'+5') = 110' contro i 139' del fix. Chi aggiungesse
 * alla correzione una fase di piano (o un secondo run) deve rifare questo conto.
 * Come nel fix, l'heartbeat avvolge tutto il lavoro nel worktree (install,
 * esecuzione, self-repair, commit, push); in più la correzione ha un tratto
 * PRIMA del worktree che il fix non ha — la rilettura dei commenti della PR
 * (identità, pagine dei commenti, fino a 20 verifiche di permesso), chiamate
 * HTTP senza un timeout loro — e anche quello ha il suo heartbeat: nessun conto
 * di questa funzione potrebbe dargli un tetto. Resta scoperto, come nel fix,
 * solo il non-agentico già nel margine (clone/fetch del mirror, worktree).
 * La REVIEW (review/poller.ts) usa la stessa soglia su `pr_reviews`, ma il suo
 * recovery guarda solo le review PARTITE (`started_at` non null): l'attesa nel
 * serializer non ha heartbeat e non entra in questo conto, la partenza rinnova
 * `last_activity_at` e da lì batte l'heartbeat di run-review.ts.
 *
 * Il runner in STREAMING (sessioni degli agenti, agent/streaming-cli.ts)
 * aggiunge a ogni run al più `STDOUT_DRAIN_MS` (1 s, l'attesa delle ultime
 * righe dopo l'uscita del processo) + `END_WAIT_MS` (5 s, sessions/store.ts:
 * l'attesa delle scritture del segmento in `onEnd`), FUORI dal timeout
 * dell'agente: ≤ 6 s per run, ~1' nel caso peggiore di un fix (≈ 10 run),
 * assorbito da `STALE_MARGIN_MS`. La grazia dopo un `result`
 * (`RESULT_GRACE_MS`) e i turni aperti dagli interventi stanno invece DENTRO
 * il timeout dell'agente: non lo allungano.
 *
 * LA PAUSA («Ferma» senza testo, design queue-stop §2) invece lo allunga: in
 * pausa il timeout dell'agente è SOSPESO (la pausa non mangia il tempo del
 * lavoro). Il tetto è TOTALE per CLAIM del job (`AGENT_PAUSE_BUDGET_MS`,
 * 10', somma di tutte le pause di tutti i segmenti con la stessa `pauseKey`,
 * `ai_job:<jobId>:<startedAt>`: piano, ripresa, esecuzione, self-repair,
 * correzione), quindi entra UNA volta sola nel tempo di un claim — che è ciò
 * che questa soglia misura: coi default 139' + 10' = 149' < 150'
 * (`WORKER_STALE_MINUTES`). La correzione: 110' + 10' = 120'. Il budget sta
 * in memoria del runner (worker a processo singolo, come il serializer): un
 * failover sulla credenziale successiva rientra nello stesso claim e nello
 * stesso budget; un rilancio (claim nuovo, `startedAt` nuovo) ne ha uno
 * pieno, ed è giusto: è un altro run. Durante la pausa l'heartbeat del job (runFix/runCorrection)
 * e quello del segmento continuano a battere. Chi alza il tetto, o lo rende
 * per-segmento, rifà questo conto.
 */
function assertStaleInvariant(
  staleAfterMinutes: number,
  twoPhase: boolean,
  selfRepairMaxAttempts: number,
  selfRepairTestTimeoutMs: number,
  installTimeoutMs: number,
): void {
  const staleMs = staleAfterMinutes * 60_000;
  // Due fasi: plan × 2 (resume fallito + fallback, 10' ciascuno) + execute
  // (30'); fase singola: solo execute (30'), che non ha fase di piano e quindi
  // non può nemmeno riprenderla.
  const fixMaxMs = twoPhase
    ? 2 * DEFAULT_FIX_PLAN_TIMEOUT_MS + DEFAULT_FIX_TIMEOUT_MS
    : DEFAULT_FIX_TIMEOUT_MS;
  // Install: gira una volta, prima dell'agente → addendo unico (non per tentativo).
  const installMs = installTimeoutMs;
  // Self-repair: ogni RE-tentativo è una ri-esecuzione dell'agente (fino al
  // timeout di fix) + un'esecuzione del comando di test (fino al suo timeout).
  // Stima prudente: N × (timeout esecuzione + timeout test).
  const selfRepairMs =
    selfRepairMaxAttempts * (DEFAULT_FIX_TIMEOUT_MS + selfRepairTestTimeoutMs);
  // Pausa: UNA volta, è il tetto totale del job (vedi il docblock).
  const minRequiredMs =
    fixMaxMs +
    installMs +
    selfRepairMs +
    2 * DEFAULT_TRIAGE_TIMEOUT_MS +
    AGENT_PAUSE_BUDGET_MS +
    STALE_MARGIN_MS;
  if (staleMs <= minRequiredMs) {
    throw new Error(
      `WORKER_STALE_MINUTES=${staleAfterMinutes} è troppo basso: deve superare ` +
        `${Math.ceil(minRequiredMs / 60_000)} minuti (timeout fix${twoPhase ? " 2× plan (ripresa + fallback) + execute" : ""}` +
        `${selfRepairMaxAttempts > 0 ? ` + ${selfRepairMaxAttempts}× self-repair (esecuzione + test)` : ""} + install + 2× triage + pausa + margine), ` +
        `altrimenti un job lungo ma vivo verrebbe riaccodato e si aprirebbe una PR duplicata.`,
    );
  }
}

/**
 * Entry point del worker: config → DB → mirror manager → CLI claude →
 * handler (triage → fix, serializzato per progetto) → loop runWorker.
 * Le migrazioni NON si lanciano qui: le applica il server all'avvio, il
 * worker assume che lo schema esista già (vedi packages/db/src/client.ts).
 */

function loadConfigOrExit(): WorkerConfig {
  try {
    return loadWorkerConfig();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

const config = loadConfigOrExit();
// Avvisi non bloccanti (es. un nome di variabile vecchio letto come ripiego).
for (const warning of config.configWarnings) console.warn(`[stubwise-worker] config: ${warning}`);
// Sviluppo prodotti, fetta 4b (review A3): il lavoro di analisi non parte senza la guardia
// di WebFetch compilata; lo si dice subito, non al primo job.
// Review della 4b (A3): l'autocontrollo ESEGUE la guardia su un indirizzo interno e pretende il diniego.
if (!(await guardReady())) console.error(`[stubwise-worker] la guardia di WebFetch (${GUARD_ENTRY}) non supera l'autocontrollo: le analisi di Claude falliranno (analysis_guard_missing)`);
try {
  assertStaleInvariant(
    config.staleAfterMinutes,
    config.fixTwoPhase,
    config.selfRepairMaxAttempts,
    config.selfRepairTestTimeoutMs,
    config.installTimeoutMs,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
const { db, client } = createDb(config.databaseUrl, { poolMax: config.databasePoolMax });

// Dipendenze costruite UNA VOLTA all'avvio e condivise da entrambi gli handler
// (fix e doc-generation): stesso runner CLI e stesso MirrorManager (i mirror sono
// condivisi per repository), così la serializzazione per-progetto vale anche fra
// i due tipi di job (vedi più sotto).
//
// Sessioni degli agenti (design 2026-10-08): in streaming il runner registra
// gli eventi e accetta gli interventi. AGENT_STREAMING=false è il rollback:
// argv e parsing storici, nessuna sessione.
//
// ⚠️ Il worker è UN processo (stessa assunzione del serializer di progetto e
// di requeueWaitingReviews): il relay tiene in memoria l'UNICO registro degli
// stdin vivi, e all'avvio nessun segmento di un processo precedente è vivo.
// Con un worker multi-processo un intervento arriverebbe a un processo che non
// ha quello stdin e verrebbe marcato `session_not_live`: relay e reset si
// rivedono INSIEME al serializer. Entrambi i passi sono fail-open: le sessioni
// non impediscono mai al worker di partire.
if (config.agentStreaming) await resetLiveSegmentsAtStartup(db);
// Sessioni di refinement (design 2026-10-14): lo scheduler nasce più giù (gli
// servono mirror e serializer); il relay gli parla attraverso questa chiusura.
let refineScheduler: RefineScheduler | null = null;
// La chat con Claude (fetta 1): le conversazioni `free` hanno il loro scheduler;
// il relay smista per kind, ESPLICITAMENTE (`turnDispatcher`).
let chatScheduler: ChatScheduler | null = null;
const dispatchTurn = turnDispatcher({
  refine: (id) => refineScheduler?.requestTurn(id),
  chat: (id) => chatScheduler?.requestTurn(id),
  log: (m) => console.warn(m),
});
const relay = config.agentStreaming
  ? new SessionInputRelay({
      db,
      listen: (channel, cb) => client.listen(channel, cb),
      turnStarter: { requestTurn: (id, kind) => dispatchTurn(id, kind) },
    })
  : null;
if (relay) await relay.start();
// Modelli per operazione e consumi (design 2026-10-21-modelli-e-consumi): il
// runner reale è avvolto UNA volta da TrackingAgentRunner, che legge il modello
// da `ai_model_settings` a ogni run e registra i consumi in `agent_runs`. Tutti
// i call site ricevono il decoratore, nessuno il runner nudo.
const modelResolver = createModelResolver(db, console);
const runner: AgentRunner = new TrackingAgentRunner({
  inner: relay ? new StreamingClaudeRunner({ hooks: relay }) : new ClaudeCliRunner(),
  db,
  models: modelResolver,
});
// Default effettivi (env + codice) per la UI delle impostazioni: best-effort,
// un errore non ferma l'avvio.
await writeWorkerModelDefaults(db, effectiveModelDefaults(config), console, modelEnvOperations(process.env));
const mirrors = new MirrorManager({ mirrorsDir: config.mirrorsDir });

// Serializzatore per-progetto CONDIVISO fra fix e doc-generation: un doc-job e
// un fix-job dello stesso progetto si accodano alla STESSA catena e non si
// sovrappongono mai (un fix di progetto tiene worktree su tutti i suoi repo; il
// fetch --prune di MirrorManager cancellerebbe il branch stubwise/* non ancora
// pushato dell'altro). Vedi handler.ts.
const serializer = createProjectSerializer();

// Scelta dell'account per OGNI run `claude` del worker (providers/select.ts):
// UNA sola istanza, passata all'handler del fix e ai poller (Task A5/A6), così
// soglia di sfondo e log sono gli stessi ovunque.
const select: SelectDeps = {
  db,
  encryptionKey: config.encryptionKey,
  backgroundWeeklyThreshold: config.backgroundWeeklyThreshold,
  log: (m) => console.warn(m),
  // Limite dell'auth storica del container (nessun provider abilitato): in
  // memoria, condiviso da tutti i lavori del processo (Task A6, fix 1).
  legacyLimit: { until: null },
};

// «Annulla il lavoro» in esecuzione (area 3, 3b.1-bis, `pipeline/cancel.ts`):
// il registro dei job in corso, svegliato dal NOTIFY del server e, come rete,
// dal controllo della colonna `cancel_requested_at` ogni 10 s. Fail-open: senza
// LISTEN resta il controllo periodico. Un worker a processo singolo, come il relay.
const cancels = createCancelRegistry();
const stopCancelWatch = await startCancelWatch({
  db,
  registry: cancels,
  listen: (channel, cb) => client.listen(channel, cb),
  log: (line) => console.error(`[stubwise-worker] ${line}`),
});

const handler = createHandler(
  {
    db,
    runner,
    cancels,
    // Triage, fix e correzione risolvono il modello prima del log (stesso
    // resolver del decoratore): log e run nominano lo stesso modello.
    models: modelResolver,
    mirrors,
    encryptionKey: config.encryptionKey,
    select,
    graphsDir: config.graphsDir,
    // Volume dei plugin del registro d'istanza (fase 3): i run del fix caricano
    // i plugin abilitati sul progetto (copia filtrata per-run).
    pluginsDir: config.pluginsDir,
    // URL pubblico per i link nelle notifiche webhook (vuoto = solo path).
    publicUrl: config.publicUrl,
    triage: {
      // Riassunto "in breve" del fallimento (fase 7, Task 9): stesso
      // interruttore/modello del riassunto del piano qui sotto — un job può
      // fallire già in triage (output non valido, timeout), non solo nel fix.
      summariesEnabled: config.summariesEnabled,
      summaryModel: config.summaryModel,
    },
    fix: {
      twoPhase: config.fixTwoPhase,
      planModel: config.fixPlanModel,
      executeModel: config.fixExecuteModel,
      planTimeoutMs: config.fixPlanTimeoutMs,
      // Tetto di domande `ask_user` per job: arriva fin dentro l'env del server
      // MCP del run di pianificazione (ASK_USER_MAX_ROUNDS).
      questionMaxRounds: config.agentQuestionMaxRounds,
      selfRepairMaxAttempts: config.selfRepairMaxAttempts,
      testTimeoutMs: config.selfRepairTestTimeoutMs,
      installTimeoutMs: config.installTimeoutMs,
      // Riassunto "in breve" del piano (fase 5): un run di solo testo subito
      // prima del parcheggio, sullo stesso profilo di modello della PR review.
      summariesEnabled: config.summariesEnabled,
      summaryModel: config.summaryModel,
    },
  },
  serializer,
);

// Client di embedding (OpenAI-compatibile) costruito una volta: la pipeline di
// doc-generation chunk+embed le pagine generate. Config via env (vedi config.ts).
const embeddingClient = createEmbeddingClient({
  baseUrl: config.embeddingBaseUrl,
  model: config.embeddingModel,
  ...(config.embeddingApiKey !== undefined ? { apiKey: config.embeddingApiKey } : {}),
});

// Registro IN-PROCESSO dei worktree di generazione del DAG (M7): l'orientamento vi
// registra il worktree aperto, i job-nodo ne ricavano la `dir`, la finalizzazione lo
// chiude. Espone activeRepositoryIds per la mutua esclusione col fix (un fix farebbe
// fetch --prune cancellando il ref checked-out del worktree). È un contenitore
// in-memoria: a un riavvio del worker gli handle sono persi e il dispatch fa fallire
// pulitamente le generazioni interrotte (fail-on-restart, vedi node-dispatch.ts).
const generationRegistry = createGenerationWorktreeRegistry();

// Handler del TRIGGER doc-generation (M7): avvia l'ORIENTAMENTO (apre+registra il
// worktree, semina il DAG), serializzato per-progetto col fix (serializer condiviso)
// SOLO per la durata dell'orientamento; il resto della generazione è retto dal
// registro (activeRepositoryIds) e dal dispatch dei nodi. Il timeout di ogni run
// dell'agente è DOC_AGENT_TIMEOUT_MS (default 8', più corto del fix).
const docHandler = createDocHandler(
  {
    db,
    runner,
    mirrors,
    registry: generationRegistry,
    encryptionKey: config.encryptionKey,
    model: config.docGenerationModel,
    models: modelResolver,
    agentTimeoutMs: config.docAgentTimeoutMs,
    maxTurns: config.docModuleMaxTurns,
    // Volume dei knowledge graph (fase 2c): col grafo del repository l'orientamento
    // semina i prompt con la mappa delle aree; senza, tutto identico a prima.
    graphsDir: config.graphsDir,
    // Scelta dell'account: generazione completa = lavoro di sfondo (Task A6).
    select,
  },
  serializer,
);

// Dispatch dei JOB-NODO del DAG (M7): il loop lo chiama quando non ci sono fix da
// fare e c'è capacità; reclama un nodo (explore/synthesize), risolve il worktree dal
// registro (o lo riapre on-demand), esegue la fase e — a DAG completo — finalizza la
// generazione. I job-nodo parallelizzano fino alla concorrenza del worker.
const dispatchNodeFn = (track: (work: Promise<void>) => void): Promise<boolean> =>
  dispatchNode(
    {
      db,
      runner,
      registry: generationRegistry,
      finalize: { embeddingClient },
      model: config.docGenerationModel,
      agentTimeoutMs: config.docAgentTimeoutMs,
      maxTurns: config.docModuleMaxTurns,
      maxDepth: config.docMaxDepth,
      maxNodes: config.docMaxNodes,
      maxProductPages: config.docProductMaxPages,
      // Scelta dell'account dei nodi: sfondo, col pin della generazione (Task A6).
      select,
      // Volume dei knowledge graph (fase 2c): i run di esplorazione dei nodi possono
      // interrogare il grafo sulla propria area; senza grafo nulla cambia.
      graphsDir: config.graphsDir,
      publicUrl: config.publicUrl,
    },
    track,
  );

// Shutdown pulito: al primo segnale il loop smette di reclamare job e
// attende quelli in volo (runWorker si risolve solo a job conclusi).
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.error(`[stubwise-worker] ricevuto ${signal}: attendo i job in corso e mi fermo`);
    controller.abort();
  });
}

// Review rimaste IN ATTESA nella catena in memoria del processo precedente:
// tornano in coda PRIMA che qualunque poller parta (review/poller.ts,
// requeueWaitingReviews — un solo processo worker per istanza).
// Best-effort: un errore (DB giù all'avvio) si logga e il worker parte lo
// stesso — le righe restano in attesa e ci riprova il prossimo avvio.
await requeueWaitingReviewsAtStartup(db);

// Sonda d'uso: se idle + giro supera la validità dello snapshot, fra due sonde
// lo snapshot è stantio e select.ts ammette l'account ai lavori di sfondo anche
// al 100% (si spenderebbe overage). Soglia derivata da MAX_SNAPSHOT_AGE_MS.
if (
  config.usagePollMinutes > 0 &&
  (config.usageProbeIdleMinutes + config.usagePollMinutes) * 60_000 > MAX_SNAPSHOT_AGE_MS
) {
  console.warn(
    `[stubwise-worker] config: USAGE_PROBE_IDLE_MINUTES (${config.usageProbeIdleMinutes}) + USAGE_POLL_MINUTES ` +
      `(${config.usagePollMinutes}) supera la validità di uno snapshot (${MAX_SNAPSHOT_AGE_MS / 60_000}'): ` +
      "fra una sonda e l'altra lo snapshot è stantio e l'account è ammesso ai lavori di sfondo anche al 100% " +
      "(overage). Abbassa USAGE_PROBE_IDLE_MINUTES.",
  );
}

// Sonda d'uso degli account fermi (agent/usage-poller.ts): task SEPARATO dal loop
// dei job, su un proprio intervallo. È BEST-EFFORT (non fa mai crashare il
// worker) e NON tocca il lock/heartbeat né i timeout dei job (nessun impatto
// sull'invariante WORKER_STALE_MINUTES). Si ferma sullo stesso AbortSignal.
startUsagePoller({
  db,
  encryptionKey: config.encryptionKey,
  intervalMinutes: config.usagePollMinutes,
  idleMinutes: config.usageProbeIdleMinutes,
  signal: controller.signal,
});

// Tester delle credenziali AI (Polish-A): task SEPARATO dal loop dei job, sul
// proprio intervallo. Raccoglie le richieste di test marcate `pending` dal
// server ed esegue un `claude -p` di prova con quella credenziale. È
// BEST-EFFORT (non fa mai crashare il worker) e NON tocca il lock/heartbeat né
// i timeout dei job (nessun impatto sull'invariante WORKER_STALE_MINUTES). Si
// ferma sullo stesso AbortSignal.
startCredentialTester({
  db,
  encryptionKey: config.encryptionKey,
  intervalMs: config.credentialTestPollSeconds * 1000,
  signal: controller.signal,
});

// GIRO NOTTURNO (Piano B, Task B9): all'orario NIGHTLY_START (ora di Roma)
// riassume i commit nuovi di ogni repository dei progetti con daily report o
// Docs notturni, accoda i daily report del giorno UTC chiuso (li scrive il
// poller del daily report qui sotto), poi nota di rilascio e pagine dei Docs,
// a turno fra i repository. Si ferma quando la quota finisce e riprende ogni 15
// minuti. Ha sostituito l'aggiornamento dei Docs a ogni push (`doc_auto_update`,
// rimosso col Task B11). Fetch, elenchi e worktree nel serializer per-progetto;
// i run fuori.
// Usa la STESSA scelta dell'account (`select`) di tutto il worker. Si ferma
// sullo stesso AbortSignal.
startNightlyScheduler({
  db,
  mirrors,
  runner,
  serializer,
  select,
  embeddingClient,
  publicUrl: config.publicUrl,
  config: {
    start: config.nightlyStart,
    alertRuns: config.nightlyAlertRuns,
    summaryWindowDays: config.commitSummaryWindowDays,
    diffMaxChars: config.commitDiffMaxChars,
    commitSummaryModel: config.commitSummaryModel,
    releaseNotesModel: config.releaseNotesModel,
    docsNightlyModel: config.docsNightlyModel,
    docAgentTimeoutMs: config.docAgentTimeoutMs,
    docModuleMaxTurns: config.docModuleMaxTurns,
  },
  log: (m) => console.warn(m),
  signal: controller.signal,
});

// Poller dell'automazione PR Review: task SEPARATO dal loop dei job, sul
// proprio intervallo. Reclama i pending di pr_review_jobs scaduti (debounce)
// ed esegue la review (agente read-only in plan mode) nella CATENA
// PER-PROGETTO (serializer condiviso: niente sovrapposizione col fetch
// --prune dello stesso progetto). È BEST-EFFORT e non tocca il lock/heartbeat
// dei job. Si ferma sullo stesso AbortSignal.
startPrReviewPoller({
  db,
  mirrors,
  runner,
  encryptionKey: config.encryptionKey,
  model: config.prReviewModel,
  maxTurns: config.prReviewMaxTurns,
  agentTimeoutMs: config.prReviewTimeoutMs,
  // Riassunto "in breve" della PR (fase 5): un run di solo testo appeso alla
  // review, scritto nella stessa transazione di verdetto e analisi.
  summariesEnabled: config.summariesEnabled,
  summaryModel: config.summaryModel,
  publicUrl: config.publicUrl,
  graphsDir: config.graphsDir,
  staleMinutes: config.staleAfterMinutes,
  serializer,
  select,
  intervalSeconds: config.prReviewPollSeconds,
  signal: controller.signal,
});

// Resume poller dei limiti provider: task SEPARATO dal loop dei job, sul
// proprio intervallo. Riprende le generazioni Docs `paused` e riaccoda i job
// `held` con held_reason "limit" quando la scelta dell'account (la stessa del
// run) ha un candidato con margine (snapshot /usage fresco per gli account) o
// dopo il cooldown a tempo (api_key o snapshot stantio). È BEST-EFFORT (non fa mai crashare il worker) e NON
// tocca il lock/heartbeat né i timeout dei job in lavorazione (agisce solo su
// stati fermi: paused/held). Si ferma sullo stesso AbortSignal.
startLimitResumePoller({
  db,
  // La STESSA scelta dei run (preflight D7): si riprende solo ciò che il run
  // potrebbe davvero eseguire adesso.
  select,
  headroomPercent: config.limitResumeHeadroomPercent,
  cooldownMs: config.limitResumeCooldownMs,
  backgroundPauseMaxMs: config.docsBackgroundPauseMaxMs,
  intervalMinutes: config.limitResumePollMinutes,
  signal: controller.signal,
});

// Poller dell'OUTBOX delle notifiche (`notification_deliveries`): task SEPARATO
// dal loop dei job, sul proprio intervallo breve (default 5"). `publishNotification`
// scrive inbox e outbox ma non invia nulla: è QUESTO poller a spedire le consegne
// dovute sul loro canale: i webhook in uscita (il gating dei toggle è già stato
// applicato al publish) e le push. I DM Slack non ci sono più dal ritiro del
// web vecchio (R2): una consegna Slack rimasta in coda si chiude `skipped`. Il claim pre-schedula il ritentativo (backoff
// 30s×2^n, 5 tentativi) quindi un crash a metà invio non perde la consegna. È BEST-EFFORT
// (non fa mai crashare il worker) e NON tocca il lock/heartbeat dei job. Si ferma
// sullo stesso AbortSignal.
const notifyLogger = {
  warn: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "notify: warning"}`, obj),
  error: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "notify: error"}`, obj),
};
startDeliveriesPoller({
  db,
  logger: notifyLogger,
  // Il segreto dei webhook è cifrato nelle instance settings con la stessa
  // chiave del server.
  encryptionKey: config.encryptionKey,
  // Il link dell'avviso di sicurezza nel DM si deriva da qui (`openUrl`).
  publicUrl: config.publicUrl,
  // Client del relay push, o `null` se le push sono spente (`PUSH_RELAY_URL=`).
  // Il timeout è quello STRETTO del poller, non il default del client: vedi
  // PUSH_RELAY_TIMEOUT_MS.
  pushRelay: config.push
    ? createPushRelayClient({ url: config.push.relayUrl, timeoutMs: PUSH_RELAY_TIMEOUT_MS })
    : null,
  intervalSeconds: config.notifyPollSeconds,
  signal: controller.signal,
});

// Fetta 3 di «API pubbliche»: i webhook delle chiavi API. Smista `data_events`
// e consegna, firmando; `data` lo chiede al server come la chiave (token di resa).
startKeyWebhooksPoller({
  db,
  encryptionKey: config.encryptionKey,
  serverUrl: config.webhookServerUrl,
  intervalSeconds: config.keyWebhooksPollSeconds,
  signal: controller.signal,
});

// Poller del DAILY ACTIVITY REPORT (standup): task SEPARATO dal loop dei job,
// sul proprio intervallo. Consuma i report `queued` (accodati dal giro notturno
// e dalla rigenerazione manuale): per ogni commit del giorno la descrizione è il
// suo riassunto (`commit_summaries`, scritto ora se manca, COMMIT_SUMMARY_MODEL),
// poi il riassunto del progetto e quelli per sviluppatore (DAILY_REPORT_MODEL).
// Solo il lavoro git passa dalla CATENA PER-PROGETTO (niente sovrapposizione col
// fetch --prune del mirror); i run girano fuori. Timeout della review. È BEST-EFFORT (non fa mai
// crashare il worker) e NON tocca il lock/heartbeat dei job. Si ferma sullo
// stesso AbortSignal.
startDailyReportPoller({
  db,
  mirrors,
  runner,
  encryptionKey: config.encryptionKey,
  serializer,
  select,
  maxAuthorsPerProject: config.dailyReportMaxAuthorsPerProject,
  retentionDays: config.dailyReportRetentionDays,
  model: config.dailyReportModel,
  commitSummaryModel: config.commitSummaryModel,
  commitDiffMaxChars: config.commitDiffMaxChars,
  agentTimeoutMs: config.prReviewTimeoutMs,
  intervalMinutes: config.dailyReportPollMinutes,
  signal: controller.signal,
});

// Poller del BACKLOG DI DISCOVERY: task SEPARATO dal loop dei job, sul proprio
// intervallo. Reclama i job `backlog_jobs` queued (intake e stima) e li
// esegue nella CATENA PER-PROGETTO (serializer condiviso col fix/doc-generation/
// review/daily-report: niente sovrapposizione col fetch --prune del mirror).
// Intake e stima girano su una dir vuota (ragionano sul testo del prompt). Il
// provider AI lo sceglie selectProviders (Task A5). È BEST-EFFORT (non fa mai
// crashare il worker) e NON tocca il lock/heartbeat dei job. Si ferma sullo
// stesso AbortSignal.
//
// workDir: una dir temporanea vuota e innocua (cwd dei run di intake e stima,
// senza worktree), creata all'avvio sotto os.tmpdir() come le parent dei worktree.
const backlogWorkDir = mkdtempSync(join(tmpdir(), "stubwise-backlog-"));
// Logger del backlog: minimale (warn/error), soddisfa anche il RetrievalLogger
// del retrieval RAG dell'intake. Il worker non usa pino: si appoggia a console.
const backlogLogger = {
  warn: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "backlog: warning"}`, obj),
  error: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "backlog: error"}`, obj),
};
startBacklogPoller({
  db,
  embeddingClient,
  runner,
  serializer,
  logger: backlogLogger,
  mergeThreshold: config.backlogMergeThreshold,
  similarThreshold: config.backlogSimilarThreshold,
  publicUrl: config.publicUrl,
  model: config.backlogModel,
  agentTimeoutMs: config.backlogAgentTimeoutMs,
  workDir: backlogWorkDir,
  select,
  intervalSeconds: config.backlogPollSeconds,
  signal: controller.signal,
});

// SESSIONI DI REFINEMENT DEL BACKLOG (design 2026-10-14): solo col runner in
// streaming (il relay esiste solo lì). Ponte dei tool su loopback, registro
// dei worktree, scheduler dei turni (FUORI dal serializer: il serializer si
// usa solo per aprire i worktree) e sweep d'inattività ogni 60 s. Al riavvio
// non serve un recupero: `resetLiveSegmentsAtStartup` azzera i segmenti, gli
// input rimasti `pending` diventano turni alla prima sveglia del relay, e un
// input d'apertura rimasto `delivered` senza eco resta nella trascrizione
// com'è (spec §5.5).
// Fail-open come il resto delle sessioni: un ponte che non parte spegne il
// refinement (nessuno scheduler, i messaggi restano `pending`), mai il worker.
const refineWorktrees = createRefineWorktreeRegistry();
let refineBridge: Awaited<ReturnType<typeof startRefineBridge>> | null = null;
if (relay) {
  try {
    refineBridge = await startRefineBridge({ db });
  } catch (error) {
    console.error(`[stubwise-worker] ponte del refinement non avviato, sessioni di refinement spente: ${String(error)}`);
  }
}
if (relay && refineBridge) {
  const bridge = refineBridge;
  const scheduler = new RefineScheduler({
    db,
    maxConcurrent: config.backlogRefineMaxConcurrent,
    idleMinutes: config.backlogRefineIdleMinutes,
    bridge,
    worktrees: refineWorktrees,
    listen: (channel, cb) => client.listen(channel, cb),
    log: (m) => console.warn(m),
    runTurn: (input) =>
      runRefineTurn(
        {
          db,
          runner,
          mirrors,
          serializer,
          worktrees: refineWorktrees,
          bridge,
          encryptionKey: config.encryptionKey,
          graphsDir: config.graphsDir,
          pluginsDir: config.pluginsDir,
          model: config.backlogModel,
          maxTurns: config.backlogRefineMaxTurns,
          turnTimeoutMs: config.backlogRefineTurnTimeoutMs,
          select,
          log: (m) => console.warn(m),
        },
        input,
      ),
  });
  scheduler.attachRelay(relay);
  await scheduler.start();
  refineScheduler = scheduler;
  const sweep = setInterval(() => void scheduler.sweepIdle(), 60_000);
  sweep.unref();
  // Al segnale di arresto: niente turni né sweep nuovi DURANTE il drain dei
  // job; i turni in corso li annulla `shutdown()` in coda.
  controller.signal.addEventListener(
    "abort",
    () => {
      clearInterval(sweep);
      scheduler.stopAcceptingTurns();
    },
    { once: true },
  );
}

// Chat con Claude (fetta 1): turni a sola lettura, come il refinement ma senza
// worktree. Il ponte chiama il server (`CHAT_SERVER_URL`) col token del turno.
// Fail-open: un ponte che non parte spegne la chat (i messaggi restano
// `pending`), mai il worker.
let chatBridge: Awaited<ReturnType<typeof startChatBridge>> | null = null;
if (relay) {
  try {
    // `ask_question` di @Claude nella Chat (area 4, fetta 3): la scrive il worker nel DB.
    chatBridge = await startChatBridge({
      serverUrl: config.chatServerUrl,
      // Area 10, F2: nella conversazione libera (c'è l'input del turno) la domanda va in `claude_conversation_questions`.
      // Area 10, F3 (S2): «Hypothesis» e «Details» del lavoro fermo.
      stalledAside: async (sessionId, stalled) => {
        await writeStalledAside(db, sessionId, stalled);
      },
      // Area 10, F7 (S0): l'elenco di ciò che Claude sa fare, con gli id del server.
      capabilities: async (sessionId, json) => {
        await writeCapabilities(db, sessionId, json);
      },
      askQuestion: (sessionId, args, inputId) => (inputId !== undefined ? askConversationQuestion(db, sessionId, inputId, args) : askChatQuestion(db, sessionId, args)),
    });
  } catch (error) {
    console.error(`[stubwise-worker] ponte della chat non avviato, chat con Claude spenta: ${String(error)}`);
  }
}
if (relay && chatBridge) {
  const bridge = chatBridge;
  const scheduler = new ChatScheduler({
    db,
    maxConcurrent: config.chatMaxConcurrent,
    bridge,
    listen: (channel, cb) => client.listen(channel, cb),
    log: (m) => console.warn(m),
    runTurn: (input) =>
      runChatTurn(
        {
          db,
          runner,
          bridge,
          model: config.backlogModel,
          maxTurns: config.chatMaxTurns,
          turnTimeoutMs: config.chatTurnTimeoutMs,
          select,
          log: (m) => console.warn(m),
        },
        input,
      ),
  });
  scheduler.attachRelay(relay);
  await scheduler.start();
  chatScheduler = scheduler;
  const sweep = setInterval(() => void scheduler.sweep(), 10 * 60_000);
  sweep.unref();
  controller.signal.addEventListener(
    "abort",
    () => {
      clearInterval(sweep);
      scheduler.stopAcceptingTurns();
    },
    { once: true },
  );
}

// Area 8, F4b, S5: l'analisi per SERVER all'apertura di un episodio (sole
// letture, tetti di Impostazioni, budget dell'istanza). Il ponte degli
// strumenti vive qui, su loopback; il modello lo risolve il TrackingAgentRunner
// (`server_analysis`). Fail-open: un ponte che non parte spegne le analisi,
// mai il worker (gli episodi restano, senza diagnosi).
let serverOpsBridge: Awaited<ReturnType<typeof startServerOpsBridge>> | null = null;
let serverAnalysisPoller: ServerAnalysisPoller | null = null;
let serverFixPoller: ServerFixPoller | null = null;
try {
  serverOpsBridge = await startServerOpsBridge({ db, encryptionKey: config.encryptionKey, log: (m) => console.warn(m) });
  serverAnalysisPoller = startServerAnalysisPoller({ db, encryptionKey: config.encryptionKey, publicUrl: config.publicUrl, runner, bridge: serverOpsBridge, select, log: (m) => console.warn(m) });
  controller.signal.addEventListener("abort", () => serverAnalysisPoller?.stop(), { once: true });
  // S6: la correzione (piano nuovo, passi approvati) su un giro suo: un passo può attendere minuti.
  serverFixPoller = startServerFixPoller({ db, encryptionKey: config.encryptionKey, runner, bridge: serverOpsBridge, select, log: (m) => console.warn(m) });
  controller.signal.addEventListener("abort", () => serverFixPoller?.stop(), { once: true });
} catch (error) {
  console.error(`[stubwise-worker] ponte dei server non avviato, analisi dei server spente: ${String(error)}`);
}

// Poller della coda del KNOWLEDGE GRAPH (graphify): task SEPARATO dal loop dei
// job, sul proprio intervallo. Reclama i `graph_jobs` queued claimabili (il
// webhook push fa debounce spostando notBefore) ed esegue la build nella CATENA
// PER-PROGETTO (serializer condiviso col fix/doc-generation/review/backlog: la
// build apre un worktree sul mirror e il labeling usa il claude CLI, quindi non
// deve sovrapporsi agli altri job dello stesso progetto). Riusa il MirrorManager
// condiviso; il CLI graphify è invocato da un runner dedicato (nessun agente).
// È BEST-EFFORT (non fa mai crashare il worker) e NON tocca il lock/heartbeat né
// i timeout dei job. Si ferma sullo stesso AbortSignal.
const graphLogger = {
  warn: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "graph: warning"}`, obj),
  error: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "graph: error"}`, obj),
};
startGraphPoller({
  db,
  mirrors,
  graphify: createGraphifyRunner(config.graphifyBin),
  logger: graphLogger,
  encryptionKey: config.encryptionKey,
  graphsDir: config.graphsDir,
  labelEnabled: config.graphLabelEnabled,
  timeoutMs: config.graphBuildTimeoutMs,
  serializer,
  intervalSeconds: config.graphPollSeconds,
  signal: controller.signal,
});

// Poller del CONTENUTO dei file del Drive (area 5, fetta 3): legge il file dallo
// storage in SOLA LETTURA (`drive/storage-read.ts`, solo chiavi `drive/`), ne
// estrae il testo con poppler/tesseract/libheif dietro `prlimit`, scrive il
// riassunto (drive_summary, senza tool) e gli embedding. Fuori dal serializer
// per progetto (non tocca mirror né worktree), uno per volta, best-effort.
// Le tmp dei job del contenuto rimaste da un worker morto (review della F3).
void sweepStaleJobTmps().then(
  (n) => n > 0 && console.error(`[stubwise-worker] drive: tolte ${n} tmp di job rimaste`),
  (error: unknown) => console.error("[stubwise-worker] drive: pulizia delle tmp non riuscita", error),
);
// Un lettore dello storage (e un client S3) riusato, distrutto all'arresto (review della F3).
const driveReaders = createDriveReaderCache(() => loadDriveS3Config(db, config.encryptionKey));
controller.signal.addEventListener("abort", () => driveReaders.close(), { once: true });
startDriveContentPoller({
  db,
  reader: () => driveReaders.get(),
  exec: createExec({ prlimit: true }),
  runner,
  select,
  model: effectiveModelDefaults(config).drive_summary,
  embeddings: embeddingClient,
  log: (m) => console.error(`[stubwise-worker] ${m}`),
  intervalSeconds: config.driveContentPollSeconds,
  signal: controller.signal,
  // Area 6, F5b: i riferimenti Google si leggono con la LORO casella (B3).
  google: createGoogleDriveSource({ db, encryptionKey: config.encryptionKey }),
});
// Area 6, F5b (B5, QB1 = b): le cartelle Google collegate, al collegamento, a
// «Sincronizza ora» e una volta al giorno, con la casella di chi le ha
// collegate; un lease per cartella; solo letture.
startFolderSyncPoller({
  db,
  encryptionKey: config.encryptionKey,
  log: (m) => console.error(`[stubwise-worker] ${m}`),
  intervalSeconds: config.driveContentPollSeconds,
  signal: controller.signal,
});

// Poller delle AUTOMATIONS (area 7): il consumatore degli eventi scritti dai
// trigger della 0169 e l'esecutore delle esecuzioni dovute. FUORI dal
// serializer per-progetto; un riavvio non perde niente (vedi `poller.ts`).
startAutomationsPoller({
  db,
  // F3: i passi di Claude passano dal runner che traccia (modello di `automation_step`, consumi in `agent_runs`).
  execute: () => executeDueRuns({ db, runner, select, encryptionKey: config.encryptionKey, log: (m) => console.error(`[stubwise-worker] ${m}`) }),
  log: (m) => console.error(`[stubwise-worker] ${m}`),
  intervalSeconds: config.automationsPollSeconds,
  signal: controller.signal,
});

// Poller del REGISTRO PLUGIN: task SEPARATO dal loop dei job, sul proprio
// intervallo. Reclama i `plugin_jobs` e fa due cose: materializza un plugin
// registrato dall'admin in <PLUGINS_DIR>/<slug>/<sha> (fetch senza auth, guard
// sui symlink, `claude plugin validate --strict`, inventario, potatura degli sha
// vecchi e degli spegnimenti orfani) ed esegue lo smoke run che verifica che le
// sue skill siano davvero visibili al CLI. NON usa il serializer per-progetto:
// il registro è d'istanza e non tocca mirror né worktree; la mutua esclusione
// sulla stessa dir la dà l'indice unico parziale della coda. È BEST-EFFORT (non
// fa mai crashare il worker) e NON tocca il lock/heartbeat né i timeout dei job.
// Si ferma sullo stesso AbortSignal.
const pluginLogger = {
  info: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "plugins: info"}`, obj),
  warn: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "plugins: warning"}`, obj),
  error: (obj: unknown, msg?: string) =>
    console.error(`[stubwise-worker] ${msg ?? "plugins: error"}`, obj),
};
startPluginPoller({
  db,
  pluginsDir: config.pluginsDir,
  select,
  logger: pluginLogger,
  intervalSeconds: config.pluginPollSeconds,
  signal: controller.signal,
});

// Poller di ROLLUP + retention delle metriche di monitoraggio: task SEPARATO
// dal loop dei job, sul proprio intervallo. Aggrega i campioni fini oltre le
// 48h in bucket da 5' e applica la retention (tutto in una transazione con
// rollback su errore). È BEST-EFFORT (non fa mai crashare il worker) e NON tocca
// il lock/heartbeat né i timeout dei job. Si ferma sullo stesso AbortSignal.
startMonitorRollupPoller({
  db,
  intervalMinutes: config.monitorRollupIntervalMinutes,
  signal: controller.signal,
});

// Poller di VALUTAZIONE ALERT del monitoraggio: task SEPARATO dal loop dei job,
// sul proprio intervallo (più frequente del rollup: allarmi reattivi). Per ogni
// server valuta offline/soglie sostenute/check down con isteresi ed emette
// monitor.alert/recovered via il dispatch di default. publicUrl dalla config (i
// link nei payload). È BEST-EFFORT (non lancia mai) e NON tocca il
// lock/heartbeat né i timeout dei job. Si ferma sullo stesso AbortSignal.
startMonitorAlertPoller({
  db,
  publicUrl: config.publicUrl,
  intervalMinutes: config.monitorAlertIntervalMinutes,
  signal: controller.signal,
});

// Area 8, F1: il poller dei RILASCI — le run di CI del commit di merge e il
// commit in produzione, per lo stato derivato; `release.failed` al primo
// fallimento. Legge soltanto (nessuna pipeline, nessun deploy). Best-effort.
startReleasePoller({
  db,
  encryptionKey: config.encryptionKey,
  publicUrl: config.publicUrl,
  intervalSeconds: config.releasePollSeconds,
  signal: controller.signal,
});

// Area 8, F3 (S10, G-1 del maintainer): il giudizio sul triage di Support dopo
// il silenzio. Una sessione breve del CLI dal runner del worker (Haiku di
// default, `support_triage_check`, nessun tool), una volta per silenzio, nel
// budget mensile. Fuori dal serializer di progetto (niente mirror). Best-effort.
startTriageCheckPoller({
  db,
  runner,
  select,
  intervalSeconds: 60,
  signal: controller.signal,
  log: (message) => console.warn(message),
});

// Area 11, F5: Claude aggiorna la doc di prodotto dalle fonti (la coda
// `product_doc_jobs`, riempita dai trigger della 0210). Un lavoro per volta,
// sotto il serializer del suo progetto; il modello lo risolve il
// TrackingAgentRunner (`product_doc_update`).
startProductDocsPoller({
  db,
  runner,
  select,
  serializer,
  intervalSeconds: 20,
  signal: controller.signal,
  log: {
    warn: (obj, msg) => console.warn(`[stubwise-worker] ${msg ?? ""}`, obj),
    info: (obj, msg) => console.error(`[stubwise-worker] ${msg ?? ""}`, obj),
  },
});

// Poller del PULSE PROATTIVO: task SEPARATO dal loop dei job, sul proprio
// intervallo. Solo dentro la finestra oraria d'istanza (ora locale in
// PULSE_TIMEZONE, weekend escluso di default) cerca i progetti con
// pulseEnabled+backlogEnabled che sono FERMI — nessun job AI in volo, nessuna
// decisione umana pendente — e con voci proponibili nel backlog, e pubblica una
// `project.pulse` con le prime 3 proposte del ranking deterministico. Nessun
// agente, nessun mirror: è tutto SQL, quindi NON usa il serializer per-progetto.
// È BEST-EFFORT (non fa mai crashare il worker) e NON tocca il lock/heartbeat
// dei job. Si ferma sullo stesso AbortSignal.
startPulsePoller({
  db,
  publicUrl: config.publicUrl,
  sendWindow: {
    timezone: config.pulseTimezone,
    hour: config.pulseSendHour,
    weekdaysOnly: config.pulseWeekdaysOnly,
  },
  intervalMinutes: config.pulsePollMinutes,
  signal: controller.signal,
});

// Poller del BRIEF SETTIMANALE: task SEPARATO dal loop dei job, sul proprio
// intervallo. Dentro la finestra settimanale (giorno + ora locali in
// PULSE_TIMEZONE, che è l'UNICO fuso dell'istanza) accoda il brief della
// settimana appena chiusa per ogni progetto con weeklyBriefEnabled, e a OGNI
// tick genera i brief in coda — anche quelli richiesti a mano dalla UI, che
// così non aspettano lunedì. Un run di solo testo per brief, su una dir
// temporanea vuota: nessun mirror, quindi NON usa il serializer per-progetto.
// Riusa modello e timeout della review. È BEST-EFFORT (non fa mai crashare il
// worker) e NON tocca il lock/heartbeat dei job. Si ferma sullo stesso
// AbortSignal. BRIEF_POLL_MINUTES=0 non avvia nulla: è il rollback.
startBriefPoller({
  db,
  runner,
  select,
  publicUrl: config.publicUrl,
  window: {
    timezone: config.pulseTimezone,
    weekday: config.briefWeekday,
    hour: config.briefSendHour,
  },
  model: config.summaryModel,
  agentTimeoutMs: config.prReviewTimeoutMs,
  intervalMinutes: config.briefPollMinutes,
  signal: controller.signal,
});

// Poller delle CASELLE GOOGLE (fase 6): task SEPARATO dal loop dei job, sul
// proprio intervallo. Per ogni casella dovuta (proposte accese, non
// disabilitata) rinnova l'access token dal refresh token cifrato, sincronizza
// Gmail in incrementale (History API, con resync per query quando la history è
// scaduta), PRE-FILTRA sui soli metadati con le regole di routing di tutti i
// progetti e scarica il corpo solo dei messaggi in perimetro; poi classifica i
// messaggi `new` con un run di solo testo (nessun tool, dir vuota), traccia gli
// eventi del calendario e infine PUBBLICA le proposte: una card in inbox per il
// SOLO proprietario della casella (audience `mailbox_owner`, mai gli admin),
// scritta nella stessa transazione che chiude la riga d'origine.
// Nessun mirror e NESSUN serializer per-progetto: i run
// di classificazione non toccano un worktree. È BEST-EFFORT (non fa mai
// crashare il worker) e NON tocca il lock/heartbeat dei job. Si ferma sullo
// stesso AbortSignal. GMAIL_POLL_MINUTES=0 non avvia nulla: è il rollback.
// Area 6, F3 (D6): l'invio della posta allo scadere dei 10 s che il server
// trattiene. Svegliato dal NOTIFY dell'Invia, col controllo ogni 2 s; parte
// dopo aver segnato falliti gli invii interrotti da un riavvio.
startMailSender({
  db,
  encryptionKey: config.encryptionKey,
  listen: (channel, cb) => client.listen(channel, cb),
  logger: {
    info: (m) => console.error(`[stubwise-worker] ${m}`),
    warn: (m) => console.error(`[stubwise-worker] ${m}`),
    error: (m) => console.error(`[stubwise-worker] ${m}`),
  },
  signal: controller.signal,
});

startGooglePoller({
  db,
  encryptionKey: config.encryptionKey,
  intervalMinutes: config.gmailPollMinutes,
  // «Aggiorna ora» (area 6, F1.2): la sveglia dal NOTIFY del server, col
  // ripiego ogni 15 s sulla colonna. Spento il poller, niente LISTEN.
  listen: (channel, cb) => client.listen(channel, cb),
  retentionDays: config.gmailRetentionDays,
  classifyMaxPerTick: config.gmailMaxPerTick,
  // Fase 2 del tick: la classificazione dei segnali. Stesso runner CLI del
  // resto del worker, ma un run senza tool su una dir temporanea vuota (il
  // testo di un'email non è fidato: vedi google/classify.ts).
  runner,
  select,
  gmailModel: config.gmailModel,
  // Fase 6b (Task 5): il tetto sul FAN-OUT di un messaggio, collegato qui —
  // senza questo filo la classificazione userebbe sempre il default di
  // `classify.ts` e l'env `GMAIL_MAX_PROJECTS_PER_MESSAGE` sarebbe inerte.
  maxProjectsPerMessage: config.gmailMaxProjectsPerMessage,
  // Fase 6c (Task 6): tetto giornaliero per casella e cooldown per thread,
  // collegati qui — senza questo filo `GMAIL_MAX_PER_DAY` e
  // `GMAIL_THREAD_COOLDOWN_MINUTES` sarebbero inerti (userebbero sempre i
  // default di `classify.ts`).
  gmailMaxPerDay: config.gmailMaxPerDay,
  gmailThreadCooldownMinutes: config.gmailThreadCooldownMinutes,
  closuresAuto: config.closuresAuto,
  signal: controller.signal,
});

console.error(
  `[stubwise-worker] avviato (concurrency ${config.concurrency}, db-pool ${config.databasePoolMax}, mirrors in ${config.mirrorsDir}` +
    `, sonda d'uso ${config.usagePollMinutes > 0 ? `ogni ${config.usagePollMinutes}' (fermi da ${config.usageProbeIdleMinutes}')` : "disabilitata"}` +
    `, credential-test ${config.credentialTestPollSeconds > 0 ? `ogni ${config.credentialTestPollSeconds}"` : "disabilitato"}` +
    `, giro notturno alle ${config.nightlyStart} Europe/Rome` +
    `, pr-review ${config.prReviewPollSeconds > 0 ? `ogni ${config.prReviewPollSeconds}"` : "disabilitato"}` +
    `, limit-resume ${config.limitResumePollMinutes > 0 ? `ogni ${config.limitResumePollMinutes}'` : "disabilitato"}` +
    `, daily-report ${config.dailyReportPollMinutes > 0 ? `ogni ${config.dailyReportPollMinutes}'` : "disabilitato"}` +
    `, backlog ${config.backlogPollSeconds > 0 ? `ogni ${config.backlogPollSeconds}"` : "disabilitato"}` +
    `, backlog-refine ${refineScheduler ? `max ${config.backlogRefineMaxConcurrent} (idle ${config.backlogRefineIdleMinutes}')` : relay ? "disabilitato (ponte non avviato)" : "disabilitato (AGENT_STREAMING=false)"}` +
    `, chat ${chatScheduler ? `max ${config.chatMaxConcurrent}` : relay ? "disabilitata (ponte non avviato)" : "disabilitata (AGENT_STREAMING=false)"}` +
    `, graph ${config.graphPollSeconds > 0 ? `ogni ${config.graphPollSeconds}"` : "disabilitato"}` +
    `, plugins ${config.pluginPollSeconds > 0 ? `ogni ${config.pluginPollSeconds}" (in ${config.pluginsDir})` : "disabilitato"}` +
    `, monitor-rollup ${config.monitorRollupIntervalMinutes > 0 ? `ogni ${config.monitorRollupIntervalMinutes}'` : "disabilitato"}` +
    `, monitor-alert ${config.monitorAlertIntervalMinutes > 0 ? `ogni ${config.monitorAlertIntervalMinutes}'` : "disabilitato"}` +
    `, pulse ${config.pulsePollMinutes > 0 ? `ogni ${config.pulsePollMinutes}' (finestra ${config.pulseSendHour}:00 ${config.pulseTimezone}${config.pulseWeekdaysOnly ? ", feriali" : ""})` : "disabilitato"}` +
    `, brief ${config.briefPollMinutes > 0 ? `ogni ${config.briefPollMinutes}' (finestra giorno ${config.briefWeekday} ${config.briefSendHour}:00 ${config.pulseTimezone})` : "disabilitato"}` +
    `, google ${config.gmailPollMinutes > 0 ? `ogni ${config.gmailPollMinutes}' (retention ${config.gmailRetentionDays > 0 ? `${config.gmailRetentionDays}gg` : "nessuna"}, modello ${config.gmailModel})` : "disabilitato"}` +
    `, push ${config.push ? `relay ${config.push.relayUrl}` : "spente (PUSH_RELAY_URL vuota)"})`,
);
// POLITICA DI PRIORITÀ doc vs fix (Task 5.4): i fix hanno la precedenza. Il
// loop satura la concorrenza con i fix in coda; reclama UN doc-job per tick solo
// quando NON c'è alcun fix da fare e resta capacità. Le generazioni di
// documentazione (lunghe/costose) non affamano mai i fix dei bug. Single-process:
// nessuno slot dedicato, si condivide il budget di concorrenza.
console.error(
  "[stubwise-worker] doc-generation a DAG ATTIVA: priorità ai fix; job-nodo e trigger di generazione solo con capacità libera e nessun fix in coda. " +
    "Mutua esclusione fix↔generazione: i fix dei progetti con un worktree di generazione aperto sono esclusi dal claim (invariante del mirror).",
);
// Area 9, F4: l'heartbeat per lo Stato dell'istanza (J-2 = a: coi lavori in mano).
const heartbeat = startHeartbeat({
  db,
  workerId: `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`,
  concurrency: config.concurrency,
  running: () => [
    ...cancels.ids().map((id) => ({ kind: "ai_job", id })),
    ...generationRegistry.activeGenerationIds().map((id) => ({ kind: "doc_generation", id })),
  ],
});
controller.signal.addEventListener("abort", () => heartbeat.stop(), { once: true });
await runWorker({
  db,
  handler,
  docHandler,
  docHandlerOnError: failDocJobOnError,
  dispatchNode: dispatchNodeFn,
  activeGenerationProjectIds: () => generationRegistry.activeProjectIds(),
  concurrency: config.concurrency,
  staleAfterMinutes: config.staleAfterMinutes,
  signal: controller.signal,
});
await refineScheduler?.shutdown();
await refineBridge?.close();
await chatScheduler?.shutdown();
await chatBridge?.close();
serverAnalysisPoller?.stop();
serverFixPoller?.stop();
await serverOpsBridge?.close();
relay?.stop();
stopCancelWatch();
await client.end();
console.error("[stubwise-worker] fermato");
