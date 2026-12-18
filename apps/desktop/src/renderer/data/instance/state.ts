import type { AiModelChoice, AiOperation, ServerAnalysisLimits } from "@stubwise/shared";
import type { TaskType } from "../model";

// Lo stato d'istanza dell'area 9b (Amministrazione → istanza): i provider
// dell'AI, i modelli per operazione, l'automazione, il budget, gli account
// git, i plugin, l'archiviazione, il webhook in uscita, le pause della coda,
// i consumi e il giro notturno. Sta in `state.instance` (`store.ts`): il seme
// lo dà `seed.ts`, l'istanza vuota `emptyInstanceState()`. Le app Google
// restano in `state.googleWorkspaces`, la stessa riga che leggono le
// Preferenze.
//
// Un segreto scritto da chi amministra (chiave API, setup-token, token git,
// chiave S3) qui non c'è mai: solo il suo id nel caveau (`secretId`, vedi
// `admin/secrets.ts`) e le ultime 4 cifre.

export type TestOutcome = "ok" | "invalid_credentials" | "unreachable";
/**
 * La prova di un webhook (revisione del lotto 5, M-5): `invalid_credentials`
 * solo per 401/403, `destination_error` per un altro errore della
 * destinazione; il codice della risposta sta in `status`.
 */
export type WebhookTestOutcome = TestOutcome | "destination_error";

export interface AiProvider {
  id: string;
  name: string;
  kind: "subscription" | "api_key";
  enabled: boolean;
  secretId: string;
  last4: string;
  /** Solo `subscription`: l'ultima lettura della quota. */
  quota: {
    fiveHourPct: number;
    weeklyPct: number;
    readAt: string;
    limitedUntil: string | null;
  } | null;
  lastTest: { at: string; outcome: TestOutcome } | null;
  createdAt: string;
}

export interface AutomationRule {
  taskType: TaskType;
  autoFix: boolean;
  maxEffort: 1 | 2 | 3 | 4 | 5;
  planApprovalMinEffort: 1 | 2 | 3 | 4 | 5 | null;
  maxCostUsd: number | null;
}

export interface GitAccount {
  id: string;
  name: string;
  provider: "bitbucket" | "github";
  workspace: string | null;
  secretId: string;
  last4: string;
  defaultReviewer: boolean;
  lastValidation: { at: string; outcome: TestOutcome } | null;
  createdAt: string;
}

export interface RegisteredPlugin {
  id: string;
  slug: string;
  name: string;
  url: string;
  ref: string;
  sha: string | null;
  subdir: string | null;
  status: "materializing" | "ready" | "failed";
  smoke: "running" | "passed" | "failed" | null;
  error: string | null;
  inventory: {
    skills: { name: string; description: string }[];
    /** `key` è `<Evento>#<indice>`, es. `SessionStart#0`. */
    hooks: { key: string; event: string; command: string }[];
  } | null;
  registeredById: string;
  /** Chi l'ha toccato per ultimo (registrato o aggiornato a un ref), con `updatedAt`. */
  updatedById: string;
  updatedAt: string;
}

export interface StorageSettings {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretId: string | null;
  last4: string | null;
  attachmentsEnabled: boolean;
  lastTest: { at: string; outcome: TestOutcome } | null;
}

/** Un webhook in uscita (integrazione area 9, F3, D-10 = b: uno di un elenco). */
export interface OutgoingWebhook {
  id: string;
  name: string;
  /** In chiaro: non è un segreto (maintainer, 30 ott 2026). */
  url: string;
  /** `generic` si chiama «JSON» nell'app (H-2). */
  format: "slack" | "discord" | "generic";
  enabled: boolean;
  /** Gli id degli eventi scelti. */
  events: string[];
  /** Il segreto della firma, in `admin/secrets.ts`: qui solo l'id. */
  secretId: string | null;
  secretRotatedAt: string | null;
  createdAt: string;
  lastTest: { at: string; outcome: WebhookTestOutcome; status: number | null } | null;
}

export interface QueuePause {
  projectId: string;
  byId: string;
  at: string;
}

/** Una riga di consumo (letta dal Task 2, scritta anche dal Task 6). */
export interface UsageRecord {
  id: string;
  at: string;
  operation: AiOperation;
  model: string;
  projectId: string | null;
  providerId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  conversationId: string | null;
}

/** Una riga del giro notturno, solo da guardare (Task 5). */
export interface NightlyRow {
  id: string;
  projectId: string;
  repositoryName: string;
  phase: "commit_summary" | "release_note" | "docs";
  state: "running" | "waiting" | "failed" | "done";
  at: string;
  summary: string | null;
}

/** Un'app esterna OAuth (fetta 6): del segreto solo il riferimento al custode. */
export interface OAuthAppRecord {
  id: string;
  name: string;
  clientId: string;
  redirectUris: string[];
  projectIds: string[];
  rateLimitPerMinute: number;
  disabledAt: string | null;
  secretRotatedAt: string | null;
  createdAt: string;
  createdById: string | null;
  secretId: string;
}

/** Il consenso di una persona a un'app (fetta 6): i progetti consentiti. */
export interface OAuthGrantRecord {
  appId: string;
  personId: string;
  projectIds: string[];
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

/**
 * Una chiave API (API pubbliche, fetta 1): il segreto sta nel caveau
 * (`secretId`), mai qui; `null` dopo la revoca e per le chiavi del seme, il
 * cui segreto nessuno ha più.
 */
export interface ApiKeyRecord {
  id: string;
  name: string;
  /** L'utente di servizio: la storia e il registro dicono «Chiave <nome>». */
  serviceUserId: string;
  allProjects: boolean;
  /** Vuoto con `allProjects`. */
  projectIds: string[];
  projectRoleId: string;
  /** `null` = nessun permesso d'istanza. */
  instanceRoleId: string | null;
  rateLimitPerMinute: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdById: string | null;
  createdAt: string;
  secretId: string | null;
}

/** Un webhook di una chiave API (fetta 3): il segreto sta nel caveau (`secretId`), mai qui. */
export interface ApiKeyWebhookRecord {
  id: string;
  apiKeyId: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  disabledReason: "manual" | "failures" | null;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  secretId: string | null;
  secretRotatedAt: string;
  createdById: string | null;
  createdAt: string;
}

/** Una consegna di un webhook di una chiave (fetta 3). */
export interface ApiKeyWebhookDeliveryRecord {
  id: string;
  webhookId: string;
  eventId: string;
  eventType: string;
  projectId: string;
  status: "pending" | "sent" | "failed" | "skipped";
  skipReason: "not_visible" | "gone" | "webhook_disabled" | "key_inactive" | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  durationMs: number | null;
  resendOf: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface InstanceState {
  /** L'ordine dell'array È la catena. */
  providers: AiProvider[];
  models: Partial<Record<AiOperation, AiModelChoice>>;
  automation: {
    rules: AutomationRule[];
    prReview: { enabled: boolean; maxCostUsd: number | null };
  };
  budget: { monthlyUsd: number | null; contentLanguage: "en" | "it" };
  /** I tetti dell'analisi dei server (area 8, F4b, R0-C): la forma di `@stubwise/shared`. */
  serverAnalysis: ServerAnalysisLimits;
  gitAccounts: GitAccount[];
  plugins: RegisteredPlugin[];
  storage: StorageSettings;
  /** Al più 20 (`WEBHOOK_LIMIT`). */
  webhooks: OutgoingWebhook[];
  /** Le chiavi API, revocate comprese (fetta 1 delle API pubbliche). */
  apiKeys: ApiKeyRecord[];
  /** I webhook delle chiavi e le loro consegne (fetta 3 delle API pubbliche). */
  apiKeyWebhooks: ApiKeyWebhookRecord[];
  apiKeyWebhookDeliveries: ApiKeyWebhookDeliveryRecord[];
  /** «Accedi con Stubwise» (sviluppo prodotti, fetta 6): le app esterne e i consensi. */
  oauthApps: OAuthAppRecord[];
  oauthGrants: OAuthGrantRecord[];
  queuePauses: QueuePause[];
  /** Seme nel Task 2. */
  usage: UsageRecord[];
  /** Seme nel Task 5. */
  nightly: NightlyRow[];
  /**
   * Solo prototipo (riquadro «Prototype only»). `nextTest`: chiave = id del
   * provider o dell'account git, oppure "storage" / "webhook".
   * `nextPluginOutcome`: come finisce la prossima registrazione o il
   * prossimo aggiornamento di un plugin (vale una volta, poi torna `ready`).
   */
  simulate: {
    nextTest: Record<string, TestOutcome>;
    /** La prossima prova del webhook (ha un esito in più degli altri). */
    nextWebhookTest?: WebhookTestOutcome;
    budgetReached: boolean;
    nextPluginOutcome: "ready" | "failed";
  };
}
