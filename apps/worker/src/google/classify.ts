import { monthlyBudgetLimitUsd } from "@stubwise/notifications";
import { agentRuns, emailMessages, googleAccounts, type Db } from "@stubwise/db";
import type { Language } from "@stubwise/i18n";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { AgentRunner, AgentRunResult, UsageTag } from "../agent/runner.js";
import type { ResolvedProvider } from "../providers/chain.js";
import {
  isQuotaWait,
  limitTextOfRun,
  runWithProviders,
  type EmptyReason,
  type SelectDeps,
} from "../providers/select.js";
import { recordUsage } from "../queue.js";

/**
 * Gli AIUTI CONDIVISI dei run della posta e del calendario: i delimitatori del
 * testo non fidato, i tetti e i default (turni, timeout, caratteri, tetto
 * giornaliero e cooldown per thread, fan-out), la scelta dell'account per un
 * run ({@link runMailAgent}), le dipendenze e gli esiti di un giro
 * ({@link ClassifyBatchDeps}, {@link ClassifyBatchStats}) e le letture che i
 * tetti di costo usano. Li importano la classificazione della posta
 * (`classify-v2.ts`) e gli altri run Google (`calendar-guess.ts`,
 * `meetings.ts`, `reply-judge.ts`).
 *
 * Fino al 29 nov 2026 questo file conteneva anche la classificazione DI PRIMA
 * (v1: le proposte per casella, `mailbox_owner`, lo smistamento «da smistare»
 * e la riclassificazione delle proposte spostate di progetto). È uscita quel
 * giorno: il maintainer ha scelto di chiudere SCADUTE le sue proposte ancora
 * aperte (migrazione 0249) invece di tenerne vivo il codice. Il nome del file
 * è rimasto, perché è quello che i moduli qui sopra importano.
 *
 * La dottrina dei run resta quella di allora, ed è quella dell'intake del
 * backlog: testo non fidato dentro delimitatori espliciti
 * ({@link EMAIL_DELIMITER_START}), `permissionMode: "default"`, una cwd
 * temporanea vuota, nessun tool, pochi turni — e la difesa vera è la
 * RIVALIDAZIONE di ogni referente che il modello nomina, nel modulo che lo
 * chiama.
 */

/** Delimitatore d'apertura del blocco NON FIDATO (mittente, oggetto, testo). */
export const EMAIL_DELIMITER_START = "<<<EMAIL>>>";

/** Delimitatore di chiusura del blocco non fidato. */
export const EMAIL_DELIMITER_END = "<<<END_EMAIL>>>";

/** Turni del run: è un one-shot testo→JSON, tre bastano e avanzano. */
export const CLASSIFY_MAX_TURNS = 3;

/** Timeout del run di classificazione. */
export const CLASSIFY_TIMEOUT_MS = 90_000;

/** Messaggi classificati per tick quando `maxPerTick` non è passato. */
export const DEFAULT_CLASSIFY_MAX_PER_TICK = 20;

/**
 * Fase 6c — Task 6: tetto giornaliero di classificazioni PER CASELLA
 * (`GMAIL_MAX_PER_DAY`), usato quando {@link ClassifyBatchDeps.maxPerDay} non
 * è passato. `0` = nessun tetto.
 */
export const DEFAULT_GMAIL_MAX_PER_DAY = 200;

/**
 * Fase 6c — Task 6: cooldown in minuti fra due classificazioni dello STESSO
 * thread (`GMAIL_THREAD_COOLDOWN_MINUTES`), usato quando
 * {@link ClassifyBatchDeps.threadCooldownMinutes} non è passato. `0` =
 * disattivato.
 */
export const DEFAULT_GMAIL_THREAD_COOLDOWN_MINUTES = 60;

/** Caratteri del corpo email che entrano nel prompt (il resto è troncato). */
export const CLASSIFY_TEXT_MAX_CHARS = 8_000;

/**
 * Messaggi PRECEDENTI dello stesso thread passati al modello come contesto
 * («la posta si legge per conversazione» §3, Task 10).
 *
 * Il tetto è il punto: **il costo di un run non deve crescere con la
 * lunghezza della conversazione**. Cinque è quanto serve a capire di cosa si
 * sta parlando — chi risponde a un thread di venti email risponde comunque
 * alle ultime — e tiene il prompt della stessa misura di prima anche su uno
 * scambio lungo.
 */
export const CLASSIFY_THREAD_MESSAGES = 5;

/** Caratteri di OGNI messaggio precedente nel contesto del thread: più corti dell'ultimo, che è quello che conta. */
export const CLASSIFY_THREAD_MESSAGE_CHARS = 1_200;

/**
 * Fase 6b: tetto sul FAN-OUT di un messaggio. Senza questo limite, una mail
 * in copia a dieci progetti genererebbe dieci card. Applicato DOPO la
 * partizione per progetto: se i progetti con almeno una proposta valida sono
 * più di questo numero, sopravvivono quelli con PIÙ proposte (a parità,
 * decide l'ordine del perimetro — `scopeProjectIds`/`allowed` — per
 * determinismo). Valore di default; `GMAIL_MAX_PROJECTS_PER_MESSAGE` in
 * `apps/worker/src/config.ts` porta lo stesso default e sarà il punto da cui
 * il poller lo passerà (Task 5).
 */
export const GMAIL_MAX_PROJECTS_PER_MESSAGE = 5;

/** Log minimale, strutturalmente compatibile col `GoogleLogger` del poller. */
export interface ClassifyLogger {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
}

/**
 * Esito di un run della posta dopo la scelta dell'account.
 * - `ran`: un run riuscito o comunque NON al limite (exit ≠ 0 compreso: lo
 *   giudica il chiamante, come prima);
 * - `deferred`: nessun account disponibile per QUOTA — il lavoro resta da
 *   fare (il messaggio resta `new`) e il giro dopo lo riprende;
 * - `failed`: auth storica al limite, o motivo di CONFIGURAZIONE (provider
 *   esclusivo sparito, segreti non decifrabili): un fallimento del lavoro,
 *   col testo che dice perché — mai «exit N» per un limite.
 */
export type MailRun =
  | { kind: "ran"; result: AgentRunResult }
  | { kind: "deferred"; reason: EmptyReason | "all_limited_now" }
  | { kind: "failed"; reason: string };

/**
 * Il run della posta passa dalla scelta dell'account (providers/select.ts,
 * classe `interactive`, nessun progetto preferito: un messaggio può toccarne
 * più d'uno). Un account al limite passa al successivo; ogni tentativo si
 * conta in `agent_runs` (owner `email_message_id`, phase `email_classify`)
 * appena finito, anche inservibile: un run pagato erode tetto e budget.
 *
 * ⚠️ **Questa funzione esiste per essere l'UNICO posto in cui quella scelta è
 * fatta per la posta.** Prima del 17 set 2026 la risoluzione era inline nella
 * classificazione di allora e basta, e la riclassificazione delle proposte
 * spostate — aggiunta dopo, con una firma che il provider non lo prevedeva
 * nemmeno — girava senza: in produzione il CLI
 * partiva **senza credenziali**, il run non produceva output, e il messaggio
 * di log («output non interpretabile») indicava il modello invece del
 * cablaggio. Due tentativi veri, entrambi persi. Chi aggiunge un terzo
 * percorso che chiama `runner.run` per la posta passi da qui. Il TIPO lo
 * impone: `select` è obbligatoria su {@link ClassifyBatchDeps}.
 *
 * Nessun provider abilitato NON è un errore: un tentativo con l'auth
 * dell'ambiente del container, come prima (istanza self-hosted senza catena).
 */
export async function runMailAgent(
  deps: { db: Db; select: SelectDeps },
  /** Il messaggio (owner `email_message_id`); `null` solo per `calendar_classify`, che non ha un messaggio. */
  messageId: string | null,
  projectId: string | null,
  run: (provider: ResolvedProvider | undefined, usage: UsageTag) => Promise<AgentRunResult>,
  /**
   * Area 6, F5a: il riassunto di una riunione registrata passa da qui con la
   * SUA operazione (`meeting_summary`) e senza la phase `email_classify`, che
   * è ciò che conta il tetto giornaliero della classificazione.
   */
  kind: "classify" | "meeting_summary" | "calendar_classify" = "classify",
): Promise<MailRun> {
  // Writer storico (design 2026-10-21-modelli-e-consumi): la riga la scrive
  // QUI, non il TrackingAgentRunner (`record: false`), perché l'owner
  // `email_message_id` e la phase `email_classify` sono ciò che il tetto
  // giornaliero conta (`countClassifyRunsSince`). Le due strade insieme
  // conterebbero ogni run due volte, e il tetto scatterebbe a metà.
  // `projectId`: quello già attribuito al messaggio (`email_messages.project_id`,
  // null se non risolto: può toccarne più d'uno, e l'attribuzione la decide
  // proprio questo run).
  //
  // Lotto 9, voce 2 (a): il progetto di un appuntamento con più candidati
  // (`calendar-guess.ts`) usa la STESSA operazione `mail_classify` (stesso
  // modello, stessi consumi) ma la SUA phase, `calendar_classify`, e nessun
  // owner: il tetto giornaliero della posta conta `email_classify` legata a un
  // messaggio, e questo run non deve consumarlo.
  const owner = messageId !== null ? { emailMessageId: messageId } : {};
  const usage: UsageTag =
    kind === "meeting_summary"
      ? { operation: "meeting_summary", projectId, ...owner, record: false }
      : kind === "calendar_classify"
        ? { operation: "mail_classify", projectId, phase: "calendar_classify", record: false }
        : { operation: "mail_classify", projectId, ...owner, phase: "email_classify", record: false };
  const outcome = await runWithProviders(
    deps.select,
    { projectId: null, workClass: "interactive" },
    async (provider) => {
      const result = await run(provider, usage);
      await recordUsage(deps.db, {
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
        tag: usage,
        runId: result.runId ?? null,
        providerId: provider?.id ?? null,
      });
      return result;
    },
    limitTextOfRun,
  );
  if (outcome.kind === "done") return { kind: "ran", result: outcome.value };
  if (outcome.kind === "legacy_limited") {
    const line = outcome.limitText.split("\n").find((l) => l.trim() !== "")?.trim() ?? outcome.limitText;
    return { kind: "failed", reason: `provider AI al limite d'uso (${line.slice(0, 300)})` };
  }
  if (isQuotaWait(outcome.reason)) return { kind: "deferred", reason: outcome.reason };
  return {
    kind: "failed",
    reason:
      outcome.reason === "exclusive_unavailable"
        ? "provider AI non disponibile (disabilitato o eliminato)"
        : "nessun provider AI utilizzabile (segreti non decifrabili)",
  };
}

/** Le dipendenze di un giro di classificazione di UNA casella. */
export interface ClassifyBatchDeps {
  db: Db;
  runner: AgentRunner;
  /** Modello del run (`GMAIL_MODEL`); omesso = default del CLI. */
  model?: string;
  /** Scelta dell'account (providers/select.ts), la stessa di tutto il worker. */
  select: SelectDeps;
  logger?: ClassifyLogger;
  /** "Adesso" iniettabile: decide quali `dueDate` sono future. */
  now?: () => Date;
  /**
   * Tetto sul fan-out (`GMAIL_MAX_PROJECTS_PER_MESSAGE`); omesso =
   * {@link GMAIL_MAX_PROJECTS_PER_MESSAGE}.
   */
  maxProjectsPerMessage?: number;
  /** Lingua dei contenuti; assente = letta una volta dalle impostazioni. */
  lang?: Language;
  /** Messaggi da classificare in questo tick (`GMAIL_MAX_PER_TICK`). */
  maxPerTick: number;
  /** Stop cooperativo: interrompe fra un messaggio e l'altro. */
  signal?: AbortSignal;
  /**
   * Fase 6c — Task 6: tetto giornaliero di classificazioni per questa casella
   * (`GMAIL_MAX_PER_DAY`); omesso = {@link DEFAULT_GMAIL_MAX_PER_DAY}. `0` =
   * nessun tetto. Contato dai run `agent_runs` con `phase = 'email_classify'`
   * il cui `email_message_id` appartiene a questa casella, nelle ultime 24
   * ore da `now`.
   */
  maxPerDay?: number;
  /**
   * Fase 6c — Task 6: cooldown in minuti fra due classificazioni dello STESSO
   * thread (`GMAIL_THREAD_COOLDOWN_MINUTES`); omesso =
   * {@link DEFAULT_GMAIL_THREAD_COOLDOWN_MINUTES}. `0` = disattivato. Un
   * messaggio `new` il cui thread ha già avuto una classificazione entro
   * questa finestra viene SALTATO (resta `new`, nessun run) e il ciclo passa
   * al successivo — un thread attivo non deve bloccare la coda.
   */
  threadCooldownMinutes?: number;
  /**
   * Fase 6c — Task 6: iniettabile per i test, stesso ruolo di
   * `monthlyCostUsdFn` in `apps/worker/src/pipeline/fix.ts` — default
   * `monthlyCostUsd` da `@stubwise/db`. Usato dal gate del budget mensile,
   * la STESSA verifica che usano i fix (stesso tetto, letto da
   * `instance_settings.monthly_budget_usd`): la posta non deve poter erodere
   * il budget senza esserne frenata.
   */
  monthlyCostUsdFn?: (db: Db) => Promise<number>;
}

/** Quanti messaggi ha prodotto ciascun esito nel tick di una casella. */
export interface ClassifyBatchStats {
  classified: number;
  ignored: number;
  failed: number;
}

/** Formatta un importo USD come `fix.ts` (4 decimali) — stesso stile del log del budget dei fix. */
export function fmtUsd(n: number): string {
  return n.toFixed(4);
}

/**
 * L'email di una casella, per i log dei tetti (Task 6): quelli guardano una
 * casella, non un id opaco. `accountId` come fallback SOLO se la riga è
 * sparita fra il claim e questo controllo (caso limite, mai visto in pratica).
 */
export async function loadAccountEmail(db: Db, accountId: string): Promise<string> {
  const [row] = await db
    .select({ email: googleAccounts.email })
    .from(googleAccounts)
    .where(eq(googleAccounts.id, accountId));
  return row?.email ?? accountId;
}

/**
 * Fase 6c — Task 6: quante classificazioni (`agent_runs.phase =
 * 'email_classify'`) ha fatto QUESTA casella nelle ultime `hours` ore — un
 * JOIN su `email_messages` per risalire alla casella, dato che `agent_runs`
 * non porta `account_id` direttamente.
 *
 * La finestra usa `now()` DI POSTGRES, non un `now` iniettato: le righe che
 * conta sono scritte da `recordUsage` (in runMailAgent) con `created_at` a `defaultNow()`
 * (il timestamp REALE del DB), quindi confrontarle con un orologio finto
 * romperebbe il confronto — stessa scelta di `monthlyCostUsd` (mese
 * corrente via `date_trunc('month', now())`) e di `pruneOldEmails` in
 * `poller.ts` (`make_interval`).
 */
export async function countClassifyRunsSince(db: Db, accountId: string, hours: number): Promise<number> {
  const [row] = await db
    .select({ count: sql<string>`count(*)` })
    .from(agentRuns)
    .innerJoin(emailMessages, eq(agentRuns.emailMessageId, emailMessages.id))
    .where(
      and(
        // La classificazione, il giudizio a parte di «Clienti in attesa» (J2) e
        // la rilettura delle risposte («Proposte superate», `mail_reread`): il
        // tetto giornaliero della casella è uno solo.
        or(eq(agentRuns.phase, "email_classify"), inArray(agentRuns.operation, ["mail_reply_judgment", "mail_reread"])),
        eq(emailMessages.accountId, accountId),
        sql`${agentRuns.createdAt} >= now() - make_interval(hours => ${Math.trunc(hours)})`,
      ),
    );
  return Number(row?.count ?? 0);
}

/**
 * Fase 6c — Task 6: il THREAD di un messaggio ha già avuto una
 * classificazione entro `minutes` minuti da adesso? Stesso JOIN e stessa
 * scelta di `now()` DI POSTGRES di {@link countClassifyRunsSince} — vedi lì
 * il motivo.
 */
export async function threadClassifiedRecently(db: Db, threadId: string, minutes: number): Promise<boolean> {
  const [row] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .innerJoin(emailMessages, eq(agentRuns.emailMessageId, emailMessages.id))
    .where(
      and(
        eq(agentRuns.phase, "email_classify"),
        eq(emailMessages.threadId, threadId),
        sql`${agentRuns.createdAt} >= now() - make_interval(mins => ${Math.trunc(minutes)})`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Fase 6c — Task 6: il tetto di budget MENSILE d'istanza, la STESSA colonna
 * che legge `apps/worker/src/pipeline/fix.ts` prima di un fix
 * (`instance_settings.monthly_budget_usd`, singleton id=1). `null` = nessun
 * tetto configurato. I numeric di Postgres arrivano come stringa.
 */
export async function loadMonthlyBudgetUsd(db: Db): Promise<number | null> {
  // Area 7, F3 (C-F3-1): la lettura sta in UN posto, `@stubwise/notifications`.
  return monthlyBudgetLimitUsd(db);
}
