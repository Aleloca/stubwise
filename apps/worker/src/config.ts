import { loadPushConfig, type PushConfig } from "@stubwise/notifications";
import type { AiOperation } from "@stubwise/shared";
import { z } from "zod";
import { NIGHTLY_START_RE } from "./nightly/clock.js";

/**
 * Configurazione del worker via variabili d'ambiente, validata con Zod come
 * quella del server (apps/server/src/config.ts): un solo errore leggibile
 * che elenca tutte le variabili mancanti o non valide (self-hosting).
 * ENCRYPTION_KEY deve essere la STESSA del server: è la chiave con cui il
 * server cifra git_accounts.encrypted_credentials che il worker decifra
 * (caricando l'account collegato al progetto del ticket).
 */

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Una stringa vuota (es. `VAR=` copiata da .env.example) usa il default. */
function emptyAsUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

/**
 * Il fuso orario è un nome IANA che l'ambiente conosce? Unico modo affidabile:
 * chiederlo a `Intl`, che lancia `RangeError` su un fuso sconosciuto. Preferito a
 * `Intl.supportedValuesOf("timeZone")` perché quella lista è CANONICA e non
 * contiene gli alias storici (`Europe/Kiev`, `Asia/Calcutta`) che restano validi
 * e diffusi nei file di configurazione.
 */
function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const envSchema = z.object({
  DATABASE_URL: z.url({
    error: (issue) =>
      issue.input === undefined
        ? "variabile mancante: URL di connessione Postgres (es. postgres://user:pass@host:5432/stubwise)"
        : "deve essere un URL di connessione valido (es. postgres://user:pass@host:5432/stubwise)",
  }),
  ENCRYPTION_KEY: z
    .string({
      error: () =>
        "variabile mancante: chiave di cifratura, la STESSA del server (genera con: openssl rand -base64 32)",
    })
    .refine((value) => BASE64_RE.test(value) && Buffer.from(value, "base64").length === 32, {
      error: "deve essere 32 byte codificati in base64 (genera con: openssl rand -base64 32)",
    }),
  MIRRORS_DIR: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il path della directory dei mirror git" })
      .min(1)
      .default("/var/stubwise/mirrors"),
  ),
  WORKER_CONCURRENCY: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 1 e 16 (es. 2)" })
      .int("deve essere un intero tra 1 e 16 (es. 2)")
      .min(1, "deve essere un intero tra 1 e 16 (es. 2)")
      .max(16, "deve essere un intero tra 1 e 16 (es. 2)")
      .default(2),
  ),
  DATABASE_POOL_MAX: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 1 e 100 (es. 10)" })
      .int("deve essere un intero tra 1 e 100 (es. 10)")
      .min(1, "deve essere un intero tra 1 e 100 (es. 10)")
      .max(100, "deve essere un intero tra 1 e 100 (es. 10)")
      .default(10),
  ),
  // Soglia di staleness per requeueStale: un job in lavorazione senza
  // heartbeat oltre questo limite è orfano di un worker crashato e torna in
  // coda. Deve restare > del tempo massimo di un job: vedi l'invariante
  // verificata in index.ts. Min 1; il default 150 min supera con margine
  // l'invariante col fix in due fasi (2× plan 10' — la ripresa da una risposta
  // può lanciare un run `--resume` fallito PIÙ il fallback pieno — + fix 30')
  // PIÙ il loop di self-repair (2 RE-tentativi × (fix 30' + test 5') = 70') +
  // install (una volta) 10' + 2× triage 2' + margine 5' ≈ 139', PIÙ il tetto
  // totale della pausa di un job («Ferma» senza testo, AGENT_PAUSE_BUDGET_MS)
  // 10' = 149'.
  WORKER_STALE_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in minuti (es. 150)" })
      .int("deve essere un intero ≥ 1 in minuti (es. 150)")
      .min(1, "deve essere un intero ≥ 1 in minuti (es. 150)")
      .default(150),
  ),
  // Fix in DUE FASI per ridurre i costi: un modello "forte" (FIX_PLAN_MODEL)
  // analizza il bug in sola lettura e produce un piano; un modello più
  // economico (FIX_EXECUTE_MODEL) implementa il fix seguendo il piano. Con
  // FIX_TWO_PHASE=false si esegue un singolo run con FIX_EXECUTE_MODEL (il
  // comportamento storico, utile per confronto/rollback).
  FIX_PLAN_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. opus)" })
      .min(1)
      .default("opus"),
  ),
  FIX_EXECUTE_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. sonnet)" })
      .min(1)
      .default("sonnet"),
  ),
  FIX_TWO_PHASE: z.preprocess(
    (value) => (value === "" ? undefined : value === "true" ? true : value === "false" ? false : value),
    z.boolean({ error: "deve essere true o false" }).default(true),
  ),
  // Sessioni degli agenti dal vivo (design 2026-10-08): true = runner in
  // streaming (eventi registrati, interventi possibili); false = argv e parsing
  // storici, nessuna sessione nuova. È il rollback innocuo.
  AGENT_STREAMING: z.preprocess(
    (value) => (value === "" ? undefined : value === "true" ? true : value === "false" ? false : value),
    z.boolean({ error: "deve essere true o false" }).default(true),
  ),
  // Timeout dedicato del run di pianificazione (default 10'): più corto del fix
  // perché è sola analisi. Entra nell'invariante di staleness in index.ts
  // (plan + fix invece di 2× fix), così la soglia resta più contenuta.
  FIX_PLAN_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero > 0 in millisecondi (es. 600000)" })
      .int("deve essere un intero > 0 in millisecondi (es. 600000)")
      .min(1, "deve essere un intero > 0 in millisecondi (es. 600000)")
      .default(600_000),
  ),
  // Tetto di DOMANDE (tool `ask_user`) che l'agente può porre in UN job di fix,
  // contando anche quelle già risposte. Vale solo per i run che pianificano
  // davvero (`plan-only` e la fase 1 del flusso a due fasi): in esecuzione
  // diretta da un piano salvato nessuno può chiedere. Superato il tetto il tool
  // non registra più nulla e istruisce l'agente a scegliere da sé, documentando
  // la scelta nel piano — così una pianificazione non può rimbalzare all'umano
  // all'infinito. Deve restare allineata a DEFAULT_AGENT_QUESTION_MAX_ROUNDS
  // (pipeline/ask-user.ts), il fallback quando il valore non viene iniettato:
  // l'invariante è verificata da un test in config.test.ts.
  //
  // MINIMO 1, e `0` è RIFIUTATO invece di significare "domande disattivate":
  // questo numero viaggia come stringa nell'env del server MCP
  // (`ASK_USER_MAX_ROUNDS`), che lo legge con readPositiveInt e su un valore
  // < 1 degrada sul PROPRIO default (5) — chi scrive 0 sperando di spegnere le
  // domande otterrebbe quindi il comportamento di default, cioè l'opposto. Un
  // interruttore per disattivare `ask_user` non esiste: per non essere
  // interrotti si mette il tetto a 1 (una domanda sola) o si esegue un piano
  // già salvato, che non fa domande per costruzione.
  AGENT_QUESTION_MAX_ROUNDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 5)" })
      .int("deve essere un intero ≥ 1 (es. 5)")
      .min(1, "deve essere un intero ≥ 1 (es. 5)")
      .default(5),
  ),
  // Loop di self-repair (Task 5): dopo il run di esecuzione, il WORKER esegue
  // da sé il comando di test del repo nel worktree; se i test falliscono
  // reinvoca l'agente con l'output del fallimento, fino a questo numero di
  // RE-tentativi (1 esecuzione iniziale + fino a N riparazioni). 0 = loop
  // disattivato (comportamento storico: si committa senza eseguire i test).
  // Entra nell'invariante di staleness in index.ts perché può aggiungere fino a
  // N esecuzioni extra dell'agente + altrettanti run del comando di test.
  SELF_REPAIR_MAX_ATTEMPTS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 (es. 2; 0 = disattivato)" })
      .int("deve essere un intero ≥ 0 (es. 2; 0 = disattivato)")
      .min(0, "deve essere un intero ≥ 0 (es. 2; 0 = disattivato)")
      .default(2),
  ),
  // Timeout di OGNI esecuzione del comando di test nel loop di self-repair
  // (default 5'). Entra nell'invariante di staleness in index.ts.
  SELF_REPAIR_TEST_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero > 0 in millisecondi (es. 300000)" })
      .int("deve essere un intero > 0 in millisecondi (es. 300000)")
      .min(1, "deve essere un intero > 0 in millisecondi (es. 300000)")
      .default(300_000),
  ),
  // Timeout dell'install delle dipendenze nel worktree (default 10'). L'install
  // gira UNA SOLA VOLTA, prima dell'agente, così le sue dipendenze sono già
  // presenti. Entra nell'invariante di staleness in index.ts come addendo unico
  // (non per tentativo).
  INSTALL_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero > 0 in millisecondi (es. 600000)" })
      .int("deve essere un intero > 0 in millisecondi (es. 600000)")
      .min(1, "deve essere un intero > 0 in millisecondi (es. 600000)")
      .default(600_000),
  ),
  // URL pubblico dell'istanza, usato SOLO per comporre il link al ticket nelle
  // notifiche webhook in uscita. Opzionale: vuoto (default) = il link è il solo
  // path (/tickets/:id). Gli slash finali vengono rimossi così la concatenazione
  // non produce doppi slash.
  PUBLIC_URL: z.preprocess(
    (value) => (typeof value === "string" ? value.replace(/\/+$/, "") : value),
    z.string().default(""),
  ),
  // Intervallo in minuti della sonda d'uso degli account fermi (task separato
  // dal loop dei job, vedi agent/usage-poller.ts): lancia un run minimo il cui
  // rate_limit_event rinfresca lo snapshot. È BEST-EFFORT e non tocca i timeout
  // dei job. 0 = disabilitato. Default 5'.
  USAGE_POLL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Inattività (minuti) oltre la quale la sonda d'uso rilegge un account: lo
  // snapshot più vecchio di così si rinfresca. Intero ≥ 1, default 30. Il tetto
  // di attendibilità dello snapshot (MAX_SNAPSHOT_AGE_MS, 45') è una costante.
  USAGE_PROBE_IDLE_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in minuti (es. 30)" })
      .int("deve essere un intero ≥ 1 in minuti (es. 30)")
      .min(1, "deve essere un intero ≥ 1 in minuti (es. 30)")
      .default(30),
  ),
  // Intervallo di poll (secondi) del tester delle credenziali AI (task separato
  // dal loop dei job, vedi agent/credential-tester.ts): raccoglie le richieste
  // di test marcate `pending` dal server ed esegue un `claude -p` di prova con
  // quella credenziale. Più frequente dell'usage-poll perché è interattivo
  // (l'admin attende l'esito in UI). È BEST-EFFORT e non tocca i timeout dei
  // job. 0 = disabilitato. Default 5".
  CREDENTIAL_TEST_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Modello usato dalla pipeline di generazione della documentazione (Docs):
  // un run per modulo che scrive la pagina tecnica/funzionale. Forte per
  // default (qualità della prosa e comprensione del codice), come FIX_PLAN_MODEL.
  DOC_GENERATION_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. opus)" })
      .min(1)
      .default("opus"),
  ),
  // Timeout (ms) di OGNI singola chiamata dell'agente nella generazione dei Docs
  // (map per modulo, reduce, deep pass per capability). Più corto del timeout del
  // fix (30'): una chiamata appesa fallisce in ~8' (default) e va in best-effort
  // (skip/retry della pagina) invece di tenere il job bloccato per mezz'ora.
  DOC_AGENT_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero > 0 in millisecondi (es. 480000)" })
      .int("deve essere un intero > 0 in millisecondi (es. 480000)")
      .min(1, "deve essere un intero > 0 in millisecondi (es. 480000)")
      .default(480_000),
  ),
  // Numero massimo di turni dell'agente per la pagina di un singolo modulo:
  // limita esplorazione/iterazioni del run (costo e durata per modulo).
  DOC_MODULE_MAX_TURNS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 30)" })
      .int("deve essere un intero ≥ 1 (es. 30)")
      .min(1, "deve essere un intero ≥ 1 (es. 30)")
      .default(30),
  ),
  // Profondità massima del DAG di documentazione ricorsivo: un nodo a questa
  // profondità è trattato come FOGLIA anche se l'esplorazione proporrebbe figli
  // (i figli vengono ignorati e loggati, mai un cap silenzioso). Protegge da una
  // ricorsione patologica su repo molto annidati. Default 6 (≈ radice + 5 livelli).
  DOC_MAX_DEPTH: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 6)" })
      .int("deve essere un intero ≥ 1 (es. 6)")
      .min(1, "deve essere un intero ≥ 1 (es. 6)")
      .default(6),
  ),
  // Tetto al numero TOTALE di nodi del DAG in una singola generazione: ogni nodo
  // è un run dell'agente (explore/synthesize), quindi costo/tempo crescono col
  // numero di nodi. Quando creare i figli proposti supererebbe questo tetto, la
  // child-list viene TAGLIATA per restare nel budget (i figli scartati sono
  // loggati, mai un cap silenzioso). Default 400.
  DOC_MAX_NODES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 400)" })
      .int("deve essere un intero ≥ 1 (es. 400)")
      .min(1, "deve essere un intero ≥ 1 (es. 400)")
      .default(400),
  ),
  // Endpoint OpenAI-compatibile per gli embedding della ricerca semantica sui
  // Docs (/v1/embeddings). Di default Ollama in-rete (servizio "ollama" del
  // compose); puntabile a un provider esterno cambiando la sola variabile.
  EMBEDDING_BASE_URL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere l'URL base di un endpoint /v1 OpenAI-compatibile" })
      .min(1)
      .default("http://ollama:11434/v1"),
  ),
  // Modello di embedding richiesto all'endpoint sopra. Default bge-m3
  // (multilingue, 1024 dim — vedi la colonna vector dello schema).
  EMBEDDING_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello di embedding (es. bge-m3)" })
      .min(1)
      .default("bge-m3"),
  ),
  // Chiave API per l'endpoint di embedding. Opzionale: Ollama in-rete non la
  // richiede (vuoto/non impostata); un provider esterno sì.
  EMBEDDING_API_KEY: z.preprocess(emptyAsUndefined, z.string().min(1).optional()),
  // Tetto al numero di pagine di documentazione PRODUCT create PER VERTICALE dalla FASE
  // product (Fase B, vedi docs/recursive/product-handler.ts): dopo la chiusura dei due
  // alberi interni, per ogni superficie PUBBLICA UI del brief si genera una verticale
  // (radice + guide per journey + FAQ) fino a questo tetto PER SUPERFICIE (ogni verticale
  // riparte col suo budget). Budget SEPARATO da DOC_MAX_NODES.
  // 0 = fase product spenta (nessuna verticale pubblica; retrocompatibilità totale).
  // Default 12.
  DOC_PRODUCT_MAX_PAGES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 (es. 12; 0 = fase product disattivata)" })
      .int("deve essere un intero ≥ 0 (es. 12; 0 = fase product disattivata)")
      .min(0, "deve essere un intero ≥ 0 (es. 12; 0 = fase product disattivata)")
      .default(12),
  ),
  // Intervallo di poll (secondi) del poller dell'automazione PR Review (task
  // separato dal loop dei job, vedi review/poller.ts): reclama i pending di
  // pr_review_jobs scaduti (debounce dei push sulla PR) ed esegue l'agente di
  // review — READ-ONLY, in plan mode: legge diff e worktree e produce
  // verdetto+analisi, non modifica nulla. È BEST-EFFORT e non tocca i timeout
  // dei job. 0 = disabilitato. Default 60".
  PR_REVIEW_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 60; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 60; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 60; 0 = disabilitato)")
      .default(60),
  ),
  // Modello dell'agente di PR Review. Economico per default ("sonnet", come
  // FIX_EXECUTE_MODEL): la review gira ad ogni push su ogni PR aperta e il run
  // è di sola analisi sul diff.
  PR_REVIEW_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. sonnet)" })
      .min(1)
      .default("sonnet"),
  ),
  // Riassunti "in breve" di piani e PR (fase 5). false = nessun run di
  // riassunto: le colonne plan_summary/pr_summary restano NULL e le card
  // mostrano quello che mostravano prima. È il rollback INNOCUO della sola
  // generazione — non tocca schema né immagini — e per questo vive in un env
  // separato dai modelli.
  SUMMARIES_ENABLED: z.preprocess(
    (value) => (value === "" ? undefined : value === "true" ? true : value === "false" ? false : value),
    z.boolean({ error: "deve essere true o false" }).default(true),
  ),
  // Modello dei run di riassunto. Nessun default proprio qui: assente/vuoto
  // ricade su PR_REVIEW_MODEL (vedi sotto), perché è lo stesso profilo di run —
  // solo testo, read-only, breve — e non ha senso tenerne allineati due.
  SUMMARY_MODEL: z.preprocess(
    emptyAsUndefined,
    z.string({ error: "deve essere il nome di un modello (es. sonnet)" }).min(1).optional(),
  ),
  // Turni massimi del run di review: limita esplorazione/iterazioni dell'agente
  // (costo e durata per review).
  PR_REVIEW_MAX_TURNS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 50)" })
      .int("deve essere un intero ≥ 1 (es. 50)")
      .min(1, "deve essere un intero ≥ 1 (es. 50)")
      .default(50),
  ),
  // Intervallo in minuti del RESUME POLLER dei limiti provider (task separato
  // dal loop dei job, vedi providers/limit-resume-poller.ts): riprende le
  // generazioni Docs `paused` e riaccoda i job `held` con held_reason "limit"
  // quando il provider ha di nuovo headroom (snapshot /usage fresco) o dopo un
  // cooldown a tempo. È BEST-EFFORT e non tocca i timeout dei job.
  // 0 = disabilitato. Default 5'.
  LIMIT_RESUME_POLL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Soglia di headroom del resume poller: una credenziale `account` è
  // considerata di nuovo utilizzabile quando la sessione usata (dall'ultimo
  // snapshot /usage fresco) è SOTTO questa percentuale (e la weekly < 100%).
  // Default 95: si riparte con almeno il 5% di sessione libera.
  LIMIT_RESUME_HEADROOM_PERCENT: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 1 e 100 (es. 95)" })
      .int("deve essere un intero tra 1 e 100 (es. 95)")
      .min(1, "deve essere un intero tra 1 e 100 (es. 95)")
      .max(100, "deve essere un intero tra 1 e 100 (es. 95)")
      .default(95),
  ),
  // Soglia settimanale (% usata) oltre cui un lavoro di SFONDO (giro notturno,
  // brief settimanale, generazione Docs completa) non sceglie un abbonamento,
  // secondo l'ultimo snapshot /usage fresco (≤ 15'). Senza snapshot fresco
  // l'account è ammesso. I lavori interattivi la ignorano. Default 90.
  BACKGROUND_WEEKLY_THRESHOLD: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 1 e 100 (es. 90)" })
      .int("deve essere un intero tra 1 e 100 (es. 90)")
      .min(1, "deve essere un intero tra 1 e 100 (es. 90)")
      .max(100, "deve essere un intero tra 1 e 100 (es. 90)")
      .default(90),
  ),
  // Ore oltre cui una generazione Docs completa in pausa per la SOGLIA di sfondo
  // (BACKGROUND_WEEKLY_THRESHOLD su tutti gli account) riparte come lavoro
  // INTERATTIVO (account fino al limite vero) fino alla fine: senza, la pausa
  // durerebbe fino al reset settimanale e bloccherebbe i deploy del worker
  // («Worker fail-on-restart»). Una pausa per il limite vero non cambia. Default 6.
  DOCS_BACKGROUND_PAUSE_MAX_HOURS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in ore (es. 6)" })
      .int("deve essere un intero ≥ 1 in ore (es. 6)")
      .min(1, "deve essere un intero ≥ 1 in ore (es. 6)")
      .default(6),
  ),
  // Cooldown (MINUTI) del fallback A TEMPO del resume poller: per le credenziali
  // `api_key` (nessuno snapshot /usage) o con snapshot stantio/assente/non
  // parsato, la ripresa avviene quando la pausa dura da più di questo tempo.
  // Garantisce che nulla resti fermo per sempre. Default 60'.
  LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in minuti (es. 60)" })
      .int("deve essere un intero ≥ 1 in minuti (es. 60)")
      .min(1, "deve essere un intero ≥ 1 in minuti (es. 60)")
      .default(60),
  ),
  // Timeout (MINUTI) del run dell'agente di review. Default 15': una review
  // appesa fallisce lì e la riga pr_reviews viene chiusa failed. VINCOLO da
  // tenere: deve restare SOTTO WORKER_STALE_MINUTES (default 150) — il recovery
  // del poller (review/poller.ts) chiude failed le righe `running` senza
  // heartbeat da staleAfterMinutes; se mai questo timeout superasse lo stale,
  // il recovery marcherebbe failed una review ancora viva.
  PR_REVIEW_TIMEOUT_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in minuti (es. 15)" })
      .int("deve essere un intero ≥ 1 in minuti (es. 15)")
      .min(1, "deve essere un intero ≥ 1 in minuti (es. 15)")
      .default(15),
  ),
  // Intervallo in minuti del poller di ROLLUP + retention delle metriche di
  // monitoraggio (task separato dal loop dei job, vedi monitor/rollup.ts):
  // aggrega i campioni fini oltre le 48h in bucket da 5' e applica la retention.
  // È BEST-EFFORT (transazione con rollback su errore) e non tocca i timeout dei
  // job. 0 = disabilitato. Default 5'.
  MONITOR_ROLLUP_INTERVAL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 0 e 1440 in minuti (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero tra 0 e 1440 in minuti (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero tra 0 e 1440 in minuti (es. 5; 0 = disabilitato)")
      .max(1440, "deve essere un intero tra 0 e 1440 in minuti (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Intervallo in minuti del poller di VALUTAZIONE ALERT del monitoraggio (task
  // separato dal loop dei job, vedi monitor/alerts.ts): per ogni server valuta
  // offline/soglie sostenute/check down con isteresi ed emette
  // monitor.alert/recovered. È BEST-EFFORT (non lancia mai) e non tocca i timeout
  // dei job. Più frequente del rollup (allarmi reattivi). 0 = disabilitato.
  // Default 1'.
  MONITOR_ALERT_INTERVAL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 0 e 60 in minuti (es. 1; 0 = disabilitato)" })
      .int("deve essere un intero tra 0 e 60 in minuti (es. 1; 0 = disabilitato)")
      .min(0, "deve essere un intero tra 0 e 60 in minuti (es. 1; 0 = disabilitato)")
      .max(60, "deve essere un intero tra 0 e 60 in minuti (es. 1; 0 = disabilitato)")
      .default(1),
  ),
  // Area 8, F1: intervallo in secondi del poller dei RILASCI (le run di CI del
  // commit di merge e il commit in produzione, `releases/poller.ts`). Legge
  // soltanto. 0 = disabilitato. Default 60".
  RELEASE_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 0 e 3600 in secondi (es. 60; 0 = disabilitato)" })
      .int("deve essere un intero tra 0 e 3600 in secondi (es. 60; 0 = disabilitato)")
      .min(0, "deve essere un intero tra 0 e 3600 in secondi (es. 60; 0 = disabilitato)")
      .max(3600, "deve essere un intero tra 0 e 3600 in secondi (es. 60; 0 = disabilitato)")
      .default(60),
  ),
  // Intervallo in minuti del poller del daily activity report (task separato
  // dal loop dei job): raccoglie i commit del giorno per progetto e genera lo
  // "standup notturno". È BEST-EFFORT e non tocca i timeout dei job.
  // 0 = disabilitato. Default 15'.
  DAILY_REPORT_POLL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)")
      .default(15),
  ),
  // deprecato: non più usato dal modello per-commit (il poller genera una
  // descrizione per OGNI commit non-merge, senza cap per-autore). Lasciato per
  // non rompere la config esistente (env e campo WorkerConfig restano).
  // Massimo autori per progetto per cui generare il riassunto AI del daily
  // report: oltre questo numero si producono solo i dati grezzi (niente run
  // AI per autore) per contenere costo e durata. Default 25.
  DAILY_REPORT_MAX_AUTHORS_PER_PROJECT: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 25)" })
      .int("deve essere un intero ≥ 1 (es. 25)")
      .min(1, "deve essere un intero ≥ 1 (es. 25)")
      .default(25),
  ),
  // Modello del daily report. Il report lancia UN run per commit (più il
  // riassunto di progetto e uno per sviluppatore): su un giorno attivo sono
  // centinaia di run, e metà del costo di ognuno è il costo fisso di avvio.
  // Default "haiku" (15 ott 2026: 143 run Sonnet = ~15 $ in una notte su un
  // progetto da 142 commit). Prima seguiva PR_REVIEW_MODEL: ora è separato,
  // così cambiare il modello della review non tocca il report.
  DAILY_REPORT_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. haiku)" })
      .min(1)
      .default("haiku"),
  ),
  // Modello del riassunto di UN commit (Piano B, giro notturno): lo scrive una
  // volta sola in `commit_summaries`, e il daily report lo usa come descrizione
  // del commit. Un run per commit: il modello economico.
  COMMIT_SUMMARY_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. haiku)" })
      .min(1)
      .default("haiku"),
  ),
  // Modello della nota di rilascio del giro notturno (Piano B): una nota per
  // intervallo, scritta dai riassunti dei commit. Default "sonnet".
  RELEASE_NOTES_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. sonnet)" })
      .min(1)
      .default("sonnet"),
  ),
  // Modello delle pagine dei Docs aggiornate o create dal giro notturno
  // (Piano B). Default "sonnet".
  DOCS_NIGHTLY_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. sonnet)" })
      .min(1)
      .default("sonnet"),
  ),
  // Orario di partenza del giro notturno, ora di ROMA (fuso fisso
  // Europe/Rome, non PULSE_TIMEZONE): `H:MM` o `HH:MM`, 00:00–23:59. Default
  // 02:00: a quell'ora il giorno UTC precedente è chiuso tutto l'anno (00:00
  // UTC d'estate, 01:00 d'inverno), e il daily report del giro è proprio quello.
  NIGHTLY_START: z.preprocess(
    emptyAsUndefined,
    z
      .string()
      .regex(NIGHTLY_START_RE, "deve essere un orario H:MM o HH:MM fra 00:00 e 23:59 (es. 02:00)")
      .default("02:00"),
  ),
  // Soglia dell'allarme del giro notturno: run Sonnet pianificati per UN
  // repository in una notte (nota + pagine da aggiornare + pagine da creare)
  // oltre cui arriva una card in inbox. Non è un tetto: il giro procede.
  NIGHTLY_ALERT_RUNS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 50)" })
      .int("deve essere un intero ≥ 1 (es. 50)")
      .min(1, "deve essere un intero ≥ 1 (es. 50)")
      .default(50),
  ),
  // Finestra (giorni) dei commit che il giro notturno riassume: i commit più
  // vecchi entrano solo se il piano dei Docs li trova in produzione senza
  // riassunto. Default 30.
  COMMIT_SUMMARY_WINDOW_DAYS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in giorni (es. 30)" })
      .int("deve essere un intero ≥ 1 in giorni (es. 30)")
      .min(1, "deve essere un intero ≥ 1 in giorni (es. 30)")
      .default(30),
  ),
  // Tetto (caratteri) del diff nel prompt del riassunto di un commit: oltre si
  // taglia, il numstat resta completo. Default 20000.
  COMMIT_DIFF_MAX_CHARS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1000 (es. 20000)" })
      .int("deve essere un intero ≥ 1000 (es. 20000)")
      .min(1000, "deve essere un intero ≥ 1000 (es. 20000)")
      .default(20000),
  ),
  // Giorni di retention dei report di attività: la pulizia elimina i report più
  // vecchi di questo limite. Default 90.
  DAILY_REPORT_RETENTION_DAYS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in giorni (es. 90)" })
      .int("deve essere un intero ≥ 1 in giorni (es. 90)")
      .min(1, "deve essere un intero ≥ 1 in giorni (es. 90)")
      .default(90),
  ),
  // Soglia di similarità (0–1) sopra cui, all'intake del backlog di discovery, un
  // nuovo feedback si FONDE automaticamente in una voce esistente (dedup). Alta
  // per default (0.90): si fondono solo i quasi-duplicati. Da tarare sul campo.
  BACKLOG_MERGE_THRESHOLD: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un numero tra 0 e 1 (es. 0.9)" })
      .min(0, "deve essere un numero tra 0 e 1 (es. 0.9)")
      .max(1, "deve essere un numero tra 0 e 1 (es. 0.9)")
      .default(0.9),
  ),
  // Soglia di similarità (0–1) sopra cui una NUOVA voce del backlog segnala
  // "simile a X" (zona grigia: sotto la merge ma sopra questa → badge + fusione
  // manuale possibile). Deve restare ≤ BACKLOG_MERGE_THRESHOLD (verificato sotto).
  // Default 0.78. Da tarare sul campo.
  BACKLOG_SIMILAR_THRESHOLD: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un numero tra 0 e 1 (es. 0.78)" })
      .min(0, "deve essere un numero tra 0 e 1 (es. 0.78)")
      .max(1, "deve essere un numero tra 0 e 1 (es. 0.78)")
      .default(0.78),
  ),
  // Intervallo di poll (secondi) del poller del backlog di discovery (task
  // separato dal loop dei job): reclama i job `backlog_jobs` queued (intake e
  // stima) e li esegue nella CATENA PER-PROGETTO (serializer condiviso).
  // È BEST-EFFORT e non tocca i timeout dei job. 0 = disabilitato. Default 20".
  BACKLOG_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)")
      .default(20),
  ),
  // Modello dell'agente del backlog (intake, stima, turno di refinement).
  // Economico per default ("sonnet", come PR_REVIEW_MODEL).
  BACKLOG_MODEL: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome di un modello (es. sonnet)" })
      .min(1)
      .default("sonnet"),
  ),
  // Timeout (ms) di ogni run dell'agente del backlog (intake e stima).
  // Default 900000 = 15', come il run di review: un run appeso fallisce lì e il
  // job del backlog viene riaccodato/fallito dal poller.
  // NOTA staleness: il recovery degli orfani del poller (BACKLOG_STALE_MINUTES,
  // 15') riaccoda i `running` con startedAt oltre soglia — e startedAt parte al
  // CLAIM, PRIMA dell'eventuale attesa nella catena del serializer, quindi un job
  // vivo può legittimamente superarla (attesa + run fino a questo timeout). È
  // sicuro SOLO per l'invariante SINGLE-PROCESS del poller: i tick non si
  // sovrappongono (guard `running` in startBacklogPoller) e il recovery gira a
  // inizio tick, quando nessun job è in volo — un `running` stantio è quindi
  // sempre di un worker morto, mai vivo. Se il poller diventasse multi-processo
  // servirebbe un heartbeat (pattern pr_reviews.lastActivityAt).
  BACKLOG_AGENT_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero > 0 in millisecondi (es. 900000)" })
      .int("deve essere un intero > 0 in millisecondi (es. 900000)")
      .min(1, "deve essere un intero > 0 in millisecondi (es. 900000)")
      .default(900_000),
  ),
  // Turni massimi dell'agente in UN turno di una sessione di refinement del
  // backlog: limita esplorazione/iterazioni del run (costo e durata per
  // turno). Default 15. Fino al 19 ott 2026 si chiamava
  // BACKLOG_CHAT_TURN_MAX_TURNS (la usava anche la chat di analisi, dismessa):
  // il vecchio nome si legge ancora come RIPIEGO, con un avviso nel log
  // all'avvio (`configWarnings`), così un `.env` non aggiornato non cambia
  // comportamento in silenzio. Nessun default qui: lo risolve loadWorkerConfig
  // dopo aver guardato entrambi i nomi.
  BACKLOG_REFINE_MAX_TURNS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 15)" })
      .int("deve essere un intero ≥ 1 (es. 15)")
      .min(1, "deve essere un intero ≥ 1 (es. 15)")
      .optional(),
  ),
  // Nome VECCHIO di BACKLOG_REFINE_MAX_TURNS: solo ripiego (vedi sopra).
  BACKLOG_CHAT_TURN_MAX_TURNS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 15)" })
      .int("deve essere un intero ≥ 1 (es. 15)")
      .min(1, "deve essere un intero ≥ 1 (es. 15)")
      .optional(),
  ),
  // Sessioni di refinement del backlog (design 2026-10-14 §5.5): turni
  // CONTEMPORANEI d'istanza. Un turno in più resta in coda (input pending,
  // sessione «queued»). Default 2. Nessun legame con WORKER_STALE_MINUTES: i
  // turni non sono job e non hanno righe da recuperare.
  BACKLOG_REFINE_MAX_CONCURRENT: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 2)" })
      .int("deve essere un intero ≥ 1 (es. 2)")
      .min(1, "deve essere un intero ≥ 1 (es. 2)")
      .default(2),
  ),
  // Minuti di inattività dopo cui una sessione di refinement si chiude (si
  // riprende scrivendo). Default 30.
  BACKLOG_REFINE_IDLE_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in minuti (es. 30)" })
      .int("deve essere un intero ≥ 1 in minuti (es. 30)")
      .min(1, "deve essere un intero ≥ 1 in minuti (es. 30)")
      .default(30),
  ),
  // Timeout di UN turno di refinement. Default 900000 = 15'.
  BACKLOG_REFINE_TURN_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 60000 in millisecondi (es. 900000)" })
      .int("deve essere un intero ≥ 60000 in millisecondi (es. 900000)")
      .min(60_000, "deve essere un intero ≥ 60000 in millisecondi (es. 900000)")
      .default(900_000),
  ),
  // Chat con Claude (fetta 1): l'URL INTERNO del server su cui il ponte dei
  // tool di lettura chiama le rotte di `CHAT_TOOL_READ_ROUTES` col token del
  // turno. Nel compose è il servizio `server` sulla rete interna.
  CHAT_SERVER_URL: z.preprocess(
    emptyAsUndefined,
    z.url({ error: "deve essere un URL (es. http://server:3000)" }).default("http://server:3000"),
  ),
  // Turni di chat CONTEMPORANEI d'istanza (gli altri restano in coda). Default 2.
  CHAT_MAX_CONCURRENT: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 2)" })
      .int("deve essere un intero ≥ 1 (es. 2)")
      .min(1, "deve essere un intero ≥ 1 (es. 2)")
      .default(2),
  ),
  // Timeout di UN turno di chat, e quindi (più un minuto) la vita massima del
  // token del turno. Default 300000 = 5'.
  CHAT_TURN_TIMEOUT_MS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 60000 in millisecondi (es. 300000)" })
      .int("deve essere un intero ≥ 60000 in millisecondi (es. 300000)")
      .min(60_000, "deve essere un intero ≥ 60000 in millisecondi (es. 300000)")
      .default(300_000),
  ),
  // Turni agentici massimi in un turno di chat (chiamate ai tool comprese). Default 15.
  CHAT_MAX_TURNS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 15)" })
      .int("deve essere un intero ≥ 1 (es. 15)")
      .min(1, "deve essere un intero ≥ 1 (es. 15)")
      .default(15),
  ),
  // Radice del VOLUME condiviso dei grafi (graphify): il worker ci scrive
  // `<GRAPHS_DIR>/<repositoryId>/graphify-out/`, il server lo monta read-only
  // per servire report/html/json alla SPA. Niente blob in Postgres.
  GRAPHS_DIR: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il path della directory dei grafi" })
      .min(1)
      .default("/graphs"),
  ),
  // Labeling delle comunità del grafo col backend `claude-cli` di graphify (usa
  // il claude CLI già presente nel worker). Spegnendolo il grafo resta valido
  // con i placeholder "Community N": il labeling è un extra, mai bloccante.
  GRAPH_LABEL_ENABLED: z.preprocess(
    (value) => (value === "" ? undefined : value === "true" ? true : value === "false" ? false : value),
    z.boolean({ error: "deve essere true o false" }).default(true),
  ),
  // Binario del CLI graphify (nome in PATH o path assoluto). Nell'immagine del
  // worker è installato in un venv dedicato e linkato in /usr/local/bin.
  GRAPHIFY_BIN: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il nome o il path del binario graphify (es. graphify)" })
      .min(1)
      .default("graphify"),
  ),
  // Timeout (minuti) di OGNI invocazione del CLI graphify (extract, clustering,
  // export). Default 20': l'extract code-only di un monorepo grande sta sotto il
  // minuto, ma il labeling con claude-cli è una serie di chiamate LLM.
  GRAPH_BUILD_TIMEOUT_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 in minuti (es. 20)" })
      .int("deve essere un intero ≥ 1 in minuti (es. 20)")
      .min(1, "deve essere un intero ≥ 1 in minuti (es. 20)")
      .default(20),
  ),
  // Intervallo di poll (secondi) del poller della coda `graph_jobs` (task
  // separato dal loop dei job, vedi graph/poller.ts): reclama i job queued
  // scaduti (debounce del webhook push) ed esegue la build del grafo nella
  // CATENA PER-PROGETTO (serializer condiviso). È BEST-EFFORT e non tocca i
  // timeout dei job. 0 = disabilitato (nessuna build automatica). Default 20".
  GRAPH_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)")
      .default(20),
  ),
  // Intervallo di poll (secondi) della coda del CONTENUTO dei file del Drive
  // (area 5, fetta 3, `drive/content-job.ts`): estrazione, riassunto, embedding.
  // Fuori dal serializer per progetto. 0 = disabilitato. Default 10".
  DRIVE_CONTENT_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 10; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 10; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 10; 0 = disabilitato)")
      .default(10),
  ),
  // Intervallo di poll (secondi) delle AUTOMATIONS (area 7): il consumatore
  // degli eventi (`automation_events`, scritti dai trigger) e l'esecutore delle
  // esecuzioni dovute. Breve perché un'approvazione data deve ripartire
  // subito; il tick è quasi sempre a vuoto (due query sugli indici parziali).
  // 0 = disabilitato (gli eventi restano in coda, le esecuzioni ferme).
  // Default 5".
  AUTOMATIONS_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Radice del VOLUME dei plugin Claude Code del registro d'istanza: il worker
  // ci materializza `<PLUGINS_DIR>/<slug>/<sha>/` ed è l'UNICO a montarlo (il
  // server non lo vede: legge l'inventario dal DB).
  PLUGINS_DIR: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere il path della directory dei plugin" })
      .min(1)
      .default("/plugins"),
  ),
  // Intervallo di poll (secondi) del poller della coda `plugin_jobs` (task
  // separato dal loop dei job, vedi plugins/poller.ts): materializza i plugin
  // registrati dall'admin ed esegue lo smoke run che verifica che le loro skill
  // siano visibili all'agente. È BEST-EFFORT e non tocca i timeout dei job.
  // 0 = disabilitato (nessuna materializzazione parte: è il rollback della
  // feature — il registro resta com'è e i run non vedono plugin nuovi).
  // Default 20".
  PLUGIN_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 20; 0 = disabilitato)")
      .default(20),
  ),
  // Intervallo di poll (secondi) del poller dell'OUTBOX delle notifiche
  // (`notification_deliveries`, vedi notify/deliveries-poller.ts): reclama le
  // consegne dovute e le spedisce sul loro canale (oggi il webhook d'istanza).
  // Breve perché una notifica deve arrivare subito; il tick è quasi sempre a
  // vuoto (una SELECT sull'indice parziale delle pending). 0 = disabilitato
  // (le consegne si accumulano in outbox senza partire). Default 5".
  NOTIFY_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Fetta 3 di «API pubbliche»: intervallo (secondi) del poller dei WEBHOOK
  // DELLE CHIAVI (key-webhooks/poller.ts): smista `data_events` e consegna.
  // 0 = disabilitato (gli eventi restano in coda). Default 5".
  KEY_WEBHOOKS_POLL_SECONDS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in secondi (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // L'indirizzo INTERNO del server da cui il worker chiede la resa dei
  // payload dei webhook delle chiavi (la rotta GET come la chiave). Default la
  // rete del compose.
  WEBHOOK_SERVER_URL: z.preprocess(emptyAsUndefined, z.string().url().default("http://server:3000")),
  // Intervallo in minuti del poller del PULSE PROATTIVO (task separato dal loop
  // dei job, vedi pulse/poller.ts): nella finestra oraria d'istanza cerca i
  // progetti fermi con voci proponibili nel backlog e pubblica una notifica
  // `project.pulse`. È BEST-EFFORT e non tocca i timeout dei job.
  // 0 = disabilitato (il pulse tace). Default 15', più corto della finestra
  // (un'ora) perché la finestra venga incontrata anche se un tick salta.
  PULSE_POLL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)")
      .default(15),
  ),
  // Fuso orario (IANA) della finestra d'invio del pulse. È l'UNICO fuso del
  // sistema: tutto il resto è UTC. Validato QUI e non degradato in silenzio su
  // UTC — un fuso sbagliato manderebbe i pulse all'ora sbagliata per sempre,
  // senza che nulla lo segnali. La validazione è un try/catch su
  // `Intl.DateTimeFormat` invece di `Intl.supportedValuesOf("timeZone")`:
  // accetta anche gli alias storici (es. `Europe/Kiev`) che la lista canonica
  // non contiene ma che Postgres e i sistemi operativi conoscono ancora.
  PULSE_TIMEZONE: z.preprocess(
    emptyAsUndefined,
    z
      .string({ error: "deve essere un fuso orario IANA (es. Europe/Rome)" })
      .min(1)
      .default("UTC")
      .refine(isValidTimeZone, { error: "non è un fuso orario IANA valido (es. Europe/Rome)" }),
  ),
  // Ora LOCALE (nel fuso qui sopra) in cui si apre la finestra d'invio del
  // pulse. La finestra è [ora, ora+1): un poller da 15' la incontra quattro
  // volte, ma la cadenza per progetto fa passare solo il primo. Default 9.
  PULSE_SEND_HOUR: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 0 e 23 (es. 9)" })
      .int("deve essere un intero tra 0 e 23 (es. 9)")
      .min(0, "deve essere un intero tra 0 e 23 (es. 9)")
      .max(23, "deve essere un intero tra 0 e 23 (es. 9)")
      .default(9),
  ),
  // Se true (default) il pulse tace il sabato e la domenica: è uno "standup",
  // non un allarme.
  PULSE_WEEKDAYS_ONLY: z.preprocess(
    (value) => (value === "" ? undefined : value === "true" ? true : value === "false" ? false : value),
    z.boolean({ error: "deve essere true o false" }).default(true),
  ),
  // Intervallo in minuti del poller del BRIEF SETTIMANALE (fase 5, task
  // separato dal loop dei job, vedi briefs/poller.ts): dentro la finestra
  // settimanale genera il brief della settimana appena chiusa per ogni progetto
  // con `weeklyBriefEnabled`, e in ogni tick lavora i brief accodati a mano.
  // 0 = disabilitato (nessun brief nasce più, nemmeno quelli richiesti dalla
  // UI): è il ROLLBACK innocuo della feature. Default 15', più corto della
  // finestra (un'ora) perché la finestra venga incontrata anche se un tick salta.
  BRIEF_POLL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 15; 0 = disabilitato)")
      .default(15),
  ),
  // Giorno ISO della finestra d'invio del brief: 1 = lunedì … 7 = domenica.
  // Default 1 — il brief racconta la settimana appena chiusa, e il lunedì
  // mattina è quando serve. Il PERIODO segue il giorno: spostandolo al venerdì
  // il brief copre venerdì→giovedì, senza altra configurazione.
  BRIEF_WEEKDAY: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 1 (lunedì) e 7 (domenica)" })
      .int("deve essere un intero tra 1 (lunedì) e 7 (domenica)")
      .min(1, "deve essere un intero tra 1 (lunedì) e 7 (domenica)")
      .max(7, "deve essere un intero tra 1 (lunedì) e 7 (domenica)")
      .default(1),
  ),
  // Ora LOCALE (nel fuso PULSE_TIMEZONE, che è l'UNICO fuso dell'istanza) in cui
  // si apre la finestra d'invio del brief. La finestra è [ora, ora+1). Default 9.
  BRIEF_SEND_HOUR: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero tra 0 e 23 (es. 9)" })
      .int("deve essere un intero tra 0 e 23 (es. 9)")
      .min(0, "deve essere un intero tra 0 e 23 (es. 9)")
      .max(23, "deve essere un intero tra 0 e 23 (es. 9)")
      .default(9),
  ),
  // --- Caselle Google (fase 6): un solo posto dove le env di Gmail e Calendar
  // sono elencate, anche quelle che la fase in corso non legge ancora.
  //
  // Intervallo in minuti del poller delle caselle Google (google/poller.ts):
  // per ogni casella attiva sincronizza Gmail in incrementale, pre-filtra col
  // routing dei progetti e ingerisce i soli messaggi in perimetro.
  // 0 = disabilitato (nessuna casella viene più sincronizzata): è il ROLLBACK
  // innocuo della feature. Default 5'.
  GMAIL_POLL_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 5; 0 = disabilitato)")
      .default(5),
  ),
  // Modello della CLASSIFICAZIONE della posta: un run di solo testo, senza
  // tool e su una directory vuota, quindi il modello piccolo basta.
  GMAIL_MODEL: z.preprocess(
    emptyAsUndefined,
    z.string({ error: "deve essere il nome di un modello (es. haiku)" }).min(1).default("haiku"),
  ),
  // Giorni di conservazione dei messaggi in stato TERMINALE (actioned,
  // ignored, failed): oltre, il poller li cancella. Gli stati non terminali
  // non si toccano mai — `proposed` è una card ancora aperta in una inbox.
  // 0 = nessuna potatura. Default 90.
  GMAIL_RETENTION_DAYS: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in giorni (es. 90; 0 = nessuna potatura)" })
      .int("deve essere un intero ≥ 0 in giorni (es. 90; 0 = nessuna potatura)")
      .min(0, "deve essere un intero ≥ 0 in giorni (es. 90; 0 = nessuna potatura)")
      .default(90),
  ),
  // Messaggi che la fase di CLASSIFICAZIONE manda al modello in un tick: è il
  // tetto di spesa per casella per giro. L'ingestione non ne ha bisogno (ha il
  // proprio tetto di 200 messaggi per resync).
  GMAIL_MAX_PER_TICK: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 20)" })
      .int("deve essere un intero ≥ 1 (es. 20)")
      .min(1, "deve essere un intero ≥ 1 (es. 20)")
      .default(20),
  ),
  // Fase 6b: tetto sul FAN-OUT di un singolo messaggio, applicato DOPO la
  // partizione per progetto — senza, un'email in copia a dieci progetti
  // genererebbe dieci card. Sopravvivono i progetti con PIÙ proposte valide.
  // Stesso default della costante `GMAIL_MAX_PROJECTS_PER_MESSAGE` in
  // `apps/worker/src/google/classify.ts` (non ancora letta da qui: il filo
  // fino al poller è compito di un task successivo).
  GMAIL_MAX_PROJECTS_PER_MESSAGE: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 1 (es. 5)" })
      .int("deve essere un intero ≥ 1 (es. 5)")
      .min(1, "deve essere un intero ≥ 1 (es. 5)")
      .default(5),
  ),
  // Fase 6c — Task 6: tetto giornaliero di classificazioni PER CASELLA,
  // contato dai run `agent_runs` (phase='email_classify') delle ultime 24
  // ore per quella casella. Raggiunto, la classificazione si ferma per quella
  // casella: nessun run, i messaggi `new` restano `new` e sono ripresi il
  // giorno dopo. 0 = nessun tetto. Default 200.
  GMAIL_MAX_PER_DAY: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 (es. 200; 0 = nessun tetto)" })
      .int("deve essere un intero ≥ 0 (es. 200; 0 = nessun tetto)")
      .min(0, "deve essere un intero ≥ 0 (es. 200; 0 = nessun tetto)")
      .default(200),
  ),
  // Fase 6c — Task 6: cooldown in minuti fra due classificazioni dello STESSO
  // thread — un messaggio il cui thread ha già avuto una classificazione
  // nella finestra viene saltato (resta `new`) e il ciclo passa al
  // successivo, così un thread attivo non blocca la coda. 0 = disattivato.
  // Default 60.
  GMAIL_THREAD_COOLDOWN_MINUTES: z.preprocess(
    emptyAsUndefined,
    z.coerce
      .number({ error: "deve essere un intero ≥ 0 in minuti (es. 60; 0 = disattivato)" })
      .int("deve essere un intero ≥ 0 in minuti (es. 60; 0 = disattivato)")
      .min(0, "deve essere un intero ≥ 0 in minuti (es. 60; 0 = disattivato)")
      .default(60),
  ),
  // Chiusure automatiche (design 2026-11-30, §9): acceso di default; a false
  // (o 0) ogni chiusura «certa» dalla posta diventa una card «Sembra fatta».
  // È l'interruttore per tornare indietro senza scendere d'immagine.
  CLOSURES_AUTO: z.preprocess(
    (value) => (value === "" ? undefined : value === "true" || value === "1" ? true : value === "false" || value === "0" ? false : value),
    z.boolean({ error: "deve essere true o false (o 1/0)" }).default(true),
  ),
}).refine(
  (env) => env.BACKLOG_SIMILAR_THRESHOLD <= env.BACKLOG_MERGE_THRESHOLD,
  {
    error:
      "BACKLOG_SIMILAR_THRESHOLD deve essere ≤ BACKLOG_MERGE_THRESHOLD (la zona grigia 'simile a X' sta SOTTO la soglia di merge)",
    path: ["BACKLOG_SIMILAR_THRESHOLD"],
  },
);

export interface WorkerConfig {
  /** Avvisi sulla configurazione da stampare all'avvio (oggi: un nome di
   * variabile VECCHIO letto come ripiego). Non bloccano l'avvio. */
  configWarnings: string[];
  databaseUrl: string;
  /** Chiave AES-256 già decodificata: pronta per decrypt(). */
  encryptionKey: Buffer;
  mirrorsDir: string;
  /** Job in volo contemporanei (su progetti DIVERSI: quelli dello stesso
   * progetto vengono comunque serializzati dall'handler). */
  concurrency: number;
  /** Dimensione del pool di connessioni Postgres (default 10). Va alzato in
   * proporzione a concurrency: i job concorrenti si contendono le connessioni. */
  databasePoolMax: number;
  /** Minuti di inattività oltre cui un job in lavorazione è considerato
   * orfano e riportato in coda (default 150). */
  staleAfterMinutes: number;
  /** Modello del run di pianificazione del fix (forte, read-only; default
   * "opus"). */
  fixPlanModel: string;
  /** Modello del run di esecuzione del fix (economico; default "sonnet"). */
  fixExecuteModel: string;
  /** Se true (default) il fix gira in due fasi (plan + execute); se false un
   * solo run con fixExecuteModel (comportamento storico). */
  fixTwoPhase: boolean;
  /** Runner in streaming con sessioni degli agenti (AGENT_STREAMING, default true). */
  agentStreaming: boolean;
  /** Timeout del run di pianificazione in ms (default 600000 = 10'). */
  fixPlanTimeoutMs: number;
  /** Tetto di domande (`ask_user`) che l'agente può porre in un job di fix,
   * risposte comprese (default 5). Oltre il tetto il tool non registra più
   * nulla e l'agente decide da sé. */
  agentQuestionMaxRounds: number;
  /** Numero massimo di RE-tentativi del loop di self-repair (default 2; 0 =
   * disattivato). 1 esecuzione iniziale + fino a N riparazioni. */
  selfRepairMaxAttempts: number;
  /** Timeout di ogni esecuzione del comando di test nel self-repair (default
   * 300000 = 5'). */
  selfRepairTestTimeoutMs: number;
  /** Timeout dell'install delle dipendenze nel worktree, eseguito una sola
   * volta prima dell'agente (default 600000 = 10'). */
  installTimeoutMs: number;
  /** URL pubblico dell'istanza (senza slash finali) per i link nelle notifiche;
   * vuoto = il link al ticket è il solo path. */
  publicUrl: string;
  /** Intervallo in minuti del giro della sonda d'uso degli account fermi
   * (default 5; 0 = sonda disabilitata). Lo snapshot degli account che
   * lavorano nasce comunque dal rate_limit_event dei loro run. */
  usagePollMinutes: number;
  /** Inattività (minuti, intero >= 1, default 30) oltre la quale un account si
   * sonda. Tenere idle + giro <= 45' (MAX_SNAPSHOT_AGE_MS): oltre, lo snapshot
   * è stantio fra due sonde e l'account è ammesso ai lavori di sfondo anche al
   * 100%; l'avvio del worker lo segnala. */
  usageProbeIdleMinutes: number;
  /** Intervallo in secondi del tester delle credenziali AI (default 5; 0 =
   * disabilitato). */
  credentialTestPollSeconds: number;
  /** Modello della pipeline di generazione dei Docs (default "opus"). */
  docGenerationModel: string;
  /** Timeout (ms) di ogni singola chiamata dell'agente nella generazione dei Docs
   * (map/reduce/deep pass); default 480000 = 8'. */
  docAgentTimeoutMs: number;
  /** Turni massimi dell'agente per la pagina di un modulo (default 30). */
  docModuleMaxTurns: number;
  /** Profondità massima del DAG ricorsivo: a questa profondità un nodo è
   * trattato come foglia (figli proposti ignorati e loggati; default 6). */
  docMaxDepth: number;
  /** Tetto al numero totale di nodi del DAG per generazione: la creazione dei
   * figli che lo supererebbe viene tagliata e loggata (default 400). */
  docMaxNodes: number;
  /** Tetto alle pagine PRODUCT create dalla fase product PER VERTICALE/superficie (Fase B;
   * ogni verticale riparte col suo budget; separato da docMaxNodes; default 12; 0 = spenta). */
  docProductMaxPages: number;
  /** Endpoint /v1 OpenAI-compatibile per gli embedding dei Docs
   * (default "http://ollama:11434/v1"). */
  embeddingBaseUrl: string;
  /** Modello di embedding (default "bge-m3"). */
  embeddingModel: string;
  /** Chiave API dell'endpoint di embedding; undefined se non richiesta. */
  embeddingApiKey: string | undefined;
  /** Intervallo in secondi del poller dell'automazione PR Review (default 60;
   * 0 = disabilitato). */
  prReviewPollSeconds: number;
  /** Modello dell'agente di PR Review, read-only in plan mode (default "sonnet"). */
  prReviewModel: string;
  /** Riassunti "in breve" di piano e PR attivi (default true; false = nessun
   * run di riassunto, colonne NULL). */
  summariesEnabled: boolean;
  /** Modello dei run di riassunto (default: `prReviewModel`). */
  summaryModel: string;
  /** Turni massimi del run di review (default 50). */
  prReviewMaxTurns: number;
  /** Timeout del run di review in ms (da PR_REVIEW_TIMEOUT_MINUTES, default
   * 15' = 900000). Deve restare sotto staleAfterMinutes (vedi config sopra). */
  prReviewTimeoutMs: number;
  /** Intervallo in minuti del resume poller dei limiti provider (default 5;
   * 0 = disabilitato). */
  limitResumePollMinutes: number;
  /** Soglia di headroom (% di sessione usata) sotto cui una credenziale
   * `account` è di nuovo utilizzabile (default 95). */
  limitResumeHeadroomPercent: number;
  /** Soglia settimanale (% usata, 1–100) oltre cui un lavoro `background` non
   * sceglie un abbonamento (BACKGROUND_WEEKLY_THRESHOLD, default 90). */
  backgroundWeeklyThreshold: number;
  /** Oltre quanto (ms) una generazione Docs in pausa per la soglia di sfondo
   * riparte come interactive (DOCS_BACKGROUND_PAUSE_MAX_HOURS, default 6h). */
  docsBackgroundPauseMaxMs: number;
  /** Cooldown del fallback a tempo del resume poller in ms (da
   * LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES, default 60' = 3600000). */
  limitResumeCooldownMs: number;
  /** Intervallo in minuti del poller di rollup + retention delle metriche di
   * monitoraggio (default 5; 0 = disabilitato). */
  monitorRollupIntervalMinutes: number;
  /** Intervallo in minuti del poller di valutazione alert del monitoraggio
   * (default 1; 0 = disabilitato). */
  monitorAlertIntervalMinutes: number;
  /** Area 8, F1: intervallo in secondi del poller dei rilasci (default 60; 0 = disabilitato). */
  releasePollSeconds: number;
  /** Intervallo in minuti del poller del daily activity report (default 15;
   * 0 = disabilitato). */
  dailyReportPollMinutes: number;
  /** @deprecated Non più usato dal modello per-commit (descrizione per OGNI
   * commit non-merge, senza cap per-autore). Lasciato per non rompere la config.
   * Massimo autori per progetto per cui generare il riassunto AI notturno
   * (default 25). */
  dailyReportMaxAuthorsPerProject: number;
  /** Giorni di retention dei report di attività prima della pulizia (default 90). */
  dailyReportRetentionDays: number;
  dailyReportModel: string;
  /** COMMIT_SUMMARY_MODEL (default "haiku"). */
  commitSummaryModel: string;
  /** COMMIT_DIFF_MAX_CHARS (default 20000). */
  commitDiffMaxChars: number;
  /** RELEASE_NOTES_MODEL (default "sonnet"). */
  releaseNotesModel: string;
  /** DOCS_NIGHTLY_MODEL (default "sonnet"). */
  docsNightlyModel: string;
  /** NIGHTLY_START, "H:MM"/"HH:MM" ora di Roma (default "02:00"). */
  nightlyStart: string;
  /** NIGHTLY_ALERT_RUNS (default 50). */
  nightlyAlertRuns: number;
  /** COMMIT_SUMMARY_WINDOW_DAYS (default 30). */
  commitSummaryWindowDays: number;
  /** Soglia di similarità (0–1) sopra cui l'intake del backlog fonde in una voce
   * esistente (default 0.90). */
  backlogMergeThreshold: number;
  /** Soglia di similarità (0–1) sopra cui una nuova voce del backlog segnala
   * "simile a X" (default 0.78; ≤ backlogMergeThreshold). */
  backlogSimilarThreshold: number;
  /** Intervallo in secondi del poller del backlog di discovery (default 20;
   * 0 = disabilitato). */
  backlogPollSeconds: number;
  /** Modello dell'agente del backlog: intake, stima, refinement (default "sonnet"). */
  backlogModel: string;
  /** Timeout (ms) di ogni run dell'agente del backlog (default 900000 = 15'). */
  backlogAgentTimeoutMs: number;
  /** Turni massimi dell'agente in un turno di refinement (default 15;
   * BACKLOG_REFINE_MAX_TURNS, ripiego su BACKLOG_CHAT_TURN_MAX_TURNS). */
  backlogRefineMaxTurns: number;
  /** Turni di refinement contemporanei d'istanza (default 2). */
  backlogRefineMaxConcurrent: number;
  /** Minuti di inattività dopo cui una sessione di refinement si chiude (default 30). */
  backlogRefineIdleMinutes: number;
  /** Timeout (ms) di un turno di refinement (default 900000 = 15'). */
  backlogRefineTurnTimeoutMs: number;
  /** URL interno del server per i tool di lettura della chat (default http://server:3000). */
  chatServerUrl: string;
  /** Turni di chat contemporanei d'istanza (default 2). */
  chatMaxConcurrent: number;
  /** Timeout (ms) di un turno di chat (default 300000 = 5'). */
  chatTurnTimeoutMs: number;
  /** Turni agentici massimi in un turno di chat (default 15). */
  chatMaxTurns: number;
  /** Radice del volume condiviso dei grafi graphify (default "/graphs"). */
  graphsDir: string;
  /** Labeling delle comunità col backend claude-cli (default true). */
  graphLabelEnabled: boolean;
  /** Binario del CLI graphify, nome in PATH o path assoluto (default "graphify"). */
  graphifyBin: string;
  /** Timeout (ms) di ogni invocazione del CLI graphify (da
   * GRAPH_BUILD_TIMEOUT_MINUTES, default 20' = 1200000). */
  graphBuildTimeoutMs: number;
  /** Intervallo in secondi del poller della coda `graph_jobs` (default 20;
   * 0 = disabilitato). */
  graphPollSeconds: number;
  /** Intervallo in secondi della coda del contenuto del Drive (default 10; 0 = disabilitato). */
  driveContentPollSeconds: number;
  /** Area 7: il poller delle Automations (consumatore ed esecutore). 0 = spento. */
  automationsPollSeconds: number;
  /** Radice del volume dei plugin del registro d'istanza (default "/plugins"). */
  pluginsDir: string;
  /** Intervallo in secondi del poller della coda `plugin_jobs` (default 20;
   * 0 = disabilitato, ed è il rollback della feature). */
  pluginPollSeconds: number;
  /** Intervallo in secondi del poller dell'outbox delle notifiche
   * (`notification_deliveries`) (default 5; 0 = disabilitato). */
  notifyPollSeconds: number;
  /** Intervallo in secondi del poller dei webhook delle chiavi API (default 5; 0 = disabilitato). */
  keyWebhooksPollSeconds: number;
  /** Il server da cui si chiede la resa dei webhook delle chiavi (default `http://server:3000`). */
  webhookServerUrl: string;
  /** Intervallo in minuti del poller del pulse proattivo (default 15;
   * 0 = disabilitato). */
  pulsePollMinutes: number;
  /** Fuso orario IANA della finestra d'invio del pulse (default "UTC"): è
   * l'UNICO fuso del sistema, tutto il resto è UTC. */
  pulseTimezone: string;
  /** Ora locale (0..23) di apertura della finestra d'invio del pulse (default 9). */
  pulseSendHour: number;
  /** Se true (default) il pulse tace il sabato e la domenica. */
  pulseWeekdaysOnly: boolean;
  /** Intervallo in minuti del poller del brief settimanale (default 15;
   * 0 = disabilitato, ed è il rollback della feature). */
  briefPollMinutes: number;
  /** Giorno ISO della finestra d'invio del brief (1 = lunedì … 7 = domenica). */
  briefWeekday: number;
  /** Ora locale (0..23) di apertura della finestra d'invio del brief. Il FUSO è
   * `pulseTimezone`: l'istanza ne ha uno solo. */
  briefSendHour: number;
  /** Intervallo in minuti del poller delle caselle Google (default 5;
   * 0 = disabilitato, ed è il rollback della feature). */
  gmailPollMinutes: number;
  /** Modello della classificazione della posta (default "haiku"). */
  gmailModel: string;
  /** Giorni di conservazione dei messaggi in stato terminale (default 90;
   * 0 = nessuna potatura). */
  gmailRetentionDays: number;
  /** Messaggi per casella che la classificazione manda al modello in un tick
   * (default 20). */
  gmailMaxPerTick: number;
  /**
   * Fase 6b: tetto sul fan-out di UN messaggio — quanti progetti diversi
   * possono ricevere una proposta dallo stesso messaggio (default 5).
   */
  gmailMaxProjectsPerMessage: number;
  /**
   * Fase 6c — Task 6: tetto giornaliero di classificazioni PER CASELLA
   * (default 200; 0 = nessun tetto).
   */
  gmailMaxPerDay: number;
  /**
   * Fase 6c — Task 6: cooldown in minuti fra due classificazioni dello
   * STESSO thread (default 60; 0 = disattivato).
   */
  gmailThreadCooldownMinutes: number;
  /**
   * Chiusure automatiche dalla posta (`CLOSURES_AUTO`, default true): spente,
   * ogni chiusura «certa» diventa una card.
   */
  closuresAuto: boolean;
  /**
   * Relay a cui spedire le notifiche push, o `null` = PUSH SPENTE.
   *
   * Le tre forme di `PUSH_RELAY_URL` (assente = relay pubblico, vuota = spente,
   * un URL = quel relay) e la validazione fail-fast stanno in `loadPushConfig`
   * (`@stubwise/notifications`), non qui: lo stesso valore lo leggerà anche il
   * relay stesso, e la distinzione fra "assente" e "vuota" non sopravviverebbe
   * a `emptyAsUndefined`, che è il preprocess di TUTTE le env di questo file.
   */
  push: PushConfig | null;
}

/** Modello scritto nel codice delle chat del server (`DEFAULT_CHAT_MODEL`). */
const SERVER_CHAT_DEFAULT_MODEL = "claude-opus-4-8";

/**
 * Modello che ogni operazione userebbe SENZA una riga in `ai_model_settings`:
 * env del worker o default scritto nel codice (design 2026-10-21, tabella
 * «Cosa esiste oggi»). Il worker lo pubblica all'avvio in
 * `instance_settings.worker_model_defaults` perché la UI mostri «predefinito»;
 * chat e unione del backlog girano sul server, qui c'è il suo default fisso.
 * Il `Record` su `AiOperation` fa sì che un'operazione nuova nel catalogo non
 * compili finché non le si dà un default.
 */
export function effectiveModelDefaults(
  config: Pick<
    WorkerConfig,
    | "fixPlanModel"
    | "fixExecuteModel"
    | "prReviewModel"
    | "summaryModel"
    | "backlogModel"
    | "commitSummaryModel"
    | "releaseNotesModel"
    | "docsNightlyModel"
    | "docGenerationModel"
    | "dailyReportModel"
    | "gmailModel"
  >,
): Record<AiOperation, string> {
  return {
    triage: "haiku",
    fix_plan: config.fixPlanModel,
    fix_execute: config.fixExecuteModel,
    pr_review: config.prReviewModel,
    summary: config.summaryModel,
    backlog_intake: config.backlogModel,
    backlog_refine: config.backlogModel,
    commit_summary: config.commitSummaryModel,
    release_notes: config.releaseNotesModel,
    docs_nightly: config.docsNightlyModel,
    docs_generation: config.docGenerationModel,
    // Il riassunto di un file del Drive (area 5, fetta 3): breve, senza tool.
    drive_summary: "haiku",
    daily_report: config.dailyReportModel,
    weekly_brief: config.summaryModel,
    mail_classify: config.gmailModel,
    // La rilettura delle risposte di una proposta nata tardi (9 dic 2026): lo stesso modello della classificazione.
    mail_reread: config.gmailModel,
    // La bozza di Claude nella Posta (area 6, F3): la scrive il server, Sonnet.
    mail_draft: "sonnet",
    // Il riassunto e le proposte di una riunione registrata (area 6, F5a).
    meeting_summary: "sonnet",
    // Un passo di Claude di un'automazione (area 7, F3-2 = a).
    automation_step: "sonnet",
    // Support (area 8, F3): il giudizio sul triage è breve (G-1: Haiku).
    support_triage_check: "haiku",
    // I server (area 8, F4b): l'analisi e il piano di correzione, Sonnet.
    server_analysis: "sonnet",
    server_fix_plan: "sonnet",
    mail_reply_judgment: "haiku",
    // La doc di prodotto dalle fonti (area 11, F5): fatti strutturati da una fonte, Sonnet.
    product_doc_update: "sonnet",
    task_analysis: "sonnet",
    // Il backfill delle chiusure (30 nov 2026, design §7): giudizio su prove lunghe, una volta sola, Sonnet.
    closures_backfill: "sonnet",
    chat: SERVER_CHAT_DEFAULT_MODEL,
    // La chat con Claude (fetta 1): lo stesso modello dei turni di refinement.
    claude_chat: config.backlogModel,
    backlog_merge: SERVER_CHAT_DEFAULT_MODEL,
    plugin_smoke: "haiku",
    credential_test: "haiku",
    usage_probe: "haiku",
  };
}

/**
 * Area 9, F3, Task 7: le operazioni il cui modello in `effectiveModelDefaults`
 * viene da una variabile d'ambiente IMPOSTATA (non vuota), cioè la fonte `env`
 * della pagina dei modelli; le altre hanno il default di codice. Va tenuta
 * allineata a `effectiveModelDefaults` (lo verifica il test accanto).
 */
export const MODEL_ENV_OPERATIONS: Readonly<Record<string, readonly AiOperation[]>> = {
  FIX_PLAN_MODEL: ["fix_plan"],
  FIX_EXECUTE_MODEL: ["fix_execute"],
  PR_REVIEW_MODEL: ["pr_review"],
  // SUMMARY_MODEL assente = quello della PR review: anche PR_REVIEW_MODEL la decide.
  SUMMARY_MODEL: ["summary", "weekly_brief"],
  BACKLOG_MODEL: ["backlog_intake", "backlog_refine", "claude_chat"],
  COMMIT_SUMMARY_MODEL: ["commit_summary"],
  RELEASE_NOTES_MODEL: ["release_notes"],
  DOCS_NIGHTLY_MODEL: ["docs_nightly"],
  DOC_GENERATION_MODEL: ["docs_generation"],
  DAILY_REPORT_MODEL: ["daily_report"],
  GMAIL_MODEL: ["mail_classify", "mail_reread"],
};

export function modelEnvOperations(env: Record<string, string | undefined>): AiOperation[] {
  const set = (name: string) => (env[name] ?? "").trim() !== "";
  const ops = new Set<AiOperation>();
  for (const [name, operations] of Object.entries(MODEL_ENV_OPERATIONS)) if (set(name)) operations.forEach((o) => ops.add(o));
  if (set("PR_REVIEW_MODEL") && !set("SUMMARY_MODEL")) MODEL_ENV_OPERATIONS.SUMMARY_MODEL!.forEach((o) => ops.add(o));
  return [...ops].sort();
}

/**
 * Valida le variabili d'ambiente e restituisce la configurazione del worker.
 * Lancia un errore con un messaggio leggibile che elenca ogni variabile
 * mancante o non valida.
 */
/**
 * I nomi delle env dello schema: il test li confronta con l'`environment`
 * del worker in `docker-compose.yml`, che non usa `env_file` — una env che
 * manca lì non arriva al container, e regolarla in `/opt/stubwise/.env` non
 * ha effetto.
 */
export const WORKER_ENV_NAMES: readonly string[] = Object.keys(envSchema.shape);

export function loadWorkerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  - ${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(
      [
        "Configurazione del worker non valida. Correggi queste variabili d'ambiente:",
        ...lines,
        "Vedi .env.example per la descrizione di ogni variabile.",
      ].join("\n"),
    );
  }
  const parsed = result.data;
  const configWarnings: string[] = [];
  if (parsed.BACKLOG_REFINE_MAX_TURNS === undefined && parsed.BACKLOG_CHAT_TURN_MAX_TURNS !== undefined) {
    configWarnings.push(
      "BACKLOG_CHAT_TURN_MAX_TURNS è il nome vecchio di BACKLOG_REFINE_MAX_TURNS (19 ott 2026): letto come ripiego, rinominala nel .env.",
    );
  } else if (parsed.BACKLOG_REFINE_MAX_TURNS !== undefined && parsed.BACKLOG_CHAT_TURN_MAX_TURNS !== undefined) {
    configWarnings.push(
      "BACKLOG_CHAT_TURN_MAX_TURNS è ignorata: vale BACKLOG_REFINE_MAX_TURNS (il nome nuovo). Toglila dal .env.",
    );
  }
  return {
    configWarnings,
    databaseUrl: parsed.DATABASE_URL,
    encryptionKey: Buffer.from(parsed.ENCRYPTION_KEY, "base64"),
    mirrorsDir: parsed.MIRRORS_DIR,
    concurrency: parsed.WORKER_CONCURRENCY,
    databasePoolMax: parsed.DATABASE_POOL_MAX,
    staleAfterMinutes: parsed.WORKER_STALE_MINUTES,
    fixPlanModel: parsed.FIX_PLAN_MODEL,
    fixExecuteModel: parsed.FIX_EXECUTE_MODEL,
    fixTwoPhase: parsed.FIX_TWO_PHASE,
    agentStreaming: parsed.AGENT_STREAMING,
    fixPlanTimeoutMs: parsed.FIX_PLAN_TIMEOUT_MS,
    agentQuestionMaxRounds: parsed.AGENT_QUESTION_MAX_ROUNDS,
    selfRepairMaxAttempts: parsed.SELF_REPAIR_MAX_ATTEMPTS,
    selfRepairTestTimeoutMs: parsed.SELF_REPAIR_TEST_TIMEOUT_MS,
    installTimeoutMs: parsed.INSTALL_TIMEOUT_MS,
    publicUrl: parsed.PUBLIC_URL,
    usagePollMinutes: parsed.USAGE_POLL_MINUTES,
    usageProbeIdleMinutes: parsed.USAGE_PROBE_IDLE_MINUTES,
    credentialTestPollSeconds: parsed.CREDENTIAL_TEST_POLL_SECONDS,
    docGenerationModel: parsed.DOC_GENERATION_MODEL,
    docAgentTimeoutMs: parsed.DOC_AGENT_TIMEOUT_MS,
    docModuleMaxTurns: parsed.DOC_MODULE_MAX_TURNS,
    docMaxDepth: parsed.DOC_MAX_DEPTH,
    docMaxNodes: parsed.DOC_MAX_NODES,
    docProductMaxPages: parsed.DOC_PRODUCT_MAX_PAGES,
    embeddingBaseUrl: parsed.EMBEDDING_BASE_URL,
    embeddingModel: parsed.EMBEDDING_MODEL,
    embeddingApiKey: parsed.EMBEDDING_API_KEY,
    prReviewPollSeconds: parsed.PR_REVIEW_POLL_SECONDS,
    prReviewModel: parsed.PR_REVIEW_MODEL,
    summariesEnabled: parsed.SUMMARIES_ENABLED,
    // SUMMARY_MODEL assente/vuoto = stesso modello della PR review: un solo
    // valore da cambiare quando si sposta il profilo di costo dei run brevi.
    summaryModel: parsed.SUMMARY_MODEL ?? parsed.PR_REVIEW_MODEL,
    prReviewMaxTurns: parsed.PR_REVIEW_MAX_TURNS,
    // Minuti → ms: il runner dell'agente vuole millisecondi.
    prReviewTimeoutMs: parsed.PR_REVIEW_TIMEOUT_MINUTES * 60_000,
    limitResumePollMinutes: parsed.LIMIT_RESUME_POLL_MINUTES,
    limitResumeHeadroomPercent: parsed.LIMIT_RESUME_HEADROOM_PERCENT,
    backgroundWeeklyThreshold: parsed.BACKGROUND_WEEKLY_THRESHOLD,
    // Ore → ms: il resume poller confronta l'età della pausa in millisecondi.
    docsBackgroundPauseMaxMs: parsed.DOCS_BACKGROUND_PAUSE_MAX_HOURS * 3_600_000,
    // Minuti → ms: il poller confronta età della pausa in millisecondi.
    limitResumeCooldownMs: parsed.LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES * 60_000,
    monitorRollupIntervalMinutes: parsed.MONITOR_ROLLUP_INTERVAL_MINUTES,
    monitorAlertIntervalMinutes: parsed.MONITOR_ALERT_INTERVAL_MINUTES,
    releasePollSeconds: parsed.RELEASE_POLL_SECONDS,
    dailyReportPollMinutes: parsed.DAILY_REPORT_POLL_MINUTES,
    dailyReportMaxAuthorsPerProject: parsed.DAILY_REPORT_MAX_AUTHORS_PER_PROJECT,
    dailyReportRetentionDays: parsed.DAILY_REPORT_RETENTION_DAYS,
    dailyReportModel: parsed.DAILY_REPORT_MODEL,
    commitSummaryModel: parsed.COMMIT_SUMMARY_MODEL,
    releaseNotesModel: parsed.RELEASE_NOTES_MODEL,
    docsNightlyModel: parsed.DOCS_NIGHTLY_MODEL,
    nightlyStart: parsed.NIGHTLY_START,
    nightlyAlertRuns: parsed.NIGHTLY_ALERT_RUNS,
    commitSummaryWindowDays: parsed.COMMIT_SUMMARY_WINDOW_DAYS,
    commitDiffMaxChars: parsed.COMMIT_DIFF_MAX_CHARS,
    backlogMergeThreshold: parsed.BACKLOG_MERGE_THRESHOLD,
    backlogSimilarThreshold: parsed.BACKLOG_SIMILAR_THRESHOLD,
    backlogPollSeconds: parsed.BACKLOG_POLL_SECONDS,
    backlogModel: parsed.BACKLOG_MODEL,
    backlogAgentTimeoutMs: parsed.BACKLOG_AGENT_TIMEOUT_MS,
    backlogRefineMaxTurns: parsed.BACKLOG_REFINE_MAX_TURNS ?? parsed.BACKLOG_CHAT_TURN_MAX_TURNS ?? 15,
    backlogRefineMaxConcurrent: parsed.BACKLOG_REFINE_MAX_CONCURRENT,
    backlogRefineIdleMinutes: parsed.BACKLOG_REFINE_IDLE_MINUTES,
    backlogRefineTurnTimeoutMs: parsed.BACKLOG_REFINE_TURN_TIMEOUT_MS,
    chatServerUrl: parsed.CHAT_SERVER_URL,
    chatMaxConcurrent: parsed.CHAT_MAX_CONCURRENT,
    chatTurnTimeoutMs: parsed.CHAT_TURN_TIMEOUT_MS,
    chatMaxTurns: parsed.CHAT_MAX_TURNS,
    graphsDir: parsed.GRAPHS_DIR,
    graphLabelEnabled: parsed.GRAPH_LABEL_ENABLED,
    graphifyBin: parsed.GRAPHIFY_BIN,
    // Minuti → ms: il runner del CLI vuole millisecondi.
    graphBuildTimeoutMs: parsed.GRAPH_BUILD_TIMEOUT_MINUTES * 60_000,
    graphPollSeconds: parsed.GRAPH_POLL_SECONDS,
    driveContentPollSeconds: parsed.DRIVE_CONTENT_POLL_SECONDS,
    automationsPollSeconds: parsed.AUTOMATIONS_POLL_SECONDS,
    pluginsDir: parsed.PLUGINS_DIR,
    pluginPollSeconds: parsed.PLUGIN_POLL_SECONDS,
    notifyPollSeconds: parsed.NOTIFY_POLL_SECONDS,
    keyWebhooksPollSeconds: parsed.KEY_WEBHOOKS_POLL_SECONDS,
    webhookServerUrl: parsed.WEBHOOK_SERVER_URL,
    pulsePollMinutes: parsed.PULSE_POLL_MINUTES,
    pulseTimezone: parsed.PULSE_TIMEZONE,
    pulseSendHour: parsed.PULSE_SEND_HOUR,
    pulseWeekdaysOnly: parsed.PULSE_WEEKDAYS_ONLY,
    briefPollMinutes: parsed.BRIEF_POLL_MINUTES,
    briefWeekday: parsed.BRIEF_WEEKDAY,
    briefSendHour: parsed.BRIEF_SEND_HOUR,
    gmailPollMinutes: parsed.GMAIL_POLL_MINUTES,
    gmailModel: parsed.GMAIL_MODEL,
    gmailRetentionDays: parsed.GMAIL_RETENTION_DAYS,
    gmailMaxPerTick: parsed.GMAIL_MAX_PER_TICK,
    gmailMaxProjectsPerMessage: parsed.GMAIL_MAX_PROJECTS_PER_MESSAGE,
    gmailMaxPerDay: parsed.GMAIL_MAX_PER_DAY,
    gmailThreadCooldownMinutes: parsed.GMAIL_THREAD_COOLDOWN_MINUTES,
    closuresAuto: parsed.CLOSURES_AUTO,
    // Letta dall'env GREZZO, non da `parsed`: `envSchema` non la conosce (e non
    // deve, vedi il campo `push` di WorkerConfig). LANCIA su un valore
    // inutilizzabile — un relay in chiaro o con credenziali — così il worker
    // non parte invece di spedire i titoli dei ticket a un indirizzo sbagliato.
    push: loadPushConfig(env),
  };
}
