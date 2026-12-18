import {
  type AgentInputReason,
  type AgentInputStatus,
  type AgentQuestionAnswer,
  type AgentSegmentLabel,
  type AgentSessionEventType,
  type AgentSessionKind,
  type AlertThresholds,
  type BacklogJobPayload,
  type BacklogSuggested,
  type CalendarAttendee,
  type CalendarConferenceEntryPoint,
  type CalendarReminder,
  type DiscoveredService,
  type PluginInventory,
  type PrComment,
  type PrCorrectionTrigger,
  type RefineCloseReason,
  type RefineSessionStatus,
  type RoleScope,
  AI_MODEL_CHOICES,
  AI_OPERATIONS,
  aiJobStatusSchema,
  aiProviderKindSchema,
  backlogItemSourceSchema,
  backlogItemStatusSchema,
  backlogJobKindSchema,
  backlogJobStatusSchema,
  backlogRiskSchema,
  backlogTicketRoleSchema,
  checkStatusSchema,
  checkTypeSchema,
  docGenerationStatusSchema,
  docGenerationTriggerSchema,
  docJobStatusSchema,
  docNodeStatusSchema,
  docPageKindSchema,
  docTreeSchema,
  gitProviderKindSchema,
  heldReasonSchema,
  languageSchema,
  prStateSchema,
  searchEntityTypeSchema,
  ticketPrioritySchema,
  ticketSourceSchema,
  ticketStatusSchema,
  ticketTypeSchema,
  type ProjectCompanyRole,
} from "@stubwise/shared";
import { type SQL, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  smallint,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Tipo `tsvector` di Postgres, non modellato nativamente da drizzle. Usato per
 * la colonna generata `tickets.search_tsv` (ricerca full-text): drizzle non
 * deve mai scriverlo (è GENERATED ALWAYS), serve solo a dichiararne il tipo
 * nello schema così che lo snapshot e l'indice GIN risultino coerenti.
 */
/** `bytea` di Postgres come Buffer (area 9, F1: la foto del profilo). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

/**
 * Tipo `vector` di pgvector, non modellato nativamente da drizzle. La dimensione
 * è parametrica (fissata a 1024 per bge-m3 nelle colonne che lo usano). In TS è
 * un `number[]`; sul driver è la rappresentazione testuale `[n,n,...]` che
 * pgvector accetta/restituisce. `toDriver`/`fromDriver` fanno la conversione.
 */
const vector = (dimensions: number) =>
  customType<{ data: number[]; driverData: string }>({
    dataType() {
      return `vector(${dimensions})`;
    },
    toDriver(value: number[]): string {
      return `[${value.join(",")}]`;
    },
    fromDriver(value: string): number[] {
      // pgvector restituisce "[n,n,...]"; il vettore vuoto è "[]". Senza guard
      // "".split(",") darebbe [""] → [NaN]: si gestisce esplicitamente il caso.
      const inner = value.slice(1, -1);
      return inner === "" ? [] : inner.split(",").map(Number);
    },
  })("embedding");

/**
 * Converte le opzioni di uno z.enum nella tupla non vuota richiesta da pgEnum,
 * preservando i tipi letterali. Gli schemi Zod in @stubwise/shared restano
 * l'unica fonte di verità per i valori: enum Postgres e validazione non
 * possono divergere.
 *
 * REGOLA per scegliere dove nasce un enum: **se i suoi valori compaiono in una
 * forma pubblica** (risposta API, notifica, payload letto dalla SPA o dall'app
 * mobile) lo schema Zod va in `@stubwise/shared` e il pgEnum ne deriva con
 * questo helper; se invece resta interno al database, la lista letterale sta
 * qui. Ogni enum dichiara nel proprio commento da quale delle due parti viene.
 *
 * Oggi il file è misto, ed è normale: la conversione è graduale. Alcuni enum
 * letterali RISALGONO già verso Zod nelle rotte (`z.enum(x.enumValues)` in
 * `tickets.ts` e `milestones.ts`) — sono quelli che stanno per capovolgersi:
 * `ticketEventKind`, `commentAuthorType`, `ticketLinkKind` e `milestoneStatus`
 * entreranno in shared quando l'app mobile leggerà la timeline di un ticket.
 *
 * In nessuno dei due versi questo helper fa esistere il tipo in Postgres: è
 * sempre una migrazione scritta a mano a crearlo o ad aggiungerci un valore
 * (`enum-parity.test.ts` verifica che le due cose combacino).
 */
function enumValues<T extends string>(schema: { options: readonly T[] }): [T, ...T[]] {
  return schema.options as [T, ...T[]];
}

export const userRole = pgEnum("user_role", ["admin", "member"]);
export const language = pgEnum("language", enumValues(languageSchema));
export const gitProviderKind = pgEnum("git_provider_kind", enumValues(gitProviderKindSchema));
export const ticketType = pgEnum("ticket_type", enumValues(ticketTypeSchema));
export const ticketPriority = pgEnum("ticket_priority", enumValues(ticketPrioritySchema));
export const ticketSource = pgEnum("ticket_source", enumValues(ticketSourceSchema));
export const backlogItemStatus = pgEnum("backlog_item_status", enumValues(backlogItemStatusSchema));
export const backlogRisk = pgEnum("backlog_risk", enumValues(backlogRiskSchema));
export const backlogItemSource = pgEnum("backlog_item_source", enumValues(backlogItemSourceSchema));
export const backlogJobKind = pgEnum("backlog_job_kind", enumValues(backlogJobKindSchema));
export const backlogJobStatus = pgEnum("backlog_job_status", enumValues(backlogJobStatusSchema));
// Ruolo del legame voce↔ticket: i valori derivano da `backlogTicketRoleSchema`
// (shared = unica fonte di verità), perché entrano nella forma pubblica del
// dettaglio di una voce.
export const backlogTicketRole = pgEnum("backlog_ticket_role", enumValues(backlogTicketRoleSchema));
// "system" copre le notifiche automatiche (es. "PR mergiata → ticket chiuso"):
// non hanno un autore umano né l'AI dietro, e vanno distinte nella timeline.
export const commentAuthorType = pgEnum("comment_author_type", ["user", "ai", "system"]);
// Tipi di evento registrati nell'audit/timeline di un ticket. Lista letterale
// (non passa da uno schema Zod di shared): per ora resta locale al DB. Valori
// futuri (milestone_changed, relation_*) li aggiungeranno le feature successive.
export const ticketEventKind = pgEnum("ticket_event_kind", [
  "status_changed",
  "assignee_changed",
  "priority_changed",
  "type_changed",
  "labels_changed",
  "title_changed",
  "body_changed",
  "relation_added",
  "relation_removed",
  "milestone_changed",
  // Integrazione area 2, fetta 2 (0115, DA SOLI): settimana pianificata
  // (`from`/`to` `YYYY-Www`), reparto (id), taglia (effort 1–5). Solo le
  // scritture umane dell'app nuova (`services/task-writes.ts`).
  "planned_week_changed",
  "department_changed",
  "effort_changed",
  // Sviluppo prodotti, fetta 1c (0267, DA SOLO): il cambio di un valore CONFERMATO di un campo
  // personalizzato (`{ fieldId, key, label, type, from, to, confirmedDraft? }`).
  "custom_field_changed",
]);
// Tipi di relazione tra ticket: "blocks" (il source blocca il target),
// "relates_to" (relazione generica), "parent" (il source è genitore del target).
// Lista letterale locale al DB (come ticketEventKind).
export const ticketLinkKind = pgEnum("ticket_link_kind", ["blocks", "relates_to", "parent"]);
// Stato di una milestone: "open" (attiva, raccoglie i ticket pianificati) o
// "closed" (chiusa/archiviata). Lista letterale locale al DB.
export const milestoneStatus = pgEnum("milestone_status", ["open", "closed"]);
/** Sviluppo prodotti, fetta 1d (0268): la storia di un traguardo; per ora solo i campi personalizzati (D5). */
export const milestoneEventKind = pgEnum("milestone_event_kind", ["custom_field_changed"]);
// Stato del job AI: i valori derivano da `aiJobStatusSchema` (shared = unica
// fonte di verità), dove vive anche il commento su ciascuno stato. Sta in
// shared perché è la forma pubblica dei job, letta anche dai client.
export const aiJobStatus = pgEnum("ai_job_status", enumValues(aiJobStatusSchema));
// Le fasi AI di cui tracciamo i consumi (token + costo): triage, fix, review e
// — dalla fase 6 — la classificazione dei segnali di una email
// (`email_classify`). L'ordine è quello di `enumsortorder` in Postgres: i valori
// nuovi si aggiungono in CODA, perché `ALTER TYPE ... ADD VALUE` li appende
// (vedi `enum-parity.test.ts`, che verifica anche l'ordine).
export const agentRunPhase = pgEnum("agent_run_phase", [
  "triage",
  "fix",
  "review",
  "email_classify",
  // Lotto 9, voce 2 (a), 0235: il progetto di un appuntamento con più
  // candidati (operazione `mail_classify`, fuori dal tetto della posta).
  "calendar_classify",
  // Sviluppo prodotti, fetta 4b, 0280: il lavoro di analisi su una task senza codice.
  "analysis",
]);

// Motivo per cui un job è parcheggiato in "held": i valori derivano da
// `heldReasonSchema` (shared = unica fonte di verità). Solo "limit" (limite di
// utilizzo del provider) è auto-ripristinabile dal resume poller.
export const heldReason = pgEnum("held_reason", enumValues(heldReasonSchema));

// Modalità di ripresa di un job rimesso in coda da un intervento umano:
//  null           → job normale: triage → (gate) → fix;
//  "fix"          → salta il triage, va al fix (può ri-fermarsi sul gate del piano);
//  "execute"      → salta triage E pianificazione, esegue usando plan_text;
//  "plan_continue"→ salta il triage e CONTINUA la pianificazione dalla risposta
//                   umana a una domanda dell'agente (riprende la sessione CLI).
export const resumeMode = pgEnum("resume_mode", ["fix", "execute", "plan_continue"]);

// Stato della PR aperta dal fix su un singolo repo di un ticket multi-repo:
//  "open"            → PR aperta, in attesa di merge;
//  "merged"          → PR mergiata (il gate aggregato può chiudere il ticket);
//  "closed_unmerged" → PR chiusa senza merge (rifiutata): rimette in lavorazione
//                      solo quel repo, senza toccare gli altri.
// I valori derivano da `prStateSchema` (shared = unica fonte di verità), come
// gli altri enum del dominio: l'enum Postgres resta in sync con lo Zod.
export const prState = pgEnum("pr_state", enumValues(prStateSchema));

// Tipo di credenziale di un provider AI: "api_key" (chiave API a consumo) o
// "account" (login a un piano/abbonamento, es. Claude Max). Determina come il
// worker prepara l'ambiente per il CLI.
// I valori derivano da `aiProviderKindSchema` (shared = unica fonte di verità):
// il tipo di credenziale entra nella forma pubblica di un job AI.
export const aiProviderKind = pgEnum("ai_provider_kind", enumValues(aiProviderKindSchema));
// Origine di uno snapshot di consumo: "deterministic" (letto senza LLM; dal
// 19 nov 2026 è il `rate_limit_event` dello stream-json del CLI) o
// "llm_fallback" (dedotto da un modello dal vecchio lettore PTY di `/usage`,
// ritirato: esiste solo nelle righe storiche). Marca l'affidabilità del dato.
export const aiUsageSource = pgEnum("ai_usage_source", ["deterministic", "llm_fallback"]);

// Enum del dominio Docs (documentazione autogenerata). I valori derivano dagli
// schema Zod condivisi in @stubwise/shared: enum Postgres e validazione non
// possono divergere.
export const docPageKind = pgEnum("doc_page_kind", enumValues(docPageKindSchema));
export const docGenerationStatus = pgEnum(
  "doc_generation_status",
  enumValues(docGenerationStatusSchema),
);
export const docGenerationTrigger = pgEnum(
  "doc_generation_trigger",
  enumValues(docGenerationTriggerSchema),
);
export const docJobStatus = pgEnum("doc_job_status", enumValues(docJobStatusSchema));
export const docNodeStatus = pgEnum("doc_node_status", enumValues(docNodeStatusSchema));
export const docTree = pgEnum("doc_tree", enumValues(docTreeSchema));
// Tipo di entità nella cronologia di ricerca unificata (spotlight globale):
// ticket, progetto, repository o pagina di documentazione.
export const searchEntity = pgEnum("search_entity", enumValues(searchEntityTypeSchema));

// Stato di un report di attività giornaliero: "queued" (creato dal gate
// notturno, in attesa del worker), "running" (l'agente sta riassumendo),
// "done" (completato) o "failed" (errore, con `error` valorizzato).
export const activityReportStatus = pgEnum("activity_report_status", [
  "queued",
  "running",
  "done",
  "failed",
]);

/**
 * Ruoli (0097, 22 ott 2026): raggruppano chiavi del catalogo dei permessi di
 * `@stubwise/shared` (`permissions.ts`), che sta nel codice e non qui. Un ruolo
 * è d'istanza (`users.instance_role_id`) o di progetto (`project_members`): il
 * tipo non si cambia, e l'assegnazione di un ruolo del tipo sbagliato la
 * rifiutano dei trigger nel DB. `presetKey` serve solo al seed e alla
 * conversione: i preset restano modificabili ed eliminabili. Il nome è unico
 * per tipo senza distinguere maiuscole.
 */
export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    scope: text("scope").$type<RoleScope>().notNull(),
    permissions: text("permissions").array().notNull().default(sql`'{}'`),
    presetKey: text("preset_key").unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("roles_scope_chk", sql`${table.scope} in ('instance', 'project')`),
    uniqueIndex("roles_scope_name_idx").on(table.scope, sql`lower(${table.name})`),
  ],
);

/**
 * Il DEFAULT delle colonne `via_claude_action_id` (chat, fetta 3): la variabile
 * di transazione che SOLO l'esecutore delle azioni di Claude imposta
 * (`set_config(..., true)`). Fuori da lì, null. Nessuna firma la accetta.
 */
export const VIA_CLAUDE_SETTING = "stubwise.via_claude_action_id";
const VIA_CLAUDE_DEFAULT = sql`nullif(current_setting('stubwise.via_claude_action_id', true), '')::uuid`;
/**
 * D4 della parità MCP (0237, `docs/plans/2026-11-26-mcp-parita-design.md`):
 * la scrittura in corso l'ha fatta una persona DA Claude Code (l'MCP col suo
 * PAT). La imposta il server, a inizio di ogni transazione di una richiesta
 * dell'MCP (`apps/server/src/mcp/via-client.ts`); DEFAULT di
 * `via_client` su commenti, storia del ticket, richieste di decisione e
 * registro delle modifiche. L'autore resta la persona.
 */
export const VIA_CLIENT_SETTING = "stubwise.via_client";
const VIA_CLIENT_DEFAULT = sql`nullif(current_setting('stubwise.via_client', true), '')`;
export type ViaClient = "claude_code";
/**
 * «Accedi con Stubwise» (0274, sviluppo prodotti, fetta 6): la scrittura in
 * corso l'ha fatta una persona DA un'app esterna, col token OAuth. La imposta
 * il server a inizio di ogni transazione di una richiesta con quel token
 * (`apps/server/src/mcp/via-client.ts`); DEFAULT di `via_oauth_app_id` sulle
 * stesse sei tabelle di `via_client`. L'autore resta la persona.
 */
export const VIA_OAUTH_APP_SETTING = "stubwise.via_oauth_app_id";
const VIA_OAUTH_APP_DEFAULT = sql`nullif(current_setting('stubwise.via_oauth_app_id', true), '')::uuid`;
/**
 * Area 9, F7 (0195): l'azione di Claude che la scrittura in corso ANNULLA (un
 * inverso di «Annulla»). La imposta solo l'esecutore; DEFAULT di
 * `change_log.undo_of_action_id`.
 */
export const UNDO_OF_CLAUDE_SETTING = "stubwise.undo_of_claude_action_id";
const UNDO_OF_CLAUDE_DEFAULT = sql`nullif(current_setting('stubwise.undo_of_claude_action_id', true), '')::uuid`;

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // DERIVATO da `instanceRoleId` (trigger `users_role_derived`, 0097): `admin`
  // se il ruolo d'istanza ha `instance.full_admin`, altrimenti `member`. Resta
  // finché tutti i lettori non sono passati ai permessi; non va scritto.
  role: userRole("role").notNull(),
  // Ruolo d'istanza (0097). NOT NULL nel DB, ma opzionale all'insert: chi lo
  // omette (uno scrittore che conosce solo `role`) riceve dal trigger il preset
  // `Admin`/`User` corrispondente a `role`. `$defaultFn` manda `DEFAULT`, cioè
  // null, e il trigger BEFORE INSERT lo riempie prima del controllo NOT NULL.
  instanceRoleId: uuid("instance_role_id")
    .notNull()
    .references(() => roles.id, { onDelete: "restrict" })
    .$defaultFn(() => sql`default`),
  // Lingua preferita dell'utente per la UI. Default "en"; ogni utente la
  // sceglie indipendentemente dalla lingua dei contenuti generati.
  language: language("language").notNull().default("en"),
  // Username Bitbucket linkato al membro: un solo
  // membro per username, nullable (l'unique ignora i NULL in Postgres).
  bitbucketUsername: text("bitbucket_username").unique(),
  // Preferenza di recapito per le push sui device
  // mobili (fase 4). Default true; senza device attivi in `device_tokens` il
  // canale resta comunque muto.
  notifyPush: boolean("notify_push").notNull().default(true),
  // Fetta 3e (0125): l'utente di SISTEMA «Claude», uno per istanza, senza
  // accesso né notifiche. Vedi la migrazione e `docs/invariants/agent-sessions.md`.
  isAgent: boolean("is_agent").notNull().default(false),
  // API pubbliche, fetta 1 (0259): l'utente di SERVIZIO di una chiave API.
  // Non è una persona (mai login, notifiche, assegnazioni, membri) e NON è
  // `is_agent`: le sue righe `api_key` della vista contano per i permessi.
  isApiKey: boolean("is_api_key").notNull().default(false),
  // Area 9, F1 (0185, D-6): una persona disattivata non entra da nessuna porta
  // (docs/invariants/permissions.md); riattivarla non riporta i token di prima.
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  deactivatedByUserId: uuid("deactivated_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  // Tetto per account del secondo fattore (0100): codici sbagliati DI FILA,
  // da qualunque IP (il bucket per IP non basta: chi prova da tanti indirizzi
  // non ne supera nessuno). Un codice giusto lo azzera; al tetto il passo del
  // secondo fattore resta bloccato fino a `secondFactorLockedUntil`. Sessioni
  // e token già aperti NON ne risentono.
  secondFactorFailures: integer("second_factor_failures").notNull().default(0),
  secondFactorLockedUntil: timestamp("second_factor_locked_until", { withTimezone: true }),
  // Ultima prenotazione di un tentativo (0102): riconosce una prenotazione
  // mai chiusa (processo morto a metà verifica), vedi `reserveAttempt`.
  secondFactorReservedAt: timestamp("second_factor_reserved_at", { withTimezone: true }),
  // Nome visualizzato (0107); null = la parte locale dell'email.
  displayName: text("display_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invites = pgTable("invites", {
  token: text("token").primaryKey(),
  email: text("email").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  // Ruolo d'istanza da dare all'accettazione (0097): null = preset `User`.
  instanceRoleId: uuid("instance_role_id").references(() => roles.id, { onDelete: "set null" }),
  // Chi ha creato l'invito (0099, ruling R51): all'accettazione i progetti
  // dell'invito si riverificano coi suoi permessi ATTUALI. Null = invito
  // precedente o invitante eliminato (i progetti si scartano).
  invitedByUserId: uuid("invited_by_user_id").references((): AnyPgColumn => users.id, {
    onDelete: "set null",
  }),
  // Istante di creazione dell'invito: serve alla pagina Team per mostrare
  // "invitato il …" e ordinare la lista degli inviti in sospeso.
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Stadio del login (0100). `second_factor` / `enrollment` = sessione
    // PARZIALE (password giusta, secondo fattore da fare o da configurare):
    // dura 10 minuti e raggiunge solo le rotte `second_factor`. `full` = login
    // completo. Il default `full` tiene valide le sessioni di prima del
    // rilascio. Testo + CHECK, come `personal_access_tokens.kind`.
    stage: text("stage")
      .$type<"second_factor" | "enrollment" | "full">()
      .notNull()
      .default("full"),
    // Ultimo secondo fattore fatto IN QUESTA sessione (login o riconferma):
    // le azioni sensibili lo vogliono recente. Null = sessione di prima del
    // rilascio, o parziale.
    secondFactorAt: timestamp("second_factor_at", { withTimezone: true }),
    // I6 (0238): l'ultimo sblocco della cassaforte con una passkey. NON è una
    // riconferma: vale solo per le rotte che dichiarano `config.reauth: "vault"`.
    vaultUnlockedAt: timestamp("vault_unlocked_at", { withTimezone: true }),
    // Challenge WebAuthn in corso (registrazione o uso di una passkey):
    // monouso, la verifica la cancella sempre.
    webauthnChallenge: text("webauthn_challenge"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Area 9, F1 (0185, D-9): «le mie sessioni». `last_seen_at` si aggiorna al
    // più ogni 5 minuti, mai una scrittura per richiesta.
    userAgent: text("user_agent"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  },
  (table) => [
    // Lookup delle sessioni di un utente (logout globale, pulizia in cascata).
    index("sessions_user_id_idx").on(table.userId),
    check("sessions_stage_chk", sql`${table.stage} in ('second_factor', 'enrollment', 'full')`),
  ],
);

/**
 * Personal Access Token: autentica l'API di Stubwise senza cookie di sessione
 * (es. Claude Code / MCP). Il token in chiaro `stw_pat_…` è mostrato una sola
 * volta alla creazione e NON viene mai persistito: qui si salva soltanto il suo
 * sha256 (hex), usato per il confronto ad ogni richiesta.
 */
export const personalAccessTokens = pgTable(
  "personal_access_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    // Chi ha emesso il token (21 ott 2026): `mobile` = `/mobile-login`, uno per
    // device; `manual` = creato a mano (MCP, Claude Code, script). Reset e
    // cambio della password revocano `mobile` e `desktop`. Marcatore STRUTTURALE e
    // non il prefisso del nome: il nome lo sceglie chiunque crei un PAT a mano.
    // Testo + CHECK come `device_tokens.platform`, non un enum.
    // `desktop` (0112) = lo scambio del login dal browser
    // (`/api/auth/desktop-exchange`); reset e cambio della password revocano
    // `mobile` E `desktop`.
    kind: text("kind").$type<"manual" | "mobile" | "desktop">().notNull().default("manual"),
    // Riconferma dal desktop (0132, decisione del maintainer del 10 nov 2026):
    // l'ultimo secondo fattore fatto CON questo token dentro l'app
    // (`POST /api/auth/desktop-reauth`). La legge `applyReauth` SOLO per i PAT
    // `desktop` (finestra di 10 minuti); `mobile` e `manual` non la usano mai.
    // Cambio della password e azzeramento del 2FA la riportano a null.
    secondFactorAt: timestamp("second_factor_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Lookup dei token di un utente (lista/revoca in UI) + pulizia in cascata.
    index("personal_access_tokens_user_id_idx").on(table.userId),
    check("personal_access_tokens_kind_chk", sql`${table.kind} in ('manual', 'mobile', 'desktop')`),
  ],
);

/**
 * App di autenticazione (TOTP) di un utente, una al più (0100). I segreti sono
 * cifrati con `encrypt` di `@stubwise/db` (chiave dell'istanza) e non escono
 * mai dal server.
 *
 * Due segreti, perché «riconfigura app» non deve lasciare l'utente senza
 * secondo fattore a metà strada: `pendingSecretEncrypted` è quello appena
 * mostrato (QR) e non ancora confermato, `secretEncrypted` quello confermato,
 * l'unico che vale al login. La conferma sposta il primo sul secondo; fino ad
 * allora la vecchia app continua a funzionare.
 */
export const userTotp = pgTable("user_totp", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  secretEncrypted: text("secret_encrypted"),
  pendingSecretEncrypted: text("pending_secret_encrypted"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  // Ultimo passo da 30 s accettato: un codice di un passo <= a questo è un
  // riuso (anti-replay), anche dentro la tolleranza di ±1 passo.
  lastUsedStep: bigint("last_used_step", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Codici di riserva (0100): monouso, salvati SOLO come hash, come i PAT. Una
 * rigenerazione cancella le righe e ne scrive di nuove; un codice usato resta
 * con `used_at` valorizzato.
 */
export const userBackupCodes = pgTable(
  "user_backup_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("user_backup_codes_user_id_idx").on(table.userId)],
);

/**
 * Passkey WebAuthn di un utente (0100, solo web). `credentialId` e
 * `publicKey` sono in base64url; `counter` è il contatore di firme
 * dell'autenticatore, che la verifica fa solo salire.
 */
export const userPasskeys = pgTable(
  "user_passkeys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    publicKey: text("public_key").notNull(),
    counter: bigint("counter", { mode: "number" }).notNull().default(0),
    transports: text("transports").array().notNull().default(sql`'{}'`),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (table) => [index("user_passkeys_user_id_idx").on(table.userId)],
);

/**
 * Registro di sicurezza (0100): login, configurazioni, blocchi, azzeramenti.
 * Chi subisce e chi agisce stanno come id E come email in testo: le FK vanno
 * a NULL quando l'utente sparisce, e la riga deve restare leggibile per il
 * tempo di conservazione (1 anno).
 */
export const securityEvents = pgTable(
  "security_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userEmail: text("user_email").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorEmail: text("actor_email"),
    kind: text("kind").notNull(),
    // Solo `reauth_desktop` (0132): l'azione fatta dal desktop con la finestra
    // di riconferma («POST /api/pats»); null per la riconferma stessa e per
    // ogni altro tipo.
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("security_events_user_id_created_at_idx").on(table.userId, table.createdAt),
    index("security_events_created_at_idx").on(table.createdAt),
  ],
);

/**
 * Area 9, F2 (0187; docs/invariants/change-log.md): il registro delle
 * modifiche. Si scrive SOLO con `recordChange(tx, …)` nella transazione della
 * modifica; un trigger rifiuta UPDATE, DELETE e TRUNCATE (lascia passare le
 * sole `SET NULL` delle due FK), e nessun job lo pota (D-4: per sempre).
 * `type` è testo, l'elenco chiuso è `CHANGE_LOG_TYPES` di `@stubwise/shared`;
 * `data` è `{ object, before, after, params }`, coi nomi fissati al momento.
 */
export const changeLog = pgTable(
  "change_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorEmail: text("actor_email").notNull(),
    actorKind: text("actor_kind").$type<"user" | "agent" | "system" | "api_key">().notNull(),
    type: text("type").notNull(),
    // Senza FK dalla 0193 (area 9, F6, L-3): tiene l'id di un progetto
    // eliminato, così le sue voci non diventano «senza progetto».
    projectId: uuid("project_id"),
    subjectKind: text("subject_kind").notNull(),
    subjectId: text("subject_id").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    // Area 9, F7 (0195): la voce l'ha scritta Claude (l'azione), e l'azione che
    // annulla. DEFAULT dalle variabili di transazione dell'esecutore; senza FK.
    viaClaudeActionId: uuid("via_claude_action_id").default(VIA_CLAUDE_DEFAULT),
    undoOfActionId: uuid("undo_of_action_id").default(UNDO_OF_CLAUDE_DEFAULT),
    // D4 della parità MCP (0237): «via Claude Code».
    viaClient: text("via_client").$type<ViaClient>().default(VIA_CLIENT_DEFAULT),
    // «Accedi con Stubwise» (0274, D1): «via <app>», il nome si deriva a lettura.
    viaOAuthAppId: uuid("via_oauth_app_id").default(VIA_OAUTH_APP_DEFAULT),
  },
  (table) => [
    index("change_log_via_claude_idx").on(table.viaClaudeActionId).where(sql`${table.viaClaudeActionId} is not null`),
    check("change_log_actor_kind_chk", sql`${table.actorKind} in ('user', 'agent', 'system', 'api_key')`),
    check("change_log_via_client_chk", sql`${table.viaClient} IS NULL OR ${table.viaClient} = 'claude_code'`),
    index("change_log_at_idx").on(table.at.desc(), table.id.desc()),
    index("change_log_project_at_idx").on(table.projectId, table.at.desc()),
    index("change_log_actor_at_idx").on(table.actorUserId, table.at.desc()),
    index("change_log_type_at_idx").on(table.type, table.at.desc()),
  ],
);

/**
 * Link monouso di reimpostazione della password, emessi da un admin per un
 * utente (`POST /api/users/:id/password-reset`, 21 ott 2026).
 *
 * Come per i PAT — e a differenza degli inviti, che tengono il token in
 * chiaro — qui si salva SOLO lo sha256 (hex) del token: il link vale quanto
 * l'account, e una copia del DB (backup, dump) non deve bastare a usarlo.
 *
 * Una riga si consuma valorizzando `used_at` (resta come storia: chi l'ha
 * emesso e quando è stato usato); un reset nuovo per lo stesso utente cancella
 * le righe non ancora usate, quindi in ogni momento c'è al più un link vivo.
 */
export const passwordResetTokens = pgTable(
  "password_reset_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    // L'admin che ha emesso il link; null se nel frattempo è stato eliminato.
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Annullare i link precedenti di un utente + pulizia in cascata.
  (table) => [index("password_reset_tokens_user_id_idx").on(table.userId)],
);

/**
 * Account git riutilizzabile: contiene le credenziali (cifrate AES-256-GCM)
 * di accesso a un provider, slegate dal singolo progetto. Un account può
 * essere usato da più progetti; il worker e la configurazione webhook leggono
 * le credenziali da qui (via projects.git_account_id), mai più dal progetto.
 * Il provider è ridondato sul progetto (denormalizzato) per comodità di lettura,
 * ma la fonte di verità delle credenziali è l'account.
 */
export const gitAccounts = pgTable("git_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  provider: gitProviderKind("provider").notNull(),
  // JSON { username?, email?, token } cifrato AES-256-GCM (vedi secrets.ts).
  // Non esce MAI dall'API: si legge solo per validare/decifrare lato server.
  encryptedCredentials: text("encrypted_credentials").notNull(),
  /** Le ultime 4 del token (0225); null per le righe di prima o un token corto. */
  tokenLast4: text("token_last4"),
  // Slug del workspace Bitbucket. Obbligatorio per usare le feature repo di un
  // account Bitbucket con API token: Bitbucket Cloud (CHANGE-2770) ha dismesso
  // gli endpoint account/globali (410 Gone), quindi i repo si elencano solo
  // per workspace (GET /2.0/repositories/{workspace}). Null per GitHub, che
  // continua a usare /user/repos.
  workspace: text("workspace"),
  // Identità dell'account SULLA PIATTAFORMA (uuid Bitbucket `{…}`, id numerico
  // GitHub come stringa). Serve a riconoscere gli eventi generati da noi stessi
  // — una "Request changes" messa dall'account revisore non deve far ripartire
  // il ciclo (design correzioni §5). Scritta alla validazione; null per gli
  // account registrati prima, risolta al primo uso.
  providerUserId: text("provider_user_id"),
  // Revisore PREDEFINITO del suo ambito (migrazione 0082): una repository
  // senza revisore esplicito (`repositories.review_git_account_id`) usa il
  // predefinito con lo stesso ambito del suo account principale. Nessun
  // backfill: al deploy nessun account è predefinito.
  isDefaultReviewer: boolean("is_default_reviewer").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  // Al più UN predefinito per AMBITO = `(provider, workspace se Bitbucket
  // altrimenti '')` (D1 del piano 2026-10-01-default-reviewer-and-scopes).
  // Un'espressione e non `NULLS NOT DISTINCT` su `(provider, workspace)`: su
  // GitHub il workspace non significa niente (come in `checkReviewAccount`),
  // e due account GitHub con workspace diversi devono restare UN ambito.
  // Gemello di `reviewScopeKey` (`@stubwise/notifications`, review-account):
  // chi cambia l'uno cambia l'altro — `migration-0082.test.ts` fissa i casi.
  uniqueIndex("git_accounts_default_reviewer_scope_uq")
    .on(
      table.provider,
      sql`(CASE WHEN ${table.provider} = 'bitbucket' THEN COALESCE(${table.workspace}, '') ELSE '' END)`,
    )
    .where(sql`${table.isDefaultReviewer}`),
]);

/**
 * Progetto (gruppo): raggruppa uno o più repository (relazione 1:N). È il
 * livello "prodotto" — vi appartengono ticket e milestone — e porta le
 * impostazioni di prodotto che valgono per tutti i suoi repository: il provider
 * AI (`aiProviderId`, salito dal vecchio progetto/repo) e il toggle di
 * auto-aggiornamento della documentazione (`docAutoUpdate`). Lo `slug` è unico.
 */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    // Codice del progetto (0107): `^[A-Z][A-Z0-9]{1,5}$`, unico; le task si
    // mostrano `<CODICE>-<number>`. NOT NULL nel DB ma opzionale all'insert:
    // chi lo omette lo riceve dal trigger `projects_assign_code`
    // (`stubwise_next_project_code(slug)`), come `instanceRoleId` sugli utenti.
    code: text("code")
      .notNull()
      .unique()
      .$defaultFn(() => sql`default`),
    // Descrizione libera del progetto, opzionale (mostrata nella UI di dettaglio).
    description: text("description"),
    // Provider AI generale del progetto, valido per Docs e fix di tutti i suoi
    // repository; null = automatico (primo abilitato al momento dell'esecuzione).
    // ON DELETE SET NULL: rimuovere il provider non blocca il progetto, ricade
    // sull'automatico.
    aiProviderId: uuid("ai_provider_id").references(() => aiProviders.id, {
      onDelete: "set null",
    }),
    // true = il provider del progetto è esclusivo, niente passaggio ad altri
    // account; false = preferito.
    aiProviderExclusive: boolean("ai_provider_exclusive").notNull().default(false),
    // Area 9, F4: la pausa della coda (0191). Nulla = la coda va. Solo la
    // coda di Stubwise: il claim di ogni coda esclude un progetto in pausa.
    queuePausedAt: timestamp("queue_paused_at", { withTimezone: true }),
    queuePausedByUserId: uuid("queue_paused_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    // Area 9, F5 (I2): quando e da chi è stata fatta la chiave d'ingestione
    // (creazione del progetto o rigenerazione); null per le chiavi di prima.
    ingestionKeyCreatedAt: timestamp("ingestion_key_created_at", { withTimezone: true }),
    ingestionKeyCreatedByUserId: uuid("ingestion_key_created_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    // Area 9, F6 (0193, D-8): l'archivio. Nullo = aperto. Un archiviato
    // sparisce da ogni elenco e lettura (tranne quelle dedicate) e il worker
    // non ne prende lavoro; si riapre o, solo allora, si elimina.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedByUserId: uuid("archived_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    // Aggiornamento automatico della documentazione ai push (changelog/release):
    // false = disattivo (i push non innescano nulla). Toggle per-progetto, vale
    // per tutti i repository del progetto.
    docAutoUpdate: boolean("doc_auto_update").notNull().default(false),
    // Sviluppo prodotti, fetta 5 (0275, D2/D8): la cartella madre nel Drive
    // condiviso in cui il service account crea le cartelle dei traguardi, e il
    // modello delle sottocartelle (un livello, al più 20 nomi: CHECK sul numero,
    // la forma dei nomi la valida il servizio).
    driveParentFolderId: text("drive_parent_folder_id"),
    driveParentFolderName: text("drive_parent_folder_name"),
    driveSubfolderTemplate: text("drive_subfolder_template").array().notNull().default(sql`'{}'::text[]`),
    // Se true, il poller notturno genera lo standup giornaliero per questo
    // progetto. Default false: opt-in esplicito per non generare report (e
    // consumare run dell'agente) su progetti non interessati.
    dailyReportEnabled: boolean("daily_report_enabled").notNull().default(false),
    // Se true, i ticket feedback/feature del progetto vengono deviati verso il
    // backlog di discovery (voci dedup + raffinamento AI) invece di finire
    // direttamente nella pipeline di fix. Default false: opt-in esplicito.
    backlogEnabled: boolean("backlog_enabled").notNull().default(false),
    // Chiave di ingestion del progetto (salita da repositories in Fase 3): gli
    // errori via SDK e i feedback sono del prodotto/progetto, non di un repo — è
    // l'agente a capire quale repo sistemare. La chiave esistente è stata migrata
    // identica dal repo 1:1 al suo progetto, così gli SDK già installati continuano
    // a funzionare senza riconfigurazione. UNIQUE: identifica il progetto in ingest.
    ingestionKey: text("ingestion_key").notNull().unique(),
    // Contatore per i numeri ticket sequenziali per-PROGETTO (salito da
    // repositories in Fase 3): l'applicazione lo incrementa in transazione quando
    // crea un ticket. Il branch `stubwise/ticket-N` usa N di progetto ed è pushato
    // su ciascun repo modificato dal fix multi-repo.
    nextTicketNumber: integer("next_ticket_number").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Pulse proattivo (Fase 2): quando il progetto è fermo, un poller propone
    // 2–3 voci del backlog da cui ripartire. Default false: opt-in esplicito,
    // al deploy nessun progetto riceve il pulse.
    pulseEnabled: boolean("pulse_enabled").notNull().default(false),
    // Cadenza minima fra due pulse dello stesso progetto, in giorni (1..30).
    pulseEveryDays: integer("pulse_every_days").notNull().default(3),
    // Istante dell'ultimo pulse inviato; null = mai. È il gate di idempotenza:
    // il poller lo aggiorna con UPDATE condizionato sul valore letto, nella
    // stessa transazione in cui pubblica la notifica, così due tick concorrenti
    // non mandano due volte lo stesso ping.
    pulseLastSentAt: timestamp("pulse_last_sent_at", { withTimezone: true }),
    // Brief settimanale (Fase 5): un resoconto per non-tecnici, generato dal
    // poller una volta a settimana. Default false, opt-in esplicito. NON
    // dipende dal backlog (a differenza del pulse): un progetto ha sempre
    // qualcosa da raccontare, anche senza voci da proporre.
    weeklyBriefEnabled: boolean("weekly_brief_enabled").notNull().default(false),
    // Ciclo di correzione post-PR: quante correzioni AUTOMATICHE (chieste dalla
    // review) per tornata prima di fermarsi e chiamare una persona. 0 = ciclo
    // automatico spento (la review commenta e basta; le correzioni manuali
    // funzionano). Il contatore NON si salva: lo deriva
    // `autoRoundsInCurrentSeries` (@stubwise/notifications).
    prCorrectionMaxRounds: integer("pr_correction_max_rounds").notNull().default(3),
    // Soglie «ferma» (0109): giorni senza attività dopo cui una task active o
    // todo (pianificata) è ferma. 1..90, default 7/14 come nel prototipo.
    stallActiveDays: integer("stall_active_days").notNull().default(7),
    stallTodoDays: integer("stall_todo_days").notNull().default(14),
    // Fetta 4 (0121): il prossimo numero di catalogo delle richieste.
    nextRequestNumber: integer("next_request_number").notNull().default(1),
    /** Area 8, F3 (0179): il prossimo numero delle conversazioni di Support (`<PRJ>-S<n>`), dato dal trigger. */
    nextSupportNumber: integer("next_support_number").notNull().default(1),
    // Fetta 4 (0118): il cliente (con un cliente il progetto è una commessa,
    // `kind` si deriva), il modello e i moduli accesi. Gli esistenti:
    // Software con tutti i moduli, interni.
    clientName: text("client_name"),
    template: text("template", { enum: ["software", "marketing", "client", "empty"] })
      .notNull()
      .default("software"),
    modules: text("modules", { enum: ["docs", "releases", "support", "servers"] })
      .array()
      .notNull()
      .default(sql`'{docs,releases,support,servers}'::text[]`),
  },
  (table) => [
    // Sotto 1 giorno il pulse diventerebbe un ping continuo, sopra 30 un
    // promemoria che non arriva mai.
    check("projects_pulse_every_days_chk", sql`pulse_every_days BETWEEN 1 AND 30`),
    // 0 spegne il ciclo automatico; oltre 10 è un giro che nessuno rilegge.
    check(
      "projects_pr_correction_max_rounds_chk",
      sql`pr_correction_max_rounds BETWEEN 0 AND 10`,
    ),
    check("projects_code_format_chk", sql`code ~ '^[A-Z][A-Z0-9]{1,5}$'`),
    check("projects_stall_active_days_chk", sql`stall_active_days BETWEEN 1 AND 90`),
    check("projects_stall_todo_days_chk", sql`stall_todo_days BETWEEN 1 AND 90`),
    index("projects_archived_idx").on(table.id).where(sql`archived_at IS NOT NULL`),
    // Sviluppo prodotti, fetta 5 (0275, review della #228): una cartella è la madre di un progetto solo.
    uniqueIndex("projects_drive_parent_folder_idx").on(table.driveParentFolderId).where(sql`drive_parent_folder_id IS NOT NULL`),
    check("projects_drive_subfolder_template_chk", sql`cardinality(drive_subfolder_template) <= 20`),
  ],
);

/**
 * Reparti (0107, integrazione area 2): nome e colore dalla palette del
 * prototipo (`--dept-1`…`--dept-8`). Uno solo è il ripiego (`isDefault`,
 * «General»): si rinomina ma non si elimina, ed è dove nasce una task senza
 * creatore umano.
 */
export const departments = pgTable(
  "departments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    colorToken: text("color_token").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("departments_one_default_idx").on(table.isDefault).where(sql`is_default`),
    check("departments_name_chk", sql`length(btrim(name)) BETWEEN 1 AND 80`),
    check(
      "departments_color_token_chk",
      sql`color_token IN ('--dept-1', '--dept-2', '--dept-3', '--dept-4', '--dept-5', '--dept-6', '--dept-7', '--dept-8')`,
    ),
  ],
);

/**
 * Appartenenza persona↔reparto (molti a molti). `position` ordina i reparti
 * della persona: il suo «primo reparto» è quello con `position` minima.
 */
export const departmentMembers = pgTable(
  "department_members",
  {
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    primaryKey({ name: "department_members_pk", columns: [table.departmentId, table.userId] }),
    index("department_members_user_idx").on(table.userId, table.position),
  ],
);

/**
 * Area 9, F8 (0196, F8-1 = a): i permessi di PROGETTO che un reparto dà ai suoi
 * membri, in ogni progetto di cui sono già membri. Li unisce
 * `memberPermissionsSql`; la validazione e l'escalation sono del servizio.
 */
export const departmentProjectPermissions = pgTable(
  "department_project_permissions",
  {
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id, { onDelete: "cascade" }),
    permission: text("permission").notNull(),
    grantedByUserId: uuid("granted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "department_project_permissions_pkey", columns: [table.departmentId, table.permission] })],
);

/**
 * Repository: un singolo repo git (l'ex "progetto", rinominato). Appartiene a
 * esattamente un progetto (`projectId`, NOT NULL, cascade). Porta tutto ciò che
 * è specifico del repo git/ingest/webhook/docs. Le impostazioni di prodotto
 * (provider AI, auto-update docs) NON vivono più qui: sono salite al progetto.
 */
export const repositories = pgTable("repositories", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Progetto (gruppo) a cui il repository appartiene. Nullo = STACCATO
  // (area 9, F6, 0193): eliminare il progetto lascia il repository, senza
  // progetto, e lo vede solo l'Amministrazione finché non si ricollega.
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  provider: gitProviderKind("provider").notNull(),
  // Account git che fornisce le credenziali del repository. ON DELETE RESTRICT:
  // un account in uso da almeno un repository non può essere eliminato (il
  // server risponde 409). Le credenziali NON vivono più qui: stanno sull'account.
  gitAccountId: uuid("git_account_id")
    .notNull()
    .references(() => gitAccounts.id, { onDelete: "restrict" }),
  // Account revisore (facoltativo): con questo la review pubblica lo stato VERO
  // della PR (approve / request changes), che l'autore della PR non può dare a
  // sé stesso. Null = la review commenta con l'account principale, come prima.
  // ON DELETE SET NULL: togliere l'account non blocca la repository.
  reviewGitAccountId: uuid("review_git_account_id").references(() => gitAccounts.id, {
    onDelete: "set null",
  }),
  repoUrl: text("repo_url").notNull(),
  defaultBranch: text("default_branch").notNull(),
  // Segreto HMAC del webhook git (chiusura automatica al merge): 32 hex
  // generati alla creazione del repository. Il default '' copre le righe
  // pre-esistenti alla migrazione; un repository con segreto vuoto rifiuta i
  // webhook (non li può verificare).
  webhookSecret: text("webhook_secret").notNull().default(""),
  // Istante in cui il webhook git è stato configurato automaticamente sul
  // provider (POST /configure-webhook). Nullable: null = mai configurato, la
  // UI mostra l'azione di configurazione; valorizzato = stato "configurato".
  webhookConfiguredAt: timestamp("webhook_configured_at", { withTimezone: true }),
  // Comando di test del repository (es. "pnpm test"), eseguito dall'agente per
  // verificare il fix prima di aprire la PR (self-repair). Null = nessun
  // comando configurato: l'agente non esegue la fase di verifica.
  testCommand: text("test_command"),
  // Comando di install del repository (es. "pnpm install"), eseguito dall'agente
  // nel worktree effimero prima della fase di fix/verifica. Override opzionale:
  // null = nessun comando configurato, l'agente usa il default/euristica.
  installCommand: text("install_command"),
  // Generazione di documentazione "corrente" del repository: puntatore soft alla
  // doc_generations attiva (si imposta dopo lo swap). Niente reference circolare
  // hard (repositories↔doc_generations) per evitare problemi d'ordine in
  // migrazione: l'integrità è validata a livello applicativo. Null = nessuna doc.
  currentDocGenerationId: uuid("current_doc_generation_id"),
  // Integrazione graphify: attiva la costruzione del knowledge graph del codice
  // per questo repository (build al push + tab "Grafo" nella sezione Docs).
  // Default false: nessun repository esistente cambia comportamento al deploy.
  graphEnabled: boolean("graph_enabled").notNull().default(false),
  // BRANCH PROTETTI (7 ott 2026, migrazione 0085): nomi esatti o con `*`
  // finale su cui Stubwise non pusha MAI, nemmeno dopo un'adozione. Vuoto =
  // nessuno (il comportamento di prima). La regola è `isProtectedBranch` di
  // `@stubwise/shared`.
  protectedBranches: text("protected_branches").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Area 8, F1 (0175): il ramo su cui si rilascia (il merge); null = il ramo di default. */
  releaseBranch: text("release_branch"),
  /** Quali run di CI fanno lo stato del rilascio: tutte, o solo quelle coi nomi dati. */
  releasePipeline: jsonb("release_pipeline").$type<{ mode: "auto" } | { mode: "named"; names: string[] }>().notNull().default({ mode: "auto" }),
  /** Da dove si leggono le run; null = nessuna pipeline (lo stato lo dice l'ambiente di produzione). */
  ciProvider: text("ci_provider").$type<"github_actions" | "bitbucket_pipelines">(),
  /**
   * Le PR dei colleghi (invariante «Le PR dei colleghi», 13 nov 2026):
   * `analyze_and_fix` (la prima correzione parte da sola, salvo «Solo
   * analisi»), `analyze_only`, `off`. Default `analyze_only` (P-2 = a).
   */
  colleaguePrs: text("colleague_prs").$type<"analyze_and_fix" | "analyze_only" | "off">().notNull().default("analyze_only"),
  // Area 9, F6 (0193): un repository staccato, quando e da quale progetto
  // eliminato. Si azzerano insieme a un nuovo collegamento.
  detachedAt: timestamp("detached_at", { withTimezone: true }),
  detachedFromProjectId: uuid("detached_from_project_id").references((): AnyPgColumn => deletedProjects.id, { onDelete: "set null" }),
}, (table) => [
  check("repositories_ci_provider_chk", sql`${table.ciProvider} IS NULL OR ${table.ciProvider} IN ('github_actions', 'bitbucket_pipelines')`),
  check("repositories_colleague_prs_chk", sql`${table.colleaguePrs} IN ('analyze_and_fix', 'analyze_only', 'off')`),
  // Il revisore non è MAI l'account principale (ciclo di correzione): la rotta
  // lo controlla e riverifica nel WHERE del PATCH, il vincolo chiude ogni altra
  // strada (corse fra due admin, UPDATE fuori dalla rotta). NULL = nessun
  // revisore, che IS DISTINCT FROM tratta come diverso.
  check(
    "repositories_review_not_main_chk",
    sql`${table.reviewGitAccountId} IS DISTINCT FROM ${table.gitAccountId}`,
  ),
]);

/**
 * Milestone di progetto: raggruppa i ticket verso un obiettivo (release,
 * sprint) con una scadenza opzionale. È a livello di PROGETTO (gruppo):
 * `projectId` punta a `projects`. `repositoryId` è il repository d'origine
 * (ereditato dalla migrazione 1:1) e resta valorizzato in Fase 1; cancellata in
 * cascata col progetto. `dueDate` null = nessuna scadenza. L'unique
 * (project_id, name) impedisce milestone omonime nello stesso progetto, ma
 * ammette lo stesso nome in progetti diversi.
 */
/**
 * I codici vecchi di un progetto (0264, 10 dic 2026): cambiato il codice, il
 * vecchio resta qui, così link e riferimenti già scritti aprono ancora il
 * progetto (`projectHasCode`, `currentProjectCodes` in `project-codes.ts`).
 * Un codice è preso se è attuale o alias: lo garantiscono i trigger
 * `projects_code_not_alias` e `project_code_aliases_not_current`. Va via col
 * progetto, come il suo codice.
 */
export const projectCodeAliases = pgTable(
  "project_code_aliases",
  {
    code: text("code").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("project_code_aliases_project_idx").on(table.projectId)],
);

/**
 * Area 9, F6 (0193, D-8): cosa resta di un progetto eliminato. Codice, nome e
 * chi ne era membro, e NIENT'ALTRO: servono a dire «chi conosceva il
 * progetto» (l'etichetta di `project.deleted`, la provenienza e il nome
 * intero di un repository staccato). `id` è quello del progetto, senza FK
 * (non c'è più): è lo stesso `project_id` delle sue voci del registro.
 */
export const deletedProjects = pgTable("deleted_projects", {
  id: uuid("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
});

export const deletedProjectMembers = pgTable(
  "deleted_project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => deletedProjects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ name: "deleted_project_members_pk", columns: [table.projectId, table.userId] }),
    index("deleted_project_members_user_idx").on(table.userId),
  ],
);

export const milestones = pgTable(
  "milestones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Progetto (gruppo) a cui la milestone appartiene.
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Repository d'origine della milestone (ex project_id, ora → repositories).
    // NULLABLE dalla fase 5: una milestone appartiene al PROGETTO, il repo è un
    // dettaglio d'origine che la UI non ha mai chiesto (ed è per questo che la
    // creazione dalla web app era rotta). Le righe storiche restano valorizzate.
    repositoryId: uuid("repository_id").references(() => repositories.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    // Descrizione libera della milestone: null = nessuna.
    description: text("description"),
    // Scadenza opzionale della milestone: null = nessuna data.
    dueDate: timestamp("due_date", { withTimezone: true }),
    status: milestoneStatus("status").notNull().default("open"),
    // Quando la milestone è stata chiusa; null se aperta (riaprirla lo azzera).
    // `status` dice CHE è chiusa, questo QUANDO: senza data la timeline di
    // progetto non saprebbe dove collocare l'evento.
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Area 7 (0169): l'esecuzione che l'ha creato. */
    automationRunId: uuid("automation_run_id").references((): AnyPgColumn => automationRuns.id, { onDelete: "set null" }),
  },
  (table) => [
    // Le milestone si elencano sempre per progetto.
    index("milestones_project_id_idx").on(table.projectId),
    // Nome univoco per progetto.
    uniqueIndex("milestones_project_id_name_unique").on(table.projectId, table.name),
    // Sviluppo prodotti, fetta 1d (0268): la FK composta dei valori dei campi e della storia.
    unique("milestones_id_project_unique").on(table.id, table.projectId),
  ],
);

export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Progetto (gruppo) a cui il ticket appartiene: il ticket è product-level.
    // In Fase 3 questo è l'UNICO legame del ticket con la gerarchia repo: il
    // ticket non ha più un "repo di origine" (RIMOSSO). Il legame ticket↔repo
    // vive solo in `ticketRepositories`, popolato dopo l'esecuzione del fix.
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    // Piano di implementazione dedicato (null finché non prodotto) e corpo
    // originale preservato quando un design doc ne sostituisce il corpo. Il
    // corpo principale resta `body`. Entrambe additive/nullable.
    implementationPlan: text("implementation_plan"),
    originContent: text("origin_content"),
    type: ticketType("type").notNull(),
    priority: ticketPriority("priority").notNull(),
    // La colonna `status` (l'enum) non c'è più (0245, R3 del blocco T): lo
    // `status` delle risposte si deriva con `ticketStatusSql`; per cambiare
    // stato si scrive `statusId` con `roleUpdate` (`ticket-status.ts`).
    /** Quando un todo è stato smistato (0240): `status` derivato = `triaged`. Lo azzera il trigger fuori da todo. */
    triagedAt: timestamp("triaged_at", { withTimezone: true }),
    // Lo stato VERO (0108), uno degli stati del progetto. NOT NULL nel DB ma
    // opzionale all'insert: senza, il trigger lo ricava dall'enum.
    statusId: uuid("status_id")
      .notNull()
      .references((): AnyPgColumn => projectStatuses.id)
      .$defaultFn(() => sql`default`),
    // Quando la task è entrata nella famiglia `closed` (trigger); null se aperta.
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // Reparto (0109). NOT NULL nel DB ma opzionale all'insert: senza, il
    // trigger `tickets_default_department` mette il ripiego. RESTRICT: un
    // reparto con task non si elimina senza spostarle.
    departmentId: uuid("department_id")
      .notNull()
      .references((): AnyPgColumn => departments.id, { onDelete: "restrict" })
      .$defaultFn(() => sql`default`),
    // Scadenza (0111): una DATA (YYYY-MM-DD), non un istante.
    dueDate: date("due_date", { mode: "string" }),
    // Data di inizio (Sviluppo prodotti, fetta 2, 0270): una DATA, mai dopo la scadenza (CHECK).
    startDate: date("start_date", { mode: "string" }),
    // Settimana pianificata (0113): il LUNEDÌ, scelto da una persona. Lo
    // slittamento è DERIVATO a lettura (`stubwise_effective_week`,
    // `stubwise_slip_weeks`), mai scritto da un job; `slipCount` tiene gli
    // slittamenti già consolidati (trigger `tickets_consolidate_slip`).
    plannedWeek: date("planned_week", { mode: "string" }),
    slipCount: integer("slip_count").notNull().default(0),
    // «Segna ferma» a mano (0109): motivo e data insieme o nessuno dei due.
    manualStallReason: text("manual_stall_reason"),
    manualStallNote: text("manual_stall_note"),
    manualStallSince: timestamp("manual_stall_since", { withTimezone: true }),
    manualStallByUserId: uuid("manual_stall_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    source: ticketSource("source").notNull(),
    // Stima di sforzo 1–5 prodotta dal triage AI (null finché non triagiato).
    // Alimenta il gate di automazione (auto-fix solo se effort <= maxEffort).
    effort: integer("effort"),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    // Chi ha chiesto il ticket (es. un collaboratore non tecnico via MCP); null
    // per i ticket storici e per quelli senza un richiedente umano. Utente
    // eliminato = null: l'autore si perde, il ticket no.
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Milestone a cui il ticket è assegnato; null = nessuna milestone. La
    // milestone eliminata libera il ticket (set null) senza cancellarlo.
    milestoneId: uuid("milestone_id").references(() => milestones.id, { onDelete: "set null" }),
    labels: text("labels").array().notNull().default([]),
    // Payload tecnico per i ticket da SDK: stack trace, browser, URL,
    // release, breadcrumbs.
    technicalPayload: jsonb("technical_payload"),
    occurrences: integer("occurrences").notNull().default(1),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Area 7 (0169): l'esecuzione che l'ha creata; l'origine si DERIVA a lettura. */
    automationRunId: uuid("automation_run_id").references((): AnyPgColumn => automationRuns.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    // Vettore full-text generato (stored) da titolo + corpo: alimenta la ricerca
    // testuale via `@@ websearch_to_tsquery`. `to_tsvector('english', …)` a 2
    // argomenti è IMMUTABLE, requisito per una generated column. La colonna è
    // sola lettura per l'applicazione (drizzle non la scrive mai).
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      (): SQL =>
        sql`to_tsvector('english', coalesce(${tickets.title}, '') || ' ' || coalesce(${tickets.body}, ''))`,
    ),
    // Pre-approvazione del piano (fase 7): un maintainer può approvare in
    // anticipo il piano CORRENTE di un ticket, così un operatore (member) può
    // far partire il fix senza fermarsi sul gate. `planApprovedDigest` è lo
    // SHA-256 del testo del piano al momento dell'approvazione (planDigest,
    // packages/db/src/plan-digest.ts): il gate confronta il digest con quello
    // del piano ATTUALE, non si fida solo di `planApprovedAt`. L'approvazione
    // DECADE DA SOLA a ogni riscrittura del piano (MCP set_plan, PUT /plan,
    // riscrittura del worker) perché il digest smette di combaciare — più
    // robusto che azzerare il campo a ogni scrittura, perché non dipende dal
    // ricordarsi di farlo in ogni percorso che tocca il piano.
    planApprovedAt: timestamp("plan_approved_at", { withTimezone: true }),
    // ON DELETE SET NULL: l'approvazione (e il suo digest) restano leggibili
    // anche se il maintainer che l'ha data viene eliminato.
    planApprovedByUserId: uuid("plan_approved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    planApprovedDigest: text("plan_approved_digest"),
    /**
     * Il cliente di progetto (0258), solo interno. FK COMPOSTA `(client_id,
     * project_id)` con `ON DELETE SET NULL (client_id)` (nella migrazione:
     * Drizzle non sa scrivere la lista di colonne): un cliente di un altro
     * progetto non entra, e spostare la task di progetto vuole azzerarlo.
     */
    clientId: uuid("client_id"),
    /**
     * Il tipo di task del progetto (0265, sviluppo prodotti, fetta 1a), solo con `type = 'task'`:
     * il trigger `tickets_task_type` lo AZZERA quando `type` è un altro (non un
     * CHECK: triage e PATCH riscrivono `type`). FK COMPOSTA `(task_type_id,
     * project_id)` con `ON DELETE SET NULL (task_type_id)`, come `client_id`.
     */
    taskTypeId: uuid("task_type_id"),
  },
  (table) => [
    uniqueIndex("tickets_project_id_number_unique").on(table.projectId, table.number),
    // Sviluppo prodotti, fetta 1c (0267): per la FK composta dei valori dei campi personalizzati.
    unique("tickets_id_project_unique").on(table.id, table.projectId),
    foreignKey({ name: "tickets_client_fk", columns: [table.clientId, table.projectId], foreignColumns: [projectClients.id, projectClients.projectId] }),
    index("tickets_client_idx").on(table.clientId).where(sql`${table.clientId} IS NOT NULL`),
    foreignKey({ name: "tickets_task_type_fk", columns: [table.taskTypeId, table.projectId], foreignColumns: [projectTaskTypes.id, projectTaskTypes.projectId] }),
    index("tickets_task_type_idx").on(table.taskTypeId).where(sql`${table.taskTypeId} IS NOT NULL`),
    // Board e liste filtrano sempre per progetto e stato.
    // L'indice c'è ancora nel DB sulla colonna enum (fuori dallo schema, R0):
    // se ne va con lei nelle migrazioni del ritiro (R3).
    index("tickets_project_id_status_idx").on(table.projectId, sql`"status"`),
    // Lookup dei ticket di una milestone (e set null in cascata).
    index("tickets_milestone_id_idx").on(table.milestoneId),
    // Ricerca full-text sul vettore generato.
    index("tickets_search_tsv_idx").using("gin", table.searchTsv),
    index("tickets_status_id_idx").on(table.statusId),
    index("tickets_department_id_idx").on(table.departmentId),
    check(
      "tickets_manual_stall_chk",
      sql`(manual_stall_reason IS NULL) = (manual_stall_since IS NULL)`,
    ),
    // Fetta 2 (0113): la settimana pianificata è un lunedì, lo slittamento non negativo.
    check("tickets_planned_week_monday_chk", sql`planned_week IS NULL OR extract(isodow from planned_week) = 1`),
    check("tickets_slip_count_chk", sql`slip_count >= 0`),
    // Sviluppo prodotti, fetta 2 (0270): l'inizio non viene dopo la scadenza.
    check("tickets_start_before_due_chk", sql`start_date IS NULL OR due_date IS NULL OR start_date <= due_date`),
    // Le task di una persona in una settimana (0113, su tutte le task dalla 0120).
    index("tickets_assignee_planned_week_idx").on(table.assigneeId, table.plannedWeek),
  ],
);

/**
 * Chi segue una task (0109): riceve le notifiche `ticket.activity`. Chi crea e
 * chi è assegnato seguono in automatico dall'app nuova, da ora in avanti.
 */
export const ticketFollowers = pgTable(
  "ticket_followers",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "ticket_followers_pk", columns: [table.ticketId, table.userId] }),
    index("ticket_followers_user_idx").on(table.userId),
  ],
);

/**
 * Richieste di decisione (0109): una persona chiede a un'altra di decidere su
 * una task (domanda, opzioni facoltative, «Altro…»). Chiusa da una risposta
 * (indice OPPURE testo) o da un ritiro, mai da entrambi. Non entra nel
 * registro decisioni in automatico.
 */
export const decisionRequests = pgTable(
  "decision_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    askedByUserId: uuid("asked_by_user_id").references(() => users.id, { onDelete: "set null" }),
    askedOfUserId: uuid("asked_of_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    options: text("options").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    answerOptionIndex: integer("answer_option_index"),
    answerText: text("answer_text"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answeredByUserId: uuid("answered_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // D4 della parità MCP (0237): la DOMANDA fatta da Claude Code (la risposta no: è un UPDATE).
    viaClient: text("via_client").$type<ViaClient>().default(VIA_CLIENT_DEFAULT),
    /** Sviluppo prodotti, fetta 4.2 (0273): l'esecuzione che l'ha aperta; l'origine si deriva a lettura. */
    automationRunId: uuid("automation_run_id").references((): AnyPgColumn => automationRuns.id, { onDelete: "set null" }),
    // «Accedi con Stubwise» (0274, D1): «via <app>», il nome si deriva a lettura.
    viaOAuthAppId: uuid("via_oauth_app_id").default(VIA_OAUTH_APP_DEFAULT),
  },
  (table) => [
    check("decision_requests_via_client_chk", sql`${table.viaClient} IS NULL OR ${table.viaClient} = 'claude_code'`),
    index("decision_requests_ticket_idx").on(table.ticketId, table.createdAt),
    index("decision_requests_open_target_idx")
      .on(table.askedOfUserId)
      .where(sql`answered_at IS NULL AND withdrawn_at IS NULL`),
    check("decision_requests_question_chk", sql`length(question) BETWEEN 1 AND 2000`),
    check("decision_requests_options_chk", sql`cardinality(options) <= 8`),
    check("decision_requests_closed_once_chk", sql`answered_at IS NULL OR withdrawn_at IS NULL`),
  ],
);

/**
 * Stati per progetto (0108, integrazione area 2): nome, famiglia
 * (`todo`/`active`/`closed`) e ordine. `legacyStatus` è il valore dell'enum
 * `tickets.status` che il trigger scrive per una task in questo stato; lo
 * calcola chi scrive gli stati («todo → open; active: il primo → in_progress,
 * gli altri → in_review; closed: il primo → done, gli altri → closed»).
 * L'unicità di (progetto, posizione) è DIFFERITA nel DB (riordini in più UPDATE).
 */
export const projectStatuses = pgTable(
  "project_statuses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    family: text("family", { enum: ["todo", "active", "closed"] }).notNull(),
    position: integer("position").notNull(),
    // Il RUOLO dello stato (i valori dell'enum di prima): text con un CHECK
    // dalla 0245 (R3), quando il tipo `ticket_status` se n'è andato.
    legacyStatus: text("legacy_status", { enum: enumValues(ticketStatusSchema) }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  () => [
    check("project_statuses_family_chk", sql`family IN ('todo', 'active', 'closed')`),
    check("project_statuses_name_chk", sql`length(btrim(name)) BETWEEN 1 AND 60`),
    check(
      "project_statuses_legacy_status_chk",
      sql`legacy_status IN ('open', 'triaged', 'in_progress', 'in_review', 'done', 'closed')`,
    ),
  ],
);

/**
 * Gruppo di errori per la dedup dell'ingestion: un `fingerprint` (firma
 * dell'errore) mappa al ticket generato. In Fase 3 l'ingestion è a livello di
 * PROGETTO (D8): gli errori via SDK sono del prodotto, non di un repo — quindi
 * `projectId` (salito da `repositoryId`) e l'unicità del fingerprint è
 * per-progetto. Cancellato in cascata col progetto.
 */
export const errorGroups = pgTable(
  "error_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fingerprint: text("fingerprint").notNull(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
  },
  (table) => [
    // Fingerprint univoco per progetto: lo stesso errore in progetti diversi è
    // un gruppo distinto, ma un duplicato nello stesso progetto è deduplicato.
    uniqueIndex("error_groups_project_id_fingerprint_unique").on(
      table.projectId,
      table.fingerprint,
    ),
    // FK: risalita dal ticket al gruppo di errori e delete in cascata.
    index("error_groups_ticket_id_idx").on(table.ticketId),
  ],
);

/**
 * Stato PR per-repo di un ticket (Fase 3, fix multi-repo): una riga per ogni
 * repository effettivamente modificato dal fix, con il branch, la PR aperta e il
 * suo stato. È l'UNICO legame ticket↔repo (tickets.repositoryId è stato rimosso):
 * il ticket appartiene solo al progetto, e questa tabella traccia su quali repo
 * ha prodotto una PR. Popolata DOPO l'esecuzione dell'agente. Il ticket va a
 * `done` solo quando TUTTE le sue righe sono `merged` (gate aggregato). L'unique
 * (ticket_id, repository_id) impedisce due righe per lo stesso repo di un ticket.
 * Cancellata in cascata sia col ticket sia col repository.
 */
export const ticketRepositories = pgTable(
  "ticket_repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    // Branch del fix su questo repo (es. `stubwise/ticket-N`, N di progetto).
    branch: text("branch").notNull(),
    // URL della PR aperta su questo repo; null finché non è stata aperta.
    prUrl: text("pr_url"),
    // Numero della PR, estratto da `prUrl` (backfill della 0081) e scritto dal
    // fix all'apertura. È la chiave con cui correzioni e review si ritrovano
    // (`(repository_id, pr_number)`). Null finché la PR non esiste.
    prNumber: integer("pr_number"),
    prState: prState("pr_state").notNull().default("open"),
    /**
     * Fase 8, Task 6: l'esito del test INTERNO (quello che la pipeline di fix
     * esegue nel proprio container prima di aprire la PR) — prima solo testo
     * nel log del job, ora un dato interrogabile per la coda di rilascio.
     * `null` = riga scritta prima di questa fase (storica, nessun dato) O un
     * fix senza self-repair/test risolvibile che non ha mai girato nulla
     * PRIMA di questa fase. Il writer (fix.ts) scrive solo 'passed'/'skipped'
     * — non apre mai una PR su un test rosso — ma il CHECK ammette anche
     * 'failed' per non restringere un domani in cui una riga viene
     * riverificata dopo l'apertura.
     */
    testStatus: text("test_status").$type<"passed" | "failed" | "skipped">(),
    /**
     * Fase 8, Task 7: il rischio del FIX che ha aperto questa PR — una
     * REGOLA (`apps/worker/src/pipeline/release-risk.ts`), mai un giudizio
     * del modello (CLAUDE.md, l'invariante del registro decisioni). Scritto
     * una volta all'apertura, insieme a `riskReason` (la spiegazione in una
     * riga che la UI mostra verbatim). `null` = riga storica, prima di
     * questa fase.
     */
    risk: text("risk").$type<"low" | "medium" | "high">(),
    riskReason: text("risk_reason"),
    /**
     * ADOZIONE di una PR aperta da altri (6 ott 2026, migrazione 0085): un
     * maintainer ha premuto «Fai correggere a Stubwise» sulla PR di un ticket
     * `review`, e da lì le correzioni finiscono sul branch di QUELLA PR. Null =
     * mai adottata (tutte le righe dei fix). `adoptionReleasedAt` valorizzato =
     * «Smetti di correggere»: la riga resta (la PR esiste ancora), ma non è più
     * correggibile. La regola che le legge è UNA: `isCorrectablePr` di
     * `@stubwise/shared`.
     */
    adoptedAt: timestamp("adopted_at", { withTimezone: true }),
    adoptedByUserId: uuid("adopted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    adoptionReleasedAt: timestamp("adoption_released_at", { withTimezone: true }),
    adoptionReleasedByUserId: uuid("adoption_released_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "ticket_repositories_adoption_release_chk",
      sql`adoption_released_at is null or adopted_at is not null`,
    ),
    // Una sola riga per (ticket, repo): il fix apre al più una PR per repo.
    uniqueIndex("ticket_repositories_ticket_id_repository_id_unique").on(
      table.ticketId,
      table.repositoryId,
    ),
    // Lo stato per-repo si legge sempre per ticket (dettaglio, gate aggregato).
    index("ticket_repositories_ticket_id_idx").on(table.ticketId),
    check(
      "ticket_repositories_test_status_chk",
      sql`test_status is null or test_status in ('passed', 'failed', 'skipped')`,
    ),
    check("ticket_repositories_risk_chk", sql`risk is null or risk in ('low', 'medium', 'high')`),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    authorType: commentAuthorType("author_type").notNull(),
    // Nullo per i commenti dell'AI; nullato se l'autore viene eliminato.
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    /** «via Claude» (chat, fetta 3): il commento l'ha scritto Claude per conto dell'autore. */
    viaClaudeActionId: uuid("via_claude_action_id")
      .references((): AnyPgColumn => claudeActions.id, { onDelete: "set null" })
      .default(VIA_CLAUDE_DEFAULT),
    /** D4 della parità MCP (0237): il commento l'ha scritto l'autore da Claude Code. */
    viaClient: text("via_client").$type<ViaClient>().default(VIA_CLIENT_DEFAULT),
    // «Accedi con Stubwise» (0274, D1): «via <app>», il nome si deriva a lettura.
    viaOAuthAppId: uuid("via_oauth_app_id").default(VIA_OAUTH_APP_DEFAULT),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Il commento a cui questo risponde (0083). Self-reference: la FK esiste in
    // migrazione (ON DELETE SET NULL: cancellare l'originale lascia la
    // risposta, senza legame) ma non è dichiarata qui, come per
    // `project_decisions.supersededById` — drizzle non ammette un riferimento
    // alla tabella in corso di definizione. Un solo livello: una risposta a una
    // risposta punta al suo genitore diretto, e l'elenco resta piatto.
    replyToCommentId: uuid("reply_to_comment_id"),
    // Ultima modifica del corpo da parte dell'autore (0084). NULL = mai
    // modificato; nessuna cronologia delle versioni.
    editedAt: timestamp("edited_at", { withTimezone: true }),
    // Cancellazione (0084): la riga RESTA (le risposte la puntano), il testo
    // sparisce davvero — `body = ''`, garantito dal CHECK qui sotto, non solo
    // dalla rotta. `deletedByUserId` è chi l'ha eliminato (l'autore o un
    // admin), SET NULL se quella persona viene eliminata.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByUserId: uuid("deleted_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    // I commenti si caricano sempre per ticket.
    index("comments_ticket_id_idx").on(table.ticketId),
    // Il SET NULL di una FK senza indice scandisce la tabella.
    index("comments_reply_to_comment_id_idx").on(table.replyToCommentId),
    check("comments_deleted_body_empty_chk", sql`deleted_at IS NULL OR body = ''`),
    check("comments_via_client_chk", sql`${table.viaClient} IS NULL OR ${table.viaClient} = 'claude_code'`),
    check(
      "comments_deleted_by_requires_deleted_chk",
      sql`deleted_by_user_id IS NULL OR deleted_at IS NOT NULL`,
    ),
  ],
);

/**
 * Eventi di audit/timeline di un ticket: traccia chi (o il sistema/AI) ha
 * cambiato cosa e quando. `actorId` null = evento di sistema o generato
 * dall'AI (nessun autore umano). `payload` jsonb opzionale porta il dettaglio
 * della transizione (es. { from, to }). Cancellazione in cascata col ticket.
 */
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    // Null = evento di sistema/AI; nullato se l'autore umano viene eliminato.
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    kind: ticketEventKind("kind").notNull(),
    payload: jsonb("payload"),
    /** «via Claude» (chat, fetta 3): l'azione di Claude per conto della persona; l'attore resta lei. */
    viaClaudeActionId: uuid("via_claude_action_id")
      .references((): AnyPgColumn => claudeActions.id, { onDelete: "set null" })
      .default(VIA_CLAUDE_DEFAULT),
    /** D4 della parità MCP (0237): la modifica l'ha fatta l'attore da Claude Code. */
    viaClient: text("via_client").$type<ViaClient>().default(VIA_CLIENT_DEFAULT),
    // «Accedi con Stubwise» (0274, D1): «via <app>», il nome si deriva a lettura.
    viaOAuthAppId: uuid("via_oauth_app_id").default(VIA_OAUTH_APP_DEFAULT),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // La timeline si carica sempre per ticket, ordinata cronologicamente.
  (table) => [
    index("ticket_events_ticket_id_created_at_idx").on(table.ticketId, table.createdAt),
    check("ticket_events_via_client_chk", sql`${table.viaClient} IS NULL OR ${table.viaClient} = 'claude_code'`),
  ],
);

/**
 * La LAPIDE di una task eliminata («Elimina task», 0130). Una task eliminata è
 * INESISTENTE per ogni lettura (codice, elenchi, ricerca, mobile, MCP); la
 * lapide serve solo a chi la NOMINAVA: la richiesta d'origine («La task
 * MKX-31 è stata eliminata»), le notifiche rimaste (`objectGone`), lo standup
 * (`tasksDeleted`). Tiene codice (progetto + numero: il numero non si riusa,
 * `projects.next_ticket_number` non scende), titolo, richiesta d'origine, chi,
 * quando e il segno «via Claude». Mai descrizione, commenti, allegati, storia.
 *
 * Le FK verso `tickets`, decise (0130): se ne vanno CON la task follower,
 * richieste di decisione, gruppi d'errore (un errore che si ripresenta apre
 * una task nuova), repository e PR, commenti, storia, collegamenti, job (i
 * loro consumi restano: `agent_runs.job_id` SET NULL), allegati (e i loro file
 * nello storage, tolti dal servizio), correzioni (solo chiuse: una aperta
 * blocca), legame con la richiesta, domande, accordi della giornata e le
 * SESSIONI DELL'AGENTE della task (la loro visibilità passa dal ticket, R26:
 * senza, le vedrebbe chi prima non poteva). Restano, col riferimento nullo,
 * notifiche, review delle PR, messaggi del widget e registro decisioni.
 */
export const deletedTickets = pgTable(
  "deleted_tickets",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    originBacklogItemId: uuid("origin_backlog_item_id").references((): AnyPgColumn => backlogItems.id, {
      onDelete: "set null",
    }),
    deletedBy: uuid("deleted_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
    viaClaudeActionId: uuid("via_claude_action_id")
      .references((): AnyPgColumn => claudeActions.id, { onDelete: "set null" })
      .default(VIA_CLAUDE_DEFAULT),
  },
  (table) => [
    unique("deleted_tickets_project_number_unique").on(table.projectId, table.number),
    index("deleted_tickets_origin_idx").on(table.originBacklogItemId),
  ],
);

/**
 * Relazioni dirette tra ticket: il `source` è in relazione `kind` col `target`
 * (es. source "blocks" target, source "parent" di target). Cancellazione in
 * cascata su entrambe le direzioni: rimuovere un ticket elimina i link in cui
 * è source O target. L'unique su (source, target, kind) impedisce duplicati
 * della stessa relazione, ma ammette relazioni di tipo diverso tra gli stessi
 * due ticket.
 */
export const ticketLinks = pgTable(
  "ticket_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceTicketId: uuid("source_ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    targetTicketId: uuid("target_ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    kind: ticketLinkKind("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("ticket_links_source_target_kind_unique").on(
      table.sourceTicketId,
      table.targetTicketId,
      table.kind,
    ),
    // Sviluppo prodotti, fetta 2 (0270, D6): un solo padre per task.
    uniqueIndex("ticket_links_one_parent").on(table.targetTicketId).where(sql`kind = 'parent'`),
    index("ticket_links_source_idx").on(table.sourceTicketId),
    index("ticket_links_target_idx").on(table.targetTicketId),
  ],
);

export const aiJobs = pgTable(
  "ai_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    status: aiJobStatus("status").notNull().default("queued"),
    // Avvio manuale dell'AI da parte di un umano (POST /run-ai): scavalca il
    // gate di automazione, quindi un fix procede anche con auto-fix off o
    // effort sopra soglia. False per i job nati automaticamente dall'ingest.
    manualTrigger: boolean("manual_trigger").notNull().default(false),
    log: text("log").notNull().default(""),
    prUrl: text("pr_url"),
    error: text("error"),
    // Motivo dell'ultimo `held`: SOLO `limit` viene riaccodato automaticamente
    // dal resume poller; budget/gate restano decisioni umane. Null per gli
    // held storici (mai riaccodati: conservativo).
    heldReason: heldReason("held_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // Heartbeat del worker: toccato da claim, transizioni e appendLog. È la
    // base del recupero dei job orfani (requeueStale): un job che logga è
    // vivo anche se in lavorazione da molto.
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    // Modalità di ripresa di un job rimesso in coda da un intervento umano:
    //  null     → job normale: triage → (gate) → fix;
    //  "fix"    → salta il triage, va al fix (può ri-fermarsi sul gate del piano);
    //  "execute"→ salta triage E pianificazione, esegue usando plan_text.
    resumeMode: resumeMode("resume_mode"),
    /** Sviluppo prodotti, fetta 4b (0279): la strada del lavoro, decisa da `startRun` dal tipo della task. */
    workKind: text("work_kind").$type<"code" | "analysis">().notNull().default("code"),
    /** Review della 4b (A1, 0279): l'esecuzione d'automazione che l'ha accodato; null = una persona. */
    automationRunId: uuid("automation_run_id").references((): AnyPgColumn => automationRuns.id, { onDelete: "set null" }),
    // Piano prodotto dalla fase di pianificazione, persistito tra il parcheggio
    // in awaiting_plan_approval e la ripresa in esecuzione (resume_mode="execute").
    planText: text("plan_text"),
    // Riassunto "in breve" del piano per non-tecnici (fase 5). Vive e muore con
    // `plan_text`: lo scrive lo STESSO UPDATE guardato che parcheggia il job
    // sul gate, e il rifiuto del piano azzera entrambi. Null = riassunto non
    // generato (run fallito o riassunti spenti); il gate funziona lo stesso.
    planSummary: text("plan_summary"),
    // Sessione del claude CLI dell'ultimo run di pianificazione, salvata al
    // parcheggio in awaiting_input per riprenderla con `--resume` quando la
    // domanda riceve risposta. Null quando non c'è nulla da riprendere (run mai
    // fermato su una domanda, oppure sessione non estratta: si ripianifica da
    // zero col blocco delle decisioni già prese).
    cliSessionId: text("cli_session_id"),
    // Provider AI con cui il job è stato (o sarà) eseguito. Nullable: i job
    // pre-esistenti alla feature provider non lo hanno, e un job può essere in
    // coda prima che il worker scelga la credenziale. ON DELETE SET NULL: il job
    // sopravvive all'eliminazione del provider (lo storico resta consultabile).
    providerId: uuid("provider_id").references(() => aiProviders.id, { onDelete: "set null" }),
    // Operatore che ha lanciato il job dalla UI. Null per i job nati
    // automaticamente dall'ingest (nessun umano dietro). ON DELETE SET NULL: lo
    // storico del job sopravvive all'eliminazione dell'utente.
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Il job deve fermarsi sul gate del piano prima di eseguire. Acceso per i
    // job richiesti dagli operatori (`role='member'`), che non possono far
    // partire un fix senza che il piano sia approvato. Default false: i job
    // esistenti e quelli automatici mantengono il comportamento di oggi.
    planApprovalRequired: boolean("plan_approval_required").notNull().default(false),
    // Riassunto in italiano/inglese del perché il job è fallito (fase 7):
    // cosa si stava facendo, cosa non ha funzionato, cosa si può fare adesso —
    // e se serve un maintainer. Generato best-effort quando il job entra in
    // `failed` (stessa forma di `planSummary`/`prSummary`, ma FUORI dalla
    // transazione che scrive lo stato: un riassunto fallito non deve mai far
    // fallire la registrazione del fallimento stesso). Null = non generato
    // (run non fallito, generazione fallita o riassunti spenti): la card
    // degrada al log tecnico come prima di questa fase.
    failureSummary: text("failure_summary"),
    // Fetta 3b (0124): chi ha chiesto di annullare il lavoro, e quando.
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    cancelRequestedByUserId: uuid("cancel_requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
    // Correzione post-PR di cui questo job è l'esecuzione: valorizzata = il
    // worker salta triage e `resolveFixMode` e va in `runCorrection`. NON è un
    // valore di `resumeMode`, apposta: un valore dimenticato in
    // `resolveFixMode` degraderebbe in silenzio a fix completo, cioè a un fix
    // che riparte dal branch di default. UNIQUE: un job per correzione.
    // Riferimento lazy (`AnyPgColumn`): `prCorrections` è dichiarata più sotto.
    correctionId: uuid("correction_id")
      .unique()
      .references((): AnyPgColumn => prCorrections.id, { onDelete: "set null" }),
  },
  (table) => [
    // Lookup dei job di un ticket (storico e dettaglio).
    index("ai_jobs_ticket_id_idx").on(table.ticketId),
    check("ai_jobs_work_kind_chk", sql`${table.workKind} in ('code', 'analysis')`),
    // Claim del worker: il job in coda più vecchio. Indice parziale, resta
    // minuscolo perché copre solo i job ancora in stato "queued".
    index("ai_jobs_queued_created_at_idx")
      .on(table.createdAt)
      .where(sql`status = 'queued'`),
  ],
);

/**
 * Consumi (token + costo) di un singolo run dell'agente, una riga per
 * (job, fase, modello). Un run può usare più modelli (subagent): il worker
 * registra una riga per ciascun modello riportato dal CLI. Best-effort: la
 * registrazione non deve mai far fallire il job, quindi una mancanza di righe
 * significa semplicemente "nessun dato di consumo" (CLI vecchio o output non
 * parsabile), non un errore.
 */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Job AI del fix/triage; null per i run dell'automazione PR Review (che
    // referenziano pr_review_id), per la posta e per i run senza owner. Al più
    // uno fra job, review e messaggio è valorizzato (dalla 0096: zero = run
    // senza owner, vedi `agent_runs_owner_check`).
    // SET NULL (0130, «Elimina task»): il consumo resta quando il job se ne va.
    jobId: uuid("job_id").references(() => aiJobs.id, { onDelete: "set null" }),
    // Run dell'automazione PR Review; null per triage/fix.
    prReviewId: uuid("pr_review_id").references(() => prReviews.id, { onDelete: "cascade" }),
    // Messaggio di posta classificato (fase 6); null per tutti gli altri run.
    // TERZO owner possibile, così la classificazione dei segnali email compare
    // in Usage col metro dei fix invece di essere un costo invisibile.
    //
    // CASCADE come gli altri due. Fino alla 0096 era obbligato (il check
    // voleva esattamente un owner, e un run svuotato da SET NULL lo avrebbe
    // violato bloccando la retention dei messaggi); dalla 0096 il check è «al
    // più uno», quindi SET NULL sarebbe possibile (terrebbe la spesa in
    // Utilizzo dopo la potatura). Resta CASCADE perché tiene semplice la
    // retention: passare a SET NULL è una decisione a parte, non una svista.
    emailMessageId: uuid("email_message_id").references((): AnyPgColumn => emailMessages.id, {
      onDelete: "cascade",
    }),
    // Operazione AI (catalogo `AI_OPERATIONS` di @stubwise/shared): dice a
    // cosa serviva il run, anche quando non ha nessun owner (chat, Docs...).
    operation: text("operation").notNull(),
    // Fase storica dei run di un job/review/posta. Nullable dalla 0096: i run
    // senza owner (chat, Docs, daily report...) non hanno una fase; per quelli
    // di un job il CHECK `agent_runs_job_phase_check` la pretende comunque.
    phase: agentRunPhase("phase"),
    // Progetto e provider del run, per i consumi aggregati: SET NULL, un
    // progetto o un provider cancellato non deve portarsi via la spesa.
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    providerId: uuid("provider_id").references((): AnyPgColumn => aiProviders.id, {
      onDelete: "set null",
    }),
    // Id del run dell'agente (raggruppa le righe per-modello dello stesso run).
    runId: uuid("run_id"),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheCreationTokens: integer("cache_creation_tokens").notNull().default(0),
    // Costo in USD del modello per questo run. Nullable: il CLI può non
    // riportarlo (vecchie versioni, chiave senza usage nel JSON).
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    /**
     * Chi ha chiesto la chiamata, quando il server lo sa (review F3, punto 8):
     * la chat e la bozza di Claude. Serve al tetto giornaliero per persona
     * delle bozze; null per i run del worker.
     */
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /**
     * Area 7, F3 (0173): l'owner di un passo di Claude di un'automazione o di
     * una sua prova; `automationRunId` c'è solo per un passo di un'esecuzione
     * (NULL = una prova). FK definite nella migrazione.
     */
    automationId: uuid("automation_id"),
    automationRunId: uuid("automation_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Aggregazione dei consumi per job (e, via join, per ticket).
    index("agent_runs_job_id_idx").on(table.jobId),
    // Aggregazione del costo per review + cascade delete da pr_reviews.
    index("agent_runs_pr_review_id_idx").on(table.prReviewId),
    // Aggregazione del costo per messaggio + cascade delete da email_messages.
    index("agent_runs_email_message_id_idx").on(table.emailMessageId),
    index("agent_runs_created_at_idx").on(table.createdAt),
    index("agent_runs_requester_operation_idx").on(table.requestedByUserId, table.operation, table.createdAt),
    index("agent_runs_operation_created_at_idx").on(table.operation, table.createdAt),
    index("agent_runs_project_id_idx").on(table.projectId),
    // AL PIÙ uno tra job_id, pr_review_id ed email_message_id valorizzato
    // (vedi commenti sulle colonne): zero = run senza owner (chat, Docs...).
    // L'invariante è garantita dal DB, non solo dal codice.
    check(
      "agent_runs_owner_check",
      sql`num_nonnulls(job_id, pr_review_id, email_message_id, automation_id) <= 1`,
    ),
    index("agent_runs_automation_idx").on(table.automationId).where(sql`${table.automationId} IS NOT NULL`),
    // I lettori per ticket si aspettano una fase sulle righe di un job.
    check("agent_runs_job_phase_check", sql`job_id is null or phase is not null`),
    check(
      "agent_runs_operation_chk",
      sql`operation in (${sql.raw(AI_OPERATIONS.map((o) => `'${o}'`).join(", "))})`,
    ),
  ],
);

/**
 * Modello Anthropic scelto dall'admin per ciascuna operazione AI (21 ott 2026).
 * Una riga per operazione; l'assenza di riga = vale il default del worker
 * (`instance_settings.worker_model_defaults`).
 */
export const aiModelSettings = pgTable(
  "ai_model_settings",
  {
    operation: text("operation").primaryKey(),
    model: text("model").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  () => [
    check(
      "ai_model_settings_operation_chk",
      sql`operation in (${sql.raw(AI_OPERATIONS.map((o) => `'${o}'`).join(", "))})`,
    ),
    check(
      "ai_model_settings_model_chk",
      sql`model in (${sql.raw(AI_MODEL_CHOICES.map((m) => `'${m}'`).join(", "))})`,
    ),
  ],
);

/**
 * Provider AI configurati dall'admin: una credenziale (chiave API o account)
 * usata dal worker per eseguire i job. L'ordine di failover è dato da
 * `position` (intero crescente): il worker prova i provider abilitati in ordine
 * e passa al successivo al raggiungimento del limite. Il riordino è applicativo
 * (riscrittura delle position in transazione), quindi `position` resta un intero
 * semplice senza unique, per non creare attriti durante lo swap. `secretEncrypted`
 * è il blob cifrato AES-256-GCM (vedi secrets.ts): non esce mai in chiaro dall'API.
 */
// Stato del test di una credenziale: il server registra la richiesta
// (test_requested_at) e il worker — l'unico che può lanciare `claude` — la
// raccoglie, esegue un `claude -p` minimale con quella credenziale e scrive
// l'esito. `idle` = nessun test richiesto/eseguito; `pending` = richiesto, in
// attesa del worker; `passed`/`failed` = esito dell'ultimo test.
export const aiProviderTestStatus = pgEnum("ai_provider_test_status", [
  "idle",
  "pending",
  "passed",
  "failed",
]);

export const aiProviders = pgTable("ai_providers", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Ordine di failover (intero crescente). Niente unique: il riordino è
  // applicativo e riscrive le position in transazione.
  position: integer("position").notNull(),
  kind: aiProviderKind("kind").notNull(),
  label: text("label").notNull(),
  // Credenziale cifrata AES-256-GCM (chiave API o blob di login dell'account).
  // Non esce MAI dall'API: si legge solo per decifrare lato worker.
  secretEncrypted: text("secret_encrypted").notNull(),
  // Area 9, F3: le ultime 4 cifre della credenziale, scritte con lei (0190).
  secretLast4: text("secret_last4"),
  enabled: boolean("enabled").notNull().default(true),
  // Al limite fino a: nessun run lo sceglie prima di questo istante; lo azzera
  // uno snapshot fresco con margine.
  limitedUntil: timestamp("limited_until", { withTimezone: true }),
  // --- Test della credenziale (richiesta dal server, eseguita dal worker) ---
  // Stato dell'ultimo test (vedi aiProviderTestStatus). `pending` = il worker
  // deve raccoglierlo ed eseguire un `claude -p` di prova con questa credenziale.
  testStatus: aiProviderTestStatus("test_status").notNull().default("idle"),
  // Istante in cui l'admin ha richiesto il test (server). Il worker raccoglie i
  // `pending` ordinati per questo campo. NULL quando non c'è una richiesta.
  testRequestedAt: timestamp("test_requested_at", { withTimezone: true }),
  // Istante in cui il worker ha scritto l'esito (passed/failed). NULL finché
  // non ha ancora processato la richiesta.
  testCheckedAt: timestamp("test_checked_at", { withTimezone: true }),
  // Messaggio d'errore dell'ultimo test fallito (mai il segreto). NULL su
  // successo o quando non c'è ancora un esito.
  testError: text("test_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Istantanea dei consumi/residui di un provider AI a un dato momento: alimenta
 * la diagnosi del consumo residuo (sessione + finestra settimanale) e i banner
 * di stato. `sessionRemaining`/`weeklyRemaining` sono jsonb liberi (formato del
 * provider, normalizzato lato applicazione); i `*ResetAt` sono gli istanti di
 * reset delle due finestre, nullable. `source` distingue il dato estratto in
 * modo deterministico dal CLI da quello dedotto via LLM di fallback; `parseOk`
 * dice se l'estrazione è andata a buon fine; `rawText` conserva l'output grezzo
 * (nullable) per diagnosi. Cancellati in cascata col provider.
 */
export const aiUsageSnapshots = pgTable(
  "ai_usage_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => aiProviders.id, { onDelete: "cascade" }),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
    // Residuo della finestra di sessione (formato provider, normalizzato lato app).
    sessionRemaining: jsonb("session_remaining"),
    // Residuo della finestra settimanale (formato provider, normalizzato lato app).
    weeklyRemaining: jsonb("weekly_remaining"),
    sessionResetAt: timestamp("session_reset_at", { withTimezone: true }),
    weeklyResetAt: timestamp("weekly_reset_at", { withTimezone: true }),
    source: aiUsageSource("source").notNull(),
    parseOk: boolean("parse_ok").notNull(),
    // Output grezzo da cui è stato estratto lo snapshot; null = non conservato.
    rawText: text("raw_text"),
  },
  (table) => [
    // Lo storico consumi si legge sempre per provider, in ordine cronologico
    // (ultimo snapshot, andamento). Copre anche il delete in cascata.
    index("ai_usage_snapshots_provider_id_captured_at_idx").on(table.providerId, table.capturedAt),
  ],
);

/**
 * Regole di automazione AI per tipo di ticket: l'admin decide in Settings se
 * l'auto-fix è attivo e fino a quale sforzo. Una riga per ciascun ticket_type
 * (il tipo è chiave primaria). Il gate del triage le legge dopo aver
 * (ri)classificato il tipo: auto-fix parte solo se `auto_fix` è true e
 * `effort <= max_effort`. Le 4 righe sono seedate dalla migrazione con default
 * sensati; il server fa comunque fallback a un default se una riga mancasse.
 */
export const automationRules = pgTable("automation_rules", {
  type: ticketType("type").primaryKey(),
  autoFix: boolean("auto_fix").notNull().default(true),
  maxEffort: integer("max_effort").notNull().default(3),
  // Approvazione umana del piano richiesta quando l'effort stimato è >= a
  // questo valore. null = mai (default): il fix procede senza fermarsi.
  planApprovalMinEffort: integer("plan_approval_min_effort"),
  // Tetto di costo in USD per un singolo run di questo tipo: se la stima/consumo
  // supera la soglia il job viene parcheggiato (budget held). Stesso tipo di
  // agentRuns.costUsd. null = nessun limite (default).
  maxCostUsd: numeric("max_cost_usd", { precision: 12, scale: 6 }),
});

// Formato del messaggio del webhook di notifica in uscita: Slack (mrkdwn),
// Discord (markdown) o un payload JSON generico machine-readable.
export const notificationFormat = pgEnum("notification_format", ["slack", "discord", "generic"]);

// Tipo di evento dietro una notifica dell'inbox. Speculare ai `kind` di
// `NotificationEvent` (@stubwise/notifications/pure): la lista è ripetuta qui
// come letterale perché `db` NON può importare da `notifications` (è
// `notifications` a dipendere da `db`; l'inverso sarebbe un ciclo).
// Aggiungere un kind richiede `ALTER TYPE ... ADD VALUE` in una migrazione che
// NON usa il valore nuovo nello stesso batch: il migratore esegue tutte le
// migrazioni pendenti in UNA transazione e Postgres rifiuta l'uso di un valore
// enum aggiunto nella stessa (vedi CLAUDE.md, "Trappola migrazioni drizzle").
export const notificationKind = pgEnum("notification_kind", [
  "ticket.created",
  "job.pr_opened",
  "job.pr_closed",
  "job.held",
  "job.plan_review",
  "job.budget_held",
  "review.completed",
  "job.failed",
  "docs.limit_paused",
  "monitor.alert",
  "monitor.recovered",
  // Fase 1: l'agente che pianifica un fix si è fermato con una domanda per un
  // umano (il job è parcheggiato in `awaiting_input`).
  "job.awaiting_input",
  // Fase 2: il pulse proattivo su un progetto fermo, con le proposte prese dal
  // backlog. Ancorato al PROGETTO: non ha né ticket né job dietro.
  "project.pulse",
  // Fase 5: il brief settimanale del progetto, scritto per non-tecnici.
  // Ancorato al PROGETTO come il pulse: né ticket né job dietro.
  "project.brief",
  // Fase 6: una proposta nata da una email o da un evento di calendario. Il
  // destinatario è UNO SOLO — il proprietario della casella (audience
  // `mailbox_owner`) — e nemmeno gli admin la vedono.
  "google.proposal",
  // Giro notturno: una pagina Docs o la nota di rilascio non si è aggiornata
  // per tre notti (escalation). Valore aggiunto da 0090, DA SOLO.
  "docs.nightly_attention",
  // Un collaboratore (member) ha aperto un bug o una richiesta: avviso agli
  // admin. Valore aggiunto da 0093, DA SOLO.
  "request.created",
  // Fase permessi: una proposta dalla posta che il proprietario della casella
  // ha PASSATO al progetto (non poteva confermarla): card per i decisori del
  // progetto. Valore aggiunto da 0098, DA SOLO.
  "google.proposal_handed",
  // Secondo fattore: avviso di sicurezza all'interessato (2FA azzerato, link
  // di reset generato, passkey aggiunta, codici rigenerati, blocco per
  // tentativi). Destinatario UNO SOLO (audience `account_owner`), mai gli
  // admin per ruolo, e non spegnibile dalle preferenze. Valore aggiunto da
  // 0101, DA SOLO.
  "security.alert",
  // Integrazione area 2 (0110, DA SOLI): decisione chiesta a una persona,
  // decisione risposta (a chi l'ha chiesta), attività di una task seguita.
  "decision.requested",
  "decision.answered",
  "ticket.activity",
  // Integrazione area 2, fetta 2 (0115, DA SOLI): la pianificazione di una
  // task cambiata da altri (a chi l'aveva), una task ricevuta da altri.
  "planning.changed",
  "task.assigned",
  // Area 4, Chat, fetta 1 (0136, DA SOLO): una menzione diretta in un canale.
  "chat.mention",
  "chat.question",
  // Area 7, fetta 1 (0169, DA SOLI): un passo che chiede un'approvazione,
  // un'esecuzione fallita (al proprietario), il passo `notify`, un'automazione
  // messa in pausa da sola (D5). Titolo e testo si DERIVANO dall'esecuzione.
  "automation.approval",
  "automation.failed",
  "automation.notify",
  "automation.paused",
  // Area 8, fetta 1 (0175, DA SOLO): un rilascio fallito (le run di CI del
  // commit di merge), a chi ha fatto il merge e a chi ha `release.merge`.
  "release.failed",
  // Area 8, fetta 2 (0177).
  "release.merged",
  "release.succeeded",
  "pr.opened",
  "pr.analysis_issues",
  "pr.corrected",
  "docs.release_note",
  // Area 8, fetta 3 (0179): Support.
  "support.request",
  // Area 8, fetta 4b (0181): la diagnosi dell'analisi di un server.
  "server.diagnosis_ready",
  // Area 10, F5 (0200).
  "member.added",
  // Area 11, F2 (0203).
  "product_doc.mention",
  "product_doc.updated",
  "product_doc.question",
  // Chiusure automatiche (0253): una task o una richiesta chiusa da sola.
  "closure.applied",
  // Fetta 3 di «API pubbliche» (0261): un webhook di una chiave spento dopo 24 ore di errori.
  "api_key.webhook_disabled",
]);

// Stato di una notifica nell'inbox del destinatario: `open` (da smaltire),
// `handled` (chiusa, a mano o perché l'evento è stato risolto) o `snoozed`
// (rinviata fino a `snoozedUntil`, poi torna a galla).
export const notificationStatus = pgEnum("notification_status", ["open", "handled", "snoozed"]);

// Canale di recapito di una consegna: `webhook` (il webhook d'istanza di
// notification_settings, per EVENTO) o `push` (notifica ai device mobili del
// destinatario, fase 4). `slack_dm` e `slack_update` (i DM Slack, tolti con
// R2) non ci sono più: la 0247 ha ricreato il tipo senza di loro.
// Lista LETTERALE per scelta: questi valori non escono mai dall'API — vivono
// solo in `notification_deliveries`, che nessuna rotta serializza. Se un giorno
// lo stato di recapito comparisse in una risposta, la regola di `enumValues`
// qui sopra impone di far nascere lo schema Zod in `@stubwise/shared`.
export const deliveryChannel = pgEnum("delivery_channel", ["webhook", "push"]);

// Stato di una consegna in outbox: `pending` (da tentare, non prima di
// `nextAttemptAt`), `sent`, `failed` (tentativi esauriti, `error` valorizzato) o
// `skipped` (canale non applicabile, o non più implementato).
export const deliveryStatus = pgEnum("delivery_status", ["pending", "sent", "failed", "skipped"]);

/**
 * Area 9, F3 (0188; D-10 = b): i webhook in uscita, ognuno coi suoi eventi
 * (`OUTGOING_WEBHOOK_EVENTS` di `@stubwise/shared`, ricopiato nel CHECK), il suo
 * formato e il suo segreto (cifrato, mai in una lettura). Le consegne sono una
 * PER WEBHOOK (`notification_deliveries.webhook_id`). Prende il posto di
 * `notification_settings`, che resta per il rollback.
 */
export const outgoingWebhooks = pgTable("outgoing_webhooks", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  format: notificationFormat("format").notNull().default("slack"),
  enabled: boolean("enabled").notNull().default(true),
  events: text("events").array().notNull().default(sql`'{}'::text[]`),
  secretEncrypted: text("secret_encrypted"),
  secretRotatedAt: timestamp("secret_rotated_at", { withTimezone: true }),
  /** L'ultima prova (0224, rimandi lotto 5): quando e com'è andata; null = mai provato (o URL/formato cambiati). */
  lastTestAt: timestamp("last_test_at", { withTimezone: true }),
  lastTestOutcome: text("last_test_outcome", { enum: ["ok", "invalid_credentials", "unreachable", "destination_error"] }),
  /** Il codice con cui la destinazione ha risposto all'ultima prova (0227); null senza risposta. */
  lastTestStatus: integer("last_test_status"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
});

/**
 * Configurazione (riga singola) del webhook di notifica in uscita: Stubwise
 * posta un messaggio su eventi chiave (nuovo ticket SDK, PR aperta, job in
 * attesa, fix fallito). È un singleton: l'id è fissato a 1 e la migrazione
 * seeda l'unica riga, così il server fa upsert su id=1 e non ci sono righe
 * multiple da riconciliare. `enabled` è l'interruttore generale; i toggle
 * per-evento permettono di scegliere quali notifiche inviare. `webhookUrl`
 * nullo (o `enabled` false) = nessuna notifica.
 */
export const notificationSettings = pgTable("notification_settings", {
  // Singleton: id fissato a 1. Il server fa upsert su questa PK; la migrazione
  // seeda la riga, quindi esiste sempre esattamente una configurazione.
  id: integer("id").primaryKey().default(1),
  // URL HTTPS del webhook (Slack/Discord/endpoint generico). Null = non
  // configurato: il dispatch è un no-op.
  webhookUrl: text("webhook_url"),
  format: notificationFormat("format").notNull().default("slack"),
  // Interruttore generale: false = nessuna notifica, qualunque sia il toggle.
  enabled: boolean("enabled").notNull().default(true),
  notifyTicketCreated: boolean("notify_ticket_created").notNull().default(true),
  notifyPrOpened: boolean("notify_pr_opened").notNull().default(true),
  notifyJobHeld: boolean("notify_job_held").notNull().default(true),
  notifyJobFailed: boolean("notify_job_failed").notNull().default(true),
  notifyPrClosed: boolean("notify_pr_closed").notNull().default(true),
  notifyPlanReview: boolean("notify_plan_review").notNull().default(true),
  // Notifica quando un job viene parcheggiato per superamento del budget di
  // costo (budget held).
  notifyBudgetHeld: boolean("notify_budget_held").notNull().default(true),
  // Notifica al completamento di una PR Review automatica.
  notifyReviewCompleted: boolean("notify_review_completed").notNull().default(true),
  // Notifica quando una generazione Docs va in pausa per limite di utilizzo del
  // provider AI (unico evento senza ticket).
  notifyDocsLimitPaused: boolean("notify_docs_limit_paused").notNull().default(true),
  // Notifica alert/ripristino del monitoraggio server (unico toggle per entrambi
  // gli eventi monitor.alert e monitor.recovered).
  notifyMonitor: boolean("notify_monitor").notNull().default(true),
  // Notifica quando la pianificazione AI si ferma con una domanda per un umano
  // (`job.awaiting_input`).
  notifyAwaitingInput: boolean("notify_awaiting_input").notNull().default(true),
  // Notifica del pulse proattivo su un progetto fermo (`project.pulse`).
  notifyPulse: boolean("notify_pulse").notNull().default(true),
  // Notifica del brief settimanale di un progetto (`project.brief`).
  notifyBrief: boolean("notify_brief").notNull().default(true),
  // Notifica di una proposta nata dalla posta o dal calendario
  // (`google.proposal`).
  notifyGoogleProposal: boolean("notify_google_proposal").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Impostazioni globali dell'istanza (riga singola). Singleton come
 * notificationSettings: id fissato a 1, la migrazione seeda l'unica riga e il
 * server fa upsert su id=1. `contentLanguage` è la lingua dei contenuti
 * generati dall'AI (titoli, descrizioni, commenti), distinta dalla lingua di
 * UI scelta dal singolo utente (users.language).
 */
export const instanceSettings = pgTable("instance_settings", {
  id: integer("id").primaryKey().default(1),
  contentLanguage: language("content_language").notNull().default("en"),
  // Budget di costo mensile complessivo in USD per l'intera istanza. Stesso
  // tipo di agentRuns.costUsd. null = nessun limite (default).
  monthlyBudgetUsd: numeric("monthly_budget_usd", { precision: 12, scale: 6 }),
  // Area 8, F4b (0181): i tetti dell'analisi dei server (F4b-2 = b); null = i default del codice.
  serverAnalysisLimits: jsonb("server_analysis_limits").$type<Record<string, unknown>>(),
  // Modelli di default EFFETTIVI del worker per operazione
  // (`Record<AiOperation, string>`), scritti dal worker all'avvio: il server
  // non li conosce altrimenti e la UI li mostra come «predefinito».
  workerModelDefaults: jsonb("worker_model_defaults").$type<Record<string, string>>(),
  // Area 9, F3: le operazioni il cui modello viene da un'env del worker (la fonte `env`).
  workerModelEnvOperations: text("worker_model_env_operations").array(),
  // Automazione PR Review: interruttore globale (default spento) e tetto di
  // costo USD per singola review (null = nessun limite). Il gate vive nel
  // webhook (accodamento) e nel worker (claim + verifica post-run del cap).
  prReviewEnabled: boolean("pr_review_enabled").notNull().default(false),
  prReviewMaxCostUsd: numeric("pr_review_max_cost_usd", { precision: 12, scale: 6 }),
  // Configurazione dello storage S3-compatibile per gli allegati. Tutte
  // nullable: lo storage è opzionale; con queste colonne a null la feature
  // allegati è disattivata. La secret key è cifrata a riposo (AES-256-GCM, vedi
  // secrets.ts), come le credenziali git: non esce mai in chiaro dall'API.
  s3Endpoint: text("s3_endpoint"),
  s3Region: text("s3_region"),
  s3Bucket: text("s3_bucket"),
  s3AccessKey: text("s3_access_key"),
  s3SecretKeyEncrypted: text("s3_secret_key_encrypted"),
  /** Le ultime 4 della chiave S3 (0225); null senza chiave, o per le righe di prima. */
  s3SecretKeyLast4: text("s3_secret_key_last4"),
  /** L'interruttore degli allegati (0228, lotto 6): spento, niente caricamenti nuovi; la lettura resta. */
  attachmentsSwitch: boolean("attachments_switch").notNull().default(true),
  /**
   * Il service account Google dell'istanza (0275, sviluppo prodotti, fetta 5, D5):
   * la chiave JSON cifrata (AES-256-GCM, `secrets.ts`), mai restituita; esce
   * solo come email e «configurato il…». Le prime tre tutte null o tutte
   * valorizzate (CHECK `instance_settings_google_sa_chk`).
   */
  googleSaKeyEncrypted: text("google_sa_key_encrypted"),
  googleSaEmail: text("google_sa_email"),
  googleSaConfiguredAt: timestamp("google_sa_configured_at", { withTimezone: true }),
  googleSaConfiguredBy: uuid("google_sa_configured_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/**
 * Allegati di un ticket (o di uno specifico commento del ticket): file caricati
 * dagli utenti o screenshot prodotti dall'SDK. Il binario vive nello storage
 * S3-compatibile (vedi le colonne s3_* di instance_settings); qui si tiene solo
 * il metadato e la chiave (`storage_key`) per recuperarlo. `commentId` null =
 * allegato del ticket non legato a un commento; `uploaderId` null = caricato
 * dall'SDK o uploader eliminato. Cascata dal ticket e dal commento; lo uploader
 * eliminato lascia l'allegato (set null). `storage_key` è unico: una chiave di
 * storage mappa esattamente un oggetto.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    // Allegato legato a un commento specifico; null = allegato del ticket.
    // Cancellato in cascata col commento.
    commentId: uuid("comment_id").references(() => comments.id, { onDelete: "cascade" }),
    // Autore del caricamento; null per gli screenshot SDK o se l'utente viene
    // eliminato (set null: l'allegato sopravvive).
    uploaderId: uuid("uploader_id").references(() => users.id, { onDelete: "set null" }),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Gli allegati si caricano sempre per ticket, ordinati cronologicamente.
    index("attachments_ticket_id_created_at_idx").on(table.ticketId, table.createdAt),
    // Lookup degli allegati di un commento (e delete in cascata).
    index("attachments_comment_id_idx").on(table.commentId),
    // Una chiave di storage mappa esattamente un oggetto.
    uniqueIndex("attachments_storage_key_unique").on(table.storageKey),
  ],
);

/**
 * AMBIENTE di un progetto (fase 8): `test` | `staging` | `production`, con URL
 * facoltativo e collegamento facoltativo a un server già monitorato
 * (`servers.id`, SET NULL: scollegare/cancellare il server non cancella
 * l'ambiente, lo lascia solo senza il campione «cosa gira lì»).
 *
 * Ogni progetto riceve un ambiente `test` dalla migrazione 0074 (backfill):
 * non è opzionale, è la destinazione di ogni riga di `projectEnvFiles`
 * esistente prima di questa fase. Gli ambienti `staging`/`production` sono
 * opt-in, creati dal maintainer.
 *
 * **Stubwise non esegue né rilascia ambienti** (design §1/§6): questa riga è
 * solo un'ANAGRAFICA — nome, tipo, dove sta, cosa ci gira (letto
 * dall'agente di monitoraggio via `serverId`, fase 8 §3). L'unico ambiente
 * che la pipeline di fix può mai leggere è `test`, e non per questa tabella
 * ma per il controllo in `apps/worker/src/pipeline/env-files.ts`
 * (`loadProjectEnvFiles`, invariante della fase).
 */
export const projectEnvironments = pgTable(
  "project_environments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<"test" | "staging" | "production">().notNull(),
    url: text("url"),
    serverId: uuid("server_id").references(() => servers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // Nome univoco per progetto (es. due "staging" nello stesso progetto non
    // avrebbero senso: quale dei due leggerebbe la pipeline?).
    uniqueIndex("project_environments_project_id_name_unique").on(table.projectId, table.name),
    // Al più UN ambiente `kind = 'test'` per progetto (fase 8, review fix
    // Task 3, trovato indipendentemente da due revisori su tre): l'unique
    // sopra è su (project_id, name), quindi non impedisce {name: "test-2",
    // kind: "test"}. `loadProjectEnvFiles` (apps/worker/src/pipeline/
    // env-files.ts) seleziona i file per `kind = 'test'`, NON per un
    // ambiente specifico — con due ambienti `test` i file di ENTRAMBI
    // entrerebbero nello stesso worktree, e siccome l'unique dei file
    // ammette lo stesso path in ambienti diversi (è "il caso normale", vedi
    // il docblock di `projectEnvFiles`), due `.env` omonimi si fonderebbero
    // con un vincitore NON deterministico. L'indice parziale rende
    // l'unicità vera nello schema, non solo nella query di lettura.
    uniqueIndex("project_environments_project_id_test_unique")
      .on(table.projectId)
      .where(sql`kind = 'test'`),
    check(
      "project_environments_kind_chk",
      sql`kind in ('test', 'staging', 'production')`,
    ),
    // Area 8, F1 (0175), [R 12]: una sola produzione per progetto.
    uniqueIndex("project_environments_one_production_idx").on(table.projectId).where(sql`${table.kind} = 'production'`),
  ],
);

/**
 * File d'ambiente configurato per un REPOSITORY (es. ".env", ".env.local"): un
 * percorso relativo nel worktree in cui il worker materializza le variabili
 * cifrate prima della fase di fix/verifica. `path` è il percorso relativo del
 * file. Cancellato in cascata sia dal repository sia dall'ambiente (fase 8,
 * review fix Task 5 — questa frase è rimasta indietro dalla fase 8: parlava
 * ancora di "progetto", il paragrafo sotto dice già la cosa giusta).
 *
 * `environmentId` (fase 8): la chiave guadagna la dimensione AMBIENTE — non è
 * più "il .env del repository", è "il .env del repository IN QUELL'ambiente".
 * L'unique (repository, ambiente, path) vieta due file omonimi nello stesso
 * ambiente dello stesso repository, ma ammette lo stesso path in ambienti (o
 * repository) diversi — uno `staging/.env` e un `production/.env` con le
 * stesse chiavi e valori diversi sono il caso normale, non un conflitto.
 */
export const projectEnvFiles = pgTable(
  "project_env_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => projectEnvironments.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // Percorso univoco per repository E ambiente.
    uniqueIndex("project_env_files_repository_environment_path_unique").on(
      table.repositoryId,
      table.environmentId,
      table.path,
    ),
  ],
);

/**
 * Variabile d'ambiente di un file di progetto: `key` è il nome della variabile,
 * `valueEncrypted` è il valore cifrato AES-256-GCM (vedi secrets.ts), che non
 * esce mai in chiaro dall'API e viene decifrato solo dal worker al momento di
 * materializzare il file. Cancellata in cascata col file. L'unique (file_id,
 * key) vieta due variabili omonime nello stesso file, ma ammette la stessa key
 * in file diversi.
 */
export const projectEnvVars = pgTable(
  "project_env_vars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileId: uuid("file_id")
      .notNull()
      .references(() => projectEnvFiles.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    valueEncrypted: text("value_encrypted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // Nome variabile univoco per file.
    uniqueIndex("project_env_vars_file_id_key_unique").on(table.fileId, table.key),
  ],
);

/**
 * Una generazione di documentazione di un progetto: l'esecuzione (map-reduce
 * agentico) che produce l'insieme di pagine/chunk a partire da un commit. Lo
 * stato segue il ciclo pending→running→succeeded/failed. `commitSha` registra
 * il commit documentato (fase incrementale futura); `cost`/`stats` tracciano il
 * consumo aggregato. La generazione "corrente" del progetto è puntata da
 * projects.current_doc_generation_id (swap applicativo). Cascata col progetto.
 */
export const docGenerations = pgTable(
  "doc_generations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    status: docGenerationStatus("status").notNull().default("pending"),
    // Commit documentato da questa generazione; null finché il job non lo fissa.
    commitSha: text("commit_sha"),
    trigger: docGenerationTrigger("trigger").notNull().default("manual"),
    // Provider AI scelto per blindare la generazione; null = automatico (primo abilitato).
    pinnedProviderId: uuid("pinned_provider_id").references(() => aiProviders.id, {
      onDelete: "set null",
    }),
    // Modello AI usato per la generazione; null finché non avviata.
    model: text("model"),
    // Costo aggregato in USD della generazione. Nullable (stesso tipo di
    // agentRuns.costUsd): null finché non calcolato.
    cost: numeric("cost", { precision: 12, scale: 6 }),
    // Breakdown libero (per-modulo, token, durate) in jsonb.
    stats: jsonb("stats"),
    // PROJECT BRIEF del "documentarista": identità/attori/superfici/glossario/
    // invarianti/fatti riservati/journey/fonti (ProjectBrief di @stubwise/docs-engine).
    // Nullable: prodotto nel primo step dell'orientamento; se il run brief fallisce o
    // l'output non è parsabile resta null e la generazione prosegue senza brief. Tipo
    // libero (come `stats`): il db non dipende da docs-engine, il tipo vive lì.
    brief: jsonb("brief"),
    error: text("error"),
    // Pausa per limite di utilizzo del provider: la generazione resta viva (i
    // nodi tornano pending, il claim li salta) e il resume poller la rimette
    // running quando l'utilizzo si libera. Il worktree è in-memoria: un
    // riavvio del worker durante la pausa la fallisce (fail-on-restart,
    // rischio accettato dal design).
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pauseReason: text("pause_reason"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Le generazioni si elencano sempre per repository (storico, prune).
  (table) => [index("doc_generations_project_idx").on(table.repositoryId)],
);

/**
 * Coda di debounce per l'auto-aggiornamento docs ai push. Un solo job pending
 * per progetto (unique su `project_id`): il webhook fa upsert accumulando i
 * push ravvicinati invece di accodarne uno per ciascuno. `fromSha` è il commit
 * fino a cui la documentazione è ferma (base del diff), `toSha` la head
 * dell'ultimo push accumulato; un nuovo push aggiorna solo `toSha`/`notBefore`
 * lasciando `fromSha` invariato. `notBefore` è l'istante prima del quale il
 * poller del worker non reclama il job (finestra di debounce): ogni push lo
 * sposta in avanti, così il lavoro parte solo quando i push si fermano.
 */
export const docAutoUpdateJobs = pgTable(
  "doc_auto_update_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    // Commit da cui calcolare il diff: la documentazione è ferma qui.
    fromSha: text("from_sha").notNull(),
    // Head dell'ultimo push accumulato: la documentazione va portata fin qui.
    toSha: text("to_sha").notNull(),
    // Il poller del worker reclama il job solo quando questo istante è scaduto.
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  // Un solo job pending per repository: il webhook fa upsert su questo vincolo.
  (table) => [uniqueIndex("doc_auto_update_jobs_project_unique").on(table.repositoryId)],
);

export const prReviewStatus = pgEnum("pr_review_status", ["running", "completed", "failed"]);
export const prReviewVerdict = pgEnum("pr_review_verdict", ["approve", "request_changes"]);

/**
 * Coda di debounce dell'automazione PR Review (pattern doc_auto_update_jobs):
 * un solo job pending per (repository, PR). Il webhook fa upsert ad ogni
 * opened/synchronize aggiornando head e finestra; il poller del worker reclama
 * con DELETE...RETURNING quando `not_before` è scaduto. I metadati della PR
 * (titolo, corpo, branch) viaggiano nel job così il worker non deve richiamare
 * l'API del provider per costruire il prompt.
 */
export const prReviewJobs = pgTable(
  "pr_review_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    prNumber: integer("pr_number").notNull(),
    prUrl: text("pr_url").notNull(),
    prTitle: text("pr_title").notNull(),
    prBody: text("pr_body").notNull().default(""),
    sourceBranch: text("source_branch").notNull(),
    targetBranch: text("target_branch").notNull(),
    headSha: text("head_sha").notNull(),
    /**
     * La PR viene da un FORK? Dall'evento del webhook (0085). Null = non lo
     * sappiamo (accodata dal worker, o provider che non lo dice). Serve solo a
     * spegnere in anticipo «Fai correggere a Stubwise»: l'adozione lo
     * riverifica sempre dal provider.
     */
    fromFork: boolean("from_fork"),
    // Il poller reclama il job solo quando questo istante è scaduto (debounce).
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // Un solo pending per (repo, PR): il webhook fa upsert su questo vincolo.
    uniqueIndex("pr_review_jobs_repository_pr_unique").on(table.repositoryId, table.prNumber),
  ],
);

/**
 * Storico delle review eseguite: una riga per run. `ticketId` punta al ticket
 * di Stubwise che ospita l'analisi (quello esistente per le PR aperte dal fix,
 * o il ticket di tipo `review` creato per le PR esterne); set null se il ticket
 * viene eliminato (lo storico sopravvive). `lastActivityAt` è l'heartbeat per
 * il recovery delle righe `running` orfane (riavvio del worker a metà review),
 * che (dal task C10 del piano) guarda solo le righe PARTITE (`startedAt` non null).
 */
export const prReviews = pgTable(
  "pr_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    prNumber: integer("pr_number").notNull(),
    prUrl: text("pr_url").notNull(),
    prTitle: text("pr_title").notNull(),
    headSha: text("head_sha").notNull(),
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
    status: prReviewStatus("status").notNull().default("running"),
    verdict: prReviewVerdict("verdict"),
    // Analisi in markdown prodotta dall'agente (null finché running/failed).
    summary: text("summary"),
    // Riassunto "in breve" della PR per non-tecnici (fase 5), scritto nella
    // stessa transazione di `verdict`/`summary`. Null = review scartata dal cap
    // di costo o run di sintesi fallito.
    prSummary: text("pr_summary"),
    error: text("error"),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // La review ESISTE dal claim del poller (migrazione 0081): `running` con
    // `startedAt` null = reclamata e IN ATTESA nel serializer di progetto;
    // valorizzato = PARTITA (`runPrReview` lo scrive alla partenza). Il
    // recovery degli stantii chiude solo le partite; all'avvio del worker le
    // in attesa tornano in `pr_review_jobs`. Backfill `= created_at` sulle
    // righe storiche. Colonna e non valore dell'enum: niente `ALTER TYPE`.
    startedAt: timestamp("started_at", { withTimezone: true }),
    // Metadati del job che servono a riaccodare una riga in attesa al riavvio
    // (null sulle righe precedenti alla 0081, che non sono mai in attesa).
    prBody: text("pr_body"),
    sourceBranch: text("source_branch"),
    targetBranch: text("target_branch"),
    /** Copiato da `pr_review_jobs.from_fork` al claim (0085); null = non si sa. */
    fromFork: boolean("from_fork"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Area 8, F1 (0175): «Solo analisi» su questa PR (chi ha `prs.adopt`): nessuna correzione parte da sola. */
    analysisOnly: boolean("analysis_only").notNull().default(false),
    analysisOnlyBy: uuid("analysis_only_by").references(() => users.id, { onDelete: "set null" }),
    analysisOnlyAt: timestamp("analysis_only_at", { withTimezone: true }),
  },
  (table) => [
    // Lookup del ticket riusabile per le re-review della stessa PR.
    index("pr_reviews_repository_pr_idx").on(table.repositoryId, table.prNumber),
  ],
);

/**
 * Una CORREZIONE chiesta su una PR aperta da Stubwise (design
 * `2026-09-30-pr-correction-loop-design.md` §4): dalla review
 * (`trigger='review'`, il ciclo automatico), dal bottone sul ticket
 * (`stubwise`) o da "Request changes" sul provider (`provider`).
 *
 * `status` — `pending` (richiesta umana in attesa che finisca ciò che è in
 * volo), `queued` (ha un job non ancora terminale), `done` (il job è finito:
 * l'esito sta su `ai_jobs.status`), `cancelled` (PR chiusa). Gli indici unici
 * parziali garantiscono UNA `pending` e UNA `queued` per PR.
 *
 * Il job si trova da `ai_jobs.correction_id`: qui NON c'è un `ai_job_id`, per
 * non avere una FK circolare. `providerFeedback` è la fotografia dei commenti
 * della PR presa alla richiesta; `feedbackComplete` dice se quella fotografia
 * è stata letta DAVVERO dal provider — solo allora la correzione fa da taglio
 * per i commenti successivi (una lettura fallita non deve far saltare per
 * sempre i commenti mai letti).
 *
 * CHECK e non pgEnum: additiva, un solo batch (come `calendar_series.action`).
 */
export const prCorrections = pgTable(
  "pr_corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    prNumber: integer("pr_number").notNull(),
    trigger: text("trigger").$type<PrCorrectionTrigger>().notNull(),
    status: text("status")
      .$type<"pending" | "queued" | "done" | "cancelled">()
      .notNull()
      .default("queued"),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Login sulla piattaforma di chi ha premuto "Request changes" (anche se non è su Stubwise). */
    requestedByProviderLogin: text("requested_by_provider_login"),
    /** L'ultima review completata al momento della richiesta: entra nel prompt. */
    reviewId: uuid("review_id").references(() => prReviews.id, { onDelete: "set null" }),
    /** La nota del bottone "Chiedi modifiche". */
    note: text("note"),
    providerFeedback: jsonb("provider_feedback").$type<PrComment[]>(),
    /** Emendamento E1: true solo se `providerFeedback` è stata letta davvero dal provider. */
    feedbackComplete: boolean("feedback_complete").notNull().default(false),
    /**
     * Lotto 4 dei rimandi (0220): COME si è chiusa una correzione `done`.
     * `pushed` (il push c'è), `discarded` (il push è stato rifiutato: qualcuno
     * ha pushato sul branch nel frattempo; non conta nel tetto), `stopped`
     * (fermata prima del push). Null per le `cancelled` e per le righe di
     * prima della 0220 (la lettura ricade sulla derivazione dal job).
     */
    outcome: text("outcome").$type<"pushed" | "discarded" | "stopped">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("pr_corrections_repository_pr_created_at_idx").on(
      table.repositoryId,
      table.prNumber,
      table.createdAt,
    ),
    uniqueIndex("pr_corrections_pending_unique")
      .on(table.repositoryId, table.prNumber)
      .where(sql`status = 'pending'`),
    uniqueIndex("pr_corrections_queued_unique")
      .on(table.repositoryId, table.prNumber)
      .where(sql`status = 'queued'`),
    check("pr_corrections_trigger_chk", sql`"trigger" in ('review', 'stubwise', 'provider')`),
    check("pr_corrections_status_chk", sql`status in ('pending', 'queued', 'done', 'cancelled')`),
    check("pr_corrections_outcome_chk", sql`outcome is null or outcome in ('pushed', 'discarded', 'stopped')`),
  ],
);

/**
 * Una pagina di documentazione: nodo dell'albero (technical/functional/manual).
 * Le pagine autogenerate appartengono a una `generationId` e vengono sostituite
 * a ogni rigenerazione; le pagine `isManual` hanno `generationId` null e
 * sopravvivono alle rigenerazioni (curate a mano). `parentId` modella la
 * gerarchia (soft, niente FK self per ordine in migrazione); `searchTsv` è il
 * vettore full-text generato da titolo+corpo.
 *
 * UNICITÀ slug: gli slug autogenerati sono DETERMINISTICI (`overview`,
 * `capabilities`, baseSlug del modulo) e si ripetono identici a ogni
 * rigenerazione. Un'unicità (project_id, slug) collidereberbe alla 2ª
 * generazione (le pagine della precedente coesistono fino al prune). Quindi:
 *  - pagine AUTOGENERATE: unique (generation_id, slug) — ogni generazione porta
 *    i suoi slug, generazioni diverse possono condividerli;
 *  - pagine MANUALI (generation_id null): unique parziale (project_id, slug)
 *    WHERE generation_id IS NULL — restano uniche per progetto.
 */
export const docPages = pgTable(
  "doc_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    // Generazione di appartenenza; null per le pagine manuali (non rigenerate).
    // Cascata: una generazione rimossa porta via le sue pagine autogenerate.
    generationId: uuid("generation_id").references(() => docGenerations.id, {
      onDelete: "cascade",
    }),
    kind: docPageKind("kind").notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    // Genitore nell'albero; soft (niente FK self) per evitare ordini in migrazione.
    parentId: uuid("parent_id"),
    position: integer("position").notNull().default(0),
    // Path del sorgente documentato (modulo/file); null per overview/manuali.
    sourcePath: text("source_path"),
    body: text("body").notNull().default(""),
    // Cross-link risolti a fine generazione: [{type,slug,title}] raggruppabili
    // per type (implements/implemented_by/related). Null finché non calcolati.
    links: jsonb("links"),
    isManual: boolean("is_manual").notNull().default(false),
    // Contatore visualizzazioni (increment fire-and-forget all'apertura pagina).
    viewCount: integer("view_count").notNull().default(0),
    // Solo per kind="releases": true se la release è "significativa" (calcolata dal
    // worker via parseReleaseNotes). Null per le pagine non-release. Sostituisce il
    // prefisso "[minore]" nel titolo come segnale filtrabile.
    significant: boolean("significant"),
    // Autore della pagina manuale; null per le autogenerate o autore eliminato.
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Vettore full-text generato (stored) da titolo + corpo: alimenta la ricerca
    // testuale via `@@ websearch_to_tsquery`. Sola lettura per l'applicazione.
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      (): SQL =>
        sql`to_tsvector('english', coalesce(${docPages.title}, '') || ' ' || coalesce(${docPages.body}, ''))`,
    ),
  },
  (table) => [
    index("doc_pages_project_idx").on(table.repositoryId),
    index("doc_pages_generation_idx").on(table.generationId),
    // Slug univoco per generazione (pagine autogenerate): generazioni diverse
    // condividono gli stessi slug deterministici, ma una generazione non può
    // avere due pagine con lo stesso slug.
    uniqueIndex("doc_pages_generation_slug_unique").on(table.generationId, table.slug),
    // Slug univoco per repository SOLO tra le pagine manuali (generation_id null):
    // indice parziale, non collide con gli slug autogenerati.
    uniqueIndex("doc_pages_manual_slug_unique")
      .on(table.repositoryId, table.slug)
      .where(sql`generation_id IS NULL`),
    // Ricerca full-text sul vettore generato.
    index("doc_pages_search_tsv_idx").using("gin", table.searchTsv),
  ],
);

/**
 * I codici `<PRJ>-D<n>` delle pagine Docs (0142, area 5 fetta 1): uno per
 * (repository, slug), numerato per progetto e mai riusato, stabile alle
 * rigenerazioni. Li dà il trigger `doc_pages_code` a ogni pagina nuova (non
 * alle note di rilascio). Le citazioni `doc` della Chat puntano a questa riga.
 */
export const docPageCodes = pgTable(
  "doc_page_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    // Area 11, F1 (D-9 = a, 0202): una riga è di un repository (repository e
    // slug insieme) o di una pagina di prodotto (né repository né slug). Il
    // riferimento alla pagina si azzera quando la pagina se ne va: il numero
    // resta preso.
    repositoryId: uuid("repository_id").references(() => repositories.id, { onDelete: "cascade" }),
    slug: text("slug"),
    productPageId: uuid("product_page_id").references((): AnyPgColumn => productPages.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("doc_page_codes_project_number_idx").on(table.projectId, table.number),
    uniqueIndex("doc_page_codes_repository_slug_idx").on(table.repositoryId, table.slug),
    uniqueIndex("doc_page_codes_product_page_idx").on(table.productPageId).where(sql`product_page_id IS NOT NULL`),
    check(
      "doc_page_codes_owner_chk",
      sql`(repository_id IS NULL) = (slug IS NULL) AND NOT (repository_id IS NOT NULL AND product_page_id IS NOT NULL)`,
    ),
  ],
);

/**
 * Area 11, F1 — la documentazione di prodotto (0202). Una pagina dello spazio
 * Product di un progetto: il corpo è un documento a blocchi (`blocks`, D-11 =
 * a) che si scrive SOLO a operazioni (`applyBlockOps` di `@stubwise/shared`,
 * sotto un `FOR UPDATE` della riga); gli id dei blocchi già dati stanno in
 * `product_page_block_ids` e non si riusano mai. Il codice `-D` sta in `doc_page_codes` (trigger
 * `product_pages_code`).
 */
export const productPages = pgTable(
  "product_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // NO ACTION, non RESTRICT: una pagina con figlie non si elimina, ma un progetto che se ne va porta via tutte le sue pagine in cascata (il controllo a fine istruzione).
    parentId: uuid("parent_id").references((): AnyPgColumn => productPages.id),
    order: integer("order").notNull().default(0),
    title: text("title").notNull(),
    blocks: jsonb("blocks").$type<unknown[]>().notNull().default([]),
    /** La sequenza delle revisioni della pagina (`seq`/`last_seq`, il `baseSeq` del client). */
    revSeq: integer("rev_seq").notNull().default(0),
    /** Area 11, F3 (0207): titolo e testo semplice già piegati da `productSearchText`, per la ricerca per testo. */
    searchText: text("search_text").notNull().default(""),
    /** Area 11, F3: l'`updated_at` della versione che ha i chunk di adesso (`product_page_chunks`); null = mai fatti. */
    embeddedAt: timestamp("embedded_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("product_pages_tree_idx").on(table.projectId, table.parentId, table.order),
    check("product_pages_not_own_parent_chk", sql`parent_id IS NULL OR parent_id <> id`),
  ],
);

/**
 * Le revisioni di una pagina di prodotto (F1, la regola del prototipo
 * `recordRevision`): una scrittura dell'editor si UNISCE all'ultima revisione
 * della pagina se è della stessa persona e della stessa sessione
 * (`last_seq` cresce), altrimenti ne apre una nuova. `seq` e `last_seq`
 * vengono da `product_pages.rev_seq`: il client manda l'ultimo che ha visto
 * (`baseSeq`). `title` e `parent` (prima e dopo) per `rename` e `move`.
 * `kind` si allarga in F5 (le modifiche di Claude, «Undo»).
 */
export const productPageRevisions = pgTable(
  "product_page_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    sessionId: text("session_id"),
    seq: integer("seq").notNull(),
    lastSeq: integer("last_seq").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    kind: text("kind").$type<"create" | "edit" | "rename" | "move" | "undo" | "claude" | "first_version">().notNull().default("edit"),
    undoOf: uuid("undo_of").references((): AnyPgColumn => productPageRevisions.id, { onDelete: "set null" }),
    changes: jsonb("changes").$type<unknown[]>().notNull().default([]),
    title: jsonb("title").$type<{ before: string; after: string } | null>(),
    parent: jsonb("parent").$type<{ beforeId: string | null; afterId: string | null } | null>(),
    /** F5 (0210): la fonte di una revisione di Claude. */
    sourceKind: text("source_kind").$type<"email" | "meeting" | "decision" | "task" | "release">(),
    sourceId: uuid("source_id"),
    /** F5: `claude` = scritta da Claude, per conto di `on_behalf_of` (il titolare della fonte). */
    via: text("via").$type<"claude">(),
    onBehalfOf: uuid("on_behalf_of").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("product_page_revisions_page_seq_idx").on(table.pageId, table.lastSeq),
    check("product_page_revisions_kind_chk", sql`kind in ('create', 'edit', 'rename', 'move', 'undo', 'claude', 'first_version')`),
    check("product_page_revisions_via_chk", sql`via IS NULL OR via = 'claude'`),
    check("product_page_revisions_claude_source_chk", sql`kind <> 'claude' OR (source_kind IS NOT NULL AND source_id IS NOT NULL AND via = 'claude')`),
  ],
);

/**
 * Gli id (blocco, riga, cella) già dati in una pagina di prodotto (F1): li
 * genera il client (`blk-<uuid>`, il prototipo), e un id non torna per un
 * blocco diverso, salvo ⌘Z della revisione che l'ha tolto (review di F1, I4).
 */
export const productPageBlockIds = pgTable(
  "product_page_block_ids",
  {
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
  },
  (table) => [primaryKey({ name: "product_page_block_ids_pk", columns: [table.pageId, table.blockId] })],
);

/** Chi segue una pagina di prodotto (F1; i destinatari delle card della doc da F2/F5). */
export const productPageFollows = pgTable(
  "product_page_follows",
  {
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "product_page_follows_pk", columns: [table.pageId, table.userId] })],
);

/**
 * Le immagini caricate in una pagina di prodotto (F1, D-3 = a): l'oggetto
 * sta nell'archiviazione d'istanza; il blocco tiene `product-image:<id>`.
 * L'eliminazione di un progetto ne toglie le chiavi (`storageKeysOfProject`).
 */
export const productPageImages = pgTable("product_page_images", {
  id: uuid("id").primaryKey().defaultRandom(),
  pageId: uuid("page_id")
    .notNull()
    .references(() => productPages.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  storageKey: text("storage_key").notNull().unique(),
  mime: text("mime").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Area 11, F5 (0210): la coda del lavoro di Claude sulla doc di prodotto. La
 * riempiono i trigger delle fonti (una task chiusa, una decisione, un
 * rilascio, una riunione col documento pronto, una proposta della posta di un
 * messaggio ammesso), solo per i progetti che hanno una pagina di prodotto, e
 * una fonte una volta sola per progetto (`product_doc_jobs_source_unique`). La
 * prende il worker sotto il serializer per progetto.
 */
export const productDocJobs = pgTable(
  "product_doc_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** F6 (0214): anche `first_version`, la prima versione di uno spazio (`source_id` = la sua riga). */
    sourceKind: text("source_kind").$type<"email" | "meeting" | "decision" | "task" | "release" | "first_version" | "wireframe" | "page_update">().notNull(),
    /**
     * Chiesto a mano da chi ha `plans.approve` (0223, D-7.1): scavalca il
     * budget del mese finito, come `ai_jobs.manual_trigger`.
     */
    budgetBypass: boolean("budget_bypass").notNull().default(false),
    sourceId: uuid("source_id").notNull(),
    status: text("status").$type<"queued" | "running" | "held" | "done" | "failed">().notNull().default("queued"),
    heldReason: text("held_reason").$type<"limit" | "budget" | "section_busy" | "paused">(),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** 0213 (revisione di F5): i fatti del modello, una volta sola; un lavoro ripreso non lo richiama. */
    facts: jsonb("facts").$type<unknown[]>(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    /** 0213: le pagine già scritte, nella transazione dello scrittore. */
    pagesDone: uuid("pages_done").array().notNull().default(sql`'{}'::uuid[]`),
    /** 0213: un lavoro rimesso in coda aspetta fino a qui. */
    notBefore: timestamp("not_before", { withTimezone: true }),
    /** 0213: l'ultima sosta, che resta finché il lavoro non finisce (la riga «Claude riprende quando…»). */
    lastHeldReason: text("last_held_reason").$type<"limit" | "budget" | "section_busy" | "paused">(),
  },
  (table) => [
    uniqueIndex("product_doc_jobs_source_unique").on(table.projectId, table.sourceKind, table.sourceId),
    index("product_doc_jobs_queued_idx").on(table.createdAt).where(sql`status = 'queued'`),
    check("product_doc_jobs_source_kind_chk", sql`source_kind in ('email', 'meeting', 'decision', 'task', 'release', 'first_version', 'wireframe', 'page_update')`),
    check("product_doc_jobs_status_chk", sql`status in ('queued', 'running', 'held', 'done', 'failed')`),
    check("product_doc_jobs_held_chk", sql`(status = 'held') = (held_reason IS NOT NULL)`),
    check("product_doc_jobs_held_reason_chk", sql`held_reason IS NULL OR held_reason in ('limit', 'budget', 'section_busy', 'paused')`),
    check("product_doc_jobs_last_held_reason_chk", sql`last_held_reason IS NULL OR last_held_reason in ('limit', 'budget', 'section_busy', 'paused')`),
  ],
);

/**
 * Area 11, F6 (0214): la prima versione di Claude in uno spazio Product vuoto,
 * una viva (`writing`) per progetto. Le fonti sono riferimenti, lette con la
 * visibilità di chi l'ha chiesta; il testo incollato sta in `pasted_text` solo
 * finché il lavoro non l'ha letto. `plan` = le pagine (titolo, profondità),
 * `draft` = i blocchi del modello, `written` = le pagine create con la loro
 * revisione `first_version`, nell'ordine di `plan`.
 */
export const productFirstVersions = pgTable(
  "product_first_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    startedBy: uuid("started_by").references(() => users.id, { onDelete: "set null" }),
    sources: jsonb("sources").$type<unknown[]>().notNull(),
    pastedText: text("pasted_text"),
    status: text("status").$type<"writing" | "done" | "undone">().notNull().default("writing"),
    interrupted: boolean("interrupted").notNull().default(false),
    stopRequested: boolean("stop_requested").notNull().default(false),
    plan: jsonb("plan").$type<{ title: string; depth: number }[]>().notNull().default(sql`'[]'::jsonb`),
    draft: jsonb("draft").$type<unknown[]>(),
    written: jsonb("written").$type<{ pageId: string; revisionId: string }[]>().notNull().default(sql`'[]'::jsonb`),
    acceptedPageIds: uuid("accepted_page_ids").array().notNull().default(sql`'{}'::uuid[]`),
    undoneBy: uuid("undone_by").references(() => users.id, { onDelete: "set null" }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("product_first_versions_project_idx").on(table.projectId, table.createdAt),
    uniqueIndex("product_first_versions_writing_unique").on(table.projectId).where(sql`status = 'writing'`),
    check("product_first_versions_status_chk", sql`status in ('writing', 'done', 'undone')`),
  ],
);

/**
 * Area 11, F6 (0215): una bozza di schermata. Il blocco `wireframe` della
 * pagina la nomina (`wireframeId`) e sceglie una variante (`variant`, indice
 * in `variants`). Lo SVG è già RIPULITO (`sanitizeWireframeSvg`). `drawing` =
 * il modello sta disegnando (la prima volta, o una variante nuova).
 */
export const productWireframes = pgTable(
  "product_wireframes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    status: text("status").$type<"drawing" | "ready" | "failed">().notNull().default("drawing"),
    variants: jsonb("variants").$type<{ svg: string }[]>().notNull().default(sql`'[]'::jsonb`),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("product_wireframes_page_idx").on(table.pageId), check("product_wireframes_status_chk", sql`status in ('drawing', 'ready', 'failed')`)],
);

/**
 * Area 11, F6 (0216): la pagina (e la frase) da cui nasce una richiesta, una
 * riga per lavoro d'intake (la richiesta è `backlog_jobs.result_item_id`).
 * `anchorId` null = la frase non c'era più: l'origine resta sulla pagina.
 */
export const productRequestOrigins = pgTable(
  "product_request_origins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    anchorId: text("anchor_id"),
    questionId: uuid("question_id").references((): AnyPgColumn => productComments.id, { onDelete: "set null" }),
    intakeJobId: uuid("intake_job_id")
      .notNull()
      .references((): AnyPgColumn => backlogJobs.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("product_request_origins_job_key").on(table.intakeJobId), index("product_request_origins_page_anchor_idx").on(table.pageId, table.anchorId)],
);

/**
 * Area 11, F6, Task 4 (0217): «aggiorna <pagina> da questa email», chiesto da
 * una persona (la voce `updateProductPage`). Il lavoro della coda della doc è
 * `page_update` con `source_id` = questa riga; una viva per pagina e fonte.
 */
export const productPageUpdates = pgTable(
  "product_page_updates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    sourceKind: text("source_kind").$type<"email" | "meeting">().notNull(),
    sourceId: uuid("source_id").notNull(),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("product_page_updates_live_key").on(table.pageId, table.sourceKind, table.sourceId).where(sql`finished_at IS NULL`),
    check("product_page_updates_source_kind_chk", sql`source_kind in ('email', 'meeting')`),
  ],
);

/** Area 11, F5 (0210): i segni di Claude, uno per ancora di una revisione `claude`. */
export const productClaudeMarks = pgTable(
  "product_claude_marks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => productPageRevisions.id, { onDelete: "cascade" }),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    anchorId: text("anchor_id").notNull(),
    sourceKind: text("source_kind").$type<"email" | "meeting" | "decision" | "task" | "release">().notNull(),
    sourceId: uuid("source_id").notNull(),
    status: text("status").$type<"open" | "looks_good" | "undone">().notNull().default("open"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("product_claude_marks_page_idx").on(table.pageId), index("product_claude_marks_revision_idx").on(table.revisionId), check("product_claude_marks_status_chk", sql`status in ('open', 'looks_good', 'undone')`)],
);

/**
 * Le sezioni prese di una pagina di prodotto (area 11, F4): chi ci sta
 * scrivendo, fino a quando. In tabella e non in memoria perché la deve vedere
 * anche il worker (F5: Claude aspetta chi scrive nella stessa sezione). La
 * rinnova il battito di chi scrive e scade da sola (`expires_at`). La sezione
 * è `sectionKeyOf` di shared (`top` = in cima). Presenza e cursori invece
 * stanno nella memoria del server, mai qui.
 */
export const productSectionHolds = pgTable(
  "product_section_holds",
  {
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    sectionId: text("section_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ name: "product_section_holds_pk", columns: [table.pageId, table.sectionId] })],
);

/**
 * I passaggi di una pagina di prodotto con l'embedding (area 11, F3), con lo
 * stesso chunking e lo stesso embedder dei Docs (bge-m3, 1024). Una tabella a
 * parte da `doc_chunks`, che è legata ai repository: la ricerca e la chat dei
 * Docs le uniscono. Li scrive il poller del server (`product-embed.ts`).
 */
export const productPageChunks = pgTable(
  "product_page_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    heading: text("heading"),
    content: text("content").notNull(),
    embedding: vector(1024),
    tokenCount: integer("token_count"),
  },
  (table) => [
    index("product_page_chunks_page_idx").on(table.pageId),
    index("product_page_chunks_project_idx").on(table.projectId),
    index("product_page_chunks_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ],
);

/**
 * I commenti di una pagina di prodotto (area 11, F2): ancorati a un blocco o a
 * una cella (`anchor_id`), con la frase che si guardava (`quote`, una riga,
 * ≤ 200, mai riscritta). Una risposta sta sotto una radice (`reply_to_id`),
 * mai sotto un'altra risposta. «Frase eliminata» NON è una colonna: si deriva
 * dai blocchi di adesso. Un commento eliminato non ha più testo (CHECK, come
 * `comments` dei ticket). La lunghezza della frase la tiene `cleanQuote`
 * (server), non una CHECK: in un database SQL_ASCII `char_length` conta i byte.
 */
export const productComments = pgTable(
  "product_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => productPages.id, { onDelete: "cascade" }),
    anchorId: text("anchor_id").notNull(),
    /** Review di F2 (M4, 0205): l'ancora di prima di un `merge`, per rimetterci il filo col ⌘Z; null = dov'è nato. */
    originalAnchorId: text("original_anchor_id"),
    quote: text("quote").notNull(),
    replyToId: uuid("reply_to_id").references((): AnyPgColumn => productComments.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Chi il testo menzionava e leggeva i Docs del progetto quando è stato scritto; mai chi scrive. */
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** F5 (0210): la parte di domanda di un commento di Claude (`productQuestionSchema`), e la sua risposta, una sola. */
    question: jsonb("question").$type<Record<string, unknown>>(),
    answer: jsonb("answer").$type<Record<string, unknown>>(),
    /** 0218: la chiave del client (un «Retry» dopo una risposta persa dà lo stesso commento); una per autore. */
    clientId: uuid("client_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("product_comments_page_idx").on(table.pageId, table.createdAt),
    uniqueIndex("product_comments_client_id_idx").on(table.authorId, table.clientId).where(sql`${table.clientId} IS NOT NULL`),
    check("product_comments_answer_chk", sql`answer IS NULL OR question IS NOT NULL`),
    check("product_comments_deleted_body_empty_chk", sql`deleted_at IS NULL OR body = ''`),
  ],
);

/**
 * Chunk di una pagina di documentazione con il suo embedding (pgvector, 1024
 * dim / bge-m3): alimenta la ricerca semantica e il retrieval della chat RAG.
 * `metadata` jsonb porta heading di provenienza e simili. L'indice HNSW
 * sull'embedding NON è generabile da drizzle: vive a mano nella migrazione.
 */
export const docChunks = pgTable(
  "doc_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => docPages.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    // Generazione di appartenenza; null per chunk di pagine manuali. Cascata.
    generationId: uuid("generation_id").references(() => docGenerations.id, {
      onDelete: "cascade",
    }),
    content: text("content").notNull(),
    embedding: vector(1024),
    metadata: jsonb("metadata"),
    tokenCount: integer("token_count"),
  },
  (table) => [
    // I chunk si filtrano sempre per repository nel retrieval (per-repo v1).
    index("doc_chunks_project_idx").on(table.repositoryId),
    // Il retrieval filtra per (repository, generazione corrente) prima
    // dell'ordinamento <=>: l'HNSW non può portare questa uguaglianza, serve
    // un btree dedicato.
    index("doc_chunks_project_generation_idx").on(table.repositoryId, table.generationId),
  ],
);

/**
 * Job di doc-generation (project-scoped): coda dedicata con claim/loop propri
 * (riusa i pattern di ai_jobs ma non li tocca, per preservare l'invariante
 * staleness). `lastActivityAt` è l'heartbeat per il recupero dei job orfani.
 * `generationId` collega il job alla generazione che produce (set null: il job
 * sopravvive alla rimozione della generazione).
 */
export const docGenerationJobs = pgTable(
  "doc_generation_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    generationId: uuid("generation_id").references(() => docGenerations.id, {
      onDelete: "set null",
    }),
    status: docJobStatus("status").notNull().default("queued"),
    trigger: docGenerationTrigger("trigger").notNull().default("manual"),
    log: text("log").notNull().default(""),
    error: text("error"),
    // Motivo dell'ultimo `held`: SOLO `limit` viene riaccodato automaticamente
    // dal resume poller; budget/gate restano decisioni umane. Null per gli
    // held storici (mai riaccodati: conservativo).
    heldReason: heldReason("held_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // Heartbeat del worker: base del recupero dei job orfani (requeueStale).
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Claim del worker: il job in coda più vecchio (FOR UPDATE SKIP LOCKED,
    // ordinato per created_at). Indice parziale come ai_jobs: resta minuscolo
    // perché copre solo i job ancora in stato "queued".
    index("doc_generation_jobs_queued_created_at_idx")
      .on(table.createdAt)
      .where(sql`status = 'queued'`),
    // Lookup dei job di un repository (storico, serializzazione per-repository).
    index("doc_generation_jobs_project_idx").on(table.repositoryId),
  ],
);

/**
 * Nodo del DAG di documentazione ricorsivo. Modella sia i rami (radici
 * technical/functional e nodi intermedi) sia le foglie del grafo durabile usato
 * dal motore: explore e synthesize sono job claimabili distinti che fanno
 * progredire lo `status`. `parentId` è una self-ref soft (radici = null, niente
 * FK per evitare ordini in migrazione); `pendingChildren` è il contatore del
 * join atomico (decrementato dai figli completati). `links` porta i cross-link
 * (implements/implemented_by/related) risolti a fine generazione.
 */
export const docNodes = pgTable(
  "doc_nodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    generationId: uuid("generation_id")
      .notNull()
      .references(() => docGenerations.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    // Genitore nel DAG; soft self-ref (radici = null), niente FK per ordine.
    parentId: uuid("parent_id"),
    tree: docTree("tree").notNull(),
    status: docNodeStatus("status").notNull().default("pending"),
    // Contatore del join atomico: figli ancora non completati.
    pendingChildren: integer("pending_children").notNull().default(0),
    depth: integer("depth").notNull().default(0),
    position: integer("position").notNull().default(0),
    // Riferimento all'unità documentata: path (tecnico) o nome capability.
    unitRef: text("unit_ref"),
    title: text("title").notNull().default(""),
    slug: text("slug").notNull().default(""),
    sourcePaths: jsonb("source_paths").notNull().default([]),
    body: text("body").notNull().default(""),
    // Cross-link risolti a fine generazione: [{type,slug,title}]. Null finché non calcolati.
    links: jsonb("links"),
    error: text("error"),
    cost: numeric("cost", { precision: 12, scale: 6 }),
    // Heartbeat del nodo: base del recupero dei nodi orfani (requeueStaleNodes).
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    // I nodi si elencano e finalizzano sempre per generazione.
    index("doc_nodes_generation_idx").on(table.generationId),
    // Join atomico: lookup dei figli di un padre.
    index("doc_nodes_parent_idx").on(table.parentId),
    // Claim del worker: nodi processabili (pending/ready_to_synthesize),
    // oldest-first (FOR UPDATE SKIP LOCKED su status, ordinato per created_at).
    index("doc_nodes_claimable_idx").on(table.status, table.createdAt),
  ],
);

/**
 * Sessione di chat RAG sulla documentazione, di un utente. Raggruppa i messaggi.
 *
 * Scope a DUE livelli (Fase 2 multi-repo): una sessione è *o* repository-level
 * (`repository_id` valorizzato, `project_id` NULL) *o* project-level
 * (`project_id` valorizzato, `repository_id` NULL) — la chat di progetto recupera
 * cross-repo dai repo del gruppo. Il CHECK `doc_chat_sessions_scope_chk` impone
 * l'XOR (esattamente uno dei due valorizzato). Le righe pre-Fase 2 sono tutte
 * repo-level e lo soddisfano già. Cascata col repository/progetto e con l'utente.
 */
export const docChatSessions = pgTable(
  "doc_chat_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Nullable: valorizzato per le sessioni repo-level, NULL per quelle di progetto.
    repositoryId: uuid("repository_id").references(() => repositories.id, { onDelete: "cascade" }),
    // Nullable: valorizzato per le sessioni project-level, NULL per quelle repo-level.
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Le sessioni repo-level si elencano per repository.
    index("doc_chat_sessions_project_idx").on(table.repositoryId),
    // Le sessioni project-level si elencano per progetto.
    index("doc_chat_sessions_project_id_idx").on(table.projectId),
    // XOR: esattamente uno tra repository_id e project_id valorizzato.
    check(
      "doc_chat_sessions_scope_chk",
      sql`("repository_id" IS NOT NULL) <> ("project_id" IS NOT NULL)`,
    ),
  ],
);

/**
 * Messaggio di una sessione di chat RAG: `role` "user" | "assistant",
 * `citations` jsonb porta i riferimenti ai chunk/pagine usati nella risposta.
 * Cascata con la sessione.
 */
export const docChatMessages = pgTable(
  "doc_chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => docChatSessions.id, { onDelete: "cascade" }),
    // "user" | "assistant": registro libero (non enum) per estensibilità futura.
    role: text("role").notNull(),
    content: text("content").notNull(),
    citations: jsonb("citations"),
    /**
     * Area 11, F3 (0208, 46): le pagine di prodotto date al modello per questa
     * risposta, SOLO gli id: titolo e codice si rileggono a ogni riapertura con
     * la visibilità di adesso (una pagina che chi guarda non vede più non esce).
     */
    productSources: jsonb("product_sources").$type<{ pageId: string }[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // I messaggi si caricano sempre per sessione, in ordine cronologico.
  (table) => [index("doc_chat_messages_session_idx").on(table.sessionId)],
);

/**
 * Cronologia UNIFICATA di ricerca (spotlight globale Cmd/K): i risultati
 * cliccati da un utente, poliformi (ticket/progetto/repository/pagina doc),
 * denormalizzati (title/subtitle/route) per il render diretto senza join. Una
 * riga per (utente, tipo, entityId): l'upsert aggiorna `clickedAt` e i campi
 * denormalizzati a ogni click; oltre le N più recenti per utente si potano.
 * `repositoryId` è valorizzato per le voci Docs (filtra i recenti in scope
 * "questa documentazione"), null per gli altri tipi. Generalizza la vecchia
 * la vecchia `doc_search_history` (migrazione 0036, dati Docs preservati come type='doc').
 * Cascata con l'utente; il repository eliminato azzera `repositoryId` (set null).
 */
export const searchHistory = pgTable(
  "search_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: searchEntity("type").notNull(),
    // Id dell'entità nel suo dominio: id del ticket/progetto/repo, oppure
    // `repositoryId:slug` per una pagina doc (una doc è identificata da repo+slug).
    entityId: text("entity_id").notNull(),
    title: text("title").notNull(),
    // Contesto secondario denormalizzato: progetto del ticket, kind della pagina,
    // ecc. Null quando non applicabile.
    subtitle: text("subtitle"),
    // Route verso cui navigare al click sul recente (già risolta lato client).
    route: text("route").notNull(),
    // Repository d'appartenenza per le voci Docs (filtro in scope); null per
    // ticket/progetti/repository. Set null se il repository viene eliminato.
    repositoryId: uuid("repository_id").references(() => repositories.id, {
      onDelete: "set null",
    }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Una sola voce per (utente, tipo, entità): target dell'upsert.
    uniqueIndex("search_history_user_type_entity_unique").on(
      table.userId,
      table.type,
      table.entityId,
    ),
    // Cronologia recente globale di un utente: i click più nuovi prima.
    index("search_history_recent_idx").on(table.userId, table.clickedAt.desc()),
    // Cronologia recente in scope Docs (per repository): i click più nuovi prima.
    index("search_history_repo_recent_idx").on(
      table.userId,
      table.repositoryId,
      table.clickedAt.desc(),
    ),
  ],
);

/**
 * Widget di assistenza embeddabile: N per progetto (molti a uno), ciascuno con
 * la propria `key` univoca (identifica il widget nella superficie pubblica e
 * negli snippet di embed). Governa aspetto e comportamento del widget sul sito
 * del cliente: `enabled` accende la superficie pubblica, `enabled_repository_ids`
 * restringe il retrieval RAG ai soli repo scelti (jsonb array di uuid; vuoto =
 * chat disabilitata, nessun repo esposto); gli altri campi sono presentazione
 * (titolo, messaggio di benvenuto, colore accento, lingua). `daily_message_cap`
 * e `daily_ticket_cap` (null = vale il default d'istanza dalle env
 * WIDGET_DAILY_MESSAGE_CAP/WIDGET_DAILY_TICKET_CAP) mettono un tetto giornaliero
 * per-widget. Cascata col progetto.
 */
export const widgets = pgTable(
  "widgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    key: text("key").notNull().unique(),
    enabled: boolean("enabled").notNull().default(false),
    enabledRepositoryIds: jsonb("enabled_repository_ids").$type<string[]>().notNull().default([]),
    title: text("title").notNull().default("Assistenza"),
    welcomeMessage: text("welcome_message").notNull().default("Ciao! Come posso aiutarti?"),
    /** Istruzioni aggiuntive dell'admin iniettate nel system prompt della chat; "" = nessuna. */
    instructions: text("instructions").notNull().default(""),
    accentColor: text("accent_color").notNull().default("#22c55e"),
    language: text("language").notNull().default("it"),
    dailyMessageCap: integer("daily_message_cap"),
    dailyTicketCap: integer("daily_ticket_cap"),
    // Raffinamento opzionale di `enabled_repository_ids`: per i repo che hanno
    // un'entry qui, la ricerca passa solo ciò che matcha `paths` (prefissi su
    // `sourcePath`), `slugs` o `kinds` (interi gruppi doc_page_kind, semantica
    // viva); fail-closed (entry con tutte e tre vuote = niente passa). Le chiavi
    // sono `repositoryId`. I repo senza entry restano interamente esposti.
    // `kinds` è OPZIONALE nel tipo: le righe già salvate NON lo hanno (nessuna
    // migrazione, jsonb) — il codice deve trattarne l'assenza come `[]`.
    repositoryFilters: jsonb("repository_filters")
      .$type<Record<string, { paths: string[]; slugs: string[]; kinds?: string[] }>>()
      .notNull()
      .default({}),
    /**
     * Area 8, F3 (0179, S16): i siti ammessi (`https://host[:porta]`). Vuoto =
     * qualunque sito (i widget installati prima); pieno = le rotte pubbliche
     * rifiutano un'`Origin` assente o fuori elenco.
     */
    allowedOrigins: text("allowed_origins").array().notNull().default(sql`'{}'::text[]`),
    // Area 8, «L'API per i siti» (0184): il segreto con cui il sito firma
    // l'identità dei suoi clienti (JWT HS256), cifrato con la chiave
    // d'istanza; null = nessun segreto. Non esce MAI da una lettura.
    identitySecretEncrypted: text("identity_secret_encrypted"),
    identitySecretRotatedAt: timestamp("identity_secret_rotated_at", { withTimezone: true }),
    /** Solo clienti verificati: la chat senza un token valido è rifiutata. */
    identityRequired: boolean("identity_required").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Elenco dei widget di un progetto.
  (t) => [index("widgets_project_idx").on(t.projectId)],
);

/**
 * Conversazione di un utente esterno (visitatore del sito ospite) col widget di
 * un progetto. L'identità è *dichiarata* dal sito ospite, non autenticata:
 * `external_user_id` è obbligatorio, email/nome opzionali. `last_message_at`
 * ordina l'elenco delle conversazioni (lato viewer interno). Cascata col progetto.
 */
export const widgetConversations = pgTable(
  "widget_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    externalUserId: text("external_user_id").notNull(),
    externalUserEmail: text("external_user_email"),
    externalUserName: text("external_user_name"),
    // Widget da cui è nata la conversazione. SET NULL alla cancellazione del
    // widget: lo storico resta consultabile come "widget eliminato".
    widgetId: uuid("widget_id").references(() => widgets.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Area 8, F3 (0179): il numero per progetto del codice `<PRJ>-S<n>`, dato
     * dal trigger all'insert (un valore passato è ignorato).
     */
    number: integer("number").notNull().default(sql`NULL`),
    /** Il canale: il widget, o il server MCP in modalità collaboratore. */
    channel: text("channel").$type<"widget" | "mcp">().notNull().default("widget"),
    /** Il canale `mcp`: il job d'intake della richiesta con cui la conversazione è arrivata. */
    intakeJobId: uuid("intake_job_id").references((): AnyPgColumn => backlogJobs.id, { onDelete: "set null" }),
    /**
     * Il giudizio sul triage senza esito: il controllo del worker dopo il
     * silenzio (`triageOutcomeByUserId` null) o una persona con «Non
     * conclusa». Vale finché non arriva un messaggio del cliente più recente.
     */
    triageOutcome: text("triage_outcome").$type<"concluded" | "not_concluded">(),
    triageOutcomeAt: timestamp("triage_outcome_at", { withTimezone: true }),
    triageOutcomeByUserId: uuid("triage_outcome_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** L'ultimo controllo del worker: uno per silenzio. */
    triageCheckedAt: timestamp("triage_checked_at", { withTimezone: true }),
    /**
     * La conversazione che ha preso il posto di questa dopo la chiusura (un
     * esito): un messaggio del cliente su una chiusa va lì (F3, S17).
     */
    continuedInId: uuid("continued_in_id").references((): AnyPgColumn => widgetConversations.id, { onDelete: "set null" }),
    /** Area 8, «L'API per i siti» (0184): aperta con un token d'identità valido del sito. */
    identityVerified: boolean("identity_verified").notNull().default(false),
  },
  (table) => [
    // Elenco delle conversazioni di un progetto, le più recenti prima.
    index("widget_conversations_project_idx").on(table.projectId, table.lastMessageAt),
    unique("widget_conversations_project_number_unique").on(table.projectId, table.number),
    index("widget_conversations_intake_job_idx").on(table.intakeJobId).where(sql`${table.intakeJobId} IS NOT NULL`),
    check("widget_conversations_channel_chk", sql`${table.channel} in ('widget', 'mcp')`),
    check("widget_conversations_triage_outcome_chk", sql`${table.triageOutcome} in ('concluded', 'not_concluded')`),
  ],
);

/**
 * Messaggio di una conversazione widget: `role` "user" | "assistant",
 * `citations` jsonb porta i riferimenti ai chunk/pagine Docs usati nella
 * risposta RAG, `ticket_id` (opzionale) collega il messaggio al ticket
 * eventualmente creato dalla conversazione (set null se il ticket viene
 * eliminato). Cascata con la conversazione.
 */
export const widgetMessages = pgTable(
  "widget_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => widgetConversations.id, { onDelete: "cascade" }),
    // "user" | "assistant" | "team" (area 8, F3: la risposta di una persona
    // a un collaboratore, SOLO sul canale `mcp`): registro libero (non enum).
    role: text("role").notNull(),
    content: text("content").notNull(),
    citations: jsonb("citations"),
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
    /** Area 8, F3 (0179): chi del team ha scritto (`role: "team"`, canale `mcp`). */
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** L'id che il client dà a una risposta: un doppio invio non manda due messaggi. */
    clientId: uuid("client_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // I messaggi si caricano sempre per conversazione, in ordine cronologico.
    index("widget_messages_conversation_idx").on(table.conversationId),
    uniqueIndex("widget_messages_client_id_idx").on(table.conversationId, table.clientId).where(sql`${table.clientId} IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------------------
// Monitoraggio server (agente → metriche host + check di servizio)
// ---------------------------------------------------------------------------

export const checkType = pgEnum("check_type", enumValues(checkTypeSchema));
export const checkStatus = pgEnum("check_status", enumValues(checkStatusSchema));

/**
 * Un server monitorato. La chiave dell'agente (`sk_…`) non è persistita in
 * chiaro: si salva solo `key_hash` (sha256 hex), confrontato all'ingest. Non
 * c'è colonna `status`: lo stato online/offline si deriva da `last_seen_at` e
 * `sample_interval_seconds`. `active_alerts` è lo stato anti-spam degli alert.
 */
export const servers = pgTable("servers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  hostname: text("hostname"),
  keyHash: text("key_hash").notNull().unique(), // sha256 hex della chiave sk_…
  sampleIntervalSeconds: integer("sample_interval_seconds").notNull().default(30),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  agentVersion: text("agent_version"),
  alertThresholds: jsonb("alert_thresholds")
    .$type<AlertThresholds>()
    .notNull()
    .default({ cpuPct: 95, memPct: 90, diskPct: 90, sustainedMinutes: 5 }),
  // Stato anti-spam degli alert: chiavi "offline"|"cpu"|"mem"|"disk", valore
  // { since, notifiedAt } — evita ri-notifiche mentre l'allarme resta attivo.
  activeAlerts: jsonb("active_alerts")
    .$type<Record<string, { since: string; notifiedAt: string | null }>>()
    .notNull()
    .default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Area 8, F4b (0181): ciò che l'agente dichiara nell'ingest (versione, operazioni accese). Una dichiarazione, non un permesso. */
  agentCapabilities: jsonb("agent_capabilities").$type<{ version?: string; operations?: boolean }>().notNull().default({}),
  /** Area 8, F4a (0180): il numero d'istanza del codice `SRV-<n>`, da una sequenza, mai riusato. */
  number: integer("number").notNull().default(sql`nextval('servers_number_seq')`).unique("servers_number_unique"),
});

/**
 * Area 8, F4a (0180): un episodio di un server, dall'allarme al rientro (uno
 * aperto per server: un secondo allarme si aggiunge ai motivi). Lo scrive il
 * worker degli avvisi; la F4b ci attacca l'analisi.
 */
export const serverEpisodes = pgTable(
  "server_episodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    severity: text("severity").$type<"trouble" | "down">().notNull(),
    reasons: jsonb("reasons")
      .$type<{ kind: string; valuePct?: number; thresholdPct?: number; checkId?: string; since?: string }[]>()
      .notNull()
      .default([]),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    recoveredAt: timestamp("recovered_at", { withTimezone: true }),
  },
  (table) => [
    index("server_episodes_server_idx").on(table.serverId, table.startedAt),
    uniqueIndex("server_episodes_open_idx").on(table.serverId).where(sql`${table.recoveredAt} IS NULL`),
    check("server_episodes_severity_chk", sql`${table.severity} in ('trouble', 'down')`),
  ],
);

/**
 * ⚠️ Area 8, F4a (F4a-4 = b): NON conta più per la visibilità né per gli
 * avvisi — un server si vede dagli ambienti (`environment_servers`). Il web
 * vecchio può ancora scriverla; resta inerte per il rollback.
 *
 * Legame N:M server↔progetto: un server può essere condiviso tra più progetti,
 * un progetto può avere più server. Cascata da entrambi i lati.
 */
export const serverProjects = pgTable(
  "server_projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Un solo legame per (server, progetto).
    uniqueIndex("server_projects_server_id_project_id_unique").on(t.serverId, t.projectId),
    // I server di un progetto si leggono per progetto.
    index("server_projects_project_id_idx").on(t.projectId),
  ],
);

/**
 * Campione di metriche host a un istante `ts` (generato dall'agente, UTC). I
 * byte sono `bigint` in modalità `number` (JS number regge fino a 2^53).
 * `net_rx_bytes`/`net_tx_bytes` sono DELTA nell'intervallo, non contatori.
 * L'unique su (server_id, ts) rende l'ingest idempotente (upsert on conflict).
 */
export const serverMetrics = pgTable(
  "server_metrics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    cpuPct: real("cpu_pct").notNull(),
    load1m: real("load_1m").notNull(),
    memUsedBytes: bigint("mem_used_bytes", { mode: "number" }).notNull(),
    memTotalBytes: bigint("mem_total_bytes", { mode: "number" }).notNull(),
    swapUsedBytes: bigint("swap_used_bytes", { mode: "number" }).notNull(),
    diskUsedBytes: bigint("disk_used_bytes", { mode: "number" }).notNull(),
    diskTotalBytes: bigint("disk_total_bytes", { mode: "number" }).notNull(),
    netRxBytes: bigint("net_rx_bytes", { mode: "number" }).notNull(),
    netTxBytes: bigint("net_tx_bytes", { mode: "number" }).notNull(),
    disks: jsonb("disks")
      .$type<{ mount: string; usedBytes: number; totalBytes: number }[]>()
      .notNull()
      .default([]),
    services: jsonb("services").$type<DiscoveredService[]>().notNull().default([]),
  },
  (t) => [
    // Idempotenza dell'ingest: un solo campione per (server, ts).
    uniqueIndex("server_metrics_server_ts_unique").on(t.serverId, t.ts),
    // Rollup/retention filtrano per solo-ts (`ts < cutoff`, senza server_id):
    // l'unique composita (server_id, ts) non serve quei predicati → indice dedicato.
    index("server_metrics_ts_idx").on(t.ts),
  ],
);

/**
 * Rollup aggregato delle metriche host (bucket per `ts`): coppie avg/max delle
 * misure istantanee e somme dei delta di rete. Niente jsonb (né disks né
 * services): il rollup è solo numerico. Sostituisce i campioni grezzi in
 * retention lunga.
 */
export const serverMetricsRollup = pgTable(
  "server_metrics_rollup",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    cpuPctAvg: real("cpu_pct_avg").notNull(),
    cpuPctMax: real("cpu_pct_max").notNull(),
    load1mAvg: real("load_1m_avg").notNull(),
    load1mMax: real("load_1m_max").notNull(),
    memUsedBytesAvg: bigint("mem_used_bytes_avg", { mode: "number" }).notNull(),
    memUsedBytesMax: bigint("mem_used_bytes_max", { mode: "number" }).notNull(),
    memTotalBytes: bigint("mem_total_bytes", { mode: "number" }).notNull(),
    diskUsedBytesAvg: bigint("disk_used_bytes_avg", { mode: "number" }).notNull(),
    diskUsedBytesMax: bigint("disk_used_bytes_max", { mode: "number" }).notNull(),
    diskTotalBytes: bigint("disk_total_bytes", { mode: "number" }).notNull(),
    netRxBytesSum: bigint("net_rx_bytes_sum", { mode: "number" }).notNull(),
    netTxBytesSum: bigint("net_tx_bytes_sum", { mode: "number" }).notNull(),
  },
  (t) => [
    uniqueIndex("server_metrics_rollup_server_ts_unique").on(t.serverId, t.ts),
    // Retention per solo-ts (vedi server_metrics).
    index("server_metrics_rollup_ts_idx").on(t.ts),
  ],
);

/**
 * Check periodico di servizio (HTTP/TCP/process/DB) su un server. `target` è
 * l'URL/host:porta/pattern per http/tcp/process; per postgres/mysql resta vuoto
 * e il DSN cifrato vive in `dsn_encrypted`. I campi `last_*` e `down_*` tengono
 * lo stato corrente e la finestra di down per l'anti-spam delle notifiche.
 */
export const serviceChecks = pgTable(
  "service_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    type: checkType("type").notNull(),
    name: text("name").notNull(),
    // http/tcp/process; per postgres/mysql resta "" (il DSN sta in dsn_encrypted).
    target: text("target").notNull().default(""),
    dsnEncrypted: text("dsn_encrypted"),
    intervalSeconds: integer("interval_seconds").notNull().default(60),
    enabled: boolean("enabled").notNull().default(true),
    lastStatus: checkStatus("last_status").notNull().default("unknown"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastLatencyMs: integer("last_latency_ms"),
    lastError: text("last_error"),
    downSince: timestamp("down_since", { withTimezone: true }),
    downNotifiedAt: timestamp("down_notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("service_checks_server_id_idx").on(t.serverId)],
);

/**
 * Esito di un check a un istante `ts`. `metrics` porta le metriche specifiche
 * del check (connessioni DB, cpu/mem del processo…), null quando non ne produce.
 * Unique su (check_id, ts) per l'idempotenza dell'ingest.
 */
export const checkSamples = pgTable(
  "check_samples",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    checkId: uuid("check_id")
      .notNull()
      .references(() => serviceChecks.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    status: checkStatus("status").notNull(),
    latencyMs: integer("latency_ms"),
    metrics: jsonb("metrics").$type<Record<string, number>>(),
  },
  (t) => [
    uniqueIndex("check_samples_check_ts_unique").on(t.checkId, t.ts),
    // Retention per solo-ts (vedi server_metrics).
    index("check_samples_ts_idx").on(t.ts),
  ],
);

/**
 * Rollup aggregato degli esiti di un check (bucket per `ts`): conteggi up/down
 * e statistiche di latenza. Sostituisce i sample grezzi in retention lunga.
 */
export const checkSamplesRollup = pgTable(
  "check_samples_rollup",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    checkId: uuid("check_id")
      .notNull()
      .references(() => serviceChecks.id, { onDelete: "cascade" }),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    upCount: integer("up_count").notNull(),
    downCount: integer("down_count").notNull(),
    latencyMsAvg: real("latency_ms_avg"),
    latencyMsMax: integer("latency_ms_max"),
  },
  (t) => [
    uniqueIndex("check_samples_rollup_check_ts_unique").on(t.checkId, t.ts),
    // Retention per solo-ts (vedi server_metrics).
    index("check_samples_rollup_ts_idx").on(t.ts),
  ],
);

/**
 * Alias email git → membro. Un membro può committare con più email (lavoro,
 * personale, noreply del provider): relazione 1 membro : N email. Distinta da
 * un'identità a colonna singola proprio per questo. L'email è memorizzata
 * lowercase; l'unique impedisce che la stessa email sia linkata a due membri.
 */
export const gitIdentities = pgTable(
  "git_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull().unique(),
    authorName: text("author_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("git_identities_user_id_idx").on(table.userId)],
);

/**
 * Autori git realmente osservati nei repo (auto-raccolti dal poller), per
 * alimentare il picker di link in /team (analogo a slack workspace-users). La
 * risoluzione a membro passa da git_identities, non serve un userId qui.
 */
export const gitAuthorsSeen = pgTable("git_authors_seen", {
  email: text("email").primaryKey(),
  authorName: text("author_name"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Un report di attività per (progetto, giorno UTC). L'unique (project_id, date)
 * rende idempotente il gate notturno: più tick concorrenti non creano doppioni.
 * NB: il poller crea la riga direttamente in `running` (gate + generazione in un
 * colpo solo); `queued` resta il default della colonna ma non è prodotto dal
 * flusso attuale (riservato a un eventuale futuro gate a due fasi).
 */
export const activityReports = pgTable(
  "activity_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    status: activityReportStatus("status").notNull().default("queued"),
    error: text("error"),
    // Riassunto narrativo del progetto per la giornata (markdown), generato
    // aggregando le descrizioni per-commit. Null se non ancora generato o se il
    // run di sintesi è fallito.
    summary: text("summary"),
    // Commit con committer-date di questo giorno presenti nel repo ma ASSENTI dal
    // report (pushati dopo la generazione). Aggiornato dalla fase di recount;
    // azzerato alla (ri)generazione. > 0 → il report è potenzialmente incompleto.
    staleCommitCount: integer("stale_commit_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("activity_reports_project_date_unique").on(table.projectId, table.date)],
);

/** Una riga per commit (non-merge) del giorno, con la descrizione AI dal suo
 * diff. Le viste (per progetto / per persona) sono raggruppamenti di queste
 * righe: repoId e authorEmail sono campi del commit. */
export const activityCommits = pgTable(
  "activity_commits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => activityReports.id, { onDelete: "cascade" }),
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    authorEmail: text("author_email").notNull(),
    authorName: text("author_name"),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull(),
    subject: text("subject").notNull(),
    additions: integer("additions").notNull().default(0),
    deletions: integer("deletions").notNull().default(0),
    // Descrizione tecnica generata dal diff del commit (markdown). Null se il
    // run dell'agente è fallito: la UI mostra il subject come fallback.
    aiDescription: text("ai_description"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("activity_commits_report_repo_sha_unique").on(
      table.reportId,
      table.repoId,
      table.sha,
    ),
    index("activity_commits_report_id_idx").on(table.reportId),
    index("activity_commits_author_email_idx").on(table.authorEmail),
  ],
);

/**
 * Riassunto narrativo per SVILUPPATORE per un giorno, aggregando le descrizioni
 * dei suoi commit su tutti i progetti. Il gruppo è un membro risolto (`userId`)
 * oppure, per un autore git non associato, la sua email (`gitEmail`). Esattamente
 * uno dei due è valorizzato.
 */
export const activityDevSummaries = pgTable(
  "activity_dev_summaries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    gitEmail: text("git_email"),
    summary: text("summary").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Un riassunto per (giorno, membro) e uno per (giorno, email non risolta).
    // Unique parziali: userId e gitEmail sono mutuamente esclusivi.
    uniqueIndex("activity_dev_summaries_date_user_unique")
      .on(table.date, table.userId)
      .where(sql`user_id is not null`),
    uniqueIndex("activity_dev_summaries_date_email_unique")
      .on(table.date, table.gitEmail)
      .where(sql`git_email is not null`),
    index("activity_dev_summaries_date_idx").on(table.date),
  ],
);

/**
 * Segna che il rollup dei riassunti-per-sviluppatore di un giorno è stato
 * generato (tutti i report del giorno erano `done`). Gating idempotente: la
 * fase di rollup nel poller salta i giorni già presenti qui. Rimossa quando un
 * report del giorno torna queued/running (rigenerazione), per riattivare il
 * rollup.
 */
export const activityDayRollups = pgTable("activity_day_rollups", {
  date: date("date").primaryKey(),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Debounce dei job di recount dei report attività: un push su un repo di un
 * progetto con report abilitato accoda/rinfresca qui (upsert per projectId,
 * notBefore in avanti). Il poller reclama i job scaduti (not_before <= now) e
 * ricalcola stale_commit_count dei report done del progetto. Pattern identico a
 * doc_auto_update_jobs / pr_review_jobs.
 */
export const activityRecountJobs = pgTable("activity_recount_jobs", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Voce del backlog di discovery (product-level): un'idea/feature deviata da un
 * ticket (`source=ticket`) o creata a mano (`source=manual`). `document` è il
 * testo canonico raffinato via chat; `embedding` (pgvector 1024-dim, bge-m3)
 * serve al dedup semantico. `requestCount` conta quante richieste distinte hanno
 * alimentato la voce. `similarToId`/`mergedIntoId` sono self-reference (una voce
 * simile suggerita, o la voce in cui questa è stata fusa): set null alla
 * rimozione del riferimento. `suggested` sono i metadati proposti dall'AI in
 * attesa di conferma umana (separati dai campi confermati effort/risk/urgency).
 */
export const backlogItems = pgTable(
  "backlog_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    // Fetta 4 (0121): il numero di catalogo, `<PROGETTO>-R<n>`. Lo dà il
    // trigger `backlog_items_assign_number` (contatore del progetto, mai
    // riusato): chi inserisce non lo manda.
    number: integer("number").notNull().default(sql`NULL`),
    document: text("document").notNull().default(""),
    // Piano di implementazione dedicato (null finché non prodotto) e corpo
    // originale preservato quando un design doc ne sostituisce il corpo. Il
    // corpo canonico resta `document`. Entrambe additive/nullable.
    implementationPlan: text("implementation_plan"),
    originContent: text("origin_content"),
    status: backlogItemStatus("status").notNull().default("new"),
    // Fetta 4 (0122): lo stato di prima dell'archiviazione, per il «Ripristina».
    // Lo scrive e lo azzera il trigger `backlog_items_archived_from`.
    archivedFrom: backlogItemStatus("archived_from"),
    effort: integer("effort"),
    risk: backlogRisk("risk"),
    riskNote: text("risk_note"),
    // L'urgenza riusa l'enum ticket_priority esistente (low/medium/high/urgent).
    urgency: ticketPriority("urgency"),
    requestCount: integer("request_count").notNull().default(1),
    similarToId: uuid("similar_to_id").references((): AnyPgColumn => backlogItems.id, {
      onDelete: "set null",
    }),
    mergedIntoId: uuid("merged_into_id").references((): AnyPgColumn => backlogItems.id, {
      onDelete: "set null",
    }),
    suggested: jsonb("suggested").$type<BacklogSuggested | null>(),
    // Volutamente SENZA indice HNSW (a differenza di doc_chunks): il dedup
    // filtra per projectId su decine-centinaia di voci e calcola la distanza
    // esatta — sub-millisecondo ed esatto. Un HNSW qui sarebbe approssimato e
    // inefficiente con un filtro così selettivo. Da rivalutare solo oltre
    // ~decine di migliaia di voci per progetto.
    embedding: vector(1024),
    source: backlogItemSource("source").notNull(),
    // Nata da FUORI (0148): un'email in entrata. Leggerla nella chat con Claude è contenuto non fidato.
    externalOrigin: text("external_origin").$type<"email">(),
    /** Area 8, F3 (0179): la conversazione di Support da cui è nata. */
    supportConversationId: uuid("support_conversation_id").references((): AnyPgColumn => widgetConversations.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Area 7 (0169): l'esecuzione che l'ha creata. */
    automationRunId: uuid("automation_run_id").references((): AnyPgColumn => automationRuns.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    /** Il cliente di progetto (0258), solo interno: FK composta come `tickets.client_id`. */
    clientId: uuid("client_id"),
  },
  (table) => [
    index("backlog_items_project_status_idx").on(table.projectId, table.status),
    foreignKey({ name: "backlog_items_client_fk", columns: [table.clientId, table.projectId], foreignColumns: [projectClients.id, projectClients.projectId] }),
    index("backlog_items_client_idx").on(table.clientId).where(sql`${table.clientId} IS NOT NULL`),
    unique("backlog_items_project_number_unique").on(table.projectId, table.number),
    index("backlog_items_support_conversation_idx").on(table.supportConversationId).where(sql`${table.supportConversationId} IS NOT NULL`),
  ],
);

/**
 * Chi ha chiesto una voce di backlog. Una voce può avere più richiedenti (il
 * dedup fonde richieste di persone diverse in una voce sola): una riga per
 * coppia (voce, utente). Cancellare la voce o l'utente toglie la riga.
 */
export const backlogItemRequesters = pgTable(
  "backlog_item_requesters",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => backlogItems.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.userId] }),
    index("backlog_item_requesters_user_id_idx").on(table.userId),
  ],
);

/**
 * Legame N:N voce↔ticket: i ticket che hanno originato la voce (`origin`) e
 * l'eventuale ticket in cui la voce è stata convertita (`converted_to`).
 * Chiave composta (itemId, ticketId); cascata su entrambi i lati.
 */
export const backlogItemTickets = pgTable(
  "backlog_item_tickets",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => backlogItems.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    role: backlogTicketRole("role").notNull().default("origin"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.itemId, table.ticketId] })],
);

/**
 * Coda di job del backlog (project-scoped): `intake` (prima elaborazione di una
 * voce: dedup + metadati suggeriti) o `estimate` (stima della voce). Il
 * `payload` (jsonb) varia per kind: intake da ticket `{ ticketId }`, intake
 * manuale `{ title, body }`, estimate `{ itemId }`. Deep dive e turni della
 * chat CODE sono stati dismessi il 19 ott 2026 (migrazione 0091). Indicizzata
 * per (status, createdAt) per il claim in ordine FIFO.
 */
export const backlogJobs = pgTable(
  "backlog_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: backlogJobKind("kind").notNull(),
    status: backlogJobStatus("status").notNull().default("queued"),
    // Payload tipizzato (union per-forma: intake da ticket / intake manuale /
    // estimate). `.$type` è solo compile-time; il worker rivalida al dequeue.
    payload: jsonb("payload").$type<BacklogJobPayload>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    // itemId prodotto dall'intake (o item su cui è avvenuto l'auto-merge). Null
    // finché il job non è done; set null se l'item viene poi cancellato.
    resultItemId: uuid("result_item_id").references(() => backlogItems.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  // Claim del worker: il job in coda più vecchio (FIFO). Indice PARZIALE (come
  // `ai_jobs_queued_created_at_idx`): resta minuscolo perché copre solo i job
  // ancora `queued`, che è l'unico stato su cui il claim ordina per created_at.
  (table) => [
    index("backlog_jobs_queued_created_at_idx")
      .on(table.createdAt)
      .where(sql`status = 'queued'`),
  ],
);

/**
 * Sessione di refinement di una voce (design 2026-10-14): al più UNA per voce,
 * continua nel tempo. `agent_session_id` è la sessione dell'agente (kind
 * `backlog_refine`) che ne tiene la trascrizione: CASCADE, quindi la potatura
 * delle sessioni (14 giorni) porta via anche questa riga, e la ripresa rinasce
 * vuota col prompt d'avvio (design e piano stanno sulla voce). `cli_session_id`
 * è l'id della conversazione del CLI per `--resume`. Coerenza di stato in un
 * CHECK: attiva ⇔ nessun `closed_*`.
 */
export const backlogRefineSessions = pgTable(
  "backlog_refine_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id").notNull().unique()
      .references(() => backlogItems.id, { onDelete: "cascade" }),
    agentSessionId: uuid("agent_session_id").notNull().unique()
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "cascade" }),
    status: text("status").$type<RefineSessionStatus>().notNull().default("active"),
    cliSessionId: text("cli_session_id"),
    startedByUserId: uuid("started_by_user_id").references(() => users.id, { onDelete: "set null" }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedReason: text("closed_reason").$type<RefineCloseReason>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("backlog_refine_sessions_active_idx").on(table.lastActivityAt).where(sql`status = 'active'`),
    check("backlog_refine_sessions_status_chk", sql`status in ('active','closed')`),
    check(
      "backlog_refine_sessions_closed_reason_chk",
      sql`closed_reason is null or closed_reason in ('user','idle','item_closed')`,
    ),
    check(
      "backlog_refine_sessions_closed_chk",
      sql`(status = 'active' and closed_at is null and closed_reason is null) or (status = 'closed' and closed_at is not null and closed_reason is not null)`,
    ),
  ],
);

/**
 * La conversazione libera con Claude (integrazione «Chat con Claude», fetta 1,
 * 0126): ciò che la sessione dell'agente di kind `free` non ha. PRIVATA
 * dell'autore (`owner_id`): la visibilità delle sessioni la legge da qui
 * (`visibleTo`), senza ramo per ruolo — nemmeno un full admin la vede. CASCADE
 * dalla sessione (la potatura dei 14 giorni la porta via) e dall'utente.
 * `cli_session_id` è l'id della conversazione del CLI per `--resume` (lo scrive
 * il worker al primo turno). Il titolo nasce dalla prima domanda con un
 * template (`conversationTitleFrom`), mai dal modello.
 */
/** La trascrizione leggibile dell'originale di una continuazione (F5.3). */
export interface ClaudeOriginTranscript {
  title: string;
  authorName: string;
  messages: { role: "user" | "agent"; text: string }[];
}

/**
 * Lotto 9, voce 1 (0233): gli oggetti che Claude ha LETTO col token del turno
 * in una conversazione (task, richieste, pagine Docs, file del Drive,
 * progetti). Un FATTO del server (l'hook `onSend` della lettura riuscita), mai
 * scritto dal modello. `after_event_id` = l'ultimo evento della sessione al
 * momento della lettura: a lettura la citazione va al primo `turn_end` dopo.
 * `code` solo per un file del Drive (R-H5: l'autore ne ricorda il codice).
 */
export const claudeTurnCitations = pgTable(
  "claude_turn_citations",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"task" | "request" | "project" | "doc" | "drive">().notNull(),
    refId: uuid("ref_id").notNull(),
    afterEventId: bigint("after_event_id", { mode: "bigint" }).notNull(),
    code: text("code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.afterEventId, table.kind, table.refId] }),
    check("claude_turn_citations_kind_chk", sql`kind in ('task','request','project','doc','drive')`),
  ],
);

export const claudeConversations = pgTable(
  "claude_conversations",
  {
    sessionId: uuid("session_id").primaryKey()
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    contextRef: jsonb("context_ref").$type<{ kind: string; id: string }>(),
    /**
     * Lotto 8, voce 3 (0232): i contesti ACCUMULATI della conversazione, dal più
     * vecchio al più nuovo (al più 5); l'ultimo è il primario. `context_ref`
     * resta scritto, uguale all'ultimo, per un server di prima (rollback).
     */
    contextRefs: jsonb("context_refs").$type<{ kind: string; id: string }[]>().notNull().default([]),
    cliSessionId: text("cli_session_id"),
    /** Quando è nata la sessione del CLI: oltre la potatura (14 giorni) si scarta con le sue trascrizioni. */
    cliSessionStartedAt: timestamp("cli_session_started_at", { withTimezone: true }),
    // La prima lettura di contenuto NON fidato (0146, area 5, fetta 3): da lì ogni proposta è almeno B.
    untrustedReadAt: timestamp("untrusted_read_at", { withTimezone: true }),
    // Area 10, F1 (0197, review I2): la prima lettura di contenuto PERSONALE
    // (posta, calendario, canale privato o DM, automazione generale): da lì la
    // conversazione non si pubblica.
    privateReadAt: timestamp("private_read_at", { withTimezone: true }),
    // Fetta 5 (0133): le pubbliche e la continuazione. La visibilità la decide
    // il server (`canSeeConversation`); i lettori ricevono la proiezione
    // (`claude-conversations/public-view.ts`).
    visibility: text("visibility").$type<"private" | "public">().notNull().default("private"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    /** I progetti confermati dall'autore pubblicando (o riconfermando). */
    publishedProjectIds: uuid("published_project_ids").array().notNull().default(sql`'{}'`),
    /** Il primo evento che i lettori non ricevono (il seguito privato); null = tutto rilasciato. */
    privateFromEventId: bigint("private_from_event_id", { mode: "bigint" }),
    /** «Make private»: da qui riparte la finestra della potatura (una pubblica non si pota). */
    visibilityChangedAt: timestamp("visibility_changed_at", { withTimezone: true }),
    /** L'originale di una continuazione: un uuid senza FK (0134), così un originale eliminato si legge «non più disponibile». */
    continuesFromSessionId: uuid("continues_from_session_id"),
    /**
     * F5.3 (0134, D3): la trascrizione LEGGIBILE dell'originale per chi
     * continua, solo prosa, calcolata dal server alla continuazione. Il worker
     * la mette nel primo prompt come contesto non fidato.
     */
    originTranscript: jsonb("origin_transcript").$type<ClaudeOriginTranscript>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("claude_conversations_owner_idx").on(table.ownerId, table.updatedAt),
    index("claude_conversations_public_idx").on(table.visibility, table.updatedAt),
    check("claude_conversations_visibility_chk", sql`${table.visibility} in ('private', 'public')`),
  ],
);

/**
 * Fetta 5 (0133): i progetti LETTI O TOCCATI da Claude in una conversazione
 * (D2 del maintainer: li ricava il server da ciò che sa — letture per codice o
 * per id del token del turno, codici citati, azioni, contesto). Mai un dato
 * letto: solo il progetto e il primo evento in cui è comparso.
 */
export const claudeConversationProjects = pgTable(
  "claude_conversation_projects",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => claudeConversations.sessionId, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    firstEventId: bigint("first_event_id", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "claude_conversation_projects_pk", columns: [table.sessionId, table.projectId] })],
);

/**
 * Chat con Claude, fetta 3: le PROPOSTE di Claude (tool `propose_action`,
 * scritte solo dalla rotta di scrittura del token del turno). Claude propone,
 * il SERVER esegue: una proposta non esegue niente da sé. `actions` sono le
 * azioni del catalogo chiuso (`claudeActionFnSchema`), `declared_cls` la classe
 * del catalogo; la classe VERA si calcola sui dati al momento (lettura e
 * conferma). Scaduta non si salva: si deriva (`PROPOSAL_EXPIRY`). `event_id`:
 * l'evento `proposal` della sessione, da cui si contano i messaggi dopo.
 */
export const claudeProposals = pgTable(
  "claude_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "cascade" }),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    toolUseId: text("tool_use_id"),
    actions: jsonb("actions").$type<{ fn: string; args: Record<string, unknown> }[]>().notNull(),
    summary: text("summary").notNull().default(""),
    declaredCls: text("declared_cls").$type<"A" | "B" | "C">().notNull(),
    // Nata in un turno che aveva letto contenuto NON fidato (0146): almeno B, anche ricalcolata.
    untrustedInput: boolean("untrusted_input").notNull().default(false),
    status: text("status").$type<"open" | "confirmed" | "cancelled" | "failed">().notNull().default("open"),
    failure: jsonb("failure").$type<Record<string, unknown>>(),
    groupId: uuid("group_id").references((): AnyPgColumn => claudeActionGroups.id, { onDelete: "set null" }),
    eventId: bigint("event_id", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    undoOfGroupId: uuid("undo_of_group_id").references((): AnyPgColumn => claudeActionGroups.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    unique("claude_proposals_tool_use_unique").on(table.sessionId, table.toolUseId),
    index("claude_proposals_session_idx").on(table.sessionId, table.createdAt),
    check("claude_proposals_status_chk", sql`status in ('open','confirmed','cancelled','failed')`),
    check("claude_proposals_cls_chk", sql`declared_cls in ('A','B','C')`),
  ],
);

/**
 * Lotto 7, voce 1: l'esito di un'azione del renderer (`pageAction`,
 * `fillField`) di una proposta, per indice. Lo scrive solo chi ha chiesto la
 * proposta (`POST /api/claude/proposals/:id/actions/:index/outcome`), con le
 * mosse di `CLAUDE_PAGE_OUTCOME_MOVES`; nessuna riga = `pending`. Niente
 * persona: l'esito è del proprietario, l'unico che lo scrive.
 */
export const claudePageOutcomes = pgTable(
  "claude_page_outcomes",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references((): AnyPgColumn => claudeProposals.id, { onDelete: "cascade" }),
    actionIndex: integer("action_index").notNull(),
    status: text("status").$type<"done" | "failed" | "placed" | "waiting" | "undone" | "changed_after">().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.proposalId, table.actionIndex] }),
    check("claude_page_outcomes_status_chk", sql`status in ('done','failed','placed','waiting','undone','changed_after')`),
    check("claude_page_outcomes_index_chk", sql`action_index >= 0`),
  ],
);

/**
 * Un gruppo di azioni ESEGUITO dal server per una persona (subito per una A,
 * alla conferma per una B), tutto o niente. `session_id` SET NULL: le sessioni
 * si potano a 14 giorni, il segno «via Claude» sulle scritture no.
 */
export const claudeActionGroups = pgTable(
  "claude_action_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id").references((): AnyPgColumn => agentSessions.id, { onDelete: "set null" }),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    proposalId: uuid("proposal_id").references((): AnyPgColumn => claudeProposals.id, { onDelete: "set null" }),
    executedAt: timestamp("executed_at", { withTimezone: true }).notNull().defaultNow(),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: uuid("undone_by").references(() => users.id, { onDelete: "set null" }),
    undoOfGroupId: uuid("undo_of_group_id").references((): AnyPgColumn => claudeActionGroups.id, {
      onDelete: "set null",
    }),
  },
  (table) => [index("claude_action_groups_session_idx").on(table.sessionId, table.executedAt)],
);

/** Un'azione di un gruppo: l'inverso (per «Annulla») e gli oggetti toccati (per `changed_after`). */
export const claudeActions = pgTable(
  "claude_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => claudeActionGroups.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    fn: text("fn").notNull(),
    args: jsonb("args").$type<Record<string, unknown>>().notNull(),
    cls: text("cls").$type<"A" | "B" | "C">().notNull(),
    inverse: jsonb("inverse").$type<{ fn: string; args: Record<string, unknown> } | null>(),
    objects: jsonb("objects").$type<{ kind: string; id: string }[]>().notNull().default([]),
    executedAt: timestamp("executed_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Il seguito fuori dalla transazione NON è riuscito (area 6, F3): oggi
     * solo `fillMailBody`, `mail_not_saved` = il testo non è nella bozza di
     * Gmail. Lo scrive il seguito dopo il commit; la scheda lo dice, invece
     * di un «fatto» che non è vero. `null` = riuscito, o nessun seguito.
     */
    effectFailure: text("effect_failure"),
  },
  (table) => [
    index("claude_actions_group_idx").on(table.groupId, table.seq),
    check("claude_actions_cls_chk", sql`cls in ('A','B','C')`),
  ],
);

/**
 * Il token di UN turno di una conversazione libera (chat, fetta 1, 0127): con
 * lui i tool di lettura di Claude chiamano il server COME l'autore, sulle
 * stesse rotte e con la stessa visibilità delle pagine. Lo emette il WORKER a
 * inizio turno (mai una rotta HTTP: non è una porta che dà un token, vedi
 * `docs/invariants/second-factor.md`), lo revoca nel `finally`; scade comunque
 * al più alla durata massima di un turno. Solo l'hash a riposo. Il server lo
 * accetta solo in GET su un'allowlist chiusa (`auth/chat-tool-routes.ts`), mai
 * per la riconferma, e solo finché la sua conversazione è dell'autore e non
 * archiviata.
 */
export const claudeChatToolTokens = pgTable(
  "claude_chat_tool_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    sessionId: uuid("session_id").notNull()
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("claude_chat_tool_tokens_expires_idx").on(table.expiresAt)],
);

/**
 * Valore PRECEDENTE di un campo di una voce sovrascritto dall'agente in una
 * sessione di refinement (design 2026-10-14 §4.3): rete di sicurezza
 * recuperabile a mano. `previous`: `{ document, originContent }` per il design,
 * `{ implementationPlan }` per il piano, i soli metadati cambiati per `metadata`.
 */
export const backlogItemRevisions = pgTable(
  "backlog_item_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id").notNull().references(() => backlogItems.id, { onDelete: "cascade" }),
    field: text("field").$type<"document" | "implementation_plan" | "metadata">().notNull(),
    previous: jsonb("previous").$type<Record<string, unknown>>().notNull(),
    agentSessionId: uuid("agent_session_id")
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("backlog_item_revisions_item_created_idx").on(table.itemId, table.createdAt),
    check("backlog_item_revisions_field_chk", sql`field in ('document','implementation_plan','metadata')`),
  ],
);

/**
 * Metadati del knowledge graph di un repository (integrazione graphify). I file
 * veri del grafo (nodi, archi, comunità) NON stanno qui: vivono su un volume
 * accanto al worker; questa riga è solo lo stato osservabile dalla UI. Una riga
 * per repository (`repository_id` è anche la primary key), cancellata in cascata
 * col repository. I contatori sono null finché la prima build non li popola;
 * `labeled` dice se le comunità hanno già un'etichetta leggibile.
 */
export const repoGraphs = pgTable("repo_graphs", {
  repositoryId: uuid("repository_id")
    .primaryKey()
    .references(() => repositories.id, { onDelete: "cascade" }),
  // Stato dell'ultima build: none (mai costruito) | queued | running | done |
  // failed. Colonna `text` (nessun enum Postgres): il vincolo è compile-time.
  status: text("status", { enum: ["none", "queued", "running", "done", "failed"] })
    .notNull()
    .default("none"),
  // Commit del repository da cui il grafo è stato estratto: serve a capire se il
  // grafo è aggiornato rispetto al default branch.
  commitSha: text("commit_sha"),
  nodeCount: integer("node_count"),
  edgeCount: integer("edge_count"),
  communityCount: integer("community_count"),
  labeled: boolean("labeled").notNull().default(false),
  // PR di setup aperta sul repository (config graphify); null se mai aperta.
  setupPrUrl: text("setup_pr_url"),
  // Stato della PR di setup (0222, rimandi lotto 4): `open` quando il worker
  // la apre, poi dal webhook (merged/closed_unmerged, di nuovo open se
  // riaperta). null = non si sa (aperta prima della colonna, o nessuna PR).
  setupPrState: text("setup_pr_state", { enum: ["open", "merged", "closed_unmerged"] }),
  // Errore dell'ultima build fallita, mostrato in UI. Null quando status != failed.
  error: text("error"),
  generatedAt: timestamp("generated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Coda di job del grafo (repository-scoped): `build` (estrazione del grafo dal
 * worktree) o `setup_pr` (apertura della PR di configurazione graphify). Il
 * poller del worker li claima con `FOR UPDATE SKIP LOCKED` rispettando
 * `notBefore` (debounce del webhook push).
 */
export const graphJobs = pgTable(
  "graph_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Senza FK dalla 0194 (area 9, F6): il job `prune` sopravvive al
    // repository che pota. Gli altri job di un repository eliminato li toglie
    // il DELETE (`deleteDetachedRepository`).
    repositoryId: uuid("repository_id").notNull(),
    // Colonne `text` con enum compile-time (come `backlog_chat_messages.role`):
    // nessun enum Postgres né CHECK, il worker rivalida al dequeue.
    kind: text("kind", { enum: ["build", "setup_pr", "prune"] }).notNull(),
    /** Solo `prune`: l'URL del repository eliminato, per trovarne il mirror. */
    repoUrl: text("repo_url"),
    status: text("status", { enum: ["queued", "running", "done", "failed"] })
      .notNull()
      .default("queued"),
    attempts: integer("attempts").notNull().default(0),
    // Non prima di questo istante: il debounce del webhook push lo sposta in
    // avanti sul job queued esistente invece di accodarne un secondo. Null =
    // claimabile subito.
    notBefore: timestamp("not_before", { withTimezone: true }),
    // Passa `--force` a graphify: rifà l'estrazione da zero ignorando il
    // manifest incrementale. È solo l'escape hatch manuale ("Rigenera da zero"
    // del POST generate); il webhook push non lo accende mai.
    force: boolean("force").notNull().default(false),
    error: text("error"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Al più un job ATTIVO per (repository, kind). Indice unico PARZIALE
    // (filtrato sugli stati vivi): i job done/failed non partecipano, quindi lo
    // storico può accumulare N build sullo stesso repository. È il vincolo su
    // cui poggia il debounce del webhook (UPDATE del queued esistente).
    uniqueIndex("graph_jobs_active_unique")
      .on(table.repositoryId, table.kind)
      .where(sql`status IN ('queued', 'running')`),
  ],
);

/** Riga di `repo_graphs`: stato del knowledge graph di un repository. */
export type RepoGraph = typeof repoGraphs.$inferSelect;
/** Riga di `graph_jobs`: un job di build/setup del grafo in coda. */
export type GraphJob = typeof graphJobs.$inferSelect;

/**
 * Inbox di notifiche PER-UTENTE: una riga per (destinatario, evento). È la
 * lista di ciò che un utente deve ancora smaltire, non un log dell'istanza —
 * l'evento che tocca tre persone genera tre righe, ognuna con il proprio stato.
 * `projectId`/`ticketId`/`jobId` sono le ancore verso l'entità di origine
 * (nullable: `docs.limit_paused` e `monitor.*` non hanno un ticket), e servono
 * a chiudere in blocco le notifiche di un job risolto. Il progetto è
 * ON DELETE SET NULL (la notifica resta leggibile), ticket e job cascatano.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    // SET NULL (0130, «Elimina task»): la notifica è di chi la riceve e resta;
    // «task eliminata» si deriva a lettura.
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
    jobId: uuid("job_id").references(() => aiJobs.id, { onDelete: "set null" }),
    /** «via Claude» (chat, fetta 3): l'azione di Claude per conto della persona; l'attore resta lei. */
    viaClaudeActionId: uuid("via_claude_action_id")
      .references((): AnyPgColumn => claudeActions.id, { onDelete: "set null" })
      .default(VIA_CLAUDE_DEFAULT),
    kind: notificationKind("kind").notNull(),
    // Payload dell'evento, già completo di tutto ciò che serve a renderlo
    // (titolo del ticket, url, dettaglio). Il tipo forte è `NotificationEvent`
    // di @stubwise/notifications/pure: qui resta `Record<string, unknown>`
    // perché `db` non può importare da `notifications` (ciclo di dipendenze); i
    // consumatori castano al tipo dell'unione dopo aver letto `kind`.
    event: jsonb("event").$type<Record<string, unknown>>().notNull(),
    status: notificationStatus("status").notNull().default("open"),
    // Fino a quando la notifica resta fuori dall'inbox (status "snoozed").
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    // Prima apertura da parte del destinatario. Distinto da `handledAt`: letta
    // non vuol dire smaltita.
    readAt: timestamp("read_at", { withTimezone: true }),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    // Chi ha chiuso la notifica: di norma il destinatario, ma un'azione su
    // un'entità condivisa può chiudere anche le notifiche altrui. Null quando a
    // chiudere è stato il sistema (evento risolto).
    handledByUserId: uuid("handled_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Area 9, F1 (0186): `archive` = archiviata dal destinatario (la sola che
    // si ripristina), `decision` = chiusa da una decisione; NULL = altro.
    handledAction: text("handled_action").$type<"archive" | "decision">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Inbox di un utente filtrata per stato, dalla più recente. NON parziale su
    // 'open': lo stesso indice serve le liste per stato e la riapertura lazy
    // degli snooze scaduti (che leggono status <> 'open'). `id DESC` è il
    // tiebreaker della paginazione keyset, `created_at` non è univoco.
    index("notifications_user_status_created_idx").on(
      table.userId,
      table.status,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    // Fan-in dal job: da un evento si risale a tutti i destinatari avvisati.
    index("notifications_job_id_idx").on(table.jobId),
    // Stesso fan-in per gli eventi ancorati a un ticket (nessun job dietro).
    index("notifications_ticket_id_idx").on(table.ticketId),
    // Claim di una PROPOSTA (fase 6): `propagateHandled` chiude tutte le copie
    // della notifica con lo stesso `event->>'proposalId'`. Indice
    // sull'ESPRESSIONE, parziale su `IS NOT NULL` — e NON su
    // `kind = 'google.proposal'`, che nella migrazione userebbe un valore di
    // enum aggiunto nella stessa transazione (Postgres lo rifiuta). Indicizza
    // comunque le sole righe che portano un `proposalId`, e il planner lo usa
    // perché `event->>'proposalId' = $1` implica `IS NOT NULL`.
    index("notifications_proposal_id_idx")
      .on(sql`(${table.event}->>'proposalId')`)
      .where(sql`(event->>'proposalId') is not null`),
    // Una notifica rinviata ha sempre una scadenza, altrimenti resterebbe fuori
    // dall'inbox per sempre.
    check("notifications_snoozed_until_chk", sql`status <> 'snoozed' OR snoozed_until IS NOT NULL`),
    // `handled_at` valorizzato se e solo se lo stato è `handled`.
    check("notifications_handled_at_chk", sql`(status = 'handled') = (handled_at IS NOT NULL)`),
  ],
);

/**
 * Outbox delle consegne verso i canali esterni, una riga per (evento, canale).
 * Separata da `notifications` perché le due cose hanno cardinalità diverse: il
 * webhook d'istanza è UNO per evento (riga con `notificationId` null e l'evento
 * copiato in `event`), la push è una per destinatario (riga legata alla sua
 * notifica, che porta già il payload). Il poller claima le righe `pending`
 * dovute e riprova con backoff su `nextAttemptAt`.
 */
export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Notifica di cui questa è il recapito. Null per le consegne per-evento
    // (webhook d'istanza), che non hanno un destinatario.
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "cascade",
    }),
    // Payload dell'evento, valorizzato SOLO per le consegne senza notifica
    // dietro (channel "webhook"): le altre lo leggono da `notifications.event`.
    // Stesso tipo forte (`NotificationEvent`) e stesso cast lato consumatore.
    event: jsonb("event").$type<Record<string, unknown>>(),
    channel: deliveryChannel("channel").notNull(),
    // Area 9, F3 (0188): il webhook di QUESTA consegna (una per webhook); null
    // per gli altri canali e per le consegne di prima.
    webhookId: uuid("webhook_id").references((): AnyPgColumn => outgoingWebhooks.id, { onDelete: "cascade" }),
    status: deliveryStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    // Non prima di questo istante: il backoff dei ritentativi lo sposta in
    // avanti. Default now() = consegna dovuta subito.
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [
    // Claim del poller: la prossima consegna dovuta. Indice parziale sulle sole
    // pending, lo storico di inviate/fallite non vi partecipa.
    index("notification_deliveries_pending_idx")
      .on(table.nextAttemptAt)
      .where(sql`status = 'pending'`),
    // Consegne di una notifica: sostiene la cascata del delete e la lettura
    // dello stato di recapito dal dettaglio di una notifica.
    index("notification_deliveries_notification_id_idx").on(table.notificationId),
    // Forma della riga garantita dal DB, non solo dal codice: `webhook` è per
    // EVENTO (nessuna notifica dietro, payload in `event`), gli altri canali
    // sono per DESTINATARIO (notifica obbligatoria, payload letto da lì).
    check(
      "notification_deliveries_channel_shape_chk",
      sql`(channel = 'webhook') = (notification_id IS NULL)`,
    ),
    check(
      "notification_deliveries_webhook_event_chk",
      sql`channel <> 'webhook' OR event IS NOT NULL`,
    ),
  ],
);

/**
 * Progetti seguiti da un utente: è il criterio di instradamento delle notifiche
 * non indirizzate a una persona precisa (un evento su un progetto raggiunge chi
 * lo segue). Chiave composta (utente, progetto), cascata su entrambi i lati.
 */
export const projectFollows = pgTable(
  "project_follows",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.projectId] }),
    // Follower di UN progetto: è la query del routing delle notifiche, che
    // filtra per il solo `project_id`. La PK (user_id, project_id) non la serve
    // (project_id non è il suo prefisso), quindi serve un indice dedicato.
    index("project_follows_project_id_idx").on(table.projectId),
  ],
);

/**
 * Appartenenza ai progetti (0097): chi è membro di un progetto e con quale
 * ruolo di progetto (il trigger `project_members_role_scope` rifiuta un ruolo
 * d'istanza). Gli utenti con `instance.full_admin` non hanno bisogno di righe
 * qui. La conversione ha messo ogni `member` di allora su tutti i progetti di
 * allora con `Legacy Member`; un progetto nuovo non aggiunge nessuno da sé.
 */
export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    // Progetti di UN utente: la PK (project_id, user_id) non la serve.
    index("project_members_user_id_idx").on(table.userId),
  ],
);

/**
 * Area 9, F1 (0185): i permessi PERSONALI di un membro, oltre al suo ruolo.
 * Cadono col membro (FK composta, cascade). I permessi effettivi sono UNA
 * funzione (docs/invariants/permissions.md): ruolo ∪ questi (∪ reparto, F8).
 * Il permesso si valida nel codice, come `roles.permissions`.
 */
export const projectMemberPermissions = pgTable(
  "project_member_permissions",
  {
    projectId: uuid("project_id").notNull(),
    userId: uuid("user_id").notNull(),
    permission: text("permission").notNull(),
    grantedByUserId: uuid("granted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "project_member_permissions_pkey", columns: [table.projectId, table.userId, table.permission] }),
    foreignKey({
      name: "project_member_permissions_member_fk",
      columns: [table.projectId, table.userId],
      foreignColumns: [projectMembers.projectId, projectMembers.userId],
    }).onDelete("cascade"),
    index("project_member_permissions_user_idx").on(table.userId),
  ],
);

/**
 * Workspace (0239, `docs/plans/2026-11-27-workspace-design.md`): raggruppamenti
 * di PROGETTI per VISIBILITÀ (i reparti raggruppano PERSONE). Una persona di una
 * workspace vede ogni suo progetto col suo ruolo di workspace; i permessi
 * effettivi sono l'unione delle fonti (`projectAccessPermissionsSql`).
 */
export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    colorToken: text("color_token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdByUserId: uuid("created_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  },
  () => [
    check("workspaces_name_chk", sql`length(btrim(name)) BETWEEN 1 AND 80`),
    check(
      "workspaces_color_token_chk",
      sql`color_token IN ('--dept-1', '--dept-2', '--dept-3', '--dept-4', '--dept-5', '--dept-6', '--dept-7', '--dept-8')`,
    ),
  ],
);

/** D2: un progetto sta in AL PIÙ una workspace (`workspace_projects_project_uq`). */
export const workspaceProjects = pgTable(
  "workspace_projects",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "workspace_projects_pk", columns: [table.workspaceId, table.projectId] }),
    uniqueIndex("workspace_projects_project_uq").on(table.projectId),
  ],
);

/**
 * Le persone di una workspace, col ruolo di workspace: un ruolo di PROGETTO (il
 * trigger `workspace_members_role_scope` rifiuta un ruolo d'istanza), valido in
 * ogni progetto della workspace. I full admin non servono qui (impliciti).
 */
export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    addedByUserId: uuid("added_by_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "workspace_members_pk", columns: [table.workspaceId, table.userId] }),
    index("workspace_members_user_idx").on(table.userId),
  ],
);

/** D9: un invito di registrazione che promette una workspace (riverificato all'accettazione, R51). */
export const inviteWorkspaces = pgTable(
  "invite_workspaces",
  {
    inviteToken: text("invite_token")
      .notNull()
      .references(() => invites.token, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ name: "invite_workspaces_pk", columns: [table.inviteToken, table.workspaceId] })],
);

/**
 * Le chiavi API (0259, fetta 1 di «API pubbliche»). Una chiave ha dietro un
 * utente di servizio (`users.is_api_key`); il perimetro è `all_projects` o
 * le righe di `api_key_projects`, e entra nella vista `project_access` come
 * fonte `api_key`. In DB solo l'hash del segreto. `instance_role_id` è la
 * SCELTA (null = nessuno): quello che vale sta su `users.instance_role_id`.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    serviceUserId: uuid("service_user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "restrict" }),
    tokenHash: text("token_hash").notNull().unique(),
    allProjects: boolean("all_projects").notNull().default(false),
    // Null solo su una chiave revocata il cui ruolo è stato eliminato (CHECK `api_keys_live_role_chk`).
    projectRoleId: uuid("project_role_id").references(() => roles.id, { onDelete: "set null" }),
    instanceRoleId: uuid("instance_role_id").references(() => roles.id, { onDelete: "set null" }),
    rateLimitPerMinute: integer("rate_limit_per_minute").notNull().default(600),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check("api_keys_name_chk", sql`length(btrim(${table.name})) between 1 and 80`),
    check("api_keys_rate_limit_chk", sql`${table.rateLimitPerMinute} between 1 and 6000`),
    check("api_keys_live_role_chk", sql`${table.revokedAt} is not null or ${table.projectRoleId} is not null`),
  ],
);

/**
 * Gli eventi sui DATI per i webhook delle chiavi API (0260, fetta 3 di «API
 * pubbliche»): un'outbox scritta SOLO dai trigger (`data_publish_event`),
 * sorella di `automation_events`. Il worker la smista nelle consegne e marca
 * `dispatched_at` (il cursore dei webhook). `project_id` senza FK: la
 * cancellazione a cascata di un progetto scrive ancora i suoi eventi.
 */
export const dataEvents = pgTable(
  "data_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    projectId: uuid("project_id").notNull(),
    objectId: uuid("object_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    txid: bigint("txid", { mode: "number" }).notNull().default(sql`txid_current()`),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  },
  (table) => [
    index("data_events_pending_idx").on(table.occurredAt).where(sql`${table.dispatchedAt} is null`),
    index("data_events_dispatched_idx").on(table.dispatchedAt).where(sql`${table.dispatchedAt} is not null`),
    // 0278 (sviluppo prodotti, fetta 7): la coalescenza per oggetto e transazione.
    index("data_events_pending_object_idx").on(table.objectId, table.txid).where(sql`${table.dispatchedAt} is null`),
  ],
);

/** I webhook di una chiave API (0260). Il segreto è cifrato (`encrypt`), in chiaro solo alla creazione e alla rigenerazione. */
export const apiKeyWebhooks = pgTable(
  "api_key_webhooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    events: text("events").array().notNull(),
    secretEncrypted: text("secret_encrypted").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    disabledReason: text("disabled_reason").$type<"manual" | "failures">(),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    firstFailureAt: timestamp("first_failure_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
    secretRotatedAt: timestamp("secret_rotated_at", { withTimezone: true }).notNull().defaultNow(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("api_key_webhooks_key_idx").on(table.apiKeyId),
    index("api_key_webhooks_events_idx").using("gin", table.events).where(sql`${table.enabled}`),
    check("api_key_webhooks_name_chk", sql`length(btrim(${table.name})) between 1 and 80`),
    check("api_key_webhooks_url_chk", sql`${table.url} ~* '^https://' and length(${table.url}) <= 2000`),
    check("api_key_webhooks_events_chk", sql`cardinality(${table.events}) >= 1`),
    check("api_key_webhooks_disabled_chk", sql`${table.disabledReason} is null or ${table.disabledReason} in ('manual', 'failures')`),
  ],
);

/** Le consegne dei webhook delle chiavi (0260). `event_payload` è la fotografia: si rinvia anche dopo la potatura degli eventi. */
export const apiKeyWebhookDeliveries = pgTable(
  "api_key_webhook_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => apiKeyWebhooks.id, { onDelete: "cascade" }),
    eventId: uuid("event_id").notNull(),
    eventType: text("event_type").notNull(),
    projectId: uuid("project_id").notNull(),
    objectId: uuid("object_id"),
    eventPayload: jsonb("event_payload").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    status: text("status").$type<"pending" | "sent" | "failed" | "skipped">().notNull().default("pending"),
    skipReason: text("skip_reason").$type<"not_visible" | "gone" | "webhook_disabled" | "key_inactive">(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    durationMs: integer("duration_ms"),
    resendOf: uuid("resend_of").references((): AnyPgColumn => apiKeyWebhookDeliveries.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("api_key_webhook_deliveries_event_uq").on(table.webhookId, table.eventId).where(sql`${table.resendOf} is null`),
    index("api_key_webhook_deliveries_due_idx").on(table.nextAttemptAt).where(sql`${table.status} = 'pending'`),
    index("api_key_webhook_deliveries_webhook_idx").on(table.webhookId, table.createdAt.desc()),
    check("api_key_webhook_deliveries_status_chk", sql`${table.status} in ('pending', 'sent', 'failed', 'skipped')`),
    check("api_key_webhook_deliveries_skip_chk", sql`${table.skipReason} is null or ${table.skipReason} in ('not_visible', 'gone', 'webhook_disabled', 'key_inactive')`),
  ],
);

/** Il perimetro di una chiave a elenco (vuoto con `all_projects`). */
export const apiKeyProjects = pgTable(
  "api_key_projects",
  {
    apiKeyId: uuid("api_key_id")
      .notNull()
      .references(() => apiKeys.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ name: "api_key_projects_pk", columns: [table.apiKeyId, table.projectId] }), index("api_key_projects_project_idx").on(table.projectId)],
);

/**
 * Chi accede a un progetto, una riga per FONTE (0239): `member` (una riga
 * `project_members`) o `workspace`. Una persona può averne due per lo stesso
 * progetto. Visibilità e permessi la leggono SEMPRE da qui (il test di
 * registro dei lettori), mai da `project_members` da sola; le scritture e la
 * sezione Members restano su `project_members`. La crea la migrazione.
 */
export const projectAccess = pgView("project_access", {
  projectId: uuid("project_id").notNull(),
  userId: uuid("user_id").notNull(),
  roleId: uuid("role_id").notNull(),
  source: text("source").$type<"member" | "workspace" | "api_key">().notNull(),
  workspaceId: uuid("workspace_id"),
}).existing();

/**
 * Area 9, F1 (0185, D-13): la foto del profilo, nel DB (lo storage può essere
 * spento). PNG, JPEG o WebP, al più 512 KB (CHECK); il tipo lo DEDUCE il
 * server dai magic bytes (docs/invariants/identity.md).
 */
export const userAvatars = pgTable(
  "user_avatars",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    contentType: text("content_type").$type<"image/png" | "image/jpeg" | "image/webp">().notNull(),
    bytes: bytea("bytes").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("user_avatars_type_chk", sql`${table.contentType} in ('image/png', 'image/jpeg', 'image/webp')`),
    check("user_avatars_size_chk", sql`octet_length(${table.bytes}) <= 524288`),
  ],
);

/**
 * Area 9, F1 (0185, D-13): il cambio dell'email di login, con la verifica del
 * nuovo indirizzo. Al più UNA richiesta pendente per persona; il token si
 * salva come hash (docs/invariants/identity.md).
 */
export const emailChanges = pgTable(
  "email_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    newEmail: text("new_email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("email_changes_one_pending_idx")
      .on(table.userId)
      .where(sql`${table.confirmedAt} IS NULL AND ${table.cancelledAt} IS NULL`),
  ],
);

/**
 * Progetti di un invito pendente (0097): all'accettazione l'invitato diventa
 * membro di ciascuno col ruolo indicato. Cade con l'invito (consumato o
 * revocato), col progetto e col ruolo — come `invites.instanceRoleId`, un
 * ruolo eliminato non blocca l'eliminazione per colpa di un invito.
 */
export const inviteProjects = pgTable(
  "invite_projects",
  {
    inviteToken: text("invite_token")
      .notNull()
      .references(() => invites.token, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.inviteToken, table.projectId] })],
);

/**
 * Un'installazione dell'app mobile che può ricevere notifiche push (fase 4).
 * È il "dove" del canale `push`: l'instradamento sceglie il destinatario, qui
 * si trovano i suoi telefoni.
 *
 * `token` è il token del servizio di notifica del sistema operativo ed è unico
 * GLOBALMENTE, non per utente: il sistema lo riassegna, e la stessa stringa su
 * due righe manderebbe la push due volte o alla persona sbagliata. Registrare
 * di nuovo un device è quindi un upsert su questa unique, non una riga in più
 * — e quell'upsert deve RIATTIVARE la riga (`disabledAt` e `disabledReason` a
 * NULL), altrimenti un telefono il cui token era stato dichiarato invalido, o
 * il cui PAT era stato revocato, resterebbe muto per sempre pur avendo appena
 * rifatto l'accesso dall'app.
 *
 * La disattivazione è un soft delete con motivo (`disabledAt` +
 * `disabledReason`, es. token rifiutato dal provider, o `pat_revoked`): serve
 * a smettere di provarci senza perdere la traccia del perché. I due campi
 * vivono e muoiono insieme, e il CHECK in fondo lo impone.
 */
export const deviceTokens = pgTable(
  "device_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // PAT con cui l'app si è autenticata registrando il device. SET NULL e non
    // CASCADE perché un device registrato via cookie di sessione non ha PAT e
    // non deve morire con quello di nessun altro.
    // ⚠️ Ma il SET NULL da solo NON basta: dopo la revoca la riga resterebbe
    // `pat_id` null e ATTIVA, indistinguibile da un device registrato via web,
    // e il telefono continuerebbe a ricevere push — cioè il contrario di ciò
    // che si aspetta chi revoca il token dopo aver perso il telefono. A
    // chiudere il buco è la revoca stessa (`routes/pat.ts`), che disabilita i
    // device di quel PAT nella stessa transazione e PRIMA del delete; qui il
    // SET NULL resta solo come rete se qualcuno cancellasse una riga di
    // `personal_access_tokens` per altre vie.
    patId: uuid("pat_id").references(() => personalAccessTokens.id, { onDelete: "set null" }),
    // Colonna text con CHECK invece di un enum Postgres. NON è la stessa scelta
    // di `plugins`/`graph_jobs`, che stanno senza enum E senza CHECK: qui il
    // vincolo nel DB c'è. Il motivo di non usare un pgEnum è un altro —
    // aggiungere un valore a un enum Postgres obbliga a una migrazione SEPARATA
    // dal resto del batch (`ALTER TYPE … ADD VALUE` non è usabile nella stessa
    // transazione che lo aggiunge), mentre un CHECK si sostituisce in DROP +
    // ADD CONSTRAINT dentro la migrazione che serve. Il risparmio è sulla
    // separazione, non sulla migrazione: quella serve comunque.
    // Il prezzo è che `enum-parity.test.ts` non copre questa lista (guarda i
    // `pgEnum`, e qui non c'è un tipo Postgres da confrontare) — al suo posto
    // c'è `device-tokens.test.ts`, che confronta questi `enumValues` con la
    // definizione reale del CHECK letta da `pg_get_constraintdef`.
    platform: text("platform", { enum: ["ios", "android"] }).notNull(),
    token: text("token").notNull().unique(),
    // Versione dell'app che ha registrato il device, utile a diagnosticare le
    // push che non arrivano. Nullable: non è un dato di cui si dipende.
    appVersion: text("app_version"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Destinatari di una push: i device ATTIVI di un utente. Indice parziale,
    // così i device disattivati non pesano su una query che sta sul percorso di
    // ogni notifica.
    index("device_tokens_user_active_idx")
      .on(table.userId)
      .where(sql`disabled_at is null`),
    check("device_tokens_platform_chk", sql`platform in ('ios', 'android')`),
    // Un device è disattivato se e solo se sappiamo perché. Senza questo
    // vincolo esisterebbero due righe senza senso: una con `disabled_reason` ma
    // `disabled_at` NULL, che l'indice parziale qui sopra considererebbe un
    // destinatario valido pur avendo un motivo di esclusione scritto sopra; e
    // una disattivata senza motivo, che perde esattamente la traccia per cui il
    // soft delete esiste. Stesso pattern di `notifications_handled_at_chk` e
    // `agent_questions_answer_chk`.
    check(
      "device_tokens_disabled_chk",
      sql`(disabled_at IS NULL) = (disabled_reason IS NULL)`,
    ),
  ],
);

/** Riga di `notifications`: una notifica nell'inbox di un utente. */
export type Notification = typeof notifications.$inferSelect;
/** Riga di `notification_deliveries`: una consegna verso un canale esterno. */
export type NotificationDelivery = typeof notificationDeliveries.$inferSelect;
/** Riga di `project_follows`: un progetto seguito da un utente. */
export type ProjectFollow = typeof projectFollows.$inferSelect;
/** Riga di `device_tokens`: un'installazione dell'app mobile che riceve push. */
export type DeviceToken = typeof deviceTokens.$inferSelect;

/**
 * Domande poste dall'agente durante la pianificazione di un fix (fase 1,
 * pianificazione interattiva): una riga per domanda, con la risposta umana
 * accanto. Il job che l'ha posta resta parcheggiato in `awaiting_input` finché
 * `answered_at` non è valorizzato; un round successivo nasce solo dopo che il
 * precedente ha avuto risposta (indice unico parziale). `ticketId` è ridondante
 * rispetto al job ma serve alla timeline del ticket, che legge le Q&A di TUTTI
 * i job del ticket senza join.
 */
export const agentQuestions = pgTable(
  "agent_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => aiJobs.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    // Round di domande dentro lo stesso job, da 1: l'agente ne ha a
    // disposizione un numero limitato (AGENT_QUESTION_MAX_ROUNDS).
    round: integer("round").notNull(),
    question: text("question").notNull(),
    // Le alternative proposte dall'agente (2..4), ognuna con la sua etichetta e
    // l'eventuale conseguenza mostrata sotto il bottone.
    options: jsonb("options").$type<{ label: string; consequence?: string }[]>().notNull(),
    // Indice dell'opzione consigliata dall'agente, se ne ha una. Marcata nella
    // UI ma MAI preselezionata: la scelta resta dell'umano.
    recommendedIndex: integer("recommended_index"),
    // L'agente accetta anche una risposta in testo libero ("Altro…").
    allowFreeText: boolean("allow_free_text").notNull().default(true),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    // Risposta umana: `{ optionIndex }` per una delle opzioni, `{ text }` per il
    // testo libero. Null finché la domanda è aperta.
    //
    // Tipata sulla UNION e non su `Record<string, unknown>`: il contratto è
    // stretto e noto (lo scrive `answerQuestion`, lo rilegge il prompt di
    // ripresa del worker), quindi il tipo Drizzle e lo schema Zod condiviso
    // nascono dalla stessa dichiarazione. Chi LEGGE la colonna resta comunque
    // difensivo (il jsonb può venire da una versione precedente): il tipo
    // descrive ciò che scriviamo, non una garanzia del DB.
    answer: jsonb("answer").$type<AgentQuestionAnswer>(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    // Chi ha risposto: il richiedente del job o un maintainer. ON DELETE SET
    // NULL, lo storico della domanda sopravvive all'utente.
    answeredByUserId: uuid("answered_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Fetta 3b (0123): chiusa senza risposta perché il lavoro è stato annullato.
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    // Una sola domanda APERTA per job. Indice unico PARZIALE: le domande già
    // risposte non vi partecipano, quindi i round successivi si accumulano.
    uniqueIndex("agent_questions_open_job_unique")
      .on(table.jobId)
      .where(sql`answered_at IS NULL`),
    // Q&A di un ticket in ordine cronologico (timeline della pagina ticket e
    // blocco "Decisioni già prese" del fallback di ripresa).
    index("agent_questions_ticket_idx").on(table.ticketId, table.askedAt),
    // Una domanda è chiusa se e solo se ha una risposta.
    check("agent_questions_answer_chk", sql`(answer IS NULL) = (answered_at IS NULL)`),
  ],
);

/** Riga di `agent_questions`: una domanda dell'agente e la risposta umana. */
export type AgentQuestion = typeof agentQuestions.$inferSelect;

/**
 * REGISTRO PLUGIN d'istanza (fase 3): repo git pubblici pinnati a uno sha,
 * materializzati dal worker su un volume (`/plugins/<slug>/<sha>/`) e passati
 * ai run dell'agente con `--plugin-dir`. Qui vive solo il METADATO: i file del
 * plugin stanno sul volume, che il server non monta affatto (legge `inventory`
 * dal DB). Il registro è d'istanza, non di progetto: `project_plugins` dice chi
 * lo usa.
 *
 * `status` segue la materializzazione asincrona; `smokeStatus` è l'esito
 * separato dello smoke run che verifica che le skill siano davvero visibili
 * all'agente (un plugin materializzato ma invisibile al CLI sarebbe un no-op
 * silenzioso). Al `ready` vengono valorizzati `resolvedSha`, `inventory` e
 * `materializedAt`.
 */
export const plugins = pgTable("plugins", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Identità stabile del plugin nella UI e NEL PERCORSO sul volume
  // (`/plugins/<slug>/<sha>/`): derivato dalla sorgente alla registrazione.
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  // Sorgente https pubblica (il fetch gira senza auth): la validazione dello
  // schema — https, niente credenziali nell'URL — è in `@stubwise/shared`.
  sourceUrl: text("source_url").notNull(),
  // Sottocartella del repo che contiene il plugin (monorepo di plugin). Null =
  // il plugin è la radice della checkout.
  sourceSubdir: text("source_subdir"),
  // Ref richiesto dall'utente (tag, branch, sha): è ciò che si aggiorna.
  ref: text("ref").notNull(),
  // Sha a cui il ref è stato risolto dall'ultimo fetch riuscito: il pin in uso è
  // sempre uno sha, mai un ref mobile. Null finché mai materializzato.
  resolvedSha: text("resolved_sha"),
  // Colonna `text` con enum compile-time (come `repo_graphs.status`): nessun
  // enum Postgres, nessun CHECK.
  status: text("status", { enum: ["none", "materializing", "ready", "failed"] })
    .notNull()
    .default("none"),
  // Inventario costruito DAL WORKER leggendo la dir materializzata (skill,
  // comandi, agenti, hook, presenza di .mcp.json). Tipato sullo schema
  // condiviso: worker che scrive, server che espone e SPA che disegna nascono
  // dalla stessa dichiarazione. Chi LEGGE resta difensivo (il jsonb può venire
  // da una versione precedente del formato).
  inventory: jsonb("inventory").$type<PluginInventory>(),
  // Motivo dell'ultima materializzazione fallita, mostrato in UI.
  error: text("error"),
  smokeStatus: text("smoke_status", { enum: ["idle", "pending", "passed", "failed"] })
    .notNull()
    .default("idle"),
  smokeError: text("smoke_error"),
  /** Chi l'ha registrato e chi ne ha cambiato il ref per ultimo (0226, rimandi lotto 5). */
  registeredByUserId: uuid("registered_by_user_id").references(() => users.id, { onDelete: "set null" }),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  materializedAt: timestamp("materialized_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Coda di job del registro plugin: `materialize` (fetch + checkout + validate +
 * inventario) o `smoke` (run di verifica che le skill siano visibili al CLI).
 * Il poller del worker li claima con `FOR UPDATE SKIP LOCKED` in ordine FIFO.
 */
export const pluginJobs = pgTable(
  "plugin_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pluginId: uuid("plugin_id")
      .notNull()
      .references(() => plugins.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["materialize", "smoke"] }).notNull(),
    status: text("status", { enum: ["queued", "running", "done", "failed"] })
      .notNull()
      .default("queued"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Al più un job ATTIVO per (plugin, kind). Indice unico PARZIALE (come
    // `graph_jobs_active_unique`): i job done/failed non partecipano, quindi lo
    // storico può accumulare N materializzazioni sullo stesso plugin. È ciò che
    // impedisce due materializzazioni concorrenti della stessa dir.
    uniqueIndex("plugin_jobs_active_unique")
      .on(table.pluginId, table.kind)
      .where(sql`status IN ('queued', 'running')`),
    // Claim del worker: il job in coda più vecchio (FIFO). Indice PARZIALE: resta
    // minuscolo perché copre solo i job ancora `queued`.
    index("plugin_jobs_queued_created_at_idx")
      .on(table.createdAt)
      .where(sql`status = 'queued'`),
  ],
);

/**
 * Abilitazioni per progetto, con gli spegnimenti a grana fine. Spegnere è per
 * SOTTRAZIONE (default: tutto acceso) perché l'inventario può crescere con un
 * aggiornamento del plugin: `disabled_skills` sono nomi di skill,
 * `disabled_hooks` chiavi `<Evento>#<indice>` (es. `SessionStart#0`). Sono le
 * voci che il worker TOGLIE dalla copia filtrata del plugin per quel run — non
 * esiste una disabilitazione nativa del CLI per la singola skill di un plugin.
 */
export const projectPlugins = pgTable(
  "project_plugins",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pluginId: uuid("plugin_id")
      .notNull()
      .references(() => plugins.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    disabledSkills: text("disabled_skills").array().notNull().default([]),
    disabledHooks: text("disabled_hooks").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.pluginId] })],
);

/**
 * Riga di `plugins`: un plugin del registro d'istanza.
 *
 * Suffisso `Row` (unico nello schema) perché `Plugin` in `@stubwise/shared` è
 * già la PROIEZIONE PUBBLICA del plugin (date ISO, inventario validato): sono
 * due tipi diversi, e un file del server che li usa entrambi non deve dover
 * aliasare l'import. Stesso motivo per `ProjectPluginRow`.
 */
export type PluginRow = typeof plugins.$inferSelect;
/** Riga di `plugin_jobs`: un job di materializzazione o smoke in coda. */
export type PluginJob = typeof pluginJobs.$inferSelect;
/** Riga di `project_plugins`: l'abilitazione di un plugin su un progetto. */
export type ProjectPluginRow = typeof projectPlugins.$inferSelect;

/**
 * BRIEF SETTIMANALE di un progetto (Fase 5): il resoconto per non-tecnici che
 * un poller genera una volta a settimana, sotto il toggle
 * `projects.weeklyBriefEnabled`.
 *
 * Nome distinto dal *project brief* della documentazione (jsonb su
 * `doc_generations`, tab `/docs/$projectId/brief`): sono due cose diverse che
 * condividono solo la parola.
 *
 * `periodStart`/`periodEnd` sono DATE, non istanti: la settimana è un
 * intervallo di giorni di calendario nel fuso d'invio. L'unique
 * `(project_id, period_start)` è il gate di idempotenza del poller — due tick
 * concorrenti non generano due brief della stessa settimana.
 *
 * `status` è text con CHECK (non un enum Postgres) perché sostituire un CHECK
 * si fa dentro la migrazione che serve, mentre un valore di enum ne richiede
 * una separata dal batch. `attempts` + `lastActivityAt` sono il recovery degli
 * orfani, come per i report giornalieri: un `running` la cui attività è vecchia
 * torna `queued`, fino a un massimo di tentativi.
 */
export const projectBriefs = pgTable(
  "project_briefs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
    error: text("error"),
    // Brief completo in markdown. Null finché non generato, e anche a
    // generazione `done` se il provider AI mancava: come per il report
    // giornaliero, meglio una riga senza testo che una generazione fallita.
    summary: text("summary"),
    // Le quattro sezioni separate (`whereWeAre`, `whatChanged`, `whatBlocks`,
    // `whatWeNeed`), estratte dai marcatori dell'output. Null se non parsate.
    sections: jsonb("sections").$type<Record<string, string>>(),
    // La notifica `project.brief` pubblicata per questo brief. SET NULL:
    // archiviare o cancellare la notifica non deve portarsi via il brief.
    notificationId: uuid("notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    attempts: integer("attempts").notNull().default(0),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("project_briefs_project_period_unique").on(table.projectId, table.periodStart),
    // I brief si leggono per progetto, dal periodo più recente.
    index("project_briefs_project_period_idx").on(table.projectId, table.periodStart.desc()),
    check(
      "project_briefs_status_chk",
      sql`status in ('queued', 'running', 'done', 'failed')`,
    ),
  ],
);

/**
 * REGISTRO DELLE DECISIONI di un progetto (Fase 5).
 *
 * ⚠️ INVARIANTE: questo registro non è MAI scritto dall'AI. I writer automatici
 * (risposta a una domanda `ask_user`, approvazione/rifiuto di un piano,
 * "Procedi" del pulse) compongono i testi da template i18n nella lingua dei
 * contenuti; le voci manuali le scrive una persona. Il brief e i riassunti
 * "in breve" sono narrativa generata, questo è il FATTO: chi tocca i writer non
 * ci innesti una generazione di testo.
 *
 * `sourceKey` è la chiave di IDEMPOTENZA della voce (es. `question:<id>`,
 * `plan_review:<jobId>:<n>`, `pulse:<notificationId>`): l'unique con
 * `projectId` fa sì che un replay del writer non aggiunga una seconda riga —
 * `onConflictDoNothing` sull'unique è il contratto di `recordDecision`.
 *
 * `ticketId` e `decidedByUserId` sono ON DELETE SET NULL: cancellare il ticket
 * o l'utente non cancella la decisione, che è proprio lo storico da preservare.
 * `supersededById` marca una decisione superata da un'altra senza cancellare la
 * prima (una decisione revocata resta un fatto accaduto).
 */
export const projectDecisions = pgTable(
  "project_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // `email` (fase 6) è la conferma di una proposta nata dalla posta o dal
    // calendario: anch'essa scritta da TEMPLATE i18n, come le altre automatiche.
    // `closure` (0252): la conferma umana di una card «Sembra fatta».
    source: text("source")
      .$type<"ask_user" | "plan_review" | "pulse" | "manual" | "email" | "closure" | "automation">()
      .notNull(),
    sourceKey: text("source_key").notNull(),
    // Gli id d'origine in forma strutturata (questionId, jobId, notificationId…),
    // per risalire all'evento senza dover parsare `sourceKey`.
    sourceRef: jsonb("source_ref").$type<Record<string, unknown>>(),
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    // Il contesto in cui la decisione è stata presa (es. le alternative
    // scartate del pulse). Null = nessun contesto registrato.
    context: text("context"),
    decision: text("decision").notNull(),
    // Cosa comporta la decisione presa (es. la `consequence` dell'opzione
    // scelta in una domanda dell'agente). Null = nessuna conseguenza dichiarata.
    consequences: text("consequences"),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
    // Self-reference: la FK esiste in migrazione (ON DELETE SET NULL) ma non è
    // dichiarata qui, come per `doc_pages.parentId` — drizzle non ammette un
    // riferimento alla tabella in corso di definizione.
    supersededById: uuid("superseded_by_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // D4 della parità MCP (0237): la voce l'ha scritta o modificata la persona da
    // Claude Code, col suo PAT. Una scrittura dell'utente, non dell'AI: il
    // registro resta MAI scritto da un run del modello (decisions-never-ai).
    viaClient: text("via_client").$type<ViaClient>().default(VIA_CLIENT_DEFAULT),
    // «Accedi con Stubwise» (0274, D1): «via <app>», il nome si deriva a lettura.
    viaOAuthAppId: uuid("via_oauth_app_id").default(VIA_OAUTH_APP_DEFAULT),
  },
  (table) => [
    check("project_decisions_via_client_chk", sql`${table.viaClient} IS NULL OR ${table.viaClient} = 'claude_code'`),
    uniqueIndex("project_decisions_project_source_key_unique").on(
      table.projectId,
      table.sourceKey,
    ),
    // Le decisioni si leggono sempre per progetto, dalla più recente.
    index("project_decisions_project_decided_idx").on(table.projectId, table.decidedAt.desc()),
    check(
      "project_decisions_source_chk",
      sql`source in ('ask_user', 'plan_review', 'pulse', 'manual', 'email', 'closure', 'automation')`,
    ),
  ],
);

/** Riga di `project_briefs`: il brief settimanale di un progetto. */
export type ProjectBriefRow = typeof projectBriefs.$inferSelect;
/** Riga di `project_decisions`: una decisione registrata su un progetto. */
export type ProjectDecisionRow = typeof projectDecisions.$inferSelect;

/**
 * GOOGLE WORKSPACE registrato dall'admin (Fase 6): l'app OAuth **interna**
 * creata nella Google Cloud Console di quell'organizzazione.
 *
 * Un'app per Workspace e non una sola d'istanza: l'app interna è l'unica forma
 * che non richiede la verifica di Google per gli scope sensibili, e vale solo
 * dentro il suo dominio. `clientSecretEncrypted` è il blob AES-256-GCM (vedi
 * `secrets.ts`): non esce mai in chiaro dall'API, che risponde col solo
 * `clientSecretSet`.
 *
 * `domains` sono i domini email del Workspace, normalizzati lowercase: il
 * callback OAuth RIFIUTA una casella il cui dominio non è qui dentro
 * (`domain_mismatch`). È il confine fra una casella aziendale e un account
 * Google qualunque.
 */
export const googleWorkspaces = pgTable("google_workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  domains: text("domains").array().notNull(),
  clientId: text("client_id").notNull(),
  clientSecretEncrypted: text("client_secret_encrypted").notNull(),
  /** Le ultime 4 del client secret (0225); null senza segreto, o per le righe di prima. */
  clientSecretLast4: text("client_secret_last4"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * CASELLA GOOGLE collegata da un utente (N per utente, Fase 6).
 *
 * ⚠️ NESSUN access token è persistito: c'è solo il refresh token cifrato, e il
 * worker ottiene l'access token dal refresh a ogni ciclo, in memoria. Un dump
 * del database senza `ENCRYPTION_KEY` non dà accesso a nessuna casella.
 *
 * `workspaceId` è RESTRICT (non cascade): togliere un Workspace con caselle
 * vive è un errore dell'admin, non un'operazione da fare in silenzio — la rotta
 * risponde 409 `workspace_in_use`. `userId` invece cascata: la casella è un
 * dato personale e se ne va con l'utente.
 *
 * `nextSyncAt` (default now()) è il claim del poller — la casella appena
 * collegata è già dovuta al primo tick —, `syncAttempts` il contatore del
 * backoff, `disabledAt` + `disabledReason` la disabilitazione (fatale da Google
 * o troppi errori transitori di fila).
 */
export const googleAccounts = pgTable(
  "google_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => googleWorkspaces.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    /** `sub` dell'identità Google: stabile anche se l'email viene rinominata. */
    googleSub: text("google_sub").notNull(),
    refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
    scopes: text("scopes").array().notNull().default([]),
    /**
     * Toggle dell'utente: spente, la casella si LEGGE comunque (posta e
     * calendario si aggiornano) ma non produce proposte (area 6, decisione
     * del maintainer del 12 nov 2026, 0150; prima la casella si fermava).
     */
    proposalsEnabled: boolean("proposals_enabled").notNull().default(true),
    /**
     * Quando le proposte sono state RIACCESE (0150): la posta ingerita prima
     * (`email_messages.created_at`) non si classifica mai, così riaccenderle
     * non sforna proposte sulla posta già letta. Null = nessun taglio.
     */
    proposalsSince: timestamp("proposals_since", { withTimezone: true }),
    /** Cursore della History API di Gmail. Null = primo giro (o history scaduta). */
    gmailHistoryId: text("gmail_history_id"),
    /** Cursore incrementale del calendario `primary`. Null = primo giro. */
    calendarSyncToken: text("calendar_sync_token"),
    /**
     * Area 6, F3b: la LINEA DI BASE del calendario. `null` = il prossimo giro
     * completo è il primo dopo «tutti gli eventi»: ogni riga NUOVA che risulta
     * candidata nasce con `outcome = { type: "baseline" }` (chiusa: niente
     * proposta, card, né azione automatica), e a fine giro qui si scrive
     * `now()`. Così il deploy non sforna proposte sugli eventi già esistenti.
     * Una casella collegata dopo nasce con `now()` (default): propone come oggi.
     */
    calendarBaselineAt: timestamp("calendar_baseline_at", { withTimezone: true }).defaultNow(),
    /**
     * F3b: la linea di base della DOTTRINA NUOVA del calendario (flag
     * `MAIL_CLASSIFY_V2`). `null` = il primo giro col flag acceso: ogni riga
     * che DIVENTA candidata (nuova, o che prima non lo era) nasce chiusa
     * (`baseline`), così accendere il flag non sforna proposte sugli eventi
     * già visti. Null per tutte, anche le caselle nuove: è il flag a decidere
     * quando arriva il primo giro.
     */
    calendarV2BaselineAt: timestamp("calendar_v2_baseline_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    nextSyncAt: timestamp("next_sync_at", { withTimezone: true }).notNull().defaultNow(),
    syncAttempts: integer("sync_attempts").notNull().default(0),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason").$type<
      "revoked" | "invalid_grant" | "insufficient_scope" | "workspace_removed" | "sync_failed"
    >(),
    /**
     * «Aggiorna ora» (area 6, F1, 0149): la richiesta IN ATTESA. La scrive la
     * rotta (con `next_sync_at = now()` e un `pg_notify`), la azzera il worker
     * a fine giro di questa casella, riuscito o no. Null = nessuna richiesta.
     */
    syncRequestedAt: timestamp("sync_requested_at", { withTimezone: true }),
    /** L'ultima richiesta fatta, che resta dopo il giro: il tetto dei 60 s. */
    syncLastRequestedAt: timestamp("sync_last_requested_at", { withTimezone: true }),
    /**
     * La firma di Gmail dell'indirizzo della casella, in testo (area 6, F3,
     * decisione M del maintainer: «la firma di Gmail»), letta con
     * `gmail.modify` da `users.settings.sendAs`. Una COPIA per mostrarla nel
     * compositore senza chiamare Google a ogni apertura: la riscrive ogni
     * salvataggio di una bozza (che a Gmail parla già), e il compositore la
     * rilegge da Google solo se manca o ha più di un giorno. `null` con
     * `signature_fetched_at` valorizzato = la casella non ha firma.
     */
    signatureText: text("signature_text"),
    signatureFetchedAt: timestamp("signature_fetched_at", { withTimezone: true }),
    /**
     * Lotto 8, voce 2 (0231): gli indirizzi da cui la casella può mandare
     * (`users.settings.sendAs`, solo i VERIFICATI), con la firma di ciascuno.
     * Una COPIA come la firma: si rilegge da Google se manca o ha più di un
     * giorno (`send_as_fetched_at`). `[]` = mai letti (o casella senza
     * `gmail.modify`): vale solo l'indirizzo della casella.
     */
    sendAs: jsonb("send_as")
      .$type<{ email: string; displayName: string | null; isPrimary: boolean; isDefault: boolean; signature: string | null }[]>()
      .notNull()
      .default([]),
    sendAsFetchedAt: timestamp("send_as_fetched_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("google_accounts_email_unique").on(table.email),
    // Le caselle di un utente si leggono insieme (pagina Account, pagina Posta).
    index("google_accounts_user_id_idx").on(table.userId),
    // Claim del poller: la prossima casella dovuta. Indice PARZIALE sulle sole
    // caselle vive (dalla 0150 anche con le proposte spente: si leggono).
    index("google_accounts_due_idx")
      .on(table.nextSyncAt)
      .where(sql`disabled_at is null`),
    check(
      "google_accounts_disabled_reason_chk",
      sql`disabled_reason is null or disabled_reason in ('revoked', 'invalid_grant', 'insufficient_scope', 'workspace_removed', 'sync_failed')`,
    ),
  ],
);

/**
 * NONCE MONOUSO del flusso OAuth (Fase 6).
 *
 * Lo `state` che va e torna da Google è firmato HMAC con la chiave d'istanza,
 * ma una firma valida da sola non impedisce il REPLAY di un callback
 * intercettato: questa riga è il nonce che lo impedisce (si consuma alla prima
 * verifica) e `expiresAt` la finestra di 10 minuti oltre la quale il callback
 * non è più accettato.
 */
export const oauthStates = pgTable(
  "oauth_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    nonce: text("nonce").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => googleWorkspaces.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Valorizzato alla prima verifica riuscita: un secondo callback è rifiutato. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * Rimandi, lotto 4 (§6, 0221): dove torna il callback. `desktop` = la pagina
     * `/#/desktop-google` con `returnState` (lo state dell'app, non quello
     * firmato); null = il web di sempre. Li decide `beginConnect`, MAI la query
     * del callback.
     */
    client: text("client").$type<"web" | "desktop">(),
    returnState: text("return_state"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("oauth_states_nonce_unique").on(table.nonce),
    // Potatura degli state scaduti.
    index("oauth_states_expires_at_idx").on(table.expiresAt),
  ],
);

/**
 * MESSAGGIO GMAIL (Fase 6): ogni mail ricevuta (dal 29 nov 2026 non c'è più
 * un cancello né regole della posta), più il contesto dei thread.
 *
 * `textExcerpt` è il testo già ripulito e CAPATO (≤ 20k con marcatore): il MIME
 * originale non si conserva e gli allegati non entrano affatto — di un allegato
 * resta il link al thread. `projectId` è il progetto scelto dalla
 * classificazione quando è uno solo (SET NULL: cancellarlo non cancella la
 * posta); `candidateProjectIds` è rimasto dalle regole di prima (oggi vuoto).
 *
 * `status` e `signal` sono text con CHECK e non enum Postgres, per la stessa
 * ragione di `project_briefs.status`: sostituire un CHECK si fa nella
 * migrazione che serve, un valore di enum ne richiede una separata dal batch.
 *
 * L'unique `(accountId, gmailMessageId)` è l'IDEMPOTENZA del poller: il tick
 * inserisce con `onConflictDoNothing`, quindi rileggere la stessa history due
 * volte non duplica niente.
 */
export const emailMessages = pgTable(
  "email_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => googleAccounts.id, { onDelete: "cascade" }),
    gmailMessageId: text("gmail_message_id").notNull(),
    threadId: text("thread_id").notNull(),
    fromAddress: text("from_address").notNull(),
    fromName: text("from_name"),
    toAddresses: text("to_addresses").array().notNull().default([]),
    /**
     * Chi è in COPIA (16 set 2026). Il dato arriva dalla stessa risposta
     * `format=metadata` degli altri header — `Cc` è in
     * `DEFAULT_METADATA_HEADERS` e l'ammissione della fase 6c lo guarda già
     * (`admit()`, `ccAddresses`): prima di questa colonna il worker lo
     * leggeva, ci decideva sopra e lo buttava.
     *
     * ⚠️ **NULLABLE, e NON `notNull().default([])` come `toAddresses` qui
     * sopra — non è un'incoerenza da uniformare.** I due valori dicono cose
     * diverse:
     *   - `null` = «riga scritta PRIMA di questa colonna, non lo sappiamo»;
     *   - `[]`   = «lo sappiamo, non c'era nessuno in copia».
     *
     * Ci si regge INTERAMENTE lo script di recupero delle righe storiche
     * (`apps/server/scripts/backfill-email-cc.ts`), la cui condizione di
     * ripresa è `cc_addresses is null`. Con un default `[]` quella condizione
     * smetterebbe di distinguere le righe mai guardate da quelle senza copia,
     * e lo script ri-scaricherebbe da Gmail A OGNI LANCIO ogni email che
     * legittimamente non aveva nessuno in copia — cioè la maggioranza.
     * Chi legge non vede la differenza (in risposta si appiattisce a `[]`):
     * la distinzione esiste per il recupero.
     */
    ccAddresses: text("cc_addresses").array(),
    subject: text("subject"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    /** Etichette Gmail del messaggio: le usa il routing (`gmail_label`). */
    labels: text("labels").array().notNull().default([]),
    /**
     * Letto / non letto, sincronizzato con Gmail (area 6, F1, D5 = b; 0149):
     * dall'etichetta `UNREAD` all'ingestione, poi dai cambi della history a
     * ogni giro e dalla rotta «segna come letto» (scritto SOLO dopo il sì di
     * Google). Null = non ancora saputo (righe di prima), letto come `false`.
     * `labels` qui sopra non si rilegge dalla history: non è questa la fonte.
     */
    unread: boolean("unread"),
    /**
     * Area 6, F2 (0151): il Message-ID RFC dell'header, la chiave dell'email
     * fra le caselle (la stessa email in due caselle si classifica una volta
     * e ha UNA proposta per progetto, D4). Null nelle righe di prima.
     */
    rfcMessageId: text("rfc_message_id"),
    /**
     * Lo stato della classificazione NUOVA (D3): `off` (nessuna casella che
     * la contiene ha le proposte accese), `pending`, `failed`, `done`. Null =
     * righe di prima (il percorso di `status`).
     */
    classificationState: text("classification_state").$type<"off" | "pending" | "failed" | "done">(),
    /**
     * Area 6, F5a (0165): `transcript` per l'email degli appunti di Gemini,
     * riconosciuta dal worker SOLO con mittente, DKIM di google.com e link al
     * Doc (fail-closed: in dubbio è un'email). La classificazione nuova la
     * salta: le sue proposte sono quelle della riunione (`meeting_notes`).
     */
    kind: text("kind").$type<"email" | "transcript">().notNull().default("email"),
    /** Importanza (D3, tre livelli del prototipo), solo con `done`. */
    importance: text("importance").$type<"high" | "normal" | "low">(),
    /** Scadenza estratta dal modello: una DATA (`YYYY-MM-DD`), non un istante. */
    dueDate: date("due_date", { mode: "string" }),
    /** I progetti candidati fra cui il modello è incerto («Quale progetto?»). */
    uncertainProjectIds: uuid("uncertain_project_ids").array().notNull().default([]),
    textExcerpt: text("text_excerpt"),
    /**
     * AMMESSO dal cancello dell'ammissione (fase 6c, `admit()`), oppure
     * tirato dentro come CONTESTO del thread di un messaggio ammesso
     * («la posta si legge per conversazione» §2, migrazione 0077).
     *
     * Da qui discende tutto: solo un messaggio `admitted` può essere
     * classificato e generare una proposta, e **`admitted = false` non
     * diventa mai una card, in nessun percorso**. È il limite che rende
     * accettabile l'allargamento del cancello — vedi CLAUDE.md.
     *
     * ⚠️ Non è un valore di `status`, di proposito: lo stato è un PERCORSO
     * (`new → classified → proposed → …`) che un messaggio di contesto non
     * fa mai. E la potatura lo tratta a parte: un messaggio di contesto non
     * ha figli `email_proposals`, quindi soddisferebbe banalmente la
     * condizione della fase 6b e sarebbe il PRIMO a sparire, lasciando una
     * conversazione coi buchi (`pruneOldEmails`, Task 9).
     */
    /**
     * Area 8, «Clienti in attesa» (0183): il giudizio di Claude «serve una MIA
     * risposta?» su questo messaggio come ULTIMO del thread, per questa
     * casella. Null = non giudicato; vale solo finché il messaggio è l'ultimo.
     */
    replyJudgment: jsonb("reply_judgment").$type<{ needsMyReply: boolean; reason: string; model?: string; at: string } | { error: string; at: string }>(),
    replyJudgmentAttempts: smallint("reply_judgment_attempts").notNull().default(0),
    admitted: boolean("admitted").notNull().default(true),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    candidateProjectIds: uuid("candidate_project_ids").array().notNull().default([]),
    /**
     * Fase 6b: TUTTI i progetti a cui questo messaggio è visibile — non solo
     * `projectId` (il risolto) ma anche i `candidateProjectIds` che non hanno
     * vinto il routing. Popolato dal backfill della 0070 per le righe
     * preesistenti e da chi risolve il routing per quelle nuove; le proposte
     * per-progetto in `email_proposals` vivono per ognuno di questi id.
     */
    scopeProjectIds: uuid("scope_project_ids").array().notNull().default([]),
    status: text("status")
      .$type<"new" | "classified" | "proposed" | "actioned" | "ignored" | "failed">()
      .notNull()
      .default("new"),
    signal: text("signal").$type<"decision" | "request" | "deadline" | "blocker" | "none">(),
    /** Output della classificazione già RIVALIDATO (referenti compresi). */
    classification: jsonb("classification").$type<Record<string, unknown>>(),
    /** La proposta pubblicata per questo messaggio. SET NULL come per i brief. */
    proposalNotificationId: uuid("proposal_notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    /** Esito dell'azione confermata (id creati, esito `exists`, `cancelled`…). */
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("email_messages_account_message_unique").on(table.accountId, table.gmailMessageId),
    // Fase 2 del tick: i messaggi `new` di una casella, da classificare.
    index("email_messages_account_status_idx").on(table.accountId, table.status),
    // La stessa query dalla 0077, che ora esclude il contesto: indice
    // PARZIALE sui soli ammessi invece di allargare quello sopra, che serve
    // anche a letture che il contesto lo vogliono.
    index("email_messages_admitted_idx")
      .on(table.accountId, table.status)
      .where(sql`${table.admitted}`),
    // La posta di un progetto, dalla più recente (pagina Posta, contesto).
    index("email_messages_project_received_idx").on(table.projectId, table.receivedAt.desc()),
    check(
      "email_messages_status_chk",
      sql`status in ('new', 'classified', 'proposed', 'actioned', 'ignored', 'failed')`,
    ),
    check(
      "email_messages_signal_chk",
      sql`signal is null or signal in ('decision', 'request', 'deadline', 'blocker', 'none')`,
    ),
    check("email_messages_kind_chk", sql`kind in ('email', 'transcript')`),
  ],
);

/**
 * CACHE del corpo originale di un messaggio (migrazione 0076, «la posta si
 * legge per conversazione» §1): una riga per messaggio, `ON DELETE CASCADE`
 * dal padre.
 *
 * Esiste perché ogni tap su «Mostra l'originale» ri-scaricava il messaggio da
 * Gmail — si usciva dalla schermata, si rientrava, e lo ri-scaricava.
 *
 * ⚠️ `bodyHtml` è l'HTML **GREZZO**. `sanitizeEmailHtml` (`@stubwise/google`)
 * resta nel percorso di RISPOSTA e gira a ogni lettura: conservare il
 * sanificato congelerebbe ogni riga alla versione del filtro che l'ha
 * scritta, mentre così una correzione al filtro vale retroattivamente su
 * tutta la cache, senza migrazioni di dati. Il rischio dell'HTML non è stare
 * in una colonna (lì è dato, non viene eseguito) — è cosa esce verso il
 * client, e quello esce sanificato sempre.
 *
 * ⚠️ Una TABELLA A SÉ, non una colonna accanto a `emailMessages.textExcerpt`,
 * ed è una distinzione di significato: l'estratto è ciò che la
 * CLASSIFICAZIONE ha letto (il testo su cui il modello ha deciso), questa è
 * una copia per CHI LEGGE che nessun altro codice consulta. Vedi l'invariante
 * in CLAUDE.md.
 *
 * ⚠️ Nessuna scadenza: un messaggio Gmail è immutabile. L'unico modo in cui
 * questa cache diventa falsa è che il messaggio sparisca da Gmail, e allora
 * sparisce la riga padre e con lei questa — per questo la potatura di
 * `email_messages` non va toccata per la cache.
 */
export const emailBodies = pgTable("email_bodies", {
  emailMessageId: uuid("email_message_id")
    .primaryKey()
    .references(() => emailMessages.id, { onDelete: "cascade" }),
  /**
   * Gli header COME LI HA MANDATI GMAIL. `null` = l'header non c'era, ed è
   * ciò che fa scattare il fallback sulla riga padre che la rotta fa già
   * oggi (`full.headers.subject ?? message.subject`).
   */
  subject: text("subject"),
  fromAddress: text("from_address"),
  toAddresses: text("to_addresses").array(),
  ccAddresses: text("cc_addresses").array().notNull().default([]),
  /** `text/plain` se c'era. `null` quando il messaggio aveva solo HTML: la conversione la fa la rotta. */
  bodyText: text("body_text"),
  /** HTML GREZZO, vedi il docblock. `null` se non c'era una parte HTML — mai una stringa vuota. */
  bodyHtml: text("body_html"),
  /** Metadati degli allegati: il contenuto non si scarica né si conserva. */
  attachments: jsonb("attachments")
    .$type<{ filename: string; mimeType: string | null }[]>()
    .notNull()
    .default([]),
  /** Quando è stato letto da Gmail: la risposta lo espone, così la copy dice la verità. */
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Lotto 9, voce 2 (a): la scelta del progetto di un evento singolo con più
 * progetti candidati (`calendar_events.project_guess`). `projectId` è uno dei
 * `candidates` o `null` (il modello non è sicuro, o i tentativi sono finiti:
 * nasce la «Quale progetto?»). `reason` è il motivo breve del modello (testo
 * GENERATO: non si mostra e non entra mai nel registro decisioni). `by`:
 * `model` (il run), `reused` (copiato da un'altra copia dello stesso
 * `ical_uid`), `exhausted` (tentativi finiti), `person` (scelto da una
 * persona sulla «Quale progetto?»), `single` (gli invitati portano ormai a
 * meno di due progetti: niente da scegliere, nessun run).
 */
export interface CalendarProjectGuess {
  projectId: string | null;
  reason: string;
  at: string;
  by: "model" | "reused" | "exhausted" | "person" | "single";
  candidates: string[];
}

/**
 * EVENTO del calendario `primary` di una casella, in perimetro come la posta
 * (Fase 6).
 *
 * `fingerprint` (giorno + titolo) è ciò che impedisce di riproporre lo stesso
 * appuntamento quando Google lo restituisce modificato: uno spostamento
 * d'orario nello stesso giorno NON è una proposta nuova. `status` è quello di
 * Google: un evento `cancelled` chiude la riga con un esito, senza mutare
 * niente.
 *
 * Per il calendario NON c'è nessun run del modello: la proposta di milestone è
 * deterministica (titolo + data), quindi qui non esiste una `classification`.
 * L'unica eccezione (lotto 9, voce 2 (a)) è la scelta del PROGETTO fra più
 * candidati, in `project_guess` ({@link CalendarProjectGuess}).
 */
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => googleAccounts.id, { onDelete: "cascade" }),
    googleEventId: text("google_event_id").notNull(),
    title: text("title"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    allDay: boolean("all_day").notNull().default(false),
    /**
     * Partecipanti CON lo stato di risposta (fase 9, Task 2 — migrazione
     * 0075 con backfill: prima un `text[]` di sole email, lo stato che
     * Google manda veniva scartato). Forma condivisa con
     * `GoogleCalendarEvent.attendees` (`packages/google`) — vedi
     * `CalendarAttendee` in `@stubwise/shared`, la SOLA fonte di verità.
     */
    attendees: jsonb("attendees").$type<CalendarAttendee[]>().notNull().default([]),
    organizer: text("organizer"),
    /**
     * La descrizione dell'evento (15 set 2026, §2), **HTML NON FIDATO e
     * GREZZO**: la scrive chiunque abbia creato l'invito. Si sanifica alla
     * LETTURA con `sanitizeEmailHtml`, mai in scrittura — stessa regola del
     * corpo di un'email (`email_bodies`), e per lo stesso motivo: col grezzo
     * una correzione al filtro vale retroattivamente su tutte le righe, senza
     * migrazioni di dati. Il rischio dell'HTML non è stare in una colonna —
     * lì è dato, non viene eseguito — è cosa esce verso il client.
     */
    description: text("description"),
    /** Dove si tiene, testo libero NON FIDATO (una stanza, un indirizzo, un link incollato). */
    location: text("location"),
    /** Il link Meet, quando c'è. */
    hangoutLink: text("hangout_link"),
    /** Gli altri modi di partecipare: numeri di telefono, PIN, link alternativi. */
    conferenceEntryPoints: jsonb("conference_entry_points")
      .$type<CalendarConferenceEntryPoint[]>()
      .notNull()
      .default([]),
    /**
     * I promemoria impostati SU GOOGLE. ⚠️ Stubwise non li fa scattare, e la
     * UI lo dice: sono un'informazione vera su cosa farà Google, non una
     * promessa nostra. Chi un domani volesse farli scattare sta aggiungendo
     * una funzione, non riempiendo un campo.
     */
    reminders: jsonb("reminders").$type<CalendarReminder[]>().notNull().default([]),
    /**
     * L'evento usa i promemoria PREDEFINITI del calendario. Non è ridondante
     * con `reminders` vuoto: «quelli che hai messo tu di default» e «nessun
     * promemoria» sono due cose diverse, e i predefiniti stanno in
     * `calendarList`, che non leggiamo.
     */
    remindersUseDefault: boolean("reminders_use_default").notNull().default(false),
    /** Link diretto all'evento su Google Calendar (fase 9, Task 2). `null` se Google non lo manda. */
    htmlLink: text("html_link"),
    status: text("status").$type<"confirmed" | "tentative" | "cancelled">(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    proposalNotificationId: uuid("proposal_notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    fingerprint: text("fingerprint").notNull(),
    /**
     * L'id dell'evento PADRE su Google se questa occorrenza appartiene a una
     * serie ricorrente (fase 7b). `null` per un evento singolo — la
     * maggioranza. È la chiave con cui {@link calendarSeries} riconosce la
     * serie, insieme ad `accountId`.
     */
    recurringEventId: text("recurring_event_id"),
    /**
     * Area 6, F3b: il calendario salva TUTTI gli eventi della finestra.
     * `proposal_candidate` separa l'evento VISTO dal candidato a una proposta:
     * solo un candidato può diventarlo (a flag spento: le regole di oggi,
     * `routeEvent(...).inScope`). Default true: le righe di prima erano tutte
     * in perimetro.
     */
    proposalCandidate: boolean("proposal_candidate").notNull().default(true),
    /** Il tipo di Google (`default`, `outOfOffice`, `focusTime`, `fromGmail`…), aperto. */
    eventType: text("event_type"),
    /** `opaque` | `transparent`: un evento «libero» non occupa (F4). */
    transparency: text("transparency"),
    /** Chi ha deciso il progetto: le regole, la dottrina nuova, una persona. */
    projectBy: text("project_by").$type<"rules" | "model" | "manual">(),
    /** F4: la versione di Google (If-Match: una scrittura su un evento cambiato è `changed_on_google`). */
    etag: text("etag"),
    /** F4: lo stesso evento in tutti i calendari che lo vedono (il progetto a mano vale per tutti, Q1). */
    icalUid: text("ical_uid"),
    /** F4: `default` | `public` | `private` | `confidential`. Un `private` occupa, senza dettagli. */
    visibility: text("visibility"),
    /** F4: l'organizzatore è la casella (canEdit). */
    organizerSelf: boolean("organizer_self").notNull().default(false),
    /**
     * F5a (0165): gli allegati dell'evento (`fileId`, titolo, tipo, link):
     * Gemini ci attacca il Doc degli appunti, ed è il collegamento più sicuro
     * fra la sua email e la riunione. Testo NON fidato.
     */
    attachments: jsonb("attachments").$type<{ fileId: string | null; title: string | null; mimeType: string | null; fileUrl: string | null }[]>().notNull().default([]),
    /**
     * Lotto 9, voce 2 (d), 0234: la proposta CONDIVISA fra gli invitati a cui
     * questa copia dell'evento è stata legata ({@link calendarProposals}). È
     * il marcatore del percorso condiviso: una riga legata non passa più dal
     * percorso per casella. `null` per le occorrenze delle serie (sempre per
     * casella) e per le righe di prima.
     */
    calendarProposalId: uuid("calendar_proposal_id").references((): AnyPgColumn => calendarProposals.id, { onDelete: "set null" }),
    /**
     * Lotto 9, voce 2 (a), 0235: il progetto INDOVINATO per un evento singolo
     * con più progetti candidati (dottrina nuova). `null` = da indovinare;
     * `projectId: null` = il modello non è sicuro (o i tentativi sono finiti)
     * e l'evento diventa una «Quale progetto?» condivisa fra i `candidates`.
     * Le copie dello stesso `ical_uid` lo riusano (`calendar-guess.ts`).
     */
    projectGuess: jsonb("project_guess").$type<CalendarProjectGuess>(),
    /** I tentativi FALLITI della scelta (errore del modello), con un tetto. */
    projectGuessAttempts: smallint("project_guess_attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("calendar_events_account_event_unique").on(table.accountId, table.googleEventId),
    index("calendar_events_calendar_proposal_id_idx").on(table.calendarProposalId),
    // "Questo appuntamento l'abbiamo già trattato?": la lettura per fingerprint
    // dentro la casella, fatta per ogni evento di ogni ciclo.
    index("calendar_events_account_fingerprint_idx").on(table.accountId, table.fingerprint),
    // "Le occorrenze di questa serie": la fase D ("gli appuntamenti visti" per
    // serie) e il propose phase (isReadyForProposal consapevole della serie).
    index("calendar_events_account_recurring_idx").on(table.accountId, table.recurringEventId),
    // F3b: `range` per casella e finestra, e la potatura (`starts_at` vecchio).
    index("calendar_events_account_starts_idx").on(table.accountId, table.startsAt),
    // F4: tutte le righe dello stesso evento (il progetto a mano, Q1).
    index("calendar_events_ical_uid_idx").on(table.icalUid),
    // La potatura: un DELETE su tutta la tabella per la fine dell'evento (review F3b).
    index("calendar_events_ends_idx").using("btree", sql`coalesce(${table.endsAt}, ${table.startsAt})`),
    check(
      "calendar_events_status_chk",
      sql`status is null or status in ('confirmed', 'tentative', 'cancelled')`,
    ),
  ],
);

/**
 * CONFIGURAZIONE di una serie ricorrente riconosciuta (fase 7b).
 *
 * Chiavata su `(account_id, recurring_event_id)`: lo stesso
 * `recurring_event_id` che Google mette su ogni occorrenza. Una riga qui non
 * nasce mai da sola — la crea la prima volta che l'utente configura la serie
 * dalla sezione Calendario (`PUT /me/calendar/series/:recurringEventId`); fino
 * ad allora la serie esiste solo come gruppo di righe in `calendar_events`,
 * spenta per definizione (nessuna configurazione = non pronta, vedi
 * `isReadyForProposal` in `apps/worker/src/google/calendar.ts`).
 *
 * `enabled` default `false`: è la lezione delle 730 notifiche del 9 settembre
 * 2026 (design §4) — una serie nuova non deve poter fare niente da sola.
 * `projectId` si FISSA all'attivazione (SET NULL se il progetto viene
 * cancellato: la serie torna a non avere un progetto, e quindi non pronta) e
 * non si ri-deduce mai a ogni occorrenza, a differenza del routing della
 * posta: lo stesso appuntamento ricorrente non deve poter finire su progetti
 * diversi a seconda di chi era invitato quella volta.
 */
/**
 * La REGOLA DI RICORRENZA di una serie, letta dall'evento PADRE su Google
 * (15 set 2026, §2, Task 7).
 *
 * ⚠️ **Perché una tabella a sé e non una colonna su {@link calendarSeries}.**
 * Le due hanno proprietari e cicli di vita diversi: `calendar_series` è la
 * CONFIGURAZIONE di una persona, e spegnere una serie la CANCELLA
 * (`DELETE /api/me/calendar/series/:id` — «una serie mai configurata e una
 * spenta di nuovo sono la stessa cosa»). La ricorrenza è invece un FATTO su
 * Google: non ha ragione di sparire quando qualcuno spegne un'automazione, e
 * se sparisse il giro dopo il poller la ri-scaricherebbe — una chiamata in
 * più per ogni spegnimento.
 *
 * ⚠️ **Una riga qui non accende e non configura niente**: nessun cancello la
 * legge, `isReadyForProposal` non sa che esista. È solo «che regola ha questa
 * serie su Google», per poterla dire a parole.
 *
 * `recurrence` sta GREZZA (`RRULE:FREQ=WEEKLY;BYDAY=MO`, più eventuali
 * `EXDATE`/`RDATE`): tradurla in parole è lavoro di LETTURA, e conservare la
 * traduzione la congelerebbe alla lingua e alla versione del parser del
 * giorno in cui è stata scritta.
 */
export const calendarSeriesRecurrence = pgTable(
  "calendar_series_recurrence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => googleAccounts.id, { onDelete: "cascade" }),
    recurringEventId: text("recurring_event_id").notNull(),
    recurrence: text("recurrence").array().notNull().default([]),
    /** Quando l'abbiamo letta: è ciò che evita di richiederla a ogni tick. */
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("calendar_series_recurrence_account_event_unique").on(
      table.accountId,
      table.recurringEventId,
    ),
  ],
);

export const calendarSeries = pgTable(
  "calendar_series",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => googleAccounts.id, { onDelete: "cascade" }),
    recurringEventId: text("recurring_event_id").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    action: text("action").$type<"backlog_item" | "milestone" | "reminder">().notNull().default("milestone"),
    leadDays: integer("lead_days").notNull().default(2),
    /** `false` = propone e aspetta un tap; `true` = esegue e lo rende visibile (design §4: MAI un job AI). */
    auto: boolean("auto").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("calendar_series_account_recurring_unique").on(table.accountId, table.recurringEventId),
    check("calendar_series_lead_days_chk", sql`lead_days between 0 and 30`),
    check(
      "calendar_series_action_chk",
      sql`action in ('backlog_item', 'milestone', 'reminder')`,
    ),
  ],
);

/**
 * UNA RIUNIONE REGISTRATA (area 6, F5a, 0165): gli appunti di Gemini, uno per
 * Doc (`doc_file_id` unico: la stessa email arriva a più caselle). Il Doc si
 * legge SOLO con la casella che ha ricevuto la prima copia
 * (`source_message_id`), con `drive.readonly`; il testo NON si salva — resta
 * su Google, e serve solo al run. `summary` è NARRATIVA generata (mai nel
 * registro decisioni).
 *
 * ⚠️ Chi la vede NON è scritto qui: si deriva a lettura
 * (`meeting-visibility.ts` in `@stubwise/notifications`) dagli invitati
 * ATTUALI dell'evento collegato (`ical_uid`, le righe di `calendar_events`)
 * — `attendee_emails` è solo il ripiego quando non ne resta nessuna — o,
 * senza evento, dai destinatari dell'email. È l'eccezione dichiarata a
 * «Posta e Calendario personali» (`docs/invariants/mail-calendar.md`).
 */
export const meetingNotes = pgTable(
  "meeting_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    docFileId: text("doc_file_id").notNull(),
    rfcMessageId: text("rfc_message_id"),
    sourceMessageId: uuid("source_message_id")
      .notNull()
      .references(() => emailMessages.id, { onDelete: "cascade" }),
    /** L'evento collegato (C3 del piano), se c'è. */
    icalUid: text("ical_uid"),
    eventStartsAt: timestamp("event_starts_at", { withTimezone: true }),
    eventTitle: text("event_title"),
    docTitle: text("doc_title"),
    docStatus: text("doc_status").$type<"reading" | "ready" | "unreachable">().notNull().default("reading"),
    docReason: text("doc_reason").$type<"scope_missing" | "not_shared" | "deleted" | "too_long" | "not_verified">(),
    /**
     * Review F5a, punto 2 (0166): TUTTI i link a un Google Doc dell'email, in
     * ordine. Il primo può venire dal titolo della riunione (lo sceglie
     * l'organizzatore): il worker legge solo il candidato che VERIFICA su Drive
     * (`doc_file_id` diventa quello), altrimenti `not_verified`.
     */
    docCandidates: text("doc_candidates").array().notNull().default([]),
    summary: text("summary"),
    attendeeEmails: text("attendee_emails").array().notNull().default([]),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("meeting_notes_doc_file_id_unique").on(table.docFileId),
    index("meeting_notes_ical_uid_idx").on(table.icalUid),
    index("meeting_notes_reading_idx").on(table.nextAttemptAt).where(sql`doc_status = 'reading'`),
    check("meeting_notes_doc_status_chk", sql`doc_status in ('reading', 'ready', 'unreachable')`),
    check("meeting_notes_doc_reason_chk", sql`doc_reason is null or doc_reason in ('scope_missing', 'not_shared', 'deleted', 'too_long', 'not_verified')`),
  ],
);

/**
 * PROPOSTA per-progetto di un messaggio email (fase 6b — multi-progetto).
 * `email_messages` resta il messaggio grezzo con un solo esito legacy; questa
 * tabella è la riga FIGLIA, una per ogni progetto nello `scopeProjectIds` del
 * messaggio che ha almeno una proposta: ogni progetto vede, approva e ignora
 * le SUE proposte indipendentemente dagli altri.
 *
 * `classification` è NOT NULL (a differenza di quella, nullable, del
 * messaggio): una riga qui esiste solo quando la classificazione per QUEL
 * progetto è già stata prodotta. `status` e le colonne di esito rispecchiano
 * `email_messages` ma sono per-progetto: la stessa email può essere
 * `actioned` per un progetto e ancora `classified` per un altro.
 *
 * L'unique `(email_message_id, project_id)` è l'idempotenza di chi crea le
 * righe figlie (una sola proposta per coppia messaggio/progetto); il cascade
 * su entrambe le FK segue lo stesso principio di `email_messages`: cancellare
 * il messaggio o il progetto non deve lasciare proposte orfane.
 */
export const emailProposals = pgTable(
  "email_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    emailMessageId: uuid("email_message_id")
      .notNull()
      .references(() => emailMessages.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    status: text("status")
      .$type<"classified" | "proposed" | "actioned" | "ignored" | "failed">()
      .notNull()
      .default("classified"),
    /** {summary, proposals[], recommendedIndex} DI QUESTO progetto. */
    classification: jsonb("classification").$type<Record<string, unknown>>().notNull(),
    proposalNotificationId: uuid("proposal_notification_id").references(() => notifications.id, {
      onDelete: "set null",
    }),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    error: text("error"),
    /**
     * Area 6, F2 (0151, D4): la chiave della proposta CONDIVISA (unica con
     * `project_id`); null nelle righe di prima, che restano per casella.
     */
    rfcMessageId: text("rfc_message_id"),
    /**
     * Chi la riceve: `mailbox_owner` (le righe di prima, una casella) o
     * `mail_recipients` (i destinatari in Stubwise membri del progetto, in
     * `email_proposal_recipients`; MAI gli admin non destinatari).
     */
    audience: text("audience").$type<"mailbox_owner" | "mail_recipients" | "meeting_invitees">().notNull().default("mailbox_owner"),
    /**
     * F5a (0165): la riunione da cui nasce una proposta con `audience =
     * meeting_invitees` (gli invitati di Stubwise, vedi `meeting_notes`).
     */
    meetingNoteId: uuid("meeting_note_id").references(() => meetingNotes.id, { onDelete: "cascade" }),
    /** La decisione, una per tutti: chi e quando. */
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** La conferma PARZIALE: gli indici delle azioni eseguite (null = tutte o nessuna). */
    confirmedIndices: integer("confirmed_indices").array(),
    /** Cosa è nato: `[{ kind, id, code }]` (i codici, «AUD-12»). */
    results: jsonb("results").$type<{ kind: string; id: string; code: string | null }[]>(),
    /**
     * Le azioni chiuse DA SOLE mentre la proposta resta aperta (0263, chiusura
     * per azione, `docs/plans/2026-12-09-chiusure-fra-thread-design.md` parte B):
     * l'indice in `classification.actions`, la mail che l'ha detta fatta, quando
     * la riga `closures` della chiusura e ciò che è nato (null se l'azione non
     * fa nascere una voce). Null = nessuna. I risultati stanno anche in
     * `results`, accumulati; `confirmed_indices` resta la conferma di una persona.
     */
    autoDone: jsonb("auto_done").$type<
      { index: number; byEmailMessageId: string; at: string; closureId: string | null; result: { kind: string; id: string; code: string | null } | null }[]
    >(),
    handedAt: timestamp("handed_at", { withTimezone: true }),
    handedByUserId: uuid("handed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("email_proposals_rfc_message_id_project_id_unique")
      .on(table.rfcMessageId, table.projectId)
      .where(sql`rfc_message_id is not null`),
    uniqueIndex("email_proposals_email_message_id_project_id_unique").on(
      table.emailMessageId,
      table.projectId,
    ),
    // Claim di una proposta non ancora pubblicata: le sole righe classificate
    // e senza notifica sono candidate al prossimo giro del poller. Parziale
    // (e non su tutto `email_message_id`) perché è lo stesso claim di
    // `email_messages` prima della fase 6b — un progetto alla volta, non
    // l'intera coda.
    index("email_proposals_claim_idx")
      .on(table.emailMessageId)
      .where(sql`status = 'classified' and proposal_notification_id is null`),
    check(
      "email_proposals_status_chk",
      sql`status in ('classified', 'proposed', 'actioned', 'ignored', 'failed')`,
    ),
    check("email_proposals_audience_chk", sql`audience in ('mailbox_owner', 'mail_recipients', 'meeting_invitees')`),
  ],
);

/**
 * I destinatari di una proposta CONDIVISA (area 6, F2, 0151, D4): i
 * destinatari dell'email (mittente, to, cc) che sono utenti di Stubwise e
 * membri del progetto, uno per persona, con la notifica della loro inbox.
 * Una persona che non è qui non vede la proposta.
 */
export const emailProposalRecipients = pgTable(
  "email_proposal_recipients",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => emailProposals.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    notificationId: uuid("notification_id").references(() => notifications.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "email_proposal_recipients_pk", columns: [table.proposalId, table.userId] }),
    index("email_proposal_recipients_user_id_idx").on(table.userId),
    index("email_proposal_recipients_notification_id_idx").on(table.notificationId),
  ],
);

/**
 * LE PROPOSTE DEL CALENDARIO CONDIVISE fra gli invitati (lotto 9, voce 2 (d),
 * 0234). Una per appuntamento e progetto: `ical_uid` riconosce lo stesso
 * evento fra le caselle (le copie sono un evento solo), l'unique
 * `(ical_uid, project_id)` è l'idempotenza di chi la crea — la prima casella
 * che la trova la crea, le altre ci si legano. Audience `event_invitees`: gli
 * invitati di Stubwise che non hanno rifiutato e sono membri ESPLICITI del
 * progetto, scritti in {@link calendarProposalRecipients}. Solo gli eventi
 * SINGOLI: le occorrenze delle serie restano per casella
 * (`calendar_events.proposal_notification_id`).
 *
 * `title`/`starts_at`/`all_day` sono una copia dell'evento al momento della
 * proposta: l'estratto «titolo · data» lo vede ogni destinatario, anche chi
 * non ha l'evento nel suo calendario. Lo stato e l'esito sono qui, mai sulle
 * righe `calendar_events`.
 */
export const calendarProposals = pgTable(
  "calendar_proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    icalUid: text("ical_uid").notNull(),
    /**
     * Il progetto della proposta. `null` (lotto 9, voce 2 (a), 0235) = una
     * «Quale progetto?»: la domanda fra `candidateProjectIds`, UNA per
     * appuntamento (indice unico parziale); decisa, chi l'ha decisa sceglie il
     * progetto e l'evento torna al percorso di progetto.
     */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** Solo per la «Quale progetto?» (`projectId` nullo): i progetti fra cui scegliere. */
    candidateProjectIds: uuid("candidate_project_ids").array(),
    audience: text("audience").$type<"event_invitees">().notNull().default("event_invitees"),
    /** La copia dell'evento da cui è nata (la casella che l'ha trovata per prima). */
    calendarEventId: uuid("calendar_event_id").references((): AnyPgColumn => calendarEvents.id, { onDelete: "set null" }),
    googleEventId: text("google_event_id").notNull(),
    title: text("title"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    allDay: boolean("all_day").notNull().default(false),
    status: text("status").$type<"proposed" | "actioned" | "ignored" | "failed">().notNull().default("proposed"),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    error: text("error"),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("calendar_proposals_ical_uid_project_id_unique").on(table.icalUid, table.projectId),
    uniqueIndex("calendar_proposals_ical_uid_choose_unique").on(table.icalUid).where(sql`project_id is null`),
    check("calendar_proposals_choose_chk", sql`(project_id is null) = (candidate_project_ids is not null)`),
    check("calendar_proposals_status_chk", sql`status in ('proposed', 'actioned', 'ignored', 'failed')`),
    check("calendar_proposals_audience_chk", sql`audience in ('event_invitees')`),
  ],
);

/**
 * I destinatari di una proposta del calendario condivisa (0234): uno per
 * persona, con la card della sua inbox. `declined_at`: ha rifiutato l'invito
 * DOPO la pubblicazione — la sua card è chiusa, e la proposta per lui non
 * c'è più. Una persona che non è qui non la vede.
 */
export const calendarProposalRecipients = pgTable(
  "calendar_proposal_recipients",
  {
    proposalId: uuid("proposal_id")
      .notNull()
      .references(() => calendarProposals.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    notificationId: uuid("notification_id").references(() => notifications.id, { onDelete: "set null" }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "calendar_proposal_recipients_pk", columns: [table.proposalId, table.userId] }),
    index("calendar_proposal_recipients_user_id_idx").on(table.userId),
    index("calendar_proposal_recipients_notification_id_idx").on(table.notificationId),
  ],
);

/** Riga di `google_workspaces`: un Workspace con la sua app OAuth interna. */
export type GoogleWorkspaceRow = typeof googleWorkspaces.$inferSelect;
/** Riga di `google_accounts`: una casella Google collegata da un utente. */
export type GoogleAccountRow = typeof googleAccounts.$inferSelect;
/** Riga di `oauth_states`: il nonce monouso di un flusso OAuth in corso. */
export type OauthStateRow = typeof oauthStates.$inferSelect;
/** Riga di `email_messages`: un messaggio Gmail in perimetro. */
export type EmailMessageRow = typeof emailMessages.$inferSelect;
/** Riga di `calendar_events`: un evento di calendario in perimetro. */
export type CalendarEventRow = typeof calendarEvents.$inferSelect;
/** Riga di `calendar_series`: la configurazione di una serie ricorrente riconosciuta. */
export type CalendarSeriesRow = typeof calendarSeries.$inferSelect;
/** Riga di `email_proposals`: la proposta di UN messaggio per UN progetto. */
export type EmailProposalRow = typeof emailProposals.$inferSelect;

/** Riga di `pr_corrections`: una correzione chiesta su una PR di Stubwise. */
export type PrCorrectionRow = typeof prCorrections.$inferSelect;

/**
 * Sessioni degli agenti (0086, design 2026-10-08-agent-sessions-design.md).
 * Una riga per UNITÀ DI LAVORO (`owner_key`, es. `ai_job:<id>`), non per
 * processo: i segmenti (processi `claude`) si susseguono dentro, e a volte
 * convivono (nodi Docs in parallelo). Lo stato e l'esito mostrati si DERIVANO
 * a lettura (segmenti aperti + heartbeat, stato della riga proprietaria,
 * domande aperte): per questo le FK facoltative `ai_job_id`, `pr_review_id`,
 * `doc_generation_id`, `backlog_job_id`, `backlog_item_id`.
 * `live_segment_ids`: i segmenti aperti; la sessione è viva se non è vuoto e
 * l'heartbeat è fresco. Ogni segmento toglie solo sé stesso (design §6.4).
 * `mailbox_owner_user_id`: solo per `email_message`, obbligatorio lì (CHECK),
 * ed è l'unico che la vede. `email_message_id`: il messaggio classificato,
 * obbligatorio per `email_message` (CHECK) e in CASCADE — di proposito, al
 * contrario delle FK da cui si deriva l'esito: la sessione contiene il testo
 * dell'email e sparisce con lei (potatura, cancellazione su Gmail), come
 * `email_bodies`.
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerKey: text("owner_key").notNull().unique(),
    kind: text("kind").$type<AgentSessionKind>().notNull(),
    title: text("title").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "cascade" }),
    aiJobId: uuid("ai_job_id").references(() => aiJobs.id, { onDelete: "cascade" }),
    backlogItemId: uuid("backlog_item_id").references(() => backlogItems.id, { onDelete: "cascade" }),
    prReviewId: uuid("pr_review_id").references(() => prReviews.id, { onDelete: "set null" }),
    docGenerationId: uuid("doc_generation_id").references(() => docGenerations.id, {
      onDelete: "set null",
    }),
    backlogJobId: uuid("backlog_job_id").references(() => backlogJobs.id, { onDelete: "set null" }),
    mailboxOwnerUserId: uuid("mailbox_owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    emailMessageId: uuid("email_message_id").references(() => emailMessages.id, {
      onDelete: "cascade",
    }),
    activeSegmentId: text("active_segment_id"),
    activeSegmentLabel: text("active_segment_label").$type<AgentSegmentLabel>(),
    activeSegmentInteractive: boolean("active_segment_interactive").notNull().default(false),
    liveSegmentIds: text("live_segment_ids").array().notNull().default(sql`'{}'`),
    capabilities: text("capabilities").array().notNull().default(sql`'{}'`),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  },
  (table) => [
    index("agent_sessions_last_activity_idx").on(sql`(coalesce(${table.lastEventAt}, ${table.startedAt}))`),
    index("agent_sessions_live_idx").on(table.heartbeatAt).where(sql`cardinality(live_segment_ids) > 0`),
    index("agent_sessions_ticket_id_idx").on(table.ticketId),
    index("agent_sessions_email_message_id_idx").on(table.emailMessageId),
    check(
      "agent_sessions_kind_chk",
      sql`kind in ('ai_job','pr_review','backlog_item','backlog_job','doc_generation','email_message','project_brief','daily_report','backlog_refine','free','chat_mention')`,
    ),
    check(
      "agent_sessions_email_owner_chk",
      sql`kind <> 'email_message' OR mailbox_owner_user_id IS NOT NULL`,
    ),
    check(
      "agent_sessions_email_message_chk",
      sql`kind <> 'email_message' OR email_message_id IS NOT NULL`,
    ),
  ],
);

export const agentSessionEvents = pgTable(
  "agent_session_events",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    segmentId: text("segment_id").notNull(),
    type: text("type").$type<AgentSessionEventType>().notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("agent_session_events_session_id_idx").on(table.sessionId, table.id),
    index("agent_session_events_created_at_idx").on(table.createdAt),
    // Parziali, per le sottoquery dell'ultimo segment_end e dell'ultima azione
    // (vedi la 0086): i predicati sono gli stessi letterali di quelle query.
    index("agent_session_events_segment_end_idx")
      .on(table.sessionId, table.id)
      .where(sql`type = 'segment_end'`),
    index("agent_session_events_activity_idx")
      .on(table.sessionId, table.id)
      .where(sql`type in ('tool_use','assistant_text')`),
    check(
      "agent_session_events_type_chk",
      sql`type in ('segment_start','assistant_text','tool_use','tool_result','input','turn_end','segment_end','proposal','actions_executed','question','aside','capabilities')`,
    ),
  ],
);

export const agentSessionInputs = pgTable(
  "agent_session_inputs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    text: text("text").notNull(),
    interrupt: boolean("interrupt").notNull().default(false),
    /**
     * Lotto 8, voce 3 (0232): i contesti della conversazione com'erano quando il
     * messaggio è partito (null fuori dalle conversazioni con Claude, o prima).
     * Li scrive il server all'invio; l'evento `input` li riceve a lettura.
     */
    contexts: jsonb("contexts").$type<{ kind: string; id: string }[]>(),
    status: text("status").$type<AgentInputStatus>().notNull().default("pending"),
    reason: text("reason").$type<AgentInputReason>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => [
    index("agent_session_inputs_pending_idx").on(table.sessionId).where(sql`status = 'pending'`),
    check("agent_session_inputs_status_chk", sql`status in ('pending','delivered','undelivered')`),
  ],
);

/**
 * Riassunto di un commit (giro notturno). Alimenta daily report, nota di
 * rilascio e Docs. `documented_at`: la scrive la stessa transazione che avanza
 * il segnalibro dei Docs; l'avviso "superata" la legge (null = non ancora
 * documentato dal giro).
 */
export const commitSummaries = pgTable(
  "commit_summaries",
  {
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    sha: text("sha").notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull(),
    authorName: text("author_name").notNull(),
    authorEmail: text("author_email").notNull(),
    subject: text("subject").notNull(),
    summary: text("summary").notNull(),
    files: text("files").array().notNull().default(sql`'{}'`),
    areas: text("areas").array().notNull().default(sql`'{}'`),
    noise: boolean("noise").notNull().default(false),
    onDefaultBranch: boolean("on_default_branch").notNull().default(false),
    documentedAt: timestamp("documented_at", { withTimezone: true }),
    model: text("model"),
    costUsd: numeric("cost_usd"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.repositoryId, table.sha] }),
    index("commit_summaries_repo_committed_idx").on(table.repositoryId, table.committedAt),
    index("commit_summaries_undocumented_idx")
      .on(table.repositoryId)
      .where(sql`on_default_branch AND documented_at IS NULL`),
  ],
);

export type NightlyPhase = "summary" | "daily_report" | "release" | "page_update" | "page_create";
export type NightlyStatus = "pending" | "done" | "escalated";

/** Coda durevole del giro notturno; unique `(repository_id, phase, key)`. */
export const nightlyItems = pgTable(
  "nightly_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    phase: text("phase").$type<NightlyPhase>().notNull(),
    key: text("key").notNull(),
    status: text("status").$type<NightlyStatus>().notNull().default("pending"),
    failedNights: integer("failed_nights").notNull().default(0),
    lastFailedNight: date("last_failed_night", { mode: "string" }),
    lastError: text("last_error"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    night: date("night", { mode: "string" }).notNull(),
    // Lease del claim: un elemento reclamato da poco non si reclama di nuovo.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("nightly_items_key_uq").on(table.repositoryId, table.phase, table.key),
    index("nightly_items_pending_idx")
      .on(table.repositoryId, table.phase, table.createdAt)
      .where(sql`status = 'pending'`),
    check(
      "nightly_items_phase_chk",
      sql`phase IN ('summary','daily_report','release','page_update','page_create')`,
    ),
    check("nightly_items_status_chk", sql`status IN ('pending','done','escalated')`),
  ],
);

/**
 * I commit che una pagina in escalation non ha assorbito; li scrive
 * l'escalation di un `page_update`, li cancella l'aggiornamento riuscito della
 * pagina; l'avviso "superata" li unisce alla regola di `documented_at`.
 */
export const docPagePendingCommits = pgTable(
  "doc_page_pending_commits",
  {
    pageId: uuid("page_id")
      .notNull()
      .references(() => docPages.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id").notNull(),
    sha: text("sha").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.pageId, table.sha] }),
    foreignKey({
      name: "doc_page_pending_commits_commit_fk",
      columns: [table.repositoryId, table.sha],
      foreignColumns: [commitSummaries.repositoryId, commitSummaries.sha],
    }).onDelete("cascade"),
  ],
);

/**
 * Cassaforte delle credenziali (0104, design
 * `docs/plans/2026-10-23-cassaforte-credenziali-design.md`). Il server tiene
 * SOLO materiale cifrato o pubblico: nessuna password né chiave privata in
 * chiaro passa mai di qui. Le tabelle le leggono solo le rotte della
 * cassaforte (`apps/server/src/vault`): niente worker, ricerca, embedding,
 * chat, grafo, MCP, notifiche o webhook.
 */

/** Stati di una chiave di persona. Vive al più UNA `pending`/`confirmed` per utente. */
export const VAULT_PERSON_KEY_STATUSES = ["pending", "confirmed", "rejected", "superseded"] as const;
export type VaultPersonKeyStatus = (typeof VAULT_PERSON_KEY_STATUSES)[number];

/** Destinatario di una copia della chiave che non è una persona: la chiave di recupero. */
export const RECOVERY_RECIPIENT_ID = "recovery";

/**
 * Impostazioni della cassaforte: riga unica (`id = 1`, CHECK), che esiste da
 * quando un full admin l'ha attivata. Porta la chiave PUBBLICA di recupero.
 */
export const vaultSettings = pgTable(
  "vault_settings",
  {
    id: integer("id").primaryKey().default(1),
    recoveryPublicKey: text("recovery_public_key").notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }).notNull().defaultNow(),
    activatedByUserId: uuid("activated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [check("vault_settings_singleton_chk", sql`${table.id} = 1`)],
);

/**
 * Coppia di chiavi di una persona: la pubblica in chiaro, la privata
 * sigillata per passkey in {@link vaultPersonKeySeals}. Una chiave nuova nasce
 * `pending` e la conferma una persona (o, la prima, chi attiva la
 * cassaforte); ricrearla mette la precedente `superseded`. L'indice unico
 * parziale tiene al più UNA chiave viva per utente.
 */
export const vaultPersonKeys = pgTable(
  "vault_person_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    publicKey: text("public_key").notNull(),
    status: text("status").$type<VaultPersonKeyStatus>().notNull().default("pending"),
    /** Browser/dispositivo dichiarato alla creazione, mostrato a chi conferma. */
    device: text("device"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedByUserId: uuid("confirmed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    check(
      "vault_person_keys_status_chk",
      sql`${table.status} in ('pending', 'confirmed', 'rejected', 'superseded')`,
    ),
    uniqueIndex("vault_person_keys_one_live_idx")
      .on(table.userId)
      .where(sql`${table.status} in ('pending', 'confirmed')`),
  ],
);

/** La chiave privata di una persona sigillata con il segreto PRF di UNA passkey. */
export const vaultPersonKeySeals = pgTable(
  "vault_person_key_seals",
  {
    personKeyId: uuid("person_key_id")
      .notNull()
      .references(() => vaultPersonKeys.id, { onDelete: "cascade" }),
    passkeyId: uuid("passkey_id")
      .notNull()
      .references(() => userPasskeys.id, { onDelete: "cascade" }),
    sealedPrivateKey: text("sealed_private_key").notNull(),
  },
  (table) => [
    primaryKey({ name: "vault_person_key_seals_pk", columns: [table.personKeyId, table.passkeyId] }),
  ],
);

/**
 * Sfida di possesso (0105, 0106): l'HASH (SHA-256, hex) di un segreto che il
 * server ha cifrato per la chiave pubblica di recupero (`kind = 'recovery'`)
 * o per la chiave CONFERMATA di chi agisce (`kind = 'actor'`, con
 * `personKeyId`). Vale per chi l'ha chiesta, nella sua sessione, 5 minuti,
 * una volta sola.
 */
export const vaultRecoveryChallenges = pgTable(
  "vault_recovery_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Della sessione del browser, o (0236, la cassaforte dal desktop) del PAT
    // desktop col suo sigillo: una delle due, e il PAT solo per `actor`.
    sessionId: text("session_id").references(() => sessions.id, { onDelete: "cascade" }),
    patId: uuid("pat_id").references(() => personalAccessTokens.id, { onDelete: "cascade" }),
    secretHash: text("secret_hash").notNull(),
    kind: text("kind").$type<"recovery" | "actor">().notNull().default("recovery"),
    personKeyId: uuid("person_key_id").references(() => vaultPersonKeys.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [
    index("vault_recovery_challenges_expires_at_idx").on(table.expiresAt),
    check(
      "vault_recovery_challenges_holder_chk",
      sql`(${table.sessionId} is null) <> (${table.patId} is null) and (${table.patId} is null or ${table.kind} = 'actor')`,
    ),
    check(
      "vault_recovery_challenges_kind_chk",
      sql`(${table.kind} = 'recovery' and ${table.personKeyId} is null) or (${table.kind} = 'actor' and ${table.personKeyId} is not null)`,
    ),
  ],
);

/**
 * L'associazione di un Mac alla cassaforte (0236,
 * `docs/plans/2026-11-24-cassaforte-desktop-design.md` §6.2): la chiede il
 * main col suo PAT desktop, la completa il browser con la passkey. Solo
 * l'hash dello `state`; 10 minuti; `used_at` la consuma una volta. `id` è il
 * `deviceId` dell'AAD del sigillo e diventa l'id del sigillo.
 */
export const vaultDevicePairings = pgTable(
  "vault_device_pairings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    patId: uuid("pat_id")
      .notNull()
      .references(() => personalAccessTokens.id, { onDelete: "cascade" }),
    stateHash: text("state_hash").notNull().unique(),
    devicePublicKey: text("device_public_key").notNull(),
    deviceName: text("device_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [index("vault_device_pairings_pat_id_idx").on(table.patId)],
);

export type VaultDeviceSealRevokedReason = "forgotten" | "removed" | "admin_removed" | "replaced";

/**
 * Il sigillo del dispositivo (0236): la privata di persona avvolta per la
 * pubblica di un Mac. Busta opaca: il server non la apre. Uno vivo per PAT
 * desktop; la revoca è `revoked_at` e vale anche a LETTURA
 * (`apps/server/src/vault/device-access.ts`).
 */
export const vaultDeviceSeals = pgTable(
  "vault_device_seals",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    personKeyId: uuid("person_key_id")
      .notNull()
      .references(() => vaultPersonKeys.id, { onDelete: "cascade" }),
    patId: uuid("pat_id")
      .notNull()
      .references(() => personalAccessTokens.id, { onDelete: "cascade" }),
    devicePublicKey: text("device_public_key").notNull(),
    seal: text("seal").notNull(),
    deviceName: text("device_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason").$type<VaultDeviceSealRevokedReason>(),
  },
  (table) => [
    check("vault_device_seals_revoked_chk", sql`(${table.revokedAt} is null) = (${table.revokedReason} is null)`),
    check(
      "vault_device_seals_reason_chk",
      sql`${table.revokedReason} is null or ${table.revokedReason} in ('forgotten', 'removed', 'admin_removed', 'replaced')`,
    ),
    uniqueIndex("vault_device_seals_one_live_per_pat_idx").on(table.patId).where(sql`${table.revokedAt} is null`),
    index("vault_device_seals_user_id_idx").on(table.userId),
  ],
);

/**
 * Una credenziale di progetto. `id` lo genera il client (è l'AAD della
 * password cifrata); solo `passwordCiphertext` è cifrato, gli altri campi
 * sono in chiaro per scelta del maintainer.
 */
export const credentials = pgTable(
  "credentials",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    service: text("service").notNull(),
    label: text("label"),
    url: text("url"),
    username: text("username"),
    notes: text("notes"),
    passwordCiphertext: text("password_ciphertext").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [index("credentials_project_id_idx").on(table.projectId)],
);

/**
 * Invito a leggere una credenziale: a una persona O a un ruolo di progetto
 * (CHECK: esattamente uno dei due). Un invito vale solo per chi è membro del
 * progetto (`effectiveReaderUserIds` in `apps/server/src/vault/readers.ts`).
 */
export const credentialReaders = pgTable(
  "credential_readers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    credentialId: uuid("credential_id")
      .notNull()
      .references(() => credentials.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id").references(() => roles.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "credential_readers_target_chk",
      sql`(${table.userId} is null) <> (${table.roleId} is null)`,
    ),
    uniqueIndex("credential_readers_user_idx")
      .on(table.credentialId, table.userId)
      .where(sql`${table.userId} is not null`),
    uniqueIndex("credential_readers_role_idx")
      .on(table.credentialId, table.roleId)
      .where(sql`${table.roleId} is not null`),
  ],
);

/**
 * Copia della chiave di una credenziale cifrata per un destinatario:
 * `recipientId` è l'id di una {@link vaultPersonKeys} o
 * {@link RECOVERY_RECIPIENT_ID}. Testo e non FK proprio per `recovery`.
 */
export const credentialKeyCopies = pgTable(
  "credential_key_copies",
  {
    credentialId: uuid("credential_id")
      .notNull()
      .references(() => credentials.id, { onDelete: "cascade" }),
    recipientId: text("recipient_id").notNull(),
    wrappedKey: text("wrapped_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "credential_key_copies_pk", columns: [table.credentialId, table.recipientId] }),
  ],
);

/**
 * Registro di chi ha mostrato o copiato una password. Come `securityEvents`,
 * la fotografia in testo (servizio · etichetta · utente, e l'email) resta
 * leggibile quando credenziale o utente spariscono (FK a NULL).
 */
export const credentialAccessLog = pgTable(
  "credential_access_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    credentialId: uuid("credential_id").references(() => credentials.id, { onDelete: "set null" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    credentialSnapshot: text("credential_snapshot").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userEmail: text("user_email").notNull(),
    action: text("action").$type<"show" | "copy">().notNull(),
    // 0236 (D-8): da dove si è letta, e da quale Mac.
    via: text("via").$type<"browser" | "desktop">().notNull().default("browser"),
    deviceSealId: uuid("device_seal_id").references(() => vaultDeviceSeals.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("credential_access_log_action_chk", sql`${table.action} in ('show', 'copy')`),
    check("credential_access_log_via_chk", sql`${table.via} in ('browser', 'desktop')`),
    index("credential_access_log_project_id_created_at_idx").on(table.projectId, table.createdAt),
    // 0238 (C2): le letture di una persona nella finestra della raffica.
    index("credential_access_log_user_id_created_at_idx").on(table.userId, table.createdAt),
  ],
);

/**
 * Passaggio del login dal browser al desktop (0112): un codice monouso che il
 * browser chiede con una sessione completa, legato al challenge PKCE del
 * desktop. Solo l'hash del codice; 2 minuti; `used_at` lo consuma una volta.
 */
export const desktopHandoffs = pgTable(
  "desktop_handoffs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    codeChallenge: text("code_challenge").notNull(),
    deviceName: text("device_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [index("desktop_handoffs_user_idx").on(table.userId)],
);

/**
 * Il giorno (1 = lunedì … 5 = venerdì, null = «in settimana») in cui
 * l'assegnatario si mette una task (0113): personale, per quella settimana e
 * quell'assegnatario. Il trigger `tickets_reset_day_arrangements` la cancella
 * quando cambiano davvero settimana o assegnatario.
 */
export const taskDayArrangements = pgTable(
  "task_day_arrangements",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    week: date("week", { mode: "string" }).notNull(),
    // `smallint` come nella 0113: 1–5 (lunedì–venerdì), null = senza giorno.
    day: smallint("day"),
  },
  (table) => [
    primaryKey({ name: "task_day_arrangements_pk", columns: [table.ticketId, table.userId, table.week] }),
    index("task_day_arrangements_user_week_idx").on(table.userId, table.week),
    check("task_day_arrangements_week_monday_chk", sql`extract(isodow from week) = 1`),
    check("task_day_arrangements_day_chk", sql`day IS NULL OR day BETWEEN 1 AND 5`),
  ],
);

/**
 * Filtri salvati dell'app nuova (0116, integrazione area 2, fetta 3). Tabella
 * nuova: `saved_views` del web vecchio è stata tolta con R3 (0246). `owner_id` null = un
 * filtro di esempio (`seed_key`) o di una persona eliminata. I criteri li
 * valida `filterCriteriaSchema` di `@stubwise/shared` in scrittura.
 */
export const taskFilters = pgTable(
  "task_filters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    visibility: text("visibility", { enum: ["private", "public"] }).notNull(),
    criteria: jsonb("criteria").$type<Record<string, unknown>>().notNull().default({}),
    view: text("view", { enum: ["list", "board", "timeline"] }).notNull(),
    groupBy: text("group_by", {
      enum: ["none", "status", "assignee", "department", "milestone", "week", "project", "taskType"],
    }).notNull(),
    seedKey: text("seed_key").unique("task_filters_seed_key_unique"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("task_filters_owner_idx").on(table.ownerId)],
);

/** I filtri fissati nella colonna, per persona e in ordine (0116). */
export const pinnedTaskFilters = pgTable(
  "pinned_task_filters",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    filterId: uuid("filter_id")
      .notNull()
      .references(() => taskFilters.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ name: "pinned_task_filters_pk", columns: [table.userId, table.filterId] }),
    index("pinned_task_filters_filter_idx").on(table.filterId),
  ],
);

/**
 * Ruoli di reparto (0117, integrazione area 2, fetta 3): i permessi di
 * REPARTO di una persona su un reparto (`DEPARTMENT_PERMISSIONS` di
 * `@stubwise/shared`). Decidono la disposizione della Home, non l'accesso.
 */
export const departmentRoles = pgTable(
  "department_roles",
  {
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    permissions: text("permissions").array().notNull().default(sql`'{}'::text[]`),
  },
  (table) => [
    primaryKey({ name: "department_roles_pk", columns: [table.departmentId, table.userId] }),
    index("department_roles_user_idx").on(table.userId),
  ],
);

/** Un blocco della Home come si salva: `{ kind, filterId? }` (`homeBlockSchema`). */
export type StoredHomeBlock = { kind: string; filterId?: string };

/** La Home predefinita di un reparto (0117). */
export const departmentHomes = pgTable("department_homes", {
  departmentId: uuid("department_id")
    .primaryKey()
    .references(() => departments.id, { onDelete: "cascade" }),
  blocks: jsonb("blocks").$type<StoredHomeBlock[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
});

/** La Home personalizzata (0117): senza riga si usa l'unione dei reparti. */
export const personalHomes = pgTable("personal_homes", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  blocks: jsonb("blocks").$type<StoredHomeBlock[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** L'ultima Home di reparto vista da chi ha la Home personale (0117). */
export const personalHomeSeen = pgTable(
  "personal_home_seen",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id, { onDelete: "cascade" }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ name: "personal_home_seen_pk", columns: [table.userId, table.departmentId] })],
);


/**
 * Area 4, Chat (0135; design `docs/plans/2026-11-10-integrazione-area4-chat-design.md`).
 * I canali: di progetto (fetta 1: il «general» e i canali aperti), generali e
 * DM (fetta 2). Chi vede e chi scrive lo decide `apps/server/src/chat/access.ts`.
 * Il «general» è UNO per progetto (indice unico parziale), non si archivia né
 * si elimina, e i suoi membri sono quelli del progetto (derivati, non qui).
 */
export const chatChannels = pgTable(
  "chat_channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"project" | "general" | "dm">().notNull(),
    visibility: text("visibility").$type<"open" | "private">().notNull().default("open"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    topic: text("topic").notNull().default(""),
    isGeneral: boolean("is_general").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id, { onDelete: "set null" }),
    publishedEvents: text("published_events").array().notNull().default(sql`'{}'`),
    /** Solo un DM: gli id delle sue persone, ordinati e separati da virgole (0137). */
    dmKey: text("dm_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("chat_channels_project_idx").on(table.projectId),
    index("chat_channels_dm_key_idx").on(table.dmKey).where(sql`${table.kind} = 'dm'`),
    // Nomi unici solo fra i canali NON privati: un 409 non deve rivelare un privato (D2).
    uniqueIndex("chat_channels_general_name_idx")
      .on(table.name)
      .where(sql`${table.kind} = 'general' and ${table.visibility} <> 'private'`),
    check("chat_channels_dm_key_chk", sql`(${table.kind} = 'dm') = (${table.dmKey} is not null)`),
    uniqueIndex("chat_channels_one_general_idx").on(table.projectId).where(sql`${table.isGeneral}`),
    uniqueIndex("chat_channels_project_name_idx")
      .on(table.projectId, table.name)
      .where(sql`${table.projectId} is not null and ${table.visibility} <> 'private'`),
    check("chat_channels_kind_chk", sql`${table.kind} in ('project', 'general', 'dm')`),
    check("chat_channels_visibility_chk", sql`${table.visibility} in ('open', 'private')`),
    // Un canale di progetto ha il progetto; il «general» è un canale di progetto.
    check("chat_channels_project_chk", sql`(${table.kind} = 'project') = (${table.projectId} is not null)`),
  ],
);

/** I membri di un canale (non del «general», che ha quelli del progetto). */
export const chatChannelMembers = pgTable(
  "chat_channel_members",
  {
    channelId: uuid("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "chat_channel_members_pk", columns: [table.channelId, table.userId] }),
    index("chat_channel_members_user_idx").on(table.userId),
  ],
);

/**
 * I messaggi. Un thread ha UN livello (`thread_root_id` punta a una radice).
 * Eliminato: niente testo, garantito dal CHECK (come i commenti). Le menzioni
 * le ricava il server dal testo (`mentioned_ids`, alla scrittura).
 */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    kind: text("kind").$type<"person" | "system" | "claude">().notNull().default("person"),
    calledById: uuid("called_by_id").references(() => users.id, { onDelete: "set null" }),
    threadRootId: uuid("thread_root_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    mentionedIds: uuid("mentioned_ids").array().notNull().default(sql`'{}'`),
    asksReplyOf: uuid("asks_reply_of").array().notNull().default(sql`'{}'`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Ogni cambio lo porta avanti (modifica, eliminazione, reazione, risposta sulla radice): lo stream lo segue. */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id, { onDelete: "set null" }),
    viaClaudeActionId: uuid("via_claude_action_id"),
    /** Chi è già stato avvisato (menzione o domanda): una menzione rimessa non riparte (0137). */
    notifiedIds: uuid("notified_ids").array().notNull().default(sql`'{}'`),
    /** Una risposta mandata «anche nel canale» (0137). */
    alsoInChannel: boolean("also_in_channel").notNull().default(false),
    /** Il testo senza maiuscole né accenti, per la ricerca (`foldChatText`, 0137). */
    searchFolded: text("search_folded").notNull().default(""),
    /** Solo una risposta di @Claude (0140): la sua sessione (`chat_mention`, privata di chi chiama). */
    agentSessionId: uuid("agent_session_id").references(() => agentSessions.id, { onDelete: "set null" }),
    /** Solo una risposta di @Claude: il messaggio che l'ha chiamata. */
    callMessageId: uuid("call_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    claudeState: text("claude_state").$type<"working" | "waiting" | "done" | "failed" | "stopped">(),
    claudeError: text("claude_error").$type<"forbidden" | "not_found" | "budget" | "other">(),
    claudeRetried: boolean("claude_retried").notNull().default(false),
    /**
     * Solo un messaggio di SISTEMA (0141, fetta 4): l'evento del progetto e il
     * suo oggetto. Li scrivono i trigger (`chat_publish_event`); il testo della
     * scheda si deriva a lettura, il corpo resta vuoto.
     */
    eventKind: text("event_kind").$type<
      "release_page" | "pr_opened" | "pr_merged" | "milestone_reached" | "brief_ready" | "request_new" | "task_closed"
    >(),
    eventRefKind: text("event_ref_kind").$type<"task" | "request" | "milestone" | "brief" | "release">(),
    eventRefId: uuid("event_ref_id"),
    /** `pr_opened`/`pr_merged`: la riga della PR (numero e repository a lettura). */
    eventPrId: uuid("event_pr_id").references(() => ticketRepositories.id, { onDelete: "set null" }),
    /** Numero e URL della PR al momento dell'evento: la riga della PR è mutabile. */
    eventPrNumber: integer("event_pr_number"),
    eventPrUrl: text("event_pr_url"),
  },
  (table) => [
    index("chat_messages_channel_idx").on(table.channelId, table.createdAt),
    index("chat_messages_search_idx").using("gin", sql`${table.searchFolded} gin_trgm_ops`),
    index("chat_messages_thread_idx").on(table.threadRootId, table.createdAt),
    index("chat_messages_updated_idx").on(table.channelId, table.updatedAt),
    check("chat_messages_kind_chk", sql`${table.kind} in ('person', 'system', 'claude')`),
    check("chat_messages_deleted_chk", sql`${table.deletedAt} is null or ${table.body} = ''`),
    index("chat_messages_agent_session_idx").on(table.agentSessionId).where(sql`${table.agentSessionId} IS NOT NULL`),
    check(
      "chat_messages_event_chk",
      sql`(${table.eventKind} is null and ${table.eventRefKind} is null and ${table.eventRefId} is null and ${table.eventPrId} is null and ${table.eventPrNumber} is null and ${table.eventPrUrl} is null) or (${table.kind} = 'system' and ${table.eventKind} in ('release_page', 'pr_opened', 'pr_merged', 'milestone_reached', 'brief_ready', 'request_new', 'task_closed') and ${table.eventRefKind} in ('task', 'request', 'milestone', 'brief', 'release') and ${table.eventRefId} is not null)`,
    ),
  ],
);

export const chatReactions = pgTable(
  "chat_reactions",
  {
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "chat_reactions_pk", columns: [table.messageId, table.userId, table.emoji] })],
);

/** Fin dove chi guarda ha letto: il canale (`thread_root_id` null) o un thread. */
export const chatReads = pgTable(
  "chat_reads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    threadRootId: uuid("thread_root_id").references(() => chatMessages.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("chat_reads_channel_idx").on(table.userId, table.channelId).where(sql`${table.threadRootId} is null`),
    uniqueIndex("chat_reads_thread_idx").on(table.userId, table.threadRootId).where(sql`${table.threadRootId} is not null`),
  ],
);

/** Il livello degli avvisi di un canale per una persona (assente = `all`). */
export const chatChannelPrefs = pgTable(
  "chat_channel_prefs",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    level: text("level").$type<"all" | "mentions" | "muted">().notNull(),
  },
  (table) => [
    primaryKey({ name: "chat_channel_prefs_pk", columns: [table.userId, table.channelId] }),
    check("chat_channel_prefs_level_chk", sql`${table.level} in ('all', 'mentions', 'muted')`),
  ],
);

/** Chi segue un thread: l'autore della radice, chi risponde, chi è nominato; `following` false = ha smesso. */
export const chatThreadFollows = pgTable(
  "chat_thread_follows",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    rootMessageId: uuid("root_message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    following: boolean("following").notNull().default(true),
  },
  (table) => [primaryKey({ name: "chat_thread_follows_pk", columns: [table.userId, table.rootMessageId] })],
);

/**
 * Le citazioni di un messaggio (0139): task, richieste, progetti, persone e
 * pagine Docs. Nessuna FK verso l'oggetto (tabelle diverse): a lettura si
 * filtrano su ciò che chi legge vede, e un oggetto che non c'è più non esce.
 */
export const chatMessageCitations = pgTable(
  "chat_message_citations",
  {
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"task" | "request" | "project" | "person" | "doc" | "drive">().notNull(),
    refId: uuid("ref_id").notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    primaryKey({ name: "chat_message_citations_pk", columns: [table.messageId, table.kind, table.refId] }),
    check("chat_message_citations_kind_chk", sql`${table.kind} in ('task', 'request', 'project', 'person', 'doc', 'drive')`),
  ],
);

/**
 * Gli allegati dei messaggi (0141, fetta 4). Nascono in sospeso
 * (`messageId` null), caricati nel canale; un messaggio di chi li ha caricati,
 * nello stesso canale, li lega. Il binario sta nello storage, mai nell'API: si
 * scarica con un URL firmato, solo da chi legge il canale.
 */
export const chatMessageAttachments = pgTable(
  "chat_message_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => chatChannels.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").references(() => chatMessages.id, { onDelete: "cascade" }),
    uploaderId: uuid("uploader_id").references(() => users.id, { onDelete: "set null" }),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    /** L'ordine nel messaggio (quello di `attachmentIds`). */
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("chat_message_attachments_storage_key_idx").on(table.storageKey),
    index("chat_message_attachments_message_idx").on(table.messageId),
    index("chat_message_attachments_pending_idx").on(table.createdAt).where(sql`${table.messageId} IS NULL`),
  ],
);

/** La domanda che @Claude fa a chi l'ha chiamato (0140, R-G4): una per risposta. */
export const chatClaudeQuestions = pgTable(
  "chat_claude_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    replyMessageId: uuid("reply_message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    options: jsonb("options").$type<{ label: string; description?: string }[]>().notNull(),
    answerOptionIndex: integer("answer_option_index"),
    answerText: text("answer_text"),
    answeredBy: uuid("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("chat_claude_questions_reply_idx").on(table.replyMessageId),
    check("chat_claude_questions_answer_chk", sql`(${table.answeredAt} is null) = (${table.answeredBy} is null)`),
  ],
);

/**
 * Area 10, F7 (D-5 = a): i «Not now» delle righe «Claude can help you…», per
 * persona, per tipo di suggerimento e per oggetto (`object_id` vuoto = la
 * pagina senza oggetto). Togliere la persona toglie le sue righe.
 */
export const claudeSuggestionDismissals = pgTable(
  "claude_suggestion_dismissals",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    objectId: text("object_id").notNull().default(""),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "claude_suggestion_dismissals_pk", columns: [table.userId, table.kind, table.objectId] })],
);

/**
 * Area 10, F2 (0198): le domande a scelta di Claude nella conversazione
 * libera, UNA per turno (`input_id`, l'input che lo apre). La gemella di
 * `chat_claude_questions`, che sta sui messaggi di un canale.
 */
export const claudeConversationQuestions = pgTable(
  "claude_conversation_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => agentSessions.id, { onDelete: "cascade" }),
    inputId: uuid("input_id").notNull(),
    text: text("text").notNull(),
    options: jsonb("options").$type<{ label: string; description?: string }[]>().notNull(),
    answerOptionIndex: integer("answer_option_index"),
    answerText: text("answer_text"),
    answeredBy: uuid("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    /** L'evento `question`: il filtro di chi legge una pubblica, come `claude_proposals.event_id`. */
    eventId: bigint("event_id", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("claude_conversation_questions_turn_idx").on(table.sessionId, table.inputId),
    check(
      "claude_conversation_questions_answer_chk",
      sql`num_nonnulls(${table.answerOptionIndex}, ${table.answerText}) = (CASE WHEN ${table.answeredAt} IS NULL THEN 0 ELSE 1 END)`,
    ),
  ],
);

/** «Da decidere»: le domande della Chat che chi guarda ha ignorato (0137). */
export const chatDismissedQuestions = pgTable(
  "chat_dismissed_questions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "chat_dismissed_questions_pk", columns: [table.userId, table.messageId] })],
);

/**
 * Le task e le richieste nate da un messaggio («→ AUD-14», 0137): il codice
 * si DERIVA a lettura, filtrato per chi guarda. Una task o una richiesta
 * eliminata porta via il legame.
 */
export const chatMessageLinks = pgTable(
  "chat_message_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id").references(() => tickets.id, { onDelete: "cascade" }),
    backlogItemId: uuid("backlog_item_id").references(() => backlogItems.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("chat_message_links_message_idx").on(table.messageId),
    uniqueIndex("chat_message_links_ticket_idx").on(table.messageId, table.ticketId).where(sql`${table.ticketId} IS NOT NULL`),
    uniqueIndex("chat_message_links_backlog_idx")
      .on(table.messageId, table.backlogItemId)
      .where(sql`${table.backlogItemId} IS NOT NULL`),
    check("chat_message_links_one_chk", sql`(${table.ticketId} is null) <> (${table.backlogItemId} is null)`),
  ],
);

/**
 * UNA CARTELLA GOOGLE COLLEGATA A UN PROGETTO (area 6, F5b, 0166): i suoi
 * file entrano come riferimenti (`drive_files.folder_link_id`), letti SOLO
 * con l'account di chi l'ha collegata (`account_id`). «Scaduta» si DERIVA:
 * quell'account non c'è più, è disattivato o non ha `drive.readonly`.
 */
export const driveFolderLinks = pgTable(
  "drive_folder_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    googleFolderId: text("google_folder_id").notNull(),
    name: text("name").notNull(),
    linkedBy: uuid("linked_by").references(() => users.id, { onDelete: "set null" }),
    accountId: uuid("account_id").references(() => googleAccounts.id, { onDelete: "set null" }),
    /**
     * L'indirizzo di quella casella (0168): lo scrive un trigger a ogni
     * scrittura di `account_id`, e resta quando la FK lo mette a NULL. Serve a
     * riagganciare la cartella quando la stessa persona ricollega lo stesso
     * indirizzo (`reattachDriveReferences`).
     */
    accountEmail: text("account_email"),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    /** L'ultima sincronizzazione RIUSCITA (al collegamento, «Sincronizza ora» o quella del giorno: QB1 = b). */
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    /** Una sincronizzazione chiesta (collegamento, «Sincronizza ora»): il worker la serve al prossimo giro. */
    syncRequestedAt: timestamp("sync_requested_at", { withTimezone: true }),
    /** Il lease del worker: due giri non sincronizzano la stessa cartella insieme. */
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** Il motivo dell'ultima sincronizzazione fallita (per i log; non esce verso i client). */
    syncError: text("sync_error"),
    /**
     * Il traguardo della cartella (0275, sviluppo prodotti, fetta 5, D10): uno per
     * traguardo, dello stesso progetto (FK composta); eliminare il traguardo la
     * slega (`ON DELETE SET NULL ("milestone_id")`, scritto nell'SQL).
     */
    milestoneId: uuid("milestone_id"),
    /** Creata dal service account dell'istanza (0275, S6): nessuna casella (CHECK), si legge con l'account dell'istanza. */
    viaServiceAccount: boolean("via_service_account").notNull().default(false),
  },
  (table) => [
    uniqueIndex("drive_folder_links_project_folder_idx").on(table.projectId, table.googleFolderId),
    foreignKey({ name: "drive_folder_links_milestone_fk", columns: [table.milestoneId, table.projectId], foreignColumns: [milestones.id, milestones.projectId] }),
    uniqueIndex("drive_folder_links_milestone_idx").on(table.milestoneId).where(sql`${table.milestoneId} is not null`),
    check("drive_folder_links_service_account_chk", sql`${table.viaServiceAccount} = false or ${table.accountId} is null`),
  ],
);

/**
 * La creazione della cartella di un traguardo (0275, sviluppo prodotti, fetta 5,
 * D11): la riga `pending` si scrive PRIMA di chiamare Google e il suo id va
 * nelle `appProperties` della cartella, così un tentativo rifatto la ritrova
 * invece di crearne una seconda; una sola in corso per traguardo.
 */
export const driveFolderCreations = pgTable(
  "drive_folder_creations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    milestoneId: uuid("milestone_id").notNull(),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    /** Da dove (D12): il bottone, un passo d'automazione, l'API. */
    via: text("via").$type<"button" | "automation" | "api">().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").$type<"pending" | "done" | "failed">().notNull().default("pending"),
    googleFolderId: text("google_folder_id"),
    folderLinkId: uuid("folder_link_id").references(() => driveFolderLinks.id, { onDelete: "set null" }),
    /** Il motivo di un fallimento (un codice, mai una risposta grezza di Google). */
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Il lease (review della #228): aggiornato dopo ogni chiamata a Google; più vecchio di 2 minuti = abbandonata. */
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
    /** Le sottocartelle del modello create o ritrovate (review della #228): non si collegano a mano da un altro progetto. */
    googleSubfolderIds: text("google_subfolder_ids").array().notNull().default(sql`'{}'::text[]`),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({ name: "drive_folder_creations_milestone_fk", columns: [table.milestoneId, table.projectId], foreignColumns: [milestones.id, milestones.projectId] }).onDelete("cascade"),
    uniqueIndex("drive_folder_creations_key_idx").on(table.idempotencyKey),
    uniqueIndex("drive_folder_creations_pending_idx").on(table.milestoneId).where(sql`${table.status} = 'pending'`),
    check("drive_folder_creations_via_chk", sql`${table.via} in ('button', 'automation', 'api')`),
    check("drive_folder_creations_status_chk", sql`${table.status} in ('pending', 'done', 'failed')`),
  ],
);

/**
 * Una cartella NATIVA del Drive di un progetto (0257, cartelle del Drive, 4
 * dic 2026). Non è una cartella Google collegata (`driveFolderLinks`). Non si
 * cancella mai: eliminarla lascia la lapide (`deletedAt`), e il nome è unico
 * fra le sorelle VIVE, senza maiuscole (la radice è il padre null).
 * `clientId` è valorizzato solo sulla cartella radice di un cliente: la FK
 * verso `project_clients` la aggiunge la fetta 2.
 */
export const driveFolders = pgTable(
  "drive_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => driveFolders.id),
    name: text("name").notNull(),
    /** La cartella radice di un cliente (0258: FK verso `project_clients`, set null). */
    clientId: uuid("client_id").references((): AnyPgColumn => projectClients.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("drive_folders_live_name_idx")
      .on(table.projectId, sql`coalesce(${table.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} IS NULL`),
    index("drive_folders_project_parent_idx").on(table.projectId, table.parentId).where(sql`${table.deletedAt} IS NULL`),
  ],
);

/**
 * Un cliente di un progetto (0258, fetta 2 di clienti e cartelle del Drive, 4
 * dic 2026; `docs/invariants/project-clients.md`). NON è il committente del
 * progetto (`projects.client_name`). Ha la sua cartella nel Drive
 * (`rootFolderId`, sotto «Clienti»), nata con lui nella stessa transazione.
 * Il nome è unico fra i clienti VIVI del progetto, senza maiuscole.
 * L'unicità `(id, project_id)` serve alla FK COMPOSTA di `tickets` e
 * `backlog_items`: un cliente di un altro progetto non entra.
 */
export const projectClients = pgTable(
  "project_clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    responsibleUserId: uuid("responsible_user_id").references(() => users.id, { onDelete: "set null" }),
    rootFolderId: uuid("root_folder_id")
      .notNull()
      .references(() => driveFolders.id),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /**
     * I ruoli dell'azienda (0271, sviluppo prodotti, fetta 3): `client` | `supplier` | `partner`,
     * almeno uno, senza doppioni (`stubwise_company_roles_valid`), in ordine
     * canonico (lo scrive il server). Le righe di prima sono `{client}`.
     */
    roles: text("roles").array().$type<ProjectCompanyRole[]>().notNull().default(sql`'{client}'::text[]`),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("project_clients_id_project_unique").on(table.id, table.projectId),
    check("project_clients_roles_chk", sql`stubwise_company_roles_valid(${table.roles})`),
    uniqueIndex("project_clients_live_name_idx").on(table.projectId, sql`lower(${table.name})`).where(sql`${table.archivedAt} IS NULL`),
  ],
);

/**
 * I tipi di task di un progetto (0265, sviluppo prodotti, fetta 1a): un sottotipo dell'«attività»
 * (`tickets.type = 'task'`). Si archiviano, non si eliminano; il nome è unico
 * fra i vivi del progetto senza distinguere le maiuscole.
 */
export const projectTaskTypes = pgTable(
  "project_task_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Sviluppo prodotti, fetta 4b (0279): la strada del lavoro di Claude su una task di questo tipo. */
    claudeWork: text("claude_work").$type<"code" | "analysis">().notNull().default("code"),
    /** Le istruzioni per Claude (cosa cercare, quanti concorrenti…), ≤ 4000 caratteri; null = nessuna. */
    claudeInstructions: text("claude_instructions"),
    /** Chi rivede dopo un'analisi: una persona… */
    reviewerUserId: uuid("reviewer_user_id").references(() => users.id, { onDelete: "set null" }),
    /** …o un ruolo del progetto (la chiave del preset o l'id del ruolo); al più uno dei due. */
    reviewerRole: text("reviewer_role"),
  },
  (table) => [
    unique("project_task_types_id_project_unique").on(table.id, table.projectId),
    check("project_task_types_claude_work_chk", sql`${table.claudeWork} in ('code', 'analysis')`),
    check("project_task_types_claude_instructions_chk", sql`${table.claudeInstructions} IS NULL OR char_length(${table.claudeInstructions}) <= 4000`),
    check("project_task_types_reviewer_chk", sql`num_nonnulls(${table.reviewerUserId}, ${table.reviewerRole}) <= 1`),
    uniqueIndex("project_task_types_live_name_idx").on(table.projectId, sql`lower(${table.name})`).where(sql`${table.archivedAt} IS NULL`),
    check("project_task_types_name_chk", sql`btrim(${table.name}) <> '' AND char_length(${table.name}) <= 80`),
  ],
);

/**
 * I gruppi di campi personalizzati di un progetto (0266, sviluppo prodotti, fetta 1b): si
 * attaccano ai traguardi (`milestone`) o a un tipo di task (`task_type`, FK
 * composta). Il bersaglio non cambia; si archiviano, non si eliminano.
 */
export const customFieldGroups = pgTable(
  "custom_field_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    appliesTo: text("applies_to", { enum: ["milestone", "task_type"] }).notNull(),
    taskTypeId: uuid("task_type_id"),
    position: integer("position").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("custom_field_groups_id_project_unique").on(table.id, table.projectId),
    foreignKey({ name: "custom_field_groups_task_type_fk", columns: [table.taskTypeId, table.projectId], foreignColumns: [projectTaskTypes.id, projectTaskTypes.projectId] }),
    uniqueIndex("custom_field_groups_live_name_idx")
      .on(table.projectId, table.appliesTo, sql`coalesce(${table.taskTypeId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`lower(${table.name})`)
      .where(sql`${table.archivedAt} IS NULL`),
    check("custom_field_groups_name_chk", sql`btrim(${table.name}) <> '' AND char_length(${table.name}) <= 80`),
    check("custom_field_groups_applies_to_chk", sql`${table.appliesTo} IN ('milestone', 'task_type')`),
    check("custom_field_groups_target_chk", sql`(${table.appliesTo} = 'task_type') = (${table.taskTypeId} IS NOT NULL)`),
  ],
);

/**
 * I campi personalizzati (0266, sviluppo prodotti, fetta 1b). `key` è unica fra i campi VIVI
 * dello stesso bersaglio del gruppo: la tiene il servizio sotto un lock per
 * bersaglio (non c'è un indice). Tipo e chiave non cambiano; le opzioni delle
 * scelte stanno in `config` con id stabili. I valori arrivano con la 1c.
 */
export const customFields = pgTable(
  "custom_fields",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: text("type", { enum: ["text", "long_text", "number", "currency", "date", "boolean", "choice", "multi_choice", "link", "person", "table", "company"] }).notNull(),
    required: boolean("required").notNull().default(false),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    position: integer("position").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Sviluppo prodotti, fetta 1c (0267): per la FK composta dei valori.
    unique("custom_fields_id_project_unique").on(table.id, table.projectId),
    foreignKey({ name: "custom_fields_group_fk", columns: [table.groupId, table.projectId], foreignColumns: [customFieldGroups.id, customFieldGroups.projectId] }),
    index("custom_fields_group_idx").on(table.groupId),
    check("custom_fields_key_chk", sql`${table.key} ~ '^[a-z][a-z0-9_]{0,62}$'`),
    check("custom_fields_label_chk", sql`btrim(${table.label}) <> '' AND char_length(${table.label}) <= 80`),
    check("custom_fields_type_chk", sql`${table.type} IN ('text', 'long_text', 'number', 'currency', 'date', 'boolean', 'choice', 'multi_choice', 'link', 'person', 'table', 'company')`),
  ],
);

/**
 * I valori dei campi personalizzati sulle task (0267, sviluppo prodotti, fetta 1c). Una riga per
 * (task, campo) con DUE posti: il valore CONFERMATO (`value`) e la BOZZA
 * (`draft_*`), che non lo sostituisce finché qualcuno non la conferma. Il
 * valore lo valida il servizio (`checkCustomFieldValue`). FK composte sul
 * progetto: chi sposta una task di progetto cancella i suoi valori.
 */
export const customFieldValues = pgTable(
  "custom_field_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    /** La task, oppure (`milestone_id`, 0268) il traguardo: uno e uno solo (CHECK). */
    ticketId: uuid("ticket_id"),
    milestoneId: uuid("milestone_id"),
    fieldId: uuid("field_id").notNull(),
    value: jsonb("value").$type<unknown>(),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    draftValue: jsonb("draft_value").$type<unknown>(),
    draftMeta: jsonb("draft_meta").$type<Record<string, unknown>>(),
    draftByUserId: uuid("draft_by_user_id").references(() => users.id, { onDelete: "set null" }),
    draftAt: timestamp("draft_at", { withTimezone: true }),
  },
  (table) => [
    unique("custom_field_values_ticket_field_unique").on(table.ticketId, table.fieldId),
    unique("custom_field_values_milestone_field_unique").on(table.milestoneId, table.fieldId),
    check("custom_field_values_one_target_chk", sql`num_nonnulls(${table.ticketId}, ${table.milestoneId}) = 1`),
    foreignKey({ name: "custom_field_values_milestone_fk", columns: [table.milestoneId, table.projectId], foreignColumns: [milestones.id, milestones.projectId] }).onDelete("cascade"),
    foreignKey({ name: "custom_field_values_ticket_fk", columns: [table.ticketId, table.projectId], foreignColumns: [tickets.id, tickets.projectId] }).onDelete("cascade"),
    foreignKey({ name: "custom_field_values_field_fk", columns: [table.fieldId, table.projectId], foreignColumns: [customFields.id, customFields.projectId] }).onDelete("cascade"),
    index("custom_field_values_field_idx").on(table.fieldId),
    check("custom_field_values_not_empty_chk", sql`${table.value} IS NOT NULL OR ${table.draftValue} IS NOT NULL`),
    check("custom_field_values_value_chk", sql`(${table.value} IS NULL) = (${table.updatedAt} IS NULL)`),
    check(
      "custom_field_values_draft_chk",
      sql`(${table.draftValue} IS NULL) = (${table.draftMeta} IS NULL) AND (${table.draftValue} IS NULL) = (${table.draftAt} IS NULL)`,
    ),
  ],
);

/**
 * La storia di un traguardo (Sviluppo prodotti, fetta 1d, 0268, D5 decisa da 46): per ora solo i
 * cambi del CONFERMATO dei campi personalizzati, scritti dal servizio dei
 * valori nella stessa transazione e resi A LETTURA come quelli delle task.
 * Nome, data e stato si aggiungeranno qui (registro dei rimandi).
 */
export const milestoneEvents = pgTable(
  "milestone_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    milestoneId: uuid("milestone_id").notNull(),
    projectId: uuid("project_id").notNull(),
    // Null = sistema; nullato se la persona viene eliminata.
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    kind: milestoneEventKind("kind").notNull(),
    payload: jsonb("payload"),
    /** «via Claude Code», come `ticket_events.via_client` (0237). */
    viaClient: text("via_client").$type<ViaClient>().default(VIA_CLIENT_DEFAULT),
    // «Accedi con Stubwise» (0274, D1): «via <app>», il nome si deriva a lettura.
    viaOAuthAppId: uuid("via_oauth_app_id").default(VIA_OAUTH_APP_DEFAULT),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({ name: "milestone_events_milestone_fk", columns: [table.milestoneId, table.projectId], foreignColumns: [milestones.id, milestones.projectId] }).onDelete("cascade"),
    index("milestone_events_milestone_id_created_at_idx").on(table.milestoneId, table.createdAt),
    check("milestone_events_via_client_chk", sql`${table.viaClient} IS NULL OR ${table.viaClient} = 'claude_code'`),
  ],
);

/**
 * I contatti di un cliente (0258): anagrafica, email o dominio, normalizzati
 * da `normalizeClientContact` (il CHECK tiene il minuscolo senza spazi). Oggi
 * nessuno cerca un cliente da un contatto: niente indice su `(kind, value)`.
 */
export const projectClientContacts = pgTable(
  "project_client_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => projectClients.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"email" | "domain">().notNull(),
    value: text("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_client_contacts_unique_idx").on(table.clientId, table.kind, table.value),
    check("project_client_contacts_kind_chk", sql`${table.kind} in ('email', 'domain')`),
    check("project_client_contacts_value_chk", sql`${table.value} = lower(btrim(${table.value}))`),
  ],
);

/**
 * Un file del Drive di un progetto (0143, area 5 fetta 2): oggi solo CARICATO
 * (`source` upload; i riferimenti Google arrivano con l'area 6). Il codice è
 * `<PRJ>-F<number>`, mai riusato: eliminare lascia una lapide (`deletedAt`) e
 * la riga sparisce da ogni lettura; l'oggetto si toglie dopo il commit
 * (`storagePurged`, ritentato dal timer del server). Il nome di un caricato è
 * unico fra i file vivi della stessa CARTELLA (`folderId`, null = la radice;
 * 0257 — prima del progetto), senza maiuscole.
 */
export const driveFiles = pgTable(
  "drive_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    source: text("source").$type<"upload" | "google">().notNull().default("upload"),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    type: text("type").$type<"document" | "sheet" | "slides" | "pdf" | "image" | "other">().notNull(),
    /** Null per un riferimento Google nativo (un Doc non ha byte) — area 6, F5b. */
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    /** Solo per un caricato: un riferimento Google NON ha una copia in archiviazione (F5b, 0166). */
    storageKey: text("storage_key"),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    /**
     * Area 6, F5b (0166): il RIFERIMENTO a un file di Google Drive. Il file
     * resta su Google (i permessi li applica Google a chi apre); Stubwise ne
     * tiene il testo come per un caricato, letto con l'account di chi l'ha
     * aggiunto o di chi ha collegato la sua cartella — mai con un altro.
     */
    googleFileId: text("google_file_id"),
    googleOwner: text("google_owner"),
    /**
     * La casella Google con cui Stubwise LEGGE il riferimento (B3): quella di
     * chi l'ha aggiunto, o di chi ha collegato la sua cartella. Mai un'altra.
     */
    googleAccountId: uuid("google_account_id").references(() => googleAccounts.id, { onDelete: "set null" }),
    /** L'indirizzo di quella casella (0168, trigger): come `drive_folder_links.account_email`. */
    googleAccountEmail: text("google_account_email"),
    folderLinkId: uuid("folder_link_id").references(() => driveFolderLinks.id, { onDelete: "set null" }),
    /**
     * La sottocartella diretta che contiene il file, in una cartella del service
     * account (0275, sviluppo prodotti, fetta 5, S7: la sincronizzazione scende di
     * un livello); null in cima alla cartella e per le cartelle collegate a mano.
     */
    googleSubfolderName: text("google_subfolder_name"),
    /** La cartella nativa (0257); null = la radice. Solo un caricato ne ha una (CHECK). Nessun ON DELETE: le cartelle hanno la lapide. */
    folderId: uuid("folder_id").references(() => driveFolders.id),
    /** Un file di cartella nascosto (`drive.manage`): la sincronizzazione non lo rimette. */
    hidden: boolean("hidden").notNull().default(false),
    hiddenBy: uuid("hidden_by").references(() => users.id, { onDelete: "set null" }),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    /** L'ultima modifica su Google (un riferimento) o il caricamento. */
    modifiedAt: timestamp("modified_at", { withTimezone: true }),
    /**
     * `deleted`: sparito da Google, lo scrive la sincronizzazione. ⚠️ «Accesso
     * perso» NON si scrive: si deriva a lettura dall'account di chi ha
     * collegato la cartella (ricollegato, torna da solo).
     */
    unavailable: text("unavailable").$type<"deleted">(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id, { onDelete: "set null" }),
    storagePurged: boolean("storage_purged").notNull().default(false),
    // Il contenuto (0145, fetta 3): lo scrive il worker; `no_text` ha sempre il motivo.
    contentStatus: text("content_status").$type<"pending" | "processing" | "ready" | "no_text" | "unsupported" | "error">().notNull().default("pending"),
    contentReason: text("content_reason").$type<"no_text_found" | "ocr_timeout" | "ocr_unavailable" | "unreadable" | "too_large" | "limits">(),
    contentOcr: text("content_ocr").$type<"none" | "full" | "partial">(),
    contentText: text("content_text"),
    contentTruncated: boolean("content_truncated").notNull().default(false),
    summary: text("summary"),
    contentUpdatedAt: timestamp("content_updated_at", { withTimezone: true }),
    // Nome + i primi 100.000 caratteri del testo (una tsvector regge al più 1 MB). Sola lettura.
    contentTsv: tsvector("content_tsv").generatedAlwaysAs(
      (): SQL => sql`to_tsvector('simple', regexp_replace(coalesce(${driveFiles.name}, ''), '[._-]+', ' ', 'g') || ' ' || left(coalesce(${driveFiles.contentText}, ''), 100000))`,
    ),
  },
  (table) => [
    uniqueIndex("drive_files_project_number_idx").on(table.projectId, table.number),
    uniqueIndex("drive_files_storage_key_idx").on(table.storageKey),
    // Il nome unico vale per i CARICATI (lo sceglie Stubwise, `uniqueName`): un riferimento porta il nome che ha su Google.
    // Dal 0257 è unico PER CARTELLA (la radice, null, conta come una cartella sola).
    uniqueIndex("drive_files_live_name_idx")
      .on(table.projectId, sql`coalesce(${table.folderId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} IS NULL AND ${table.source} = 'upload'`),
    index("drive_files_folder_idx").on(table.folderId).where(sql`${table.folderId} IS NOT NULL`),
    check("drive_files_folder_upload_chk", sql`${table.folderId} IS NULL OR ${table.source} = 'upload'`),
    // F5b: lo stesso file Google una volta per progetto (vivo): `already_in_project`.
    uniqueIndex("drive_files_live_google_idx").on(table.projectId, table.googleFileId).where(sql`${table.deletedAt} IS NULL AND ${table.source} = 'google'`),
    index("drive_files_folder_link_idx").on(table.folderLinkId),
    check("drive_files_upload_storage_chk", sql`${table.source} <> 'upload' OR (${table.storageKey} IS NOT NULL AND ${table.sizeBytes} IS NOT NULL)`),
    check("drive_files_google_id_chk", sql`${table.source} <> 'google' OR ${table.googleFileId} IS NOT NULL`),
    check("drive_files_unavailable_chk", sql`${table.unavailable} IS NULL OR ${table.unavailable} = 'deleted'`),
    index("drive_files_unpurged_idx").on(table.deletedAt).where(sql`${table.deletedAt} IS NOT NULL AND NOT ${table.storagePurged}`),
    check("drive_files_source_chk", sql`${table.source} in ('upload', 'google')`),
    check("drive_files_type_chk", sql`${table.type} in ('document', 'sheet', 'slides', 'pdf', 'image', 'other')`),
    index("drive_files_content_tsv_idx").using("gin", table.contentTsv),
    index("drive_files_content_pending_idx").on(table.addedAt).where(sql`${table.contentStatus} = 'pending' AND ${table.deletedAt} IS NULL`),
    check("drive_files_content_status_chk", sql`${table.contentStatus} in ('pending', 'processing', 'ready', 'no_text', 'unsupported', 'error')`),
    check("drive_files_content_reason_chk", sql`${table.contentReason} in ('no_text_found', 'ocr_timeout', 'ocr_unavailable', 'unreadable', 'too_large', 'limits')`),
    check("drive_files_content_reason_status_chk", sql`(${table.contentStatus} = 'no_text') = (${table.contentReason} IS NOT NULL)`),
    check("drive_files_content_ocr_chk", sql`${table.contentOcr} in ('none', 'full', 'partial')`),
    check("drive_files_summary_len_chk", sql`char_length(${table.summary}) <= 600`),
  ],
);

/** I passaggi del testo di un file del Drive con l'embedding (0145), come `doc_chunks`. La lapide li toglie. */
export const driveFileChunks = pgTable(
  "drive_file_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileId: uuid("file_id")
      .notNull()
      .references(() => driveFiles.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    content: text("content").notNull(),
    embedding: vector(1024),
  },
  (table) => [index("drive_file_chunks_file_idx").on(table.fileId), index("drive_file_chunks_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops"))],
);

/** La coda del contenuto dei file del Drive (0145): al più un job vivo per file, `FOR UPDATE SKIP LOCKED`. */
export const driveContentJobs = pgTable(
  "drive_content_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileId: uuid("file_id")
      .notNull()
      .references(() => driveFiles.id, { onDelete: "cascade" }),
    status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("drive_content_jobs_active_unique").on(table.fileId).where(sql`status IN ('queued', 'running')`),
    check("drive_content_jobs_status_chk", sql`${table.status} in ('queued', 'running', 'done', 'failed')`),
  ],
);

/**
 * Un oggetto dello storage rimasto senza riga (0144, review della fetta 2): un
 * caricamento interrotto, un insert fallito, che lo storage non ha tolto
 * subito. La pulizia oraria del server lo ritenta e toglie la riga.
 */
export const storageOrphans = pgTable(
  "storage_orphans",
  {
    storageKey: text("storage_key").primaryKey(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("storage_orphans_created_at_idx").on(table.createdAt), check("storage_orphans_reason_chk", sql`${table.reason} <> ''`)],
);

/** Un'apertura di un file del Drive (0143): anteprima o download, per «Più usati» e la storia. */
export const driveOpens = pgTable(
  "drive_opens",
  {
    fileId: uuid("file_id")
      .notNull()
      .references(() => driveFiles.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    via: text("via").$type<"preview" | "download" | "google">().notNull(),
  },
  (table) => [index("drive_opens_file_at_idx").on(table.fileId, table.at), check("drive_opens_via_chk", sql`${table.via} in ('preview', 'download', 'google')`)],
);

/**
 * Le bozze della posta (area 6, F3, 0153). Le bozze sono di GMAIL (D7 = b):
 * testo e destinatari stanno su Gmail; qui solo ciò che Gmail non sa (modalità,
 * citazione, il messaggio a cui si risponde) e `gmail_message_id`, la versione
 * vista all'ultimo salvataggio (una bozza cambiata da Gmail: `draft_changed`).
 * Una bozza ATTIVA per persona, casella, conversazione e modalità; `sending` =
 * un invio in corso la sta portando via, e lo slot torna libero.
 */
export const mailDrafts = pgTable(
  "mail_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => googleAccounts.id, { onDelete: "cascade" }),
    gmailDraftId: text("gmail_draft_id").notNull(),
    gmailMessageId: text("gmail_message_id"),
    /** Il thread Gmail; null = un'email nuova. */
    threadId: text("thread_id"),
    mode: text("mode").$type<"new" | "reply" | "replyAll" | "forward">().notNull(),
    replyToMessageId: uuid("reply_to_message_id").references(() => emailMessages.id, { onDelete: "set null" }),
    quote: boolean("quote").notNull().default(true),
    /** Lotto 8, voce 2 (0231): l'indirizzo da cui parte (uno degli alias verificati); null = l'indirizzo predefinito. */
    fromAddress: text("from_address"),
    /**
     * La COPIA dell'ultimo salvataggio (destinatari, oggetto, testo): la fonte
     * resta la bozza di Gmail, ma leggerla da lì costerebbe una chiamata per
     * bozza *(O)*. Una modifica fatta da Gmail si scopre al salvataggio dopo
     * (`gmail_message_id` diverso: `draft_changed`).
     */
    toAddresses: jsonb("to_addresses").$type<{ email: string; name: string | null }[]>().notNull().default([]),
    ccAddresses: jsonb("cc_addresses").$type<{ email: string; name: string | null }[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    /**
     * Il Message-ID che mettiamo noi nel MIME (review F3, punto 6), stabile
     * per la bozza: il poller riconosce così l'email mandata da Stubwise anche
     * prima che il mittente ne scriva il `gmail_message_id`.
     */
    rfcMessageId: text("rfc_message_id"),
    state: text("state").$type<"active" | "sending">().notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("mail_drafts_slot_unique")
      .on(table.userId, table.accountId, sql`coalesce(${table.threadId}, '')`, table.mode)
      .where(sql`state = 'active'`),
    index("mail_drafts_user_id_idx").on(table.userId),
    check("mail_drafts_mode_chk", sql`${table.mode} in ('new', 'reply', 'replyAll', 'forward')`),
    check("mail_drafts_state_chk", sql`${table.state} in ('active', 'sending')`),
  ],
);

/** Gli allegati di una bozza: un file caricato (storage) o del Drive del progetto. */
export const mailDraftAttachments = pgTable(
  "mail_draft_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    draftId: uuid("draft_id").notNull().references(() => mailDrafts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    mimeType: text("mime_type").notNull(),
    storageKey: text("storage_key"),
    driveFileId: uuid("drive_file_id").references(() => driveFiles.id, { onDelete: "set null" }),
    as: text("as").$type<"copy" | "link">().notNull().default("copy"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("mail_draft_attachments_draft_id_idx").on(table.draftId),
    check("mail_draft_attachments_as_chk", sql`${table.as} in ('copy', 'link')`),
  ],
);

/**
 * Gli invii trattenuti dal server (area 6, F3, D6: 10 s). Una riga per Invia,
 * con chi l'ha chiesto; il worker la manda allo scadere di `send_at` e non
 * ritenta MAI da solo un fallimento (Riprova è un gesto della persona).
 */
export const mailOutgoing = pgTable(
  "mail_outgoing",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => googleAccounts.id, { onDelete: "cascade" }),
    draftId: uuid("draft_id").references(() => mailDrafts.id, { onDelete: "set null" }),
    /** Null per un'email d'automazione (0170, C-F2-1): la manda senza bozza. */
    gmailDraftId: text("gmail_draft_id"),
    threadId: text("thread_id"),
    sendAt: timestamp("send_at", { withTimezone: true }).notNull(),
    state: text("state").$type<"queued" | "sending" | "sent" | "failed" | "cancelled">().notNull().default("queued"),
    error: text("error"),
    gmailMessageId: text("gmail_message_id"),
    /** Copiati da Invia (review F3, punti 6 e 10): servono dopo che la bozza se n'è andata. */
    rfcMessageId: text("rfc_message_id"),
    toAddresses: jsonb("to_addresses").$type<{ email: string; name: string | null }[]>().notNull().default([]),
    ccAddresses: jsonb("cc_addresses").$type<{ email: string; name: string | null }[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    gmailThreadId: text("gmail_thread_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** L'esecuzione che l'ha chiesta (area 7, F2): null = una persona con Invia. FK in 0170. */
    automationRunId: uuid("automation_run_id"),
  },
  (table) => [
    index("mail_outgoing_automation_thread_idx").on(table.accountId, table.gmailThreadId).where(sql`${table.automationRunId} IS NOT NULL`),
    check("mail_outgoing_draft_or_run_chk", sql`${table.gmailDraftId} IS NOT NULL OR ${table.automationRunId} IS NOT NULL`),
    index("mail_outgoing_due_idx").on(table.sendAt).where(sql`state = 'queued'`),
    index("mail_outgoing_user_id_idx").on(table.userId),
    index("mail_outgoing_rfc_message_id_idx").on(table.accountId, table.rfcMessageId),
    check("mail_outgoing_state_chk", sql`${table.state} in ('queued', 'sending', 'sent', 'failed', 'cancelled')`),
  ],
);

// ---------------------------------------------------------------------------
// Area 7, fetta 1 (0169): le Automations di progetto. Il piano è
// `docs/plans/2026-11-12-integrazione-area7-fetta1-plan.md`; le regole in
// `docs/invariants/automations.md`.
// ---------------------------------------------------------------------------

export const automationStatus = pgEnum("automation_status", ["draft", "active", "paused"]);
/** `mailbox_lost` (0170, F2): la casella del proprietario non è più utilizzabile a metà esecuzione (F2-4). */
export const automationPausedReason = pgEnum("automation_paused_reason", ["manual", "owner_lost_permission", "mailbox_lost"]);
/** `waiting_event` (0170, F2): un `wait` (tempo, risposta, task chiusa). */
export const automationRunStatus = pgEnum("automation_run_status", ["running", "waiting_approval", "waiting_project", "suspended", "done", "failed", "cancelled", "waiting_event"]);
/** Da dove è partita (`AutomationRun.origin` di `@stubwise/shared`): un evento di Stubwise, a mano, o un'altra esecuzione. */
export const automationRunOrigin = pgEnum("automation_run_origin", ["manual", "source", "stubwise", "schedule", "automation"]);
/** `mail_received` (0170, F2): lo scrive il poller Google, non un trigger (C-F2-0). */
export const automationEventKind = pgEnum("automation_event_kind", ["task_created", "task_closed", "request_created", "request_converted", "milestone_reached", "mail_received", "source_event", "milestone_created"]);
/** `email` (0170, F2): `object_id` è la riga `mail_outgoing`. `run` (0174, F4): l'esecuzione figlia di «avvia un'altra». */
export const automationEffectKind = pgEnum("automation_effect_kind", ["task", "milestone", "request", "notification", "email", "run", "find", "decision", "decision_record", "task_update", "drive_folder_create"]);

/**
 * Un'automazione: di progetto (codice `<PRJ>-A<seq>`) o GENERALE (`project_id`
 * null, codice `AUT-<n>` dalla sequenza `automation_general_code_seq`, 0174),
 * la versione pubblicata e (al più) una bozza.
 */
export const automations = pgTable(
  "automations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    seq: integer("seq").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Null per una generale (0174, F4): agisce nel progetto che il passo dice. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** Chi ne risponde: i suoi permessi valgono a ogni effetto. Null finché una bozza non si accende. */
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    status: automationStatus("status").notNull().default("draft"),
    pausedBy: uuid("paused_by").references(() => users.id, { onDelete: "set null" }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pausedReason: automationPausedReason("paused_reason"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdVia: text("created_via").$type<"claude">(),
    /** Da quando è accesa: il consumatore ignora gli eventi nati prima (niente recupero retroattivo). */
    activeSince: timestamp("active_since", { withTimezone: true }),
    /** La casella scelta all'accensione, del proprietario di adesso (R-J15, 0170). */
    mailboxAccountId: uuid("mailbox_account_id").references(() => googleAccounts.id, { onDelete: "set null" }),
    /** Ascolta la posta della sua casella («email in arrivo»), scritto alla pubblicazione (0172, review F2 I2). */
    listensMail: boolean("listens_mail").notNull().default(false),
    /** Il tetto del webhook in arrivo, scelto da chi gestisce l'automazione (0174, F4-2 = c): null = il default. */
    webhookPerMinute: integer("webhook_per_minute"),
    webhookPerDay: integer("webhook_per_day"),
  },
  (table) => [
    check("automations_webhook_caps_chk", sql`(${table.webhookPerMinute} IS NULL OR ${table.webhookPerMinute} > 0) AND (${table.webhookPerDay} IS NULL OR ${table.webhookPerDay} > 0)`),
    index("automations_listens_mail_idx").on(table.mailboxAccountId).where(sql`${table.listensMail} AND ${table.status} = 'active'`),
    uniqueIndex("automations_code_idx").on(table.code),
    uniqueIndex("automations_project_seq_idx").on(table.projectId, table.seq),
    check("automations_created_via_chk", sql`${table.createdVia} IS NULL OR ${table.createdVia} = 'claude'`),
  ],
);

/** La sequenza dei codici per progetto: un codice non torna mai. */
export const automationCodeSeqs = pgTable("automation_code_seqs", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  next: integer("next").notNull().default(1),
});

/** Le versioni: pubblicate (`publishedAt`) e al più una bozza. */
export const automationVersions = pgTable(
  "automation_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    n: integer("n").notNull(),
    /** Il documento del flusso (`AutomationFlow` di `@stubwise/shared/automations`). */
    flow: jsonb("flow").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
    savedBy: uuid("saved_by").references(() => users.id, { onDelete: "set null" }),
    rev: integer("rev").notNull().default(1),
    /** La revisione provata per ultima (R-J19: «non l'hai ancora provata»). */
    testedRev: integer("tested_rev"),
    /** Area 10, F2 (0198): la versione l'ha salvata Claude per conto di `saved_by`. */
    viaClaudeActionId: uuid("via_claude_action_id").default(VIA_CLAUDE_DEFAULT),
  },
  (table) => [
    uniqueIndex("automation_versions_n_idx").on(table.automationId, table.n),
    uniqueIndex("automation_versions_one_draft_idx").on(table.automationId).where(sql`${table.publishedAt} IS NULL`),
  ],
);

/** Un'esecuzione: lo stato del motore (`cursor`), l'approvazione pendente, la coda (lease). */
export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    n: integer("n").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    status: automationRunStatus("status").notNull().default("running"),
    event: jsonb("event"),
    vars: jsonb("vars").notNull().default({}),
    cursor: jsonb("cursor"),
    pending: jsonb("pending"),
    projectIds: uuid("project_ids").array().notNull().default(sql`'{}'::uuid[]`),
    parentRunId: uuid("parent_run_id").references((): AnyPgColumn => automationRuns.id, { onDelete: "set null" }),
    origin: automationRunOrigin("origin").notNull(),
    startedBy: uuid("started_by").references(() => users.id, { onDelete: "set null" }),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /**
     * Lotto 8, voce 1 (0230): i dettagli di un'esecuzione FINITA da più di 90
     * giorni sono stati tolti (registro, effetti, input, evento, variabili; il
     * titolo è diventato il nome dell'automazione). La riga resta, ridotta:
     * numero, stato e date, per la numerazione, `lastRunAt` e l'origine.
     */
    detailsPrunedAt: timestamp("details_pruned_at", { withTimezone: true }),
    dueAt: timestamp("due_at", { withTimezone: true }).defaultNow(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    claimedBy: text("claimed_by"),
    /** Un `wait` della risposta: `<accountId>:<gmailThreadId>` della conversazione (0170, C-F2-4). */
    waitingThread: text("waiting_thread"),
    /** Un `wait` della task chiusa: la task del flusso (0170, C-F2-4). */
    waitingTicketId: uuid("waiting_ticket_id").references(() => tickets.id, { onDelete: "set null" }),
    /** Sviluppo prodotti, fetta 4.2 (0273): la decisione che aspetta, senza scadenza. */
    waitingDecisionId: uuid("waiting_decision_id").references((): AnyPgColumn => decisionRequests.id, { onDelete: "set null" }),
    /**
     * La casella di QUESTA esecuzione (0172, review F2 C1): da quella manda, su
     * quella si sveglia, e solo il proprietario di quella casella ne legge la
     * posta. Ripubblicare con un'altra casella non sposta le esecuzioni partite.
     */
    mailboxAccountId: uuid("mailbox_account_id").references(() => googleAccounts.id, { onDelete: "set null" }),
    /**
     * R-J13 lungo la catena (0174, F4): la casella della posta che l'EVENTO di
     * questa esecuzione porta — per una figlia di «avvia un'altra», quella
     * d'origine della catena. Se c'è, la posta la legge solo il proprietario di
     * QUELLA casella, anche se la figlia è di un altro. Da `mailbox_account_id`
     * invece l'esecuzione manda.
     */
    mailOriginAccountId: uuid("mail_origin_account_id").references(() => googleAccounts.id, { onDelete: "set null" }),
    /**
     * Review F4: l'EVENTO di questa esecuzione viene da fuori per intero,
     * qualunque sia l'inizio del suo flusso — la figlia di «avvia un'altra»
     * di una madre partita da una sorgente, da un'email o da una richiesta
     * dal supporto (o che lo era a sua volta). La tinta (`taint.ts`,
     * `eventUntrusted`) tratta ogni campo dell'inizio come non fidato, e
     * l'esecutore forza l'approvazione sulle destinazioni che ne derivano.
     */
    eventUntrusted: boolean("event_untrusted").notNull().default(false),
  },
  (table) => [
    uniqueIndex("automation_runs_n_idx").on(table.automationId, table.n),
    // Pieno dalla 0170: serve anche alle attese a tempo (`waiting_event`).
    index("automation_runs_due_idx").on(table.dueAt),
    index("automation_runs_waiting_thread_idx").on(table.waitingThread).where(sql`${table.waitingThread} IS NOT NULL`),
    index("automation_runs_waiting_ticket_idx").on(table.waitingTicketId).where(sql`${table.waitingTicketId} IS NOT NULL`),
    index("automation_runs_waiting_decision_idx").on(table.waitingDecisionId).where(sql`${table.waitingDecisionId} IS NOT NULL`),
    index("automation_runs_parent_idx").on(table.parentRunId).where(sql`${table.parentRunId} IS NOT NULL`),
  ],
);

/**
 * La coda degli input di un'esecuzione: li scrive il server (approvazioni,
 * progetto scelto, «Riprova», «Salta», riaccensione), li consuma l'esecutore
 * del worker in ordine, sotto il lease dell'esecuzione.
 */
export const automationRunInputs = pgTable(
  "automation_run_inputs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    input: jsonb("input").notNull(),
    byId: uuid("by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [index("automation_run_inputs_pending_idx").on(table.runId, table.createdAt).where(sql`${table.consumedAt} IS NULL`)],
);

/** Il registro di un'esecuzione: append-only (un trigger rifiuta l'UPDATE). */
export const automationRunLog = pgTable(
  "automation_run_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    /** L'id del passo (`RunLogEntry.stepId`); "trigger" per l'inizio. */
    stepId: text("step_id").notNull(),
    path: text("path").notNull(),
    round: integer("round").notNull().default(0),
    kind: text("kind").notNull(),
    outcome: text("outcome").notNull(),
    input: jsonb("input"),
    output: jsonb("output"),
    reason: text("reason"),
    why: jsonb("why"),
    byId: uuid("by_id").references(() => users.id, { onDelete: "set null" }),
    effects: jsonb("effects"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("automation_run_log_seq_idx").on(table.runId, table.seq)],
);

/** Gli effetti: uno per passo e giro (`<run>:<path>:<round>`), così un passo rifatto non duplica. */
export const automationEffects = pgTable(
  "automation_effects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    round: integer("round").notNull().default(0),
    idempotencyKey: text("idempotency_key").notNull(),
    kind: automationEffectKind("kind").notNull(),
    objectId: uuid("object_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("automation_effects_key_idx").on(table.idempotencyKey)],
);

/** L'idempotenza degli inizi a orario (area 7, F2, 0170): una riga per automazione e giorno locale (Europe/Rome). */
export const automationScheduleFires = pgTable(
  "automation_schedule_fires",
  {
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    localDate: date("local_date", { mode: "string" }).notNull(),
    runId: uuid("run_id").references(() => automationRuns.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "automation_schedule_fires_pk", columns: [table.automationId, table.localDate] })],
);

/**
 * L'outbox degli eventi (Q6, C1): la scrivono SOLO i trigger della 0169,
 * nella transazione della scrittura. `txid` ordina gli eventi di una stessa
 * transazione; `originRunId` è l'esecuzione che stava scrivendo (la catena).
 */
export const automationEvents = pgTable(
  "automation_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: automationEventKind("kind").notNull(),
    /** Null per un evento della posta (0170): ascoltano le automazioni della casella. */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** La casella di un evento della posta (`mail_received`, 0170, C-F2-0). */
    accountId: uuid("account_id").references(() => googleAccounts.id, { onDelete: "cascade" }),
    /** Null per un evento della posta: un messaggio rifiutato dall'ammissione non ha una riga. */
    objectId: uuid("object_id"),
    /** La sorgente di un evento `source_event` (0174, F4): né progetto né casella. */
    sourceId: uuid("source_id").references((): AnyPgColumn => automationSources.id, { onDelete: "cascade" }),
    /** La deduplica di un evento senza riga (`mail:<accountId>:<gmailMessageId>`, `src:<sourceId>:<chiave>`). */
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").notNull().default({}),
    originRunId: uuid("origin_run_id"),
    txid: bigint("txid", { mode: "number" }).notNull().default(sql`txid_current()`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    index("automation_events_pending_idx").on(table.createdAt).where(sql`${table.consumedAt} IS NULL`),
    uniqueIndex("automation_events_dedupe_idx").on(table.dedupeKey).where(sql`${table.dedupeKey} IS NOT NULL`),
    check("automation_events_project_or_account_chk", sql`${table.projectId} IS NOT NULL OR ${table.accountId} IS NOT NULL OR ${table.sourceId} IS NOT NULL`),
  ],
);

/**
 * Le sorgenti delle automazioni (0174, F4): per ora solo il webhook in arrivo.
 * Il segreto dell'indirizzo è salvato come hash (sha256 esadecimale): esce in
 * chiaro solo dalla creazione e dalla rigenerazione. `fields` sono i
 * `DataField` derivati dall'esempio (`deriveFields` di shared), con etichetta
 * e tipo modificabili.
 */
export const automationSources = pgTable(
  "automation_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<"webhook">().notNull(),
    name: text("name").notNull(),
    secretHash: text("secret_hash").notNull(),
    example: jsonb("example"),
    fields: jsonb("fields").notNull().default([]),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    regeneratedBy: uuid("regenerated_by").references(() => users.id, { onDelete: "set null" }),
    regeneratedAt: timestamp("regenerated_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("automation_sources_secret_idx").on(table.secretHash), check("automation_sources_kind_chk", sql`${table.kind} = 'webhook'`)],
);

/** Gli eventi recenti di una sorgente (0174, F4-5/F4-6): li legge solo `integrations.manage`; gli ultimi 100. */
export const automationSourceEvents = pgTable(
  "automation_source_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => automationSources.id, { onDelete: "cascade" }),
    status: text("status").$type<"accepted" | "duplicate" | "rejected">().notNull(),
    reason: text("reason"),
    payload: jsonb("payload"),
    /** L'evento dell'outbox (per un accettato). */
    eventId: uuid("event_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (table) => [
    index("automation_source_events_source_idx").on(table.sourceId, table.receivedAt.desc()),
    check("automation_source_events_status_chk", sql`${table.status} IN ('accepted', 'duplicate', 'rejected')`),
  ],
);

/** Il tetto del webhook per finestra (0174, D3): contatori atomici (`INSERT … ON CONFLICT … RETURNING`). */
export const automationSourceHits = pgTable(
  "automation_source_hits",
  {
    sourceId: uuid("source_id")
      .notNull()
      .references(() => automationSources.id, { onDelete: "cascade" }),
    window: text("window").$type<"minute" | "day">().notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => [
    primaryKey({ name: "automation_source_hits_pk", columns: [table.sourceId, table.window, table.windowStart] }),
    check("automation_source_hits_window_chk", sql`${table.window} IN ('minute', 'day')`),
  ],
);

/** La tabella cliente → progetto (0174, F4): la chiave è `clientKeyOf` di shared (trim + lower, un CHECK lo tiene). */
export const clientProjectLinks = pgTable(
  "client_project_links",
  {
    clientKey: text("client_key").primaryKey(),
    clientName: text("client_name").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("client_project_links_key_chk", sql`${table.clientKey} <> '' AND ${table.clientKey} = lower(btrim(${table.clientKey}))`)],
);

/**
 * I RILASCI (area 8, fetta 1, 0175): un rilascio = un merge di una PR sul
 * ramo di rilascio del repository, da Stubwise (`via_stubwise`) o da fuori
 * (S-3 = a). Codice `<PRJ>-V<n>` (`release_code_seqs`, mai riusato). Lo STATO
 * non si salva: si deriva dalle run di CI (`release_ci_runs`) o, senza
 * pipeline, dal commit che l'agente riporta in produzione
 * (`seen_in_production_at`). Un `(repository_id, merge_sha)` = un rilascio
 * (riconsegne del webhook, corsa col merge da Stubwise).
 */
export const releases = pgTable(
  "releases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    seq: integer("seq").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    prNumber: integer("pr_number"),
    prUrl: text("pr_url").notNull(),
    title: text("title").notNull(),
    mergeSha: text("merge_sha").notNull(),
    mergedAt: timestamp("merged_at", { withTimezone: true }).notNull(),
    /** La persona che ha fatto il merge, se collegata; null = fuori da Stubwise e non collegata. */
    mergedBy: uuid("merged_by").references(() => users.id, { onDelete: "set null" }),
    mergedGitName: text("merged_git_name"),
    viaStubwise: boolean("via_stubwise").notNull(),
    /** Le note della PR fermate al merge. */
    releaseNotes: text("release_notes"),
    seenInProductionAt: timestamp("seen_in_production_at", { withTimezone: true }),
    /** Le run sono tutte concluse (o il poller ha smesso): il poller non lo rilegge più. */
    runsSettledAt: timestamp("runs_settled_at", { withTimezone: true }),
    /** La task di «Fai sistemare a Claude», se c'è. */
    fixTicketId: uuid("fix_ticket_id").references(() => tickets.id, { onDelete: "set null" }),
    /** L'avviso `release.failed` è partito (una volta sola). */
    failedNotifiedAt: timestamp("failed_notified_at", { withTimezone: true }),
    /** Area 8, F2 (0178): `release.succeeded` già avvisato (una volta sola). */
    succeededNotifiedAt: timestamp("succeeded_notified_at", { withTimezone: true }),
    /** Review F1 (0176): l'ultima lettura delle run di CI è fallita (null = letta, o mai provata). */
    ciUnreadableAt: timestamp("ci_unreadable_at", { withTimezone: true }),
    /** Review F1 (0176): quando il poller l'ha guardato l'ultima volta (il turno: i meno recenti prima). */
    lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
    /**
     * Rilasci unici (0251, 29 nov 2026): da dove è nato. `push` = push diretto
     * sul ramo di rilascio; `pr_url` resta NOT NULL anche lì (il confronto sul
     * provider), perché il server del rollback lo valida come URL.
     */
    origin: text("origin").$type<"pr" | "push">().notNull().default("pr"),
    /** La testa del rilascio precedente del repository (o il `before` del primo push): la nota copre `from_sha..merge_sha`. */
    fromSha: text("from_sha"),
    /** Fine del raggruppamento dei push; null = chiuso (sempre null per una PR). */
    openUntil: timestamp("open_until", { withTimezone: true }),
    /** Il primo push del gruppo: il tetto del raggruppamento si conta da qui. */
    groupStartedAt: timestamp("group_started_at", { withTimezone: true }),
    /** Nato da un force push: la storia del ramo è stata riscritta. */
    rewritten: boolean("rewritten").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("releases_origin_chk", sql`${table.origin} IN ('pr', 'push')`),
    uniqueIndex("releases_code_idx").on(table.code),
    uniqueIndex("releases_project_seq_idx").on(table.projectId, table.seq),
    uniqueIndex("releases_repository_merge_idx").on(table.repositoryId, table.mergeSha),
    uniqueIndex("releases_repository_pr_idx").on(table.repositoryId, table.prNumber).where(sql`${table.prNumber} IS NOT NULL`),
    index("releases_project_merged_idx").on(table.projectId, table.mergedAt.desc()),
  ],
);

/**
 * Rilasci unici (0251): un push sul ramo di rilascio, registrato dal webhook
 * e trasformato in rilascio dal worker dopo la grazia (`releases/pushes.ts`).
 * `absorbed` = era il push del merge di una PR (il rilascio è quello della PR).
 */
export const releasePushes = pgTable(
  "release_pushes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    beforeSha: text("before_sha").notNull(),
    afterSha: text("after_sha").notNull(),
    forced: boolean("forced").notNull().default(false),
    pusherGitName: text("pusher_git_name"),
    /** L'oggetto del commit di testa, dal webhook: il titolo provvisorio del rilascio. */
    headSubject: text("head_subject"),
    commitCount: integer("commit_count").notNull().default(0),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    state: text("state").$type<"pending" | "absorbed" | "released">().notNull().default("pending"),
    releaseId: uuid("release_id").references(() => releases.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("release_pushes_repository_after_idx").on(table.repositoryId, table.afterSha),
    index("release_pushes_pending_idx").on(table.receivedAt).where(sql`${table.state} = 'pending'`),
    check("release_pushes_state_chk", sql`${table.state} IN ('pending', 'absorbed', 'released')`),
  ],
);

/**
 * Rilasci unici (0251): le note scritte dai riassunti dei commit. Una per
 * rilascio (`release_id`), o STORICO (`release_id` null, `source =
 * 'nightly_history'`): le pagine `doc_pages` di kind `releases` copiate dalla
 * 0251 (`legacy_doc_page_id`). Sola lettura per l'app.
 */
export const releaseNotesWritten = pgTable(
  "release_notes_written",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    releaseId: uuid("release_id").references(() => releases.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull(),
    significant: boolean("significant").notNull().default(true),
    fromSha: text("from_sha"),
    toSha: text("to_sha"),
    commits: text("commits").array().notNull().default(sql`'{}'`),
    /** Le pagine dei Docs toccate: [{type,slug,title}], come `doc_pages.links`. */
    links: jsonb("links"),
    source: text("source").$type<"release" | "nightly_history">().notNull(),
    writtenAt: timestamp("written_at", { withTimezone: true }).notNull().defaultNow(),
    legacyDocPageId: uuid("legacy_doc_page_id"),
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      (): SQL =>
        sql`to_tsvector('english', coalesce(${releaseNotesWritten.title}, '') || ' ' || coalesce(${releaseNotesWritten.body}, ''))`,
    ),
  },
  (table) => [
    uniqueIndex("release_notes_written_release_idx").on(table.releaseId),
    uniqueIndex("release_notes_written_legacy_idx").on(table.legacyDocPageId),
    index("release_notes_written_project_idx").on(table.projectId, table.writtenAt.desc()),
    index("release_notes_written_tsv_idx").using("gin", table.searchTsv),
    check("release_notes_written_source_chk", sql`${table.source} IN ('release', 'nightly_history')`),
    check(
      "release_notes_written_history_chk",
      sql`(${table.source} = 'release') = (${table.releaseId} IS NOT NULL)`,
    ),
  ],
);

/** La sequenza dei codici dei rilasci per progetto: un codice non torna mai. */
export const releaseCodeSeqs = pgTable("release_code_seqs", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  next: integer("next").notNull().default(1),
});

/** Le run di CI del commit di merge, lette dal provider (S-2 = a). */
export const releaseCiRuns = pgTable(
  "release_ci_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    releaseId: uuid("release_id")
      .notNull()
      .references(() => releases.id, { onDelete: "cascade" }),
    providerRunId: text("provider_run_id").notNull(),
    name: text("name").notNull(),
    status: text("status").$type<"running" | "success" | "failed">().notNull(),
    url: text("url"),
    failedStep: text("failed_step"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Revisione del lotto 2, I6 (0219): chi ha prodotto la run (`CommitRun.group`); null per quelle salvate prima. */
    runGroup: text("run_group"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("release_ci_runs_release_run_idx").on(table.releaseId, table.providerRunId),
    check("release_ci_runs_status_chk", sql`${table.status} IN ('running', 'success', 'failed')`),
  ],
);

/**
 * Area 8, F2 (0177): le iscrizioni agli avvisi del catalogo, per persona,
 * progetto e tipo. Lo stato di ADESSO (upsert); nessuna riga = il default del
 * catalogo (`@stubwise/shared`) dai permessi di adesso. `app` = la card in
 * inbox, `phone` = il push (M-2 = b: per i tipi del catalogo sostituisce
 * `users.notify_push`).
 */
export const alertSubscriptions = pgTable(
  "alert_subscriptions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    alertType: text("alert_type").notNull(),
    app: boolean("app").notNull(),
    phone: boolean("phone").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "alert_subscriptions_pk", columns: [table.userId, table.projectId, table.alertType] }),
    index("alert_subscriptions_project_type_idx").on(table.projectId, table.alertType),
    // 0212: il trattino basso anche nel primo segmento (`product_doc.*`).
    check("alert_subscriptions_type_chk", sql`${table.alertType} ~ '^[a-z][a-z_]*(\\.[a-z_]+)+$'`),
  ],
);

/** Le note di rilascio di una PR (fermate in `releases.release_notes` al merge). */
export const prReleaseNotes = pgTable(
  "pr_release_notes",
  {
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    prNumber: integer("pr_number").notNull(),
    body: text("body").notNull(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "pr_release_notes_pk", columns: [table.repositoryId, table.prNumber] })],
);

/**
 * R-L2 (area 8, F1, 0175): su quale server gira una repository in un
 * ambiente — repository diverse dello stesso progetto su server diversi. Al
 * posto di `project_environments.server_id`, che resta inerte per il rollback.
 */
export const environmentServers = pgTable(
  "environment_servers",
  {
    environmentId: uuid("environment_id")
      .notNull()
      .references(() => projectEnvironments.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    /** Area 8, F4b (0181): i container di quell'ambiente su QUEL server (l'attribuzione); vuoto = il container col nome dell'ambiente. */
    containers: text("containers").array().notNull().default(sql`'{}'::text[]`),
  },
  (table) => [primaryKey({ name: "environment_servers_pk", columns: [table.environmentId, table.repositoryId] }), index("environment_servers_server_idx").on(table.serverId)],
);

// ---------------------------------------------------------------------------
// Area 8, F4b (0181): le operazioni sui server. Le regole stanno in CLAUDE.md
// («Stubwise non fa deploy») e in docs/invariants/server-operations.md.
// ---------------------------------------------------------------------------

/** La chiave Ed25519 d'istanza che firma i comandi; la privata cifrata a riposo, decifrata solo per firmare. */
export const instanceSigningKeys = pgTable(
  "instance_signing_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    publicKey: text("public_key").notNull(),
    privateKeyEncrypted: text("private_key_encrypted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("instance_signing_keys_active_idx").on(sql`(true)`).where(sql`${table.retiredAt} IS NULL`)],
);

/** Un'analisi per SERVER (F4b-4) e la sua attribuzione validata. */
export const serverAnalyses = pgTable(
  "server_analyses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    episodeId: uuid("episode_id").references(() => serverEpisodes.id, { onDelete: "set null" }),
    sessionId: uuid("session_id").references((): AnyPgColumn => agentSessions.id, { onDelete: "set null" }),
    startedByUserId: uuid("started_by_user_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status").$type<"running" | "done" | "failed" | "blocked">().notNull().default("running"),
    blockedBy: text("blocked_by").$type<"monthly_budget" | "cap" | "disabled">(),
    diagnosis: text("diagnosis"),
    attributedProjectId: uuid("attributed_project_id").references(() => projects.id, { onDelete: "set null" }),
    attribution: jsonb("attribution").$type<Record<string, unknown>>(),
    taskId: uuid("task_id").references(() => tickets.id, { onDelete: "set null" }),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("server_analyses_episode_idx").on(table.episodeId).where(sql`${table.episodeId} IS NOT NULL`),
    uniqueIndex("server_analyses_running_manual_idx").on(table.serverId).where(sql`${table.episodeId} IS NULL AND ${table.status} = 'running'`),
    check("server_analyses_status_chk", sql`${table.status} in ('running', 'done', 'failed', 'blocked')`),
    check("server_analyses_blocked_chk", sql`${table.blockedBy} is null or ${table.blockedBy} in ('monthly_budget', 'cap', 'disabled')`),
  ],
);

/** Il piano approvato (copia ESATTA dei passi), chi e quando; un `change` si firma solo per un passo di uno non revocato. */
export const serverOperationApprovals = pgTable("server_operation_approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  serverId: uuid("server_id")
    .notNull()
    .references(() => servers.id, { onDelete: "cascade" }),
  /** Null quando la task è sparita: l'approvazione resta, il registro la cita (review F4b, I5). */
  taskId: uuid("task_id").references(() => tickets.id, { onDelete: "set null" }),
  sessionId: uuid("session_id").references((): AnyPgColumn => agentSessions.id, { onDelete: "set null" }),
  steps: jsonb("steps").$type<{ action: string; params: Record<string, unknown>; why: string }[]>().notNull(),
  approvedByUserId: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

/**
 * Area 8, F4b, S6 (0182): la correzione di un server, UNA per task, nel
 * progetto ATTRIBUITO. Il piano (validato) sta qui, MAI nel piano del ticket
 * (F4b-7): la pipeline del codice non lo vede.
 */
export const serverFixes = pgTable(
  "server_fixes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    analysisId: uuid("analysis_id").references(() => serverAnalyses.id, { onDelete: "set null" }),
    status: text("status")
      .$type<"none" | "proposing" | "awaiting_approval" | "approved" | "running" | "done" | "failed" | "stopped" | "rejected">()
      .notNull()
      .default("none"),
    steps: jsonb("steps").$type<{ action: string; params: Record<string, unknown>; why: string }[]>().notNull().default([]),
    planError: text("plan_error"),
    sessionId: uuid("session_id").references((): AnyPgColumn => agentSessions.id, { onDelete: "set null" }),
    approvalId: uuid("approval_id").references(() => serverOperationApprovals.id, { onDelete: "set null" }),
    currentStep: integer("current_step"),
    stepCommands: jsonb("step_commands").$type<Record<string, string>>().notNull().default({}),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
    rejectedByUserId: uuid("rejected_by_user_id").references(() => users.id, { onDelete: "set null" }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    rejectionNote: text("rejection_note"),
    stoppedByUserId: uuid("stopped_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("server_fixes_task_idx").on(table.taskId),
    index("server_fixes_server_idx").on(table.serverId),
    check(
      "server_fixes_status_chk",
      sql`${table.status} in ('none', 'proposing', 'awaiting_approval', 'approved', 'running', 'done', 'failed', 'stopped', 'rejected')`,
    ),
    check("server_fixes_awaiting_has_steps_chk", sql`${table.status} <> 'awaiting_approval' or jsonb_array_length(${table.steps}) between 1 and 10`),
    check("server_fixes_approved_chk", sql`${table.status} not in ('approved', 'running') or ${table.approvalId} is not null`),
  ],
);

/** Il registro: ogni comando dell'agente e ogni lettura SSH. `id` è il nonce. */
export const serverCommands = pgTable(
  "server_commands",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references((): AnyPgColumn => agentSessions.id, { onDelete: "set null" }),
    analysisId: uuid("analysis_id").references(() => serverAnalyses.id, { onDelete: "set null" }),
    approvalId: uuid("approval_id").references(() => serverOperationApprovals.id, { onDelete: "no action" }),
    stepIndex: integer("step_index"),
    via: text("via").$type<"agent" | "ssh">().notNull().default("agent"),
    action: text("action").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    kind: text("kind").$type<"change" | "read">().notNull(),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    signature: text("signature"),
    status: text("status").$type<"pending" | "delivered" | "done" | "failed" | "expired" | "cancelled">().notNull().default("pending"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    output: text("output"),
    exitCode: integer("exit_code"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("server_commands_pending_idx").on(table.serverId, table.issuedAt).where(sql`${table.status} = 'pending'`),
    index("server_commands_server_idx").on(table.serverId, table.issuedAt),
    check("server_commands_kind_chk", sql`${table.kind} in ('change', 'read')`),
    check("server_commands_via_chk", sql`${table.via} in ('agent', 'ssh')`),
    check("server_commands_status_chk", sql`${table.status} in ('pending', 'delivered', 'done', 'failed', 'expired', 'cancelled')`),
  ],
);

/** L'accesso SSH di SOLA lettura (Q3 = b): la privata cifrata, mai in una risposta. */
export const serverSshAccess = pgTable("server_ssh_access", {
  serverId: uuid("server_id")
    .primaryKey()
    .references(() => servers.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"read">().notNull().default("read"),
  username: text("username").notNull().default("stubwise-read"),
  host: text("host").notNull(),
  port: integer("port").notNull().default(22),
  hostKey: text("host_key"),
  publicKey: text("public_key").notNull(),
  privateKeyEncrypted: text("private_key_encrypted").notNull(),
  status: text("status").$type<"pending" | "verified" | "failed" | "revoked">().notNull().default("pending"),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  verifyResult: jsonb("verify_result").$type<{ groups: string[]; sudo: boolean; docker: boolean; journal: boolean; ok: boolean }>(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Area 9, F4 (0191): l'heartbeat dei worker, una riga per processo, riscritta
 * a ogni giro del loop. «Attivo» = `seen_at` negli ultimi 2′. `running`: i
 * lavori in mano (J-2 = a), `{ kind, id }`.
 */
export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text("worker_id").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  concurrency: integer("concurrency").notNull(),
  running: jsonb("running").$type<{ kind: string; id: string }[]>().notNull().default([]),
});
export type WorkerHeartbeat = typeof workerHeartbeats.$inferSelect;

/**
 * Chiusure automatiche (0252, `docs/plans/2026-11-30-chiusure-automatiche-design.md`
 * §4): una voce (task, richiesta o proposta della posta) che una fonte — una
 * mail del thread, un rilascio — dice FATTA. `suggested` è la card «Sembra
 * fatta: chiudere?» (al più una per voce: indice unico parziale), `applied` la
 * chiusura, `dismissed` «Lascia aperta», `reopened` «Riapri». `previous` è lo
 * stato di prima della voce, per «Riapri». `source_ref` è l'id della mail
 * (`email_messages`) o del rilascio (`releases`), senza FK: punta a due
 * tabelle; null per `backfill` (0254, il controllo delle voci aperte, la cui
 * prova sta in breve in `source_code`). Lo scrittore unico è `closures.ts` di
 * questo package.
 */
export const closures = pgTable(
  "closures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    targetKind: text("target_kind").$type<"task" | "request" | "email_proposal">().notNull(),
    targetId: uuid("target_id").notNull(),
    source: text("source").$type<"email" | "release" | "backfill">().notNull(),
    /** Null SOLO per `backfill` (0254: la prova del controllo non ha una riga a cui puntare). */
    sourceRef: uuid("source_ref"),
    /**
     * Il codice del rilascio (`MEE-V12`), per il motivo della card; null per la
     * posta. Per `backfill` la prova come codice (`commit:<sha>`,
     * `other_thread`, `legacy_note`).
     */
    sourceCode: text("source_code"),
    state: text("state").$type<"suggested" | "applied" | "dismissed" | "reopened">().notNull(),
    /** Chiusa da sola: nessuno l'ha decisa (e quindi niente registro decisioni). */
    auto: boolean("auto").notNull().default(false),
    previous: jsonb("previous").$type<Record<string, unknown>>(),
    decidedByUserId: uuid("decided_by_user_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    reopenedByUserId: uuid("reopened_by_user_id").references(() => users.id, { onDelete: "set null" }),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Il giro del backfill che ha scritto la riga (0255): una chiusura
     * automatica o una card nuova dello script. Null per tutto il resto (posta,
     * rilasci, persone). È il marcatore del rollback del backfill.
     */
    backfillRunId: uuid("backfill_run_id"),
    /**
     * Le azioni di una proposta a cui si riferisce la riga (0263, chiusura per
     * azione): indici di `classification.actions`. Null = la proposta intera, e
     * sempre null per task e richieste.
     */
    actionIndices: integer("action_indices").array(),
    /**
     * La riga viene da una mail di un ALTRO thread (0263, chiusure fra thread):
     * la vista nasconde mittente ed estratto solo per queste (scelta del
     * maintainer; nello stesso thread resta la Scelta 7). Su una riga
     * `suggested` unita vale per la fonte che resta.
     */
    crossThread: boolean("cross_thread").notNull().default(false),
  },
  (table) => [
    uniqueIndex("closures_suggested_target_idx")
      .on(table.targetKind, table.targetId)
      .where(sql`${table.state} = 'suggested'`),
    index("closures_project_state_created_idx").on(table.projectId, table.state, table.createdAt),
    index("closures_target_idx").on(table.targetKind, table.targetId),
    index("closures_backfill_run_idx")
      .on(table.backfillRunId)
      .where(sql`${table.backfillRunId} IS NOT NULL`),
    check("closures_target_kind_chk", sql`${table.targetKind} IN ('task', 'request', 'email_proposal')`),
    check("closures_source_chk", sql`${table.source} IN ('email', 'release', 'backfill')`),
    check("closures_source_ref_chk", sql`${table.source} = 'backfill' OR ${table.sourceRef} IS NOT NULL`),
    check("closures_state_chk", sql`${table.state} IN ('suggested', 'applied', 'dismissed', 'reopened')`),
  ],
);
export type ClosureRow = typeof closures.$inferSelect;

/**
 * «Accedi con Stubwise» (0274, sviluppo prodotti, fetta 6): le app esterne
 * registrate dall'admin d'istanza (`oauth_apps.manage`). Solo client
 * confidenziali: `client_id` pubblico, del segreto solo l'hash. Non si
 * eliminano: si disattivano (la storia ne dice il nome).
 */
export const oauthApps = pgTable(
  "oauth_apps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    clientId: text("client_id").notNull().unique(),
    secretHash: text("secret_hash").notNull().unique(),
    redirectUris: text("redirect_uris").array().notNull(),
    rateLimitPerMinute: integer("rate_limit_per_minute").notNull().default(600),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    secretRotatedAt: timestamp("secret_rotated_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check("oauth_apps_name_chk", sql`length(btrim(${table.name})) between 1 and 80`),
    check("oauth_apps_redirect_uris_chk", sql`cardinality(${table.redirectUris}) between 1 and 5`),
    check("oauth_apps_rate_limit_chk", sql`${table.rateLimitPerMinute} between 1 and 6000`),
    uniqueIndex("oauth_apps_active_name_idx").on(sql`lower(btrim(${table.name}))`).where(sql`${table.disabledAt} is null`),
  ],
);

/** I progetti ammessi di un'app (0274, D2): almeno uno, lo controlla il servizio. */
export const oauthAppProjects = pgTable(
  "oauth_app_projects",
  {
    appId: uuid("app_id")
      .notNull()
      .references(() => oauthApps.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ name: "oauth_app_projects_pk", columns: [table.appId, table.projectId] }),
    index("oauth_app_projects_project_idx").on(table.projectId),
  ],
);

/**
 * Il consenso di una persona a un'app (0274), una volta sola: `project_ids`
 * sono i progetti consentiti. Lo scope di una richiesta è
 * `progetti dell'app ∩ project_ids`.
 */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => oauthApps.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectIds: uuid("project_ids").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("oauth_grants_live_idx").on(table.appId, table.userId).where(sql`${table.revokedAt} is null`),
    index("oauth_grants_user_idx").on(table.userId),
  ],
);

/** Il codice monouso dell'autorizzazione (0274): solo l'hash, 2 minuti, legato a challenge, URI e app. */
export const oauthCodes = pgTable(
  "oauth_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => oauthApps.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    codeChallenge: text("code_challenge").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("oauth_codes_user_idx").on(table.userId)],
);

export type OAuthTokenKind = "access" | "refresh";

/**
 * I token di un consenso (0274): accesso (1 ora) e refresh (a rotazione, 30
 * giorni senza uso). Solo l'hash. Una famiglia nasce a ogni scambio di un
 * codice; il riuso di un refresh già usato la revoca intera (D6).
 */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").notNull(),
    kind: text("kind").$type<OAuthTokenKind>().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("oauth_tokens_kind_chk", sql`${table.kind} in ('access', 'refresh')`),
    check("oauth_tokens_used_chk", sql`${table.usedAt} is null or ${table.kind} = 'refresh'`),
    index("oauth_tokens_grant_idx").on(table.grantId),
    index("oauth_tokens_family_idx").on(table.familyId),
  ],
);
