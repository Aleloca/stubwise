import { decisionAutomationSchema } from "./decision-automation.js";
import { personPlaceholderSchema, personRefSchema } from "./person-ref.js";
import { z } from "zod";
import { STATUS_FAMILIES } from "../tasks/stall.js";
import { TASK_SIZES } from "../tasks/sizes.js";
import { UI_TASK_TYPES } from "../tasks/types.js";
import { isIsoWeek } from "../tasks/weeks.js";
import { viaClaudeShape } from "./actor.js";
import { clientRefSchema } from "./client-ref.js";
import { PROJECT_COMPANY_ROLES } from "../company-roles.js";
import { customFieldValueViewSchema } from "./custom-field-values.js";
import { taskTypeRefSchema } from "./task-type-ref.js";
import { itemClosureSchema } from "./closures.js";
import { productOriginSchema } from "./product-docs.js";
import { ticketPrioritySchema } from "./ticket.js";

/**
 * Contratto server → app nuova (integrazione area 2, fetta 1): le viste delle
 * task nella FORMA del prototipo (`apps/desktop/src/renderer/data/model.ts`),
 * così il renderer non le rimappa. Ogni campo che il prototipo ha e il server
 * non manda ancora è `.optional()`/`.nullable()`/`.default()`, con un test che
 * parsa una risposta senza (regola dei cambi additivi in `CLAUDE.md`).
 */

export const statusFamilySchema = z.enum(STATUS_FAMILIES);

/** Una settimana ISO `YYYY-Www` che esiste davvero (fetta 2). */
export const isoWeekSchema = z.string().refine(isIsoWeek, { message: "plannedWeek must be an ISO week like 2026-W46" });
export const taskSizeSchema = z.enum(TASK_SIZES);

/**
 * In che giorno (1 = lunedì … 5 = venerdì) l'assegnatario si mette una task
 * della settimana (fetta 2): personale, e vale solo finché la task resta sua
 * e in quella settimana. `day: null` = «nella settimana, senza giorno».
 */
export const dayArrangementSchema = z.object({
  taskId: z.uuid(),
  week: isoWeekSchema,
  day: z.number().int().min(1).max(5).nullable(),
});
export type DayArrangement = z.infer<typeof dayArrangementSchema>;
export const setDayBodySchema = dayArrangementSchema.omit({ taskId: true });
export type SetDayBody = z.infer<typeof setDayBodySchema>;

export const uiTaskTypeSchema = z.enum(UI_TASK_TYPES);

export const departmentColorTokenSchema = z.enum([
  "--dept-1",
  "--dept-2",
  "--dept-3",
  "--dept-4",
  "--dept-5",
  "--dept-6",
  "--dept-7",
  "--dept-8",
]);

export const departmentViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  colorToken: departmentColorTokenSchema,
  isDefault: z.boolean(),
  /**
   * Area 9, F8 (additivo): i permessi di progetto che il reparto dà ai suoi
   * membri, nei progetti di cui sono membri. Pieno solo per chi gestisce i
   * reparti; per gli altri, e da un server di prima, `[]`.
   */
  projectPermissions: z.array(z.string()).default([]),
  /**
   * Area 9, F8 (additivo): la versione opaca di nome, colore, persone e
   * permessi, da rimandare come `ifMatch` al `PATCH` (409 `stale` se nel
   * frattempo è cambiato). Vuota da un server di prima.
   */
  version: z.string().default(""),
});
export type DepartmentView = z.infer<typeof departmentViewSchema>;

/**
 * Area 9, F8 (F8-2 = a): l'anteprima di una bozza di reparto
 * (`POST /api/departments/:id/preview`), calcolata dal server con la regola
 * della scrittura. `reach: "anywhere"`: la bozza non arriva a nessun progetto.
 */
export const departmentPreviewSchema = z.object({
  reach: z.enum(["projects", "anywhere"]),
  notGivable: z.array(z.string()).default([]),
  missingToAdd: z.record(z.string(), z.array(z.string())).default({}),
  missing: z.array(z.string()).default([]),
});
export type DepartmentPreview = z.infer<typeof departmentPreviewSchema>;

export const personViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  initials: z.string(),
  departmentIds: z.array(z.string().uuid()),
  email: z.string(),
  deactivated: z.boolean().default(false),
  /**
   * L'utente di sistema «Claude» (area 3, fetta 3e): si assegna come una
   * persona, e assegnarlo avvia il lavoro. Additivo.
   */
  isClaude: z.boolean().default(false),
  /**
   * Solo sulla riga di Claude: i progetti in cui CHI GUARDA può assegnarlo
   * (`runs.start`). Lo calcola il server: il client mostra Claude fra gli
   * assegnatari solo lì, senza dedurre la regola.
   */
  claudeAssignableProjectIds: z.array(z.string().uuid()).default([]),
  /**
   * L'utente di servizio di una chiave API (fetta 1 di «API pubbliche»):
   * compare solo perché storia e registro ne dicano il nome; non è una
   * persona (mai assegnatario, menzione o membro). Additivo.
   */
  isApiKey: z.boolean().default(false),
  /** Area 9, F1 (additivo): la foto del profilo (`/api/users/:id/avatar?v=…`), null senza. */
  avatarUrl: z.string().nullable().default(null),
});
export type PersonView = z.infer<typeof personViewSchema>;

export const projectStatusViewSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  name: z.string(),
  family: statusFamilySchema,
  position: z.number().int(),
});
export type ProjectStatusView = z.infer<typeof projectStatusViewSchema>;

export const claudeWorkStateSchema = z.enum([
  "none",
  "working",
  "awaiting_answer",
  "awaiting_approval",
  "stopped",
  "done",
  "waiting",
]);
export type ClaudeWorkStateView = z.infer<typeof claudeWorkStateSchema>;

export const taskSourceSchema = z.enum([
  "manual",
  "sdk",
  "api",
  "slack",
  "webhook",
  "widget",
  "email",
  "automation",
  "server",
]);

export const storedLinkKindSchema = z.enum(["blocks", "relates", "parent"]);

export const taskViewSchema = z.object({
  id: z.string().uuid(),
  /** Lo stesso id del ticket: il prototipo lo chiama `id`, il web `ticketId`. */
  ticketId: z.string().uuid(),
  number: z.number().int(),
  /** `<CODICE>-<number>` */
  code: z.string(),
  projectId: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  statusId: z.string().uuid(),
  departmentId: z.string().uuid(),
  /** Mai Claude in questa fetta. */
  assigneeId: personRefSchema.nullable(),
  /** Chi l'ha creata; null per una task senza autore umano (SDK, posta…) o un utente eliminato. */
  createdById: personRefSchema.nullable(),
  followerIds: z.array(personRefSchema).default([]),
  size: taskSizeSchema.nullable(),
  dueDate: z.string().nullable().default(null),
  /** La data di inizio (Sviluppo prodotti, fetta 2, D9): mai dopo la scadenza. Additivo. */
  startDate: z.string().nullable().default(null),
  /**
   * Il blocco vero (Sviluppo prodotti, fetta 2, D8): il primo bloccante APERTO, suo o di un
   * antenato. `taskId` null se chi guarda non vede il bloccante; `viaParentId`
   * l'antenato da cui eredita (null se diretto, o se chi guarda non lo vede).
   * Con un blocco la task non entra in uno stato active né closed. Additivo.
   */
  blockedBy: z.object({ taskId: z.string().uuid().nullable(), viaParentId: z.string().uuid().nullable() }).nullable().default(null),
  /** Fetta 2. */
  plannedWeek: z.string().nullable().default(null),
  /** Fetta 2. */
  slipCount: z.number().int().default(0),
  milestoneId: z.string().uuid().nullable(),
  labels: z.array(z.string()).default([]),
  type: uiTaskTypeSchema,
  priority: ticketPrioritySchema,
  requestId: z.string().uuid().nullable().default(null),
  /** Area 11, F6: la pagina da cui nasce la sua richiesta («From the doc»), derivata a lettura; null a chi non la legge. Additivo. */
  productOrigin: productOriginSchema.nullable().default(null),
  links: z.array(z.object({ kind: storedLinkKindSchema, taskId: z.string().uuid() })).default([]),
  attachments: z
    .array(z.object({ id: z.string().uuid(), name: z.string(), sizeBytes: z.number().int() }))
    .default([]),
  manualStall: z
    .object({ reason: z.string(), note: z.string(), since: z.string(), byId: personRefSchema.nullable() })
    .nullable()
    .default(null),
  claude: claudeWorkStateSchema.default("none"),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  lastActivityAt: z.string(),
  source: taskSourceSchema.optional(),
  occurrences: z.number().int().default(1),
  technical: z.record(z.string(), z.string()).nullable().optional(),
  assigneeStatus: z.enum(["active", "deactivated"]).nullable().optional(),
  /**
   * Fetta 2: chi guarda può spostare questa task nel Planning (la regola
   * `canMove`/`planBlock` di `tasks/planning.ts`, coi permessi calcolati dal
   * server). Il client lo legge, non lo deduce. `.optional()`: un server più
   * vecchio non lo manda.
   */
  canPlan: z.boolean().optional(),
  /**
   * Solo nella risposta di una SCRITTURA che ha appena assegnato la task a
   * Claude (integrazione area 3, review punto 5): l'esito dell'avvio del
   * lavoro, `started` o `refused:<codice>` di `startRun` (es.
   * `refused:job_in_flight`). L'assegnazione è scritta comunque; il client
   * dice la frase del codice. `null` altrove. Additivo.
   */
  claudeRun: z.string().nullable().default(null),
  /**
   * Area 8, F3 (S-9): la conversazione di Support da cui il widget ha aperto
   * questa task, per «View conversation»; derivata da
   * `widget_messages.ticket_id`. Null per le altre e da un server più vecchio.
   */
  supportConversationCode: z.string().nullable().default(null),
  /** Chiusure automatiche: la chiusura che ha chiuso la task, con «Riapri» (assente se non c'è). Additivo. */
  closure: itemClosureSchema.optional(),
  /** Il cliente di progetto per cui è la task (4 dic 2026), solo interno. Additivo. */
  client: clientRefSchema.nullable().default(null),
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a), solo su un'attività. Additivo. */
  taskType: taskTypeRefSchema.nullable().default(null),
  /**
   * I valori dei campi personalizzati (Sviluppo prodotti, fetta 1c): i campi VIVI dei gruppi VIVI
   * del tipo della task che hanno un valore confermato o una bozza. Solo il
   * confermato e il SEGNALE della bozza; il contenuto della bozza sta in
   * `…/fields/drafts`. Additivo.
   */
  customFields: z.array(customFieldValueViewSchema).default([]),
});
export type TaskViewData = z.infer<typeof taskViewSchema>;

export const taskListResponseSchema = z.object({
  items: z.array(taskViewSchema),
  /** Oltre il tetto (2000 righe) l'elenco è tagliato. */
  truncated: z.boolean().default(false),
});

/**
 * Il motivo di una ferma come UN oggetto, non una union: `readerSchema` non
 * attraversa le union a discriminante (apre i literal, e cambierebbe quale
 * variante vince — vedi `reader.ts`). Il `kind` è un enum, che il lettore apre
 * in `UNKNOWN` per un motivo nuovo; i campi delle varianti sono facoltativi
 * (`manual` → reason, note; `decision` → personId; `blocked_by` → taskId).
 * Il tipo stretto resta `StallReason` di `tasks/stall.ts`, che il server
 * produce e questo schema accetta.
 */
export const stallReasonSchema = z.object({
  kind: z.enum(["manual", "decision", "claude_question", "blocked_by", "unassigned", "idle"]),
  reason: z.string().optional(),
  note: z.string().optional(),
  personId: z.string().optional(),
  taskId: z.string().optional(),
});

export const stallSchema = z.object({
  reason: stallReasonSchema,
  since: z.string(),
  days: z.number().int(),
});

export const taskStallViewSchema = z.object({ taskId: z.string().uuid(), stall: stallSchema });
export const stalledTaskViewSchema = z.object({ task: taskViewSchema, stall: stallSchema });

export const decisionRequestViewSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  /** Il progetto della task, derivato a lettura. `.optional()`: un server più vecchio non lo manda. */
  projectId: z.string().uuid().optional(),
  /** Area 10, F8: il codice della task (`AUD-12`), derivato a lettura nell'elenco. `.optional()`: un server più vecchio non lo manda. */
  taskCode: z.string().optional(),
  /** null se chi ha chiesto non c'è più. */
  askedById: personRefSchema.nullable(),
  askedOfId: personRefSchema,
  question: z.string(),
  options: z.array(z.string()),
  createdAt: z.string(),
  withdrawnAt: z.string().nullable(),
  answer: z
    .object({
      optionIndex: z.number().int().nullable(),
      text: z.string().nullable(),
      at: z.string(),
      byId: personRefSchema.nullable(),
    })
    .nullable(),
  /** Sviluppo prodotti, fetta 4.2 (D10): chiesta da un'automazione, derivato a lettura. Additivo. */
  automation: decisionAutomationSchema.nullable().optional(),
});
export type DecisionRequestView = z.infer<typeof decisionRequestViewSchema>;

export const taskActivityEntryViewSchema = z.object({
  id: z.string(),
  taskId: z.string().uuid(),
  kind: z.enum(["comment", "field_change", "decision"]),
  authorId: personRefSchema.nullable(),
  at: z.string(),
  body: z.string().optional(),
  replyToId: z.string().optional(),
  editedAt: z.string().optional(),
  deletedAt: z.string().optional(),
  deletedById: z.string().optional(),
  field: z.string().optional(),
  /** Sviluppo prodotti, fetta 1c: con `field = customField`, l'etichetta del campo al momento del cambio. Additivo. */
  fieldLabel: z.string().optional(),
  /** Sviluppo prodotti, fetta 1c (review della #217, K7): con `field = customField`, il tipo del campo (per dire sì/no solo sui `boolean`). Additivo. */
  fieldType: z.string().optional(),
  /** Sviluppo prodotti, fetta 1c: il cambio è la conferma di una bozza. Additivo. */
  confirmedDraft: z.boolean().optional(),
  from: z.string().nullable().optional(),
  to: z.string().nullable().optional(),
  decisionRequestId: z.string().optional(),
  /** «via Claude» (chat, fetta 3) di un commento o di un cambio di campo: derivato a lettura, additivo. */
  ...viaClaudeShape,
  /**
   * D4 della parità MCP (0237): l'autore l'ha fatto da Claude Code, col suo
   * PAT («via Claude Code»). Additivo: false per le voci di prima e da un
   * server più vecchio.
   */
  viaClaudeCode: z.boolean().default(false),
  /** «via <app>» (sviluppo prodotti, fetta 6): l'app esterna da cui l'ha fatto la persona; il nome derivato a lettura. */
  viaApp: z.object({ id: z.uuid(), name: z.string() }).nullable().default(null),
  /**
   * Chiusure automatiche (design §5): un cambio di stato scritto da una
   * chiusura (`closureId` nel payload dell'evento) o da «Riapri»
   * (`reopenedClosureId`) dice il MOTIVO — la fonte (una mail del thread o un
   * rilascio), se si è chiusa da sola, il codice del rilascio. Derivato a
   * lettura dalla riga `closures`; additivo e opzionale: assente sugli altri
   * eventi e da un server più vecchio.
   */
  closure: z
    .object({
      closureId: z.string(),
      /** `closed` = la chiusura; `reopened` = «Riapri» di quella chiusura. */
      action: z.enum(["closed", "reopened"]),
      /** null se la riga `closures` non c'è più; `backfill` = il controllo delle voci aperte (30 nov 2026). */
      source: z.enum(["email", "release", "backfill"]).nullable().default(null),
      auto: z.boolean().default(false),
      releaseCode: z.string().nullable().default(null),
      /** Solo per `backfill`: il CODICE grezzo della prova (`commit:<sha>`, `other_thread`, `legacy_note`). Additivo. */
      evidence: z.string().nullable().default(null),
      /** Solo per `backfill`: il tipo della prova, ricavato dal server dal codice; il client lo traduce. Additivo. */
      evidenceKind: z.enum(["commit", "other_thread", "legacy_note"]).nullable().default(null),
      /** Solo per una prova `commit`: lo sha corto. Additivo. */
      evidenceSha: z.string().nullable().default(null),
    })
    .optional(),
});
export type TaskActivityEntryView = z.infer<typeof taskActivityEntryViewSchema>;

/** `allowed` | `forbidden` (lo stato lo consente, chi guarda no) | `unavailable` (lo stato non lo consente). */
export const actionAvailabilitySchema = z.enum(["allowed", "forbidden", "unavailable"]);

/** Un blocco del lavoro AI (budget del mese, coda del progetto in pausa), come lo mostra `/work`. */
const aiBlockViewSchema = z.object({
  reason: z.enum(["monthly_budget", "queue_paused"]),
  byId: personRefSchema.optional(),
  byName: z.string().nullable().optional(),
  since: z.string().optional(),
});

/**
 * Una sessione di lavoro della task (un job AI), come la legge la sezione
 * Claude (integrazione area 3, fetta 3a). Gli eventi NON sono qui: si leggono
 * dalla sessione (`sessionId`, `/api/agent-sessions/:id/events` e lo stream).
 */
export const taskWorkRunSchema = z.object({
  /** Il job AI. */
  id: z.uuid(),
  /** La sessione dell'agente del job, se è nata (un job in coda non ce l'ha ancora). */
  sessionId: z.uuid().nullable().default(null),
  /** Chi l'ha avviata; `null` se il sistema o un utente eliminato. */
  ownerId: personRefSchema.nullable().default(null),
  createdAt: z.iso.datetime(),
  /** Lo stato del prototipo (`held` → `idle`, con `heldReason`). «In pausa» per uno «Ferma» lo dice il dettaglio della sessione (`paused`). */
  state: z.enum(["working", "awaiting_answer", "awaiting_approval", "paused", "idle", "finished"]),
  /** Solo a sessione finita: `skipped` (annullata o non fatta) → `stopped`. */
  outcome: z.enum(["ok", "failed", "timed_out", "stopped"]).nullable().default(null),
  /** La correzione di una PR, o un fix. */
  kind: z.enum(["fix", "correction"]).default("fix"),
  /** Sviluppo prodotti, fetta 4b: la strada del lavoro (`analysis`: senza codice, sul web). Additivo. */
  workKind: z.enum(["code", "analysis"]).default("code"),
  /** Solo una correzione: la PR che corregge. */
  pr: z.object({ repo: z.string(), number: z.number().int() }).nullable().default(null),
  provider: z.object({ kind: z.enum(["account", "api_key"]), name: z.string() }).nullable().default(null),
  failureSummary: z.string().nullable().default(null),
  /** Perché il job è parcheggiato (`ai_jobs.held_reason`), o null. */
  heldReason: z.string().nullable().default(null),
  /**
   * «Annulla il lavoro» chiesto su un job in esecuzione (3b.1-bis): il worker
   * lo sta chiudendo. Additivo.
   */
  cancelRequested: z.boolean().default(false),
  /**
   * Rimandi, lotto 4 (§7.3): il run è in coda su una coda in pausa (prima stava
   * in `blocked` della vista). Additivo.
   */
  waiting: aiBlockViewSchema.nullable().default(null),
  /** Il piano del job (il prototipo lo mette fra gli eventi: lo fa l'app). */
  plan: z
    .object({
      text: z.string(),
      summary: z.string(),
      /**
       * `undecided` (area 3, fetta 3b, review): nessun esito verificabile — un
       * piano fermo, annullato sul gate o fallito prima di eseguire. Un client
       * che non lo conosce lo legge `__unknown__` (readerSchema).
       */
      status: z.enum(["pending", "approved", "rejected", "pre_approved", "undecided"]),
      at: z.iso.datetime(),
      /**
       * Il digest del testo del piano (`planDigest`): rimandato come
       * `planDigest` ad approve/reject-plan, fa rispondere 409 `plan_changed`
       * se nel frattempo il piano è cambiato. Additivo.
       */
      digest: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
});
export type TaskWorkRunView = z.infer<typeof taskWorkRunSchema>;

export const taskPrEventSchema = z.object({
  id: z.string(),
  kind: z.enum(["pr_opened", "pr_merged", "pr_closed"]),
  at: z.iso.datetime(),
  number: z.number().int(),
  repo: z.string(),
});

export const taskPrFactSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
  review: z
    .object({
      verdict: z.enum(["pending", "approved", "changes_requested"]),
      at: z.iso.datetime(),
      byId: personRefSchema.nullable().default(null),
      on: z.enum(["stubwise", "platform"]).nullable().default(null),
    })
    .nullable()
    .default(null),
  branchProtected: z.boolean().default(false),
  /** Una correzione chiesta aspetta che finisca il lavoro in corso. */
  queued: z.boolean().default(false),
});

export const taskPlanDecisionSchema = z.object({
  decidedById: personRefSchema.nullable(),
  decidedAt: z.iso.datetime(),
  decision: z.string(),
  status: z.enum(["approved", "rejected"]),
});

/** Il sottoinsieme di `TaskWork` che la sezione Claude della fetta 1 usa. */
export const taskWorkViewSchema = z.object({
  claude: claudeWorkStateSchema,
  pullRequests: z
    .array(
      z.object({
        repo: z.string(),
        number: z.number().int().nullable(),
        url: z.string(),
        state: z.enum(["open", "merged", "closed"]),
      }),
    )
    .default([]),
  // --- Integrazione area 3, fetta 3a: il lavoro intero, in lettura. Tutti con
  // un default: un server della fetta 1 non li manda, e la sezione degrada.
  /** Le sessioni di lavoro (i job AI) dalla più vecchia; vuoto per chi non ha `repos.view`. */
  runs: z.array(taskWorkRunSchema).default([]),
  /** Ci sono sessioni di lavoro che chi guarda non vede (`repos.view`). */
  hiddenRuns: z.boolean().default(false),
  /** Gli eventi delle PR della task (aperta, mergiata, chiusa). */
  prEvents: z.array(taskPrEventSchema).default([]),
  /** I fatti esterni di ogni PR: il ciclo lo deriva l'app (`prCycles`). */
  prFacts: z.array(taskPrFactSchema).default([]),
  /** Il tetto delle correzioni della repository (il primo, con più repository). */
  correctionCap: z.number().int().default(3),
  /** Le decisioni sui piani dal registro, con l'esito dalla riga (mai dal testo). */
  planDecisions: z.array(taskPlanDecisionSchema).default([]),
  /** Il progetto ha una repository: solo lì ci sono PR e correzioni. */
  software: z.boolean().default(false),
  /** Una PR aperta: «Chiedi modifiche» ha qualcosa da correggere. */
  openPr: z.boolean().default(false),
  /** Claude aspetta chi guarda: una domanda a cui può rispondere o un piano che può decidere. */
  waitsOnViewer: z.boolean().default(false),
  /** Cosa può fare chi guarda, calcolato dal SERVER coi suoi permessi e le precondizioni delle scritture. */
  actions: z
    .object({
      start: actionAvailabilitySchema.default("unavailable"),
      relaunch: actionAvailabilitySchema.default("unavailable"),
      resume: actionAvailabilitySchema.default("unavailable"),
      requestChanges: actionAvailabilitySchema.default("unavailable"),
      /**
       * «Annulla il lavoro» (review dell'area 3, punto 14): un lavoro
       * parcheggiato o in esecuzione, non ancora chiesto, per chi ha
       * `runs.start`. Lo calcola il server; il client lo legge. Additivo: un
       * server più vecchio non lo manda e il client non lo offre.
       */
      cancel: actionAvailabilitySchema.default("unavailable"),
    })
    .default({
      start: "unavailable",
      relaunch: "unavailable",
      resume: "unavailable",
      requestChanges: "unavailable",
      cancel: "unavailable",
    }),
  /**
   * «Chiedi modifiche» PER PR (multi-repo), accanto all'aggregato
   * `actions.requestChanges` (che è `allowed` se lo è almeno una). Stesse
   * regole, su ogni PR; una PR che non è di Stubwise è `unavailable`.
   */
  requestChangesPerPr: z
    .array(z.object({ repo: z.string(), number: z.number().int(), availability: actionAvailabilitySchema }))
    .default([]),
  /**
   * Rimandi, lotto 4 (§7.3): perché un lavoro NUOVO non partirebbe adesso sul
   * progetto della task, indipendente dallo stato del lavoro (il prototipo,
   * `aiBlockFor`): `monthly_budget` col budget del mese finito, SOLO a chi
   * non ha `plans.approve` (D-7.1: chi ce l'ha lo scavalca; Start spento);
   * `queue_paused` con la coda del progetto in pausa (Start resta acceso: il
   * lavoro aspetta la ripresa). L'attesa di UN run è `runs[].waiting`. Lo
   * legge solo il desktop.
   */
  blocked: aiBlockViewSchema.nullable().default(null),
  /**
   * Rimandi, lotto 4 (§7.3): i consumi AI della task, per modello, su tutta la
   * sua vita (lo stesso conto di `/api/tickets/:id/usage`), dal costo più alto;
   * `costUsd` null = un run senza costo (un CLI vecchio). Lo vede chi vede la
   * task, anche senza vederne i run. Additivo.
   */
  usage: z
    .array(z.object({ model: z.string(), inputTokens: z.number().int(), outputTokens: z.number().int(), cacheReadTokens: z.number().int(), costUsd: z.number().nullable() }))
    .default([]),
});
export type TaskWorkView = z.infer<typeof taskWorkViewSchema>;

// --- scritture ----------------------------------------------------------------

export const taskPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(100_000),
    statusId: z.string().uuid(),
    departmentId: z.string().uuid(),
    assigneeId: z.string().uuid().nullable(),
    size: taskSizeSchema.nullable(),
    dueDate: z.string().date().nullable(),
    /** La data di inizio (Sviluppo prodotti, fetta 2): mai dopo la scadenza (400 `start_after_due`). */
    startDate: z.string().date().nullable(),
    milestoneId: z.string().uuid().nullable(),
    /** Fetta 2: la settimana pianificata (il server la salva come lunedì). */
    plannedWeek: isoWeekSchema.nullable(),
    labels: z.array(z.string().trim().min(1).max(60)).max(30),
    type: uiTaskTypeSchema,
    priority: ticketPrioritySchema,
    /** Il cliente di progetto (4 dic 2026): uno vivo dello stesso progetto, o null per toglierlo. Vale anche per la PATCH di massa. */
    clientId: z.string().uuid().nullable(),
    /**
     * Il tipo di task del progetto (Sviluppo prodotti, fetta 1a): uno vivo dello stesso progetto, o
     * null per toglierlo. Un tipo porta la task ad «attività» (`type` assente o
     * `activity`; con un altro `type` è 400). Vale anche per la PATCH di massa.
     */
    taskTypeId: z.string().uuid().nullable(),
  })
  .partial();
export type TaskPatch = z.infer<typeof taskPatchSchema>;

export const newTaskBodySchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).optional(),
  departmentId: z.string().uuid().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  size: taskSizeSchema.nullable().optional(),
  statusId: z.string().uuid().optional(),
  milestoneId: z.string().uuid().nullable().optional(),
  plannedWeek: isoWeekSchema.nullable().optional(),
  type: uiTaskTypeSchema,
  priority: ticketPrioritySchema.optional(),
  requestId: z.string().uuid().optional(),
  /**
   * «Create task» da un messaggio della Chat (area 4, fetta 2): il messaggio
   * mostra il codice della task («→ AUD-14»). Chi la crea lo deve leggere.
   */
  chatMessageId: z.string().uuid().optional(),
  /** Il cliente di progetto (4 dic 2026): uno vivo dello stesso progetto. */
  clientId: z.string().uuid().nullable().optional(),
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a): uno vivo dello stesso progetto, solo con `type: activity`. */
  taskTypeId: z.string().uuid().nullable().optional(),
});
export type NewTaskBody = z.infer<typeof newTaskBodySchema>;

const csv = <T extends string>(item: z.ZodType<T, string>) =>
  z
    .string()
    .transform((s) => s.split(",").map((x) => x.trim()).filter((x) => x.length > 0))
    .pipe(z.array(item));

export const periodFieldSchema = z.enum(["created", "closed", "plannedWeek", "due"]);
export const relativePeriodSchema = z.enum(["last7", "last30", "thisWeek", "nextWeek", "thisMonth", "lastMonth"]);

/**
 * `FilterCriteria` del prototipo in query string: gli array come stringhe
 * separate da virgola; il periodo appiattito in `periodField` +
 * (`periodPreset` | `periodFrom`/`periodTo`).
 */
export const taskListQuerySchema = z.object({
  projectIds: csv(z.string().uuid()).optional(),
  departmentIds: csv(z.string().uuid()).optional(),
  // `me` (area 10, F8): chi chiede, risolto dal server (il token del turno di Claude non conosce il proprio id).
  // Revisione del lotto 2 (filtri salvati, scelta A): un segnaposto `hidden-<n>` passa la
  // validazione e lo risolve il server SOLO con `savedFilterId`; senza è 400 `invalid`.
  assigneeIds: csv(z.union([z.string().uuid(), z.literal("none"), z.literal("me"), personPlaceholderSchema])).optional(),
  /** Il filtro salvato da cui vengono i criteri: i suoi id veri prendono il posto dei segnaposto. */
  savedFilterId: z.uuid().optional(),
  families: csv(statusFamilySchema).optional(),
  statusIds: csv(z.string().uuid()).optional(),
  sizes: csv(z.union([taskSizeSchema, z.literal("none")])).optional(),
  milestoneIds: csv(z.string().uuid()).optional(),
  types: csv(uiTaskTypeSchema).optional(),
  priorities: csv(ticketPrioritySchema).optional(),
  /** Il cliente di progetto (4 dic 2026); `none` = senza cliente. */
  clientIds: csv(z.union([z.string().uuid(), z.literal("none")])).optional(),
  /** Il ruolo dell'azienda della task (Sviluppo prodotti, fetta 3, D6): almeno uno dei ruoli; in AND con `clientIds`. */
  clientRoles: csv(z.enum(PROJECT_COMPANY_ROLES)).optional(),
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a); `none` = un'attività senza tipo di progetto. In OR con `types`. */
  taskTypeIds: csv(z.union([z.string().uuid(), z.literal("none")])).optional(),
  stalled: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  text: z.string().max(500).optional(),
  periodField: periodFieldSchema.optional(),
  periodPreset: relativePeriodSchema.optional(),
  periodFrom: z.string().date().optional(),
  periodTo: z.string().date().optional(),
});
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;
