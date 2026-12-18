/**
 * Astrazione sull'agente AI che esegue triage e fix nella pipeline.
 *
 * La pipeline (Task 23/24) chiama AgentRunner due volte per job: triage
 * (model "haiku", pochi turni) e fix (model di default, ~80 turni, timeout
 * lungo). L'implementazione reale (ClaudeCliRunner) shella sul CLI `claude`
 * in modalità headless; FakeAgentRunner permette di testare la pipeline
 * senza quota né modello.
 *
 * Contratto degli errori:
 * - un exit code NON-ZERO è un risultato valido (viene restituito, mai
 *   lanciato): è la pipeline a decidere cosa significa;
 * - AgentRunError per i fallimenti di spawn/opzioni non valide (l'agente
 *   non è mai partito o non è terminato in modo interpretabile);
 * - AgentTimeoutError per i timeout, con l'output parziale: la pipeline
 *   tratta il timeout in modo distinto (job fallito con log).
 */

import type { AgentSegmentLabel, AiOperation } from "@stubwise/shared";
import type { ResolvedProvider } from "../providers/chain.js";
import type { NativeTool } from "./native-tools.js";
import type { RateLimitInfo } from "./rate-limit-event.js";

/**
 * Un singolo server MCP **stdio** locale al run: il CLI lo lancia come processo
 * figlio. Solo stdio (niente SSE/HTTP) perché l'unico caso d'uso è un binario
 * bundlato nell'immagine del worker.
 */
export interface AgentMcpServerConfig {
  /** Eseguibile da lanciare (path o nome in PATH), es. "node". */
  command: string;
  /** Argomenti dell'eseguibile, es. ["/app/dist/ask-user-mcp/index.js"]. */
  args?: string[];
  /**
   * Variabili d'ambiente del SERVER MCP (non del CLI). Viaggiano dentro il file
   * di configurazione, mai nell'allowlist dell'env del CLI: è così che un
   * bridge locale al run riceve i suoi parametri (es. il path del file su cui
   * scrivere) senza che l'allowlist debba essere allargata.
   */
  env?: Record<string, string>;
}

/**
 * Server MCP da abilitare per QUESTO run, e solo per questo run. Il runner li
 * serializza in un file di configurazione effimero e li passa al CLI con
 * `--mcp-config` + `--strict-mcp-config` (quest'ultimo ignora ogni altra
 * configurazione MCP: nei run del worker devono esistere solo questi server).
 * Le chiavi sono i nomi dei server: il tool corrispondente si chiama poi
 * `mcp__<nome>__<tool>` negli `allowedTools`.
 */
/** Una chiamata a uno strumento, o il suo risultato (`onToolEvent`). */
export type AgentToolEvent =
  | { kind: "use"; id: string; name: string; input: unknown }
  | { kind: "result"; id: string; name: string | null; isError: boolean; text: string };

export interface AgentMcpConfig {
  servers: Record<string, AgentMcpServerConfig>;
}

/**
 * Sessione a cui appartiene il run (design 2026-10-08-agent-sessions). Il
 * runner storico la ignora; lo streaming la usa per registrare gli eventi e
 * ricevere gli interventi. Assente = run non registrato (credential test,
 * smoke dei plugin, usage poller).
 */
export interface AgentRunSession {
  /** id della riga agent_sessions (da ensureAgentSession). */
  sessionId: string;
  label: AgentSegmentLabel;
  /**
   * Valori da oscurare negli eventi: l'UNIONE dei .env materializzati in TUTTI
   * i repo del run (`envSecretsOf`, Task 8). Credenziale del provider ed
   * `extraEnv` li aggiunge il runner da sé.
   */
  secrets?: string[];
  /**
   * Chiave del TETTO della pausa («Ferma» senza testo, streaming-cli.ts): i
   * segmenti con la stessa chiave consumano lo STESSO budget. È il LAVORO, non
   * la sessione: `ai_job:<jobId>` per tutti i run di un job (piano, ripresa,
   * esecuzione, self-repair, correzione), `backlog_job:<jobId>` per un deep
   * dive o un turno di chat (la sessione della voce dura giorni e li
   * attraverserebbe tutti). Assente = budget del solo segmento.
   */
  pauseKey?: string;
}

/**
 * Etichetta OBBLIGATORIA di ogni run (design 2026-10-21-modelli-e-consumi):
 * dice a quale tipo di lavoro serve, ed è da qui che `TrackingAgentRunner`
 * (tracking-runner.ts) sceglie il modello configurato e registra i consumi in
 * `agent_runs`. Obbligatoria e non opzionale apposta: un run senza tag, o con
 * un tag sbagliato, falserebbe in silenzio i numeri della pagina Utilizzo —
 * meglio che sia il compilatore a pretenderla a ogni call site.
 */
export interface UsageTag {
  operation: AiOperation;
  /** Progetto del run, per l'aggregazione; null = lavoro d'istanza. */
  projectId: string | null;
  /**
   * Owner facoltativo: AL PIÙ uno (CHECK su `agent_runs`). Due owner fanno
   * fallire l'insert, che è best-effort: il run va avanti, la riga manca.
   */
  jobId?: string;
  prReviewId?: string;
  emailMessageId?: string;
  /** Area 7, F3: l'automazione di un passo di Claude (o di una sua prova). */
  automationId?: string;
  /** …e la sua esecuzione: solo con `automationId`; assente = una prova. */
  automationRunId?: string;
  /**
   * Solo con jobId: fase per i lettori per-ticket (il CHECK
   * `agent_runs_job_phase_check` la pretende quando c'è un job).
   */
  phase?: "triage" | "fix" | "review" | "email_classify" | "calendar_classify" | "analysis";
  /**
   * false = il chiamante scrive da sé le righe (writer storici: triage, fix,
   * correzione, review, posta — che usano `AgentRunResult.runId`). Default
   * true. Le due strade insieme conterebbero il consumo due volte.
   */
  record?: boolean;
  /**
   * true = non sostituire `model` con l'impostazione dell'operazione (la
   * generazione Docs tiene il modello con cui è partita,
   * `doc_generations.model`). Default false.
   */
  modelLocked?: boolean;
}

export interface AgentRunOptions {
  /** Etichetta del run: operazione, progetto, owner (vedi UsageTag). */
  usage: UsageTag;
  /** Working directory dell'agente (il worktree del job). */
  cwd: string;
  /** Prompt completo (può contenere contenuto non fidato del ticket). */
  prompt: string;
  /** Modello, es. "haiku" per il triage; omesso = default del CLI. */
  model?: string;
  /**
   * Pattern di tool da consentire oltre a quelli del permission-mode, es.
   * ["Bash(npm test:*)", "Bash(pnpm test:*)"]. Necessario per la fase di fix:
   * acceptEdits da solo NEGA Bash in headless, ma il prompt di fix chiede
   * all'agente di eseguire i test. Omesso = nessun tool extra.
   */
  allowedTools?: string[];
  /**
   * Pattern di tool da NEGARE, mappati su `--disallowedTools <tools...>` (stesso
   * formato di `allowedTools`: più valori dopo il flag). Il caso d'uso è il
   * registro dei plugin: `Skill(<plugin>:<skill>)` è l'UNICO modo di impedire
   * l'uso di una singola skill di un plugin, perché il CLI cortocircuita
   * `skillOverrides` per le skill con source "plugin". È cintura e bretelle
   * insieme alla copia filtrata del plugin (che la skill la toglie proprio dal
   * disco, così il modello non la vede in elenco): la deny rule è la sola cosa
   * che ne blocca l'ESECUZIONE. Omesso o vuoto = nessun tool negato.
   */
  disallowedTools?: string[];
  /**
   * Server MCP locali a questo run (vedi AgentMcpConfig). Assente o senza
   * server = nessun `--mcp-config`, comportamento storico. Abilitare un server
   * NON ne abilita i tool: vanno elencati anche in `allowedTools` con il nome
   * `mcp__<server>__<tool>`.
   */
  mcpConfig?: AgentMcpConfig;
  /**
   * Plugin Claude Code da caricare per QUESTO run: un `--plugin-dir <path>`
   * ripetuto per ogni elemento, NELL'ORDINE dato (il primo è il plugin base di
   * Stubwise, che porta il contratto della run via hook SessionStart; poi i
   * plugin del registro abilitati per il progetto). Il flag è session-scoped e
   * ortogonale ai settings, funziona anche in headless (`-p`) e carica skill,
   * comandi, agenti, hook e — se c'è — anche il `.mcp.json` del plugin; le
   * skill compaiono namespaced sul `name` di `plugin.json` (es.
   * `superpowers:brainstorming`), ed è quel nome che serve alle deny rule di
   * `disallowedTools`. Che il CLI caricherebbe pure il `.mcp.json` è PROPRIO
   * il motivo per cui qui non arrivano mai le directory originali dei plugin,
   * ma copie filtrate che quel file lo OMETTONO: i server MCP di un run
   * passano solo da `mcpConfig` (invariante «`.mcp.json` dei plugin mai
   * caricato»). Assente o lista vuota = nessun plugin, comportamento storico.
   */
  pluginDirs?: string[];
  /**
   * Spegne le sorgenti di settings del CLI: l'unico valore ammesso è la
   * STRINGA VUOTA, passata come argomento a sé (`--setting-sources` + `""`).
   * Disattiva OGNI sorgente ("user", "project", "local" — in headless il
   * default del CLI sono tutte e tre) e con essa i plugin dell'utente, le
   * `.claude/skills` e il `.mcp.json` della cwd: serve a rendere
   * deterministico l'insieme di skill e hook caricati in un run con i plugin
   * — plugin base + registro, nient'altro. Omesso = nessun flag (vale il
   * default del CLI), che è il comportamento storico.
   *
   * Il tipo è volutamente il solo `""` e NON una lista di sorgenti: una lista
   * avrebbe due grafie per lo stesso argv e, soprattutto, la lista VUOTA
   * significherebbe "spegni tutto" — l'opposto della convenzione di
   * `allowedTools`/`disallowedTools`/`pluginDirs`, dove vuoto = ometti il
   * flag. Nessun chiamante accende sorgenti selettive: quando servirà, si
   * aggiunge un'unione con una lista NON vuota.
   */
  settingSources?: "";
  /**
   * Un file di settings di QUESTO run, mappato su `--settings <path>` (vale
   * anche con `settingSources: ""`, provato sul CLI 2.1.322). Serve agli hook
   * del run: il lavoro di analisi (fetta 4b) ci mette la guardia di WebFetch.
   * Omesso = nessun flag.
   */
  settingsFile?: string;
  /**
   * I tool NATIVI del CLI per questo run (`--tools <lista>`, vedi
   * `native-tools.ts`): un elenco di `NATIVE_TOOLS`, oppure `""`/`[]` per
   * nessuno. ASSENTE = nessun nativo (`--tools ""`): fail-closed, perché dal CLI
   * 2.1.322 i nativi nuovi (CronCreate, RemoteTrigger, SendMessage,
   * PushNotification, ToolSearch…) partono in `-p` senza chiedere permesso, e
   * un elenco dei negati resterebbe indietro. I tool MCP di `mcpConfig` non ne
   * dipendono. Il runner in streaming confronta l'init del CLI con questo
   * elenco e ferma il run se il CLI espone altro.
   */
  builtinTools?: "" | readonly NativeTool[];
  /**
   * Permission mode del CLI claude, mappato su `--permission-mode <mode>`:
   * - "acceptEdits" (default): consente le modifiche ai file ma NEGA Bash in
   *   headless (i comandi vanno abilitati via allowedTools). È la modalità del
   *   run di esecuzione del fix.
   * - "plan": modalità di SOLA ANALISI — il modello esplora (Read/Grep/Glob) e
   *   propone un piano senza modificare file. È la modalità del run di
   *   pianificazione del fix (il modello "costoso", read-only).
   * - "default": permission mode di default del CLI.
   */
  permissionMode?: "default" | "acceptEdits" | "plan";
  /** Numero massimo di turni agentici (> 0). */
  maxTurns: number;
  /** Timeout complessivo in millisecondi (> 0). */
  timeoutMs: number;
  /**
   * Id di una sessione CLI claude da RIPRENDERE, mappato su `--resume <id>`. Il
   * modello ricarica il contesto della sessione (cosa ha già esplorato) e il
   * `prompt` è solo il nuovo turno. Usato dalla sessione di analisi sul codice
   * del backlog: il primo turno omette resumeSessionId (nuova sessione, prompt
   * di priming) e ne ricava il `sessionId` dal risultato; i turni successivi lo
   * passano con la sola domanda. Omesso = nessuna ripresa (sessione nuova).
   */
  resumeSessionId?: string;
  /**
   * Credenziale del provider AI da usare per QUESTO run, risolta dalla catena
   * (vedi providers/chain.ts). Determina come si autentica il CLI claude:
   *  - kind "api_key" → ANTHROPIC_API_KEY (e si esclude CLAUDE_CODE_OAUTH_TOKEN);
   *  - kind "account" → CLAUDE_CODE_OAUTH_TOKEN (e si esclude ANTHROPIC_API_KEY).
   * Assente (catena vuota) → comportamento storico: auth dall'env del container
   * (ANTHROPIC_API_KEY se presente) o dall'OAuth del volume ~/.claude.
   */
  provider?: ResolvedProvider;
  /**
   * Chiamata (sincrona, mai bloccante) per ogni chiamata a uno strumento e per
   * ogni suo risultato, nell'ordine dello stream. Solo StreamingClaudeRunner.
   * La usa il lavoro di analisi (fetta 4b) per il log dei dinieghi della
   * guardia di WebFetch e per riconoscere un WebSearch non disponibile.
   * Un errore della callback si logga e non rompe lo stream.
   */
  onToolEvent?: (event: AgentToolEvent) => void;
  /** Chiamata (fire-and-forget) quando il CLI emette un rate_limit_event; `at` = istante d'arrivo. Solo StreamingClaudeRunner. */
  onRateLimit?: (info: RateLimitInfo, at: Date) => void | Promise<void>;
  /** Vedi AgentRunSession. */
  session?: AgentRunSession;
  /**
   * Il prompt È un messaggio di una persona (sessioni a turni, design
   * 2026-10-14 §3.2): il runner lo scrive su stdin con `uuid = inputId` e lo
   * mette in coda all'eco come un intervento, così l'evento `input` nasce
   * quando il CLI lo prende — col SOLO `text` dell'utente, mai il contesto
   * d'avvio che il prompt può contenere. Senza eco a fine segmento torna al
   * relay (`inputsNotEchoed`). Richiede `session`.
   */
  openingInput?: { inputId: string; text: string; authorUserId: string | null };
  /**
   * Annullamento dall'esterno («Chiudi sessione», voce chiusa): all'abort il
   * runner chiude stdin e termina il processo, e il run rifiuta con
   * `AgentRunCancelledError` (mai un fallimento dell'agente). Già abortito
   * all'ingresso: rifiuta senza avviare il processo.
   */
  signal?: AbortSignal;
}

/**
 * Consumo di un singolo modello dentro un run dell'agente. Un run può usarne
 * più d'uno (es. subagent), quindi `usage.models` è una lista. I conteggi sono
 * sempre presenti (default 0); `costUsd` è opzionale perché il CLI può non
 * riportarlo (versione vecchia, chiave senza usage nel JSON).
 */
export interface AgentModelUsage {
  /** Identificativo del modello riportato dal CLI (es. "claude-opus-4-8"). */
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** Token di scrittura della cache (`cacheCreationInputTokens`); default 0. */
  cacheCreationTokens: number;
  costUsd?: number;
}

/**
 * Consumi complessivi di un run, estratti dal JSON del CLI. Sempre opzionale
 * su AgentRunResult: se il CLI non riporta usage (o il parse fallisce), il
 * campo è semplicemente undefined — il run resta valido, manca solo il dato.
 */
export interface AgentRunUsage {
  /** Costo totale in USD del run, se riportato (`total_cost_usd`). */
  totalCostUsd?: number;
  /** Una voce per modello usato nel run (da `modelUsage`). */
  models: AgentModelUsage[];
}

export interface AgentRunResult {
  /** stdout + stderr combinati del processo agente. */
  output: string;
  /** Exit code del processo: non-zero è un risultato, non un errore. */
  exitCode: number;
  /**
   * Consumi (token + costo) del run, se estratti dal JSON del CLI. Assente
   * quando il CLI non li riporta o il parse fallisce: mai un errore, solo un
   * dato mancante.
   */
  usage?: AgentRunUsage;
  /**
   * Id della sessione CLI del run, estratto dal campo `session_id` del JSON del
   * CLI (parse difensivo). È l'id da passare come `resumeSessionId` al turno
   * successivo della sessione di analisi sul codice. Assente quando il CLI non
   * lo riporta (versione vecchia, parse fallito o output non-JSON): il chiamante
   * ricade sul ri-priming a ogni turno (degradato ma funzionante).
   */
  sessionId?: string;
  /**
   * Interventi del maintainer davvero scritti su stdin durante il run (sessioni
   * degli agenti, solo `StreamingClaudeRunner`). Assente = nessuno (e sempre
   * assente col runner storico). Serve a chi legge l'output come deliverable:
   * con un intervento consegnato l'ultimo `result` può essere una risposta al
   * maintainer invece del deliverable, e la pipeline ne verifica la forma
   * (`planHasRequiredShape` per il piano).
   */
  inputsDelivered?: number;
  /**
   * Id del run generato da `TrackingAgentRunner` (uuid): è il `run_id` delle
   * righe `agent_runs` scritte dal decoratore, e quello che i writer storici
   * (`record: false`) scrivono sulle proprie. Assente coi runner nudi.
   */
  runId?: string;
  /**
   * Il modello con cui il run è partito, come l'ha risolto `TrackingAgentRunner`
   * (`ai_model_settings` → `opts.model`). Assente coi runner nudi o senza un
   * modello esplicito. Serve a chi registra il modello accanto al risultato
   * (il giudizio J2 sulla risposta, rimandi lotto 4).
   */
  model?: string;
}

export interface AgentRunner {
  run(opts: AgentRunOptions): Promise<AgentRunResult>;
  /**
   * true solo per un runner che registra i run in una sessione (lo streaming,
   * con AGENT_STREAMING acceso). La pipeline crea la riga `agent_sessions`
   * SOLO allora (`runnerRecordsSessions`, sessions/owners.ts): col runner
   * storico nessuna sessione nasce, e l'argv resta quello di sempre.
   */
  readonly recordsSessions?: boolean;
}

/**
 * Errore tipato per i fallimenti che impediscono di avere un risultato:
 * opzioni non valide (maxTurns/timeoutMs ≤ 0), preparazione del run fallita
 * (es. la config MCP non scrivibile) o spawn fallito (binario mancante,
 * permessi, kill da segnale esterno). NON copre gli exit code non-zero, che
 * sono risultati validi restituiti al chiamante.
 *
 * `options.cause` conserva l'errore originale (es. l'errore fs) quando il
 * messaggio è una traduzione: il log del job resta leggibile, la diagnostica
 * non si perde.
 */
export class AgentRunError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AgentRunError";
  }
}

/**
 * Errore tipato per i timeout: porta con sé l'output parziale prodotto
 * prima del kill, così la pipeline può fallire il job allegando il log.
 */
export class AgentTimeoutError extends Error {
  /** Output (stdout+stderr) prodotto prima che il processo venisse ucciso. */
  readonly partialOutput: string;
  /** Il timeout configurato che è stato superato. */
  readonly timeoutMs: number;

  constructor(timeoutMs: number, partialOutput: string) {
    super(`Agente ucciso dopo il timeout di ${timeoutMs}ms`);
    this.name = "AgentTimeoutError";
    this.partialOutput = partialOutput;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Il run è stato ANNULLATO da un maintainer: «Ferma» senza testo e nessuna
 * istruzione entro il tetto della pausa (`AGENT_PAUSE_BUDGET_MS`,
 * streaming-cli.ts). Non è un fallimento dell'agente: chi chiama chiude il
 * lavoro come saltato (job `skipped`), senza commit, push, PR né notifica di
 * fallimento, con un commento di sistema da template.
 */
export class AgentRunCancelledError extends Error {
  /** Chi ha premuto «Ferma» (autore dell'intervento), null se non si sa. */
  readonly stoppedByUserId: string | null;
  /** Output prodotto prima dell'arresto (per il log del job, mai altrove). */
  readonly partialOutput: string;
  /** Il tetto della pausa che è scaduto, in ms (per il testo del commento). */
  readonly pauseBudgetMs: number;
  /**
   * Il tetto era GIÀ esaurito quando è arrivato lo «Ferma» (pause precedenti
   * dello stesso run): l'annullamento è stato immediato. Chi scrive il
   * commento lo dice, o il maintainer non capirebbe perché.
   */
  readonly budgetExhaustedAtStop: boolean;

  constructor(
    stoppedByUserId: string | null,
    partialOutput: string,
    pauseBudgetMs: number,
    budgetExhaustedAtStop = false,
  ) {
    super("agente fermato da un maintainer: nessuna istruzione entro il tempo della pausa");
    this.name = "AgentRunCancelledError";
    this.stoppedByUserId = stoppedByUserId;
    this.partialOutput = partialOutput;
    this.pauseBudgetMs = pauseBudgetMs;
    this.budgetExhaustedAtStop = budgetExhaustedAtStop;
  }
}
