import { createHash, randomBytes } from "node:crypto";
import { users } from "@stubwise/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { apiError } from "../errors.js";

/**
 * Genera una chiave di ingestion per gli SDK: 32 caratteri esadecimali (16
 * byte casuali). Dalla Fase 3 l'ingestion è a livello di PROGETTO (D8): la
 * chiave si genera alla creazione del progetto. Lo stesso generatore serviva
 * finora ai repository; è estratto qui per un'unica fonte di verità sul formato
 * (32 hex), atteso dagli SDK già distribuiti e dai test.
 */
export function generateIngestionKey(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Genera la chiave dell'agente di monitoraggio server (`sk_` + 48 hex, 24 byte
 * casuali). È l'unica volta che la chiave esiste in chiaro: si mostra all'admin
 * alla registrazione del server, poi si persiste solo il suo hash
 * ({@link hashServerKey}). L'agente la invia nell'header X-Stubwise-Server-Key.
 */
export function generateServerKey(): string {
  return `sk_${randomBytes(24).toString("hex")}`;
}

/** Prefisso dei Personal Access Token: unica fonte di verità, usata anche in auth/session.ts. */
export const PAT_PREFIX = "stw_pat_";

/** Personal Access Token: {@link PAT_PREFIX} + 24 byte esadecimali. In DB si salva solo hashServerKey(token). */
export function generatePat(): string {
  return `${PAT_PREFIX}${randomBytes(24).toString("hex")}`;
}

/** Prefisso delle chiavi API (fetta 1 di «API pubbliche»): distinto da {@link PAT_PREFIX}. */
export const API_KEY_PREFIX = "stw_key_";

/** Chiave API: {@link API_KEY_PREFIX} + 24 byte esadecimali. In DB si salva solo hashServerKey(token). */
export function generateApiKeyToken(): string {
  return `${API_KEY_PREFIX}${randomBytes(24).toString("hex")}`;
}

/**
 * «Accedi con Stubwise» (fetta 6, D3): prefissi distinti perché
 * `requireAuth` decide la via d'autenticazione dal prefisso, e un refresh
 * (o un segreto, o un codice) non deve MAI valere come Bearer. In DB solo
 * `hashServerKey(…)`; il `client_id` è pubblico.
 */
export const OAUTH_CLIENT_ID_PREFIX = "stw_oci_";
export const OAUTH_CLIENT_SECRET_PREFIX = "stw_ocs_";
export const OAUTH_ACCESS_PREFIX = "stw_oat_";
export const OAUTH_REFRESH_PREFIX = "stw_ort_";
export const OAUTH_CODE_PREFIX = "stw_occ_";

/** Un valore OAuth col suo prefisso: 24 byte esadecimali (il `client_id`: 16). */
export function generateOAuthValue(prefix: string): string {
  return `${prefix}${randomBytes(prefix === OAUTH_CLIENT_ID_PREFIX ? 16 : 24).toString("hex")}`;
}

/**
 * Hash sha256 (hex) di un segreto ad alta entropia: è ciò che si persiste al
 * posto del segreto in chiaro — usato per le server key (`servers.key_hash`) e
 * per i personal access token (`personal_access_tokens.token_hash`). All'ingest
 * si ri-hasha il segreto ricevuto e si cerca la riga sulla colonna unique —
 * nessun confronto in tempo variabile utile a un attaccante e nessun segreto in
 * chiaro a riposo.
 */
export function hashServerKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Corpo standard delle risposte di errore JSON: `{ message }` più un `code`
 * stabile (snake_case) opzionale. Gli errori user-facing espliciti
 * (vedi `apiError`) valorizzano `code`; gli errori di validazione Zod
 * auto-generati no, perciò resta opzionale.
 */
export const errorSchema = z.object({ code: z.string().optional(), message: z.string() });

/**
 * `schemaErrorFormatter` per-route che alza a 422 lo statusCode dell'errore di
 * validazione Zod (Fastify default-a 400 solo se non è già impostato). Serve
 * alle superfici pubbliche (ingestion SDK, widget) il cui contratto col client
 * prevede 422 (Unprocessable Entity) su body malformato, non 400. Da passare
 * come `schemaErrorFormatter` nelle opzioni della route.
 */
export function unprocessableEntityFormatter(
  errors: Array<{ instancePath: string; message?: string; keyword: string }>,
  dataVar: string,
): Error & { statusCode: number } {
  const error = new Error(
    `${dataVar} non valido: ${errors
      .map((e) => `${e.instancePath} ${e.message ?? e.keyword}`.trim())
      .join("; ")}`,
  ) as Error & { statusCode: number };
  error.statusCode = 422;
  return error;
}

/**
 * Configurazione di un limite di rate per @fastify/rate-limit: quante
 * richieste (`max`) per finestra (`timeWindow`, es. "1 minute").
 */
export interface RateLimitConfig {
  max: number;
  timeWindow: number | string;
}

/**
 * Risposte di errore prodotte dall'hook di accesso (`config.access`).
 * Da spalmare nello schema `response` delle route protette.
 */
export const authErrorResponses = {
  401: errorSchema,
  403: errorSchema,
} as const;

/**
 * Riconosce una violazione di vincolo unique di Postgres (codice 23505)
 * risalendo la catena dei `cause`: Drizzle incapsula l'errore del driver.
 */
export function isUniqueViolation(error: unknown): boolean {
  return hasPostgresCode(error, "23505");
}

/**
 * Nome del vincolo unique violato (23505), quando una tabella ne ha PIÙ di
 * uno e i rami vanno distinti — es. `project_environments` ha sia
 * `(project_id, name)` sia l'indice parziale "un solo `test`" (fase 8,
 * review fix Task 3): confonderli darebbe un messaggio sbagliato ("nome già
 * in uso" su un nome nuovo). `undefined` se l'errore non è una violazione
 * unique o il driver non espone `.constraint`.
 */
export function uniqueViolationConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  while (current instanceof Error) {
    // `postgres` (porsager/postgres, il driver di questo repo) espone il
    // campo Postgres `constraint` come `constraint_name` (snake_case, come
    // il resto dei campi d'errore del driver — vedi `connection.js`), non
    // `constraint`: un nome sbagliato qui farebbe SEMPRE fallire il branch
    // specifico e degradare silenziosamente al messaggio generico.
    const err = current as Error & { code?: unknown; constraint_name?: unknown };
    if (err.code === "23505" && typeof err.constraint_name === "string") return err.constraint_name;
    current = current.cause;
  }
  return undefined;
}

/**
 * Riconosce una violazione di foreign key di Postgres (codice 23503),
 * stessa risalita della catena dei `cause` di isUniqueViolation.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  return hasPostgresCode(error, "23503");
}

/**
 * Nome del vincolo di foreign key violato (23503), risalendo la catena dei
 * `cause` come {@link uniqueViolationConstraint}: serve quando una tabella ha
 * più FK e solo una ha un significato per il chiamante. `undefined` se
 * l'errore non è una violazione di FK o il driver non espone il nome.
 */
export function foreignKeyViolationConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  while (current instanceof Error) {
    const err = current as Error & { code?: unknown; constraint_name?: unknown };
    if (err.code === "23503" && typeof err.constraint_name === "string") return err.constraint_name;
    current = current.cause;
  }
  return undefined;
}

/** Cerca un codice errore Postgres risalendo la catena dei `cause`. */
function hasPostgresCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  while (current instanceof Error) {
    if ((current as Error & { code?: unknown }).code === code) return true;
    current = current.cause;
  }
  return false;
}

/**
 * L'utente di sistema «Claude» (area 3, fetta 3e) non è una persona da
 * gestire: nessuna rotta `/users/:id…` lo tocca — ruolo, password, secondo
 * fattore, registro di sicurezza (`routes/users.ts`), né le identità git,
 * Bitbucket e Slack (review dell'area 3, punto 8). Risponde come un utente
 * che non c'è. Un hook del plugin, così vale per ogni rotta che il plugin
 * registra, anche quelle aggiunte dopo.
 */
export function rejectAgentUserParam(app: FastifyInstance): void {
  app.addHook("preHandler", async (request, reply) => {
    const id = (request.params as { id?: unknown } | undefined)?.id;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return;
    const [row] = await app.db.select({ isAgent: users.isAgent, isApiKey: users.isApiKey }).from(users).where(eq(users.id, id));
    // Né l'utente di servizio di una chiave API (0259): si gestisce dalla sua chiave.
    if (row?.isAgent || row?.isApiKey) return apiError(reply, 404, "user_not_found", "User not found");
  });
}
