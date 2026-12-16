import { redactSecrets } from "./tools/redact.js";
import type {
  BacklogItemStatus,
  InboxItem,
  InboxStatus,
  Project,
  TicketPriority,
  TicketStatus,
  TicketType,
} from "@stubwise/shared";
import { z } from "zod";

import type { StubwiseConfig } from "./config.js";

// Inline: il pacchetto pubblicato non deve dipendere dal package shared a
// runtime. Questi due schemi erano gli unici import di VALORE dallo shared;
// li replichiamo qui nella forma minima che il client legge (i restanti
// import dallo shared sono `import type`, cancellati a runtime).

/** Stato di un job del backlog (enum condiviso, replicato localmente). */
const backlogJobStatusSchema = z.enum(["queued", "running", "done", "failed"]);

/**
 * Progetto nelle risposte API, forma permissiva: valida i soli campi che il
 * client legge (id/slug/name) e ignora gli extra (repositoryCount, flag, ...).
 */
const projectSchema = z.object({ id: z.string(), slug: z.string(), name: z.string() }).loose();

/** `GET /api/auth/me` → l'utente del token (solo i campi che il client legge). */
const meSchema = z.object({
  user: z.object({ id: z.string(), email: z.string(), role: z.enum(["admin", "member"]) }).loose(),
});

/** `GET /api/projects/:id/docs/search` → passaggi (campi extra ignorati). */
const docsSearchSchema = z.array(
  z
    .object({
      slug: z.string(),
      title: z.string(),
      snippet: z.string(),
      score: z.number(),
      repositoryId: z.string(),
      repositoryName: z.string(),
    })
    .loose(),
);

/** `GET /api/repositories/:id/docs/pages/:slug` → solo titolo, corpo, data. */
const docPageReadSchema = z.object({
  title: z.string(),
  body: z.string(),
  updatedAt: z.string(),
});

/** `GET /api/tickets/:id/comments`. Eliminato = `deletedAt` valorizzato. */
const ticketCommentsSchema = z.array(
  z
    .object({
      authorType: z.string().nullable().optional(),
      authorId: z.string().nullable().optional(),
      body: z.string(),
      createdAt: z.string(),
      deletedAt: z.string().nullable().optional(),
    })
    .loose(),
);

/** Passaggio di una ricerca nei Docs di progetto. */
export interface DocsPassage {
  slug: string;
  title: string;
  snippet: string;
  score: number;
  repositoryId: string;
  repositoryName: string;
}

/** Commento di un ticket (solo quelli non eliminati). */
export interface TicketCommentSummary {
  body: string;
  /** Tipo d'autore (`user`/`ai`/`system`): l'API non porta un nome. */
  author: string | null;
  /** Utente autore (null per AI/sistema o autore eliminato). */
  authorId?: string | null;
  createdAt: string;
  deletedAt: string | null;
}

/**
 * Errore parlante di un'operazione contro l'API Stubwise. Porta lo `status`
 * HTTP (0 = errore di rete/nessuna risposta) e un `code` stabile (quando il
 * server lo fornisce o quando lo assegniamo noi, es. `network_error`), così i
 * tool MCP possono decidere il messaggio da mostrare senza fare parsing del
 * testo.
 */
export class StubwiseApiError extends Error {
  readonly status: number;
  readonly code: string;
  /**
   * Gli altri campi del corpo d'errore del server (`decidedBy` di un 409,
   * `ticketId` di un `run_not_started`…): servono a dire PERCHÉ e cosa c'è
   * già (revisione del lotto 1, I5). Vuoto quando il server non ne manda.
   */
  readonly details: Readonly<Record<string, unknown>>;

  constructor(message: string, status: number, code: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "StubwiseApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Lotto 7, voce 4: i criteri di `GET /api/tasks` che i tool usano. */
export interface TaskListParams {
  projectIds?: string[];
  statusIds?: string[];
  families?: ("todo" | "active" | "closed")[];
  departmentIds?: string[];
  sizes?: string[];
  assigneeIds?: string[];
  /** Il cliente di progetto (4 dic 2026); `none` = senza cliente. */
  clientIds?: string[];
  /** Il ruolo dell'azienda della task (Sviluppo prodotti, fetta 3): almeno uno di questi. */
  clientRoles?: ("client" | "supplier" | "partner")[];
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a); `none` = senza tipo di progetto. */
  taskTypeIds?: string[];
  text?: string;
  stalled?: boolean;
}

/** Un cliente di progetto (`GET /api/projects/:id/clients`, i campi che usano i tool). */
export interface ProjectClientItem {
  id: string;
  name: string;
  archivedAt: string | null;
  /** I ruoli (Sviluppo prodotti, fetta 3); assenti da un server di prima, che ha solo clienti. */
  roles?: string[];
}

/** Un tipo di task del progetto (`GET /api/projects/:id/task-types`, i campi che usano i tool). */
export interface ProjectTaskTypeItem {
  id: string;
  name: string;
  archivedAt: string | null;
}

/** Una task della nuova app (forma difensiva: i soli campi che i tool mostrano). */
export interface TaskItem {
  id: string;
  code: string;
  projectId: string;
  title: string;
  description?: string;
  statusId: string;
  departmentId: string;
  size: string | null;
  priority: string;
  type: string;
  assigneeId: string | null;
  plannedWeek?: string | null;
  dueDate?: string | null;
  requestId?: string | null;
  /** Il cliente di progetto (4 dic 2026); assente da un server di prima. */
  client?: { id: string; name: string; archived?: boolean; roles?: string[] } | null;
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a); assente da un server di prima. */
  taskType?: { id: string; name: string; archived?: boolean } | null;
}

/** Una persona di `GET /api/people` (i campi che usa `update_task`). */
export interface PersonItem {
  id: string;
  name: string;
  email: string;
  isClaude?: boolean;
  deactivated?: boolean;
}

/** Il corpo di `PATCH /api/tasks/:id` che manda `update_task`: solo i campi toccati. */
export interface TaskPatchBody {
  statusId?: string;
  assigneeId?: string | null;
  departmentId?: string;
  size?: string | null;
  priority?: string;
  plannedWeek?: string | null;
  /** Il cliente di progetto (4 dic 2026): uno vivo dello stesso progetto, o null per toglierlo. */
  clientId?: string | null;
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a): uno vivo dello stesso progetto (porta la task ad attività), o null. */
  taskTypeId?: string | null;
}

export interface ProjectStatusItem {
  id: string;
  name: string;
  family: "todo" | "active" | "closed";
  position: number;
}

export interface DepartmentItem {
  id: string;
  name: string;
  isDefault: boolean;
}

/** Una richiesta (`<PRJ>-R<n>`), forma difensiva. */
export interface RequestItem {
  id: string;
  code: string;
  projectId: string;
  title: string;
  description: string;
  status: string;
  urgency: string | null;
  size: string | null;
  taskIds?: string[];
  mergedIntoCode?: string | null;
}

/** Priorità/urgenza: riusa la scala priority dei ticket. */
export type Urgency = TicketPriority;

/**
 * Forma difensiva di un ticket nelle risposte di LISTA/CREATE (`listTickets`,
 * `createTicket`) e nelle PATCH (`patchTicket`/`setTicketStatus`): solo i campi
 * che ci servono, tipizzati dalle enum condivise. Campi extra del server
 * (technicalPayload, occurrences, repositoryCount, ...) restano ignorati.
 *
 * NON include `implementationPlan`/`originContent`: quei due campi sono nel
 * SOLO dettaglio del server (`ticketDetailSchema`), non nelle risposte base
 * (`ticketSchema`/`ticketListItemSchema`) → a runtime sarebbero `undefined`,
 * non `null`. Per leggerli si usa {@link TicketDetail}.
 */
export interface TicketSummary {
  id: string;
  projectId: string;
  number: number;
  title: string;
  body: string;
  type: TicketType;
  priority: TicketPriority;
  status: TicketStatus;
  assigneeId: string | null;
  labels: string[];
  /**
   * Chi ha chiesto il ticket. Un server di questo rilascio o successivo manda
   * SEMPRE la chiave (eventualmente `null`); uno più vecchio non la manda —
   * `my_requests` usa proprio l'assenza per riconoscerlo.
   */
  requestedBy?: { id: string; email: string } | null;
  /** La task nella nuova app, come percorso dell'istanza; assente da un server di prima. */
  appPath?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Forma difensiva di un ticket nelle risposte di DETTAGLIO (`getTicket`) e in
 * quelle degli endpoint design/piano (`setDesign`/`deleteDesign`/`setPlan`/
 * `deletePlan`, che rispondono col dettaglio): la forma base più i due campi
 * design/piano, garantiti presenti (`string | null`) solo qui.
 */
export type TicketDetail = TicketSummary & {
  /** Piano di implementazione collegato (markdown), o null se assente. */
  implementationPlan: string | null;
  /** Corpo originale preservato quando un design ne ha sostituito il body, o null. */
  originContent: string | null;
};

/**
 * Voce del backlog nelle risposte di LISTA (forma difensiva, leggera). La lista
 * (`GET /api/backlog`) volutamente NON include `document`: per il contenuto si
 * usa il dettaglio ({@link BacklogItemDetail}).
 */
export interface BacklogItemSummary {
  id: string;
  projectId: string;
  title: string;
  status: BacklogItemStatus;
  effort: number | null;
  risk: string | null;
  urgency: Urgency | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Area 8, F3: le ultime risposte del team sulla conversazione della richiesta
   * (solo con `mine`). Assente da un server più vecchio.
   */
  teamReplies?: { body: string; at: string }[];
}

/**
 * Voce del backlog nella risposta di DETTAGLIO (`GET /api/backlog/:id`): oltre
 * ai metadati porta `document`, il contenuto testuale dell'item, che i tool MCP
 * (es. `get_backlog_item`) devono poter leggere. Forma difensiva: i campi
 * pesanti/accessori del server (tickets, refineSession, suggested, ...)
 * restano ignorati.
 */
export interface BacklogItemDetail {
  /** La voce nella nuova app, come percorso dell'istanza; assente da un server di prima. */
  appPath?: string;
  id: string;
  projectId: string;
  title: string;
  document: string;
  status: BacklogItemStatus;
  effort: number | null;
  risk: string | null;
  riskNote: string | null;
  /**
   * Quante richieste sono confluite nella voce: 1 alla creazione, +1 a ogni
   * fusione dell'intake. Opzionale: forma difensiva, server vecchi.
   */
  requestCount?: number;
  urgency: Urgency | null;
  /** Piano di implementazione collegato (markdown), o null se assente. */
  implementationPlan: string | null;
  /** Documento originale preservato quando un design ne ha sostituito il body, o null. */
  originContent: string | null;
  /**
   * Ticket collegati (`origin` = da cui è nata, `converted_to` = in cui è stata
   * convertita). Opzionale: la forma resta difensiva, e `my_requests` lo usa
   * solo per dire in quale ticket è finita una voce convertita.
   */
  tickets?: Array<{ id: string; number: number; title: string; role: string }>;
  createdAt: string;
  updatedAt: string;
}

/** Esito dell'avvio di un run AI su un ticket (`POST /api/tickets/:id/run-ai`). */
export interface RunTicketResult {
  jobId: string;
  /**
   * `queued`: il job è in coda, il worker lo prenderà in carico.
   * `awaiting_plan_approval`: il job esiste ma attende che un maintainer approvi
   * il piano prima di eseguire.
   */
  status: "queued" | "awaiting_plan_approval";
}

/**
 * Una PROPOSTA del pulse proattivo: la voce di backlog dietro l'opzione, più i
 * metadati su cui il ranking l'ha ordinata. `backlogItemId` è ciò che permette
 * a un consumatore non-visuale (questo client) di dire QUALE voce è la proposta
 * numero 2 senza rileggere il payload della notifica.
 */
export interface InboxPulseProposal {
  backlogItemId: string;
  title: string;
  urgency: Urgency | null;
  effort: number | null;
}

/**
 * Il contorno del pulse su una riga d'inbox: di quale progetto si parla, da
 * quanti giorni è fermo, quali voci di backlog stanno dietro le proposte.
 *
 * ⚠️ Il server lo omette INTERAMENTE quando il payload non è leggibile o non è
 * allineato alle opzioni della notifica: è opzionale sulla riga, e chi lo legge
 * deve reggerne l'assenza (la riga resta valida, senza il dettaglio).
 */
export interface InboxPulse {
  projectName: string;
  idleDays: number;
  proposals: InboxPulseProposal[];
}

/**
 * Il contorno di una proposta Google su una riga d'inbox (fase 6, Task 12):
 * da dove nasce (email o calendario), mittente/oggetto (testo NON FIDATO —
 * scritto da chi ha mandato la email), quando, e il segnale riconosciuto.
 *
 * ⚠️ Il server lo omette INTERAMENTE quando il payload non è leggibile o non è
 * allineato alle opzioni della notifica: è opzionale sulla riga, come
 * {@link InboxPulse}, e chi lo legge deve reggerne l'assenza.
 */
export interface InboxGoogle {
  source: "email" | "calendar";
  from: string;
  subject: string;
  receivedAt?: string;
  signal: "decision" | "request" | "deadline" | "blocker" | "none";
  /** L'id della proposta (`email_proposals.id`), derivato a lettura dal server; quello di decide_mail_proposal. */
  sourceProposalId?: string | null;
}

/**
 * Forma difensiva di una riga d'inbox (`GET /api/inbox`): i soli campi che i
 * tool MCP leggono. Il contratto completo (azioni, snooze, chi l'ha gestita,
 * la domanda dell'agente...) resta al client web. Le decisioni hanno i loro
 * tool (lotto 1 della parità: `decisions.ts`).
 */
export interface InboxItemSummary {
  id: string;
  kind: InboxItem["kind"];
  status: InboxStatus;
  /** Testo già localizzato nella lingua del destinatario. */
  text: string;
  /** Assente quando il payload dell'evento non porta un URL utilizzabile. */
  url?: string;
  /** Presente solo sul kind `project.pulse`, e solo se il payload è leggibile. */
  pulse?: InboxPulse;
  /** Presente solo sul kind `google.proposal`, e solo se il payload è leggibile. */
  google?: InboxGoogle;
  createdAt: string;
}

/**
 * Filtri della lista inbox. Entrambi opzionali: senza `status` il server
 * risponde con le sole righe `open` (suo default), senza `kind` con tutti i
 * tipi di evento. Un `kind` fuori vocabolario è un 400 del server, non una
 * lista vuota.
 */
export interface ListInboxParams {
  status?: InboxStatus;
  kind?: InboxItem["kind"];
}

/** Bersaglio delle operazioni design/plan: una voce di backlog o un ticket. */
export type DesignPlanTarget = "backlog" | "ticket";

/** Stato di un job del backlog per il polling dell'intake. */
export interface BacklogJob {
  status: "queued" | "running" | "done" | "failed";
  resultItemId: string | null;
  error: string | null;
  /** La voce nella nuova app, come percorso dell'istanza; assente da un server di prima. */
  resultItemAppPath?: string;
}

// --- Schemi di validazione runtime delle risposte del flusso critico --------
// Validiamo le risposte piccole ad alto valore (polling job, create, convert,
// progetti): una risposta malformata/di forma diversa dà un errore parlante
// invece di propagare "garbage" tipizzato a forza. Le risposte GROSSE (dettaglio
// backlog, liste di ticket/backlog) NON sono validate: lo schema condiviso non
// combacerebbe campo-per-campo con la forma difensiva del client e il costo di
// tenerli allineati supererebbe il valore → cast tipizzato documentato.

/** `POST /api/backlog` → job accodato. */
const createBacklogResultSchema = z.object({ queued: z.literal(true), jobId: z.uuid() });

/** `GET /api/backlog/jobs/:jobId` → stato del job. */
const backlogJobResultSchema = z.object({
  status: backlogJobStatusSchema,
  resultItemId: z.uuid().nullable(),
  error: z.string().nullable(),
  resultItemAppPath: z.string().optional(),
});

/** `POST /api/backlog/:id/convert` → ticket creato. */
const convertResultSchema = z.object({ ticketId: z.uuid(), ticketNumber: z.number().int(), ticketAppPath: z.string().optional() });

/** `POST /api/backlog/from-design` → voce creata sincrona (id + URL del dettaglio). */
const fromDesignResultSchema = z.object({ itemId: z.uuid(), url: z.string() });

/**
 * `POST /api/tickets/:id/run-ai` → job accodato (202). `status` distingue il run
 * già in coda per il worker da quello nato fermo sul gate del piano (quando chi
 * lancia è un operator/`member`: serve l'approvazione di un maintainer).
 */
const runTicketResultSchema = z.object({
  jobId: z.uuid(),
  status: z.enum(["queued", "awaiting_plan_approval"]),
});

/** Pagina generica cursor-based dell'API. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListBacklogParams {
  /** Opzionale: con `mine` si elencano le voci dell'utente su tutti i progetti. */
  projectId?: string;
  /** Solo le voci che l'utente del token ha chiesto (`mine=true`). */
  mine?: boolean;
  status?: BacklogItemStatus;
  urgency?: Urgency;
  q?: string;
  limit?: number;
}

export interface CreateBacklogItemParams {
  projectId: string;
  title: string;
  body: string;
  /** Area 8, F3: la conversazione che ha portato alla richiesta (facoltativa). */
  conversation?: { from: "customer" | "assistant"; text: string }[];
}

export interface CreateTicketParams {
  projectId: string;
  title: string;
  body?: string;
  type: TicketType;
  priority?: TicketPriority;
  assigneeId?: string;
  labels?: string[];
  /** Il tipo di task del progetto (Sviluppo prodotti, fetta 1a), solo con `type: task`. */
  taskTypeId?: string;
}

export interface ListTicketsParams {
  /** Opzionale: con `mine` si elencano i ticket dell'utente su tutti i progetti. */
  projectId?: string;
  /** Solo i ticket che l'utente del token ha aperto (`mine=true`). */
  mine?: boolean;
  statuses?: TicketStatus[];
  type?: TicketType;
  priority?: TicketPriority;
  q?: string;
  limit?: number;
}

/** Patch parziale di un ticket. Solo i campi valorizzati vengono inviati. */
export interface TicketPatch {
  status?: TicketStatus;
  assigneeId?: string | null;
  title?: string;
  body?: string;
  type?: TicketType;
  priority?: TicketPriority;
  labels?: string[];
}

/** Dipendenze iniettabili: `fetch` è iniettabile per testabilità. */
/**
 * Un brief settimanale nella forma letta dal tool `get_project_brief`
 * (`projectBriefWeeklySchema` lato server, qui riscritto perché il pacchetto è
 * un bundle senza dipendenze workspace a runtime).
 */
export interface ProjectBriefSummary {
  id: string;
  projectId: string;
  /** Estremi INCLUSI del periodo coperto, `YYYY-MM-DD`. */
  periodStart: string;
  periodEnd: string;
  status: "queued" | "running" | "done" | "failed";
  /** Il brief in markdown; null se non generato o se manca il provider AI. */
  summary: string | null;
  sections: Record<string, string> | null;
  notificationId: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/**
 * Una DECISIONE del registro di progetto (`GET /api/projects/:id/decisions`),
 * nella forma minima che serve al tool `list_decisions`. Riscritta qui come
 * `ProjectBriefSummary`: il pacchetto è un bundle senza dipendenze workspace a
 * runtime.
 */
export interface ProjectDecisionSummary {
  id: string;
  projectId: string;
  source: "ask_user" | "plan_review" | "pulse" | "manual";
  ticketId: string | null;
  ticketNumber: number | null;
  title: string;
  context: string | null;
  decision: string;
  consequences: string | null;
  decidedBy: { id: string; email: string } | null;
  decidedAt: string;
  /** Valorizzato = questa decisione è stata superata da un'altra. */
  supersededById: string | null;
  createdAt: string;
}

/**
 * Una voce del catalogo delle azioni (`GET /api/mcp/catalog`, design
 * `docs/plans/2026-11-26-mcp-parita-design.md` § 2): una rotta del server che
 * l'MCP chiama col PAT. Il catalogo lo serve l'istanza, così segue la sua
 * versione.
 */
const catalogActionSchema = z
  .object({
    action: z.string(),
    method: z.string(),
    path: z.string(),
    area: z.string(),
    summary: z.string(),
    effect: z.string(),
    tool: z.string().optional(),
    note: z.string().optional(),
    /** I percorsi della risposta da nascondere (revisione del lotto 6, I2). */
    redact: z.array(z.string()).optional(),
    access: z.string(),
  })
  .loose();
export type CatalogAction = z.infer<typeof catalogActionSchema>;

const catalogDetailSchema = catalogActionSchema.extend({
  input: z
    .object({
      params: z.record(z.string(), z.unknown()).optional(),
      query: z.record(z.string(), z.unknown()).optional(),
      body: z.record(z.string(), z.unknown()).optional(),
      bodyKind: z.string(),
    })
    .loose(),
});
export type CatalogActionDetail = z.infer<typeof catalogDetailSchema>;

/**
 * Il nome del file di un `Content-Disposition`: `filename*` (RFC 5987, UTF-8)
 * prima di `filename`. Solo il nome: chi salva lo ripulisce comunque.
 */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[2]!.trim().replace(/^"|"$/g, ""));
    } catch {
      // un nome codificato male: si prova col `filename` semplice
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  if (!plain) return null;
  return (plain[2] ?? plain[1]!).trim() || null;
}

/** Il corpo di una risposta del catalogo: JSON se lo è, altrimenti il testo. */
function parseActionBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Un rifiuto del server col suo `code` e il messaggio; gli altri campi (`decidedBy` di un 409, `rule`) servono a dire perché. */
function actionError(status: number, data: unknown): StubwiseApiError {
  // Anche gli errori passano dalla redazione (revisione del lotto 6, M2): arrivano al modello.
  const body = data && typeof data === "object" ? (redactSecrets(data) as ApiErrorBody) : null;
  const code = body?.code ?? "api_error";
  const rest: Record<string, unknown> = { ...(body ?? {}) };
  delete rest.code;
  delete rest.message;
  const json = Object.keys(rest).length > 0 ? JSON.stringify(rest) : "";
  const extra =
    json === ""
      ? ""
      : ` ${json.length > ERROR_EXTRA_MAX_CHARS ? `${json.slice(0, ERROR_EXTRA_MAX_CHARS)}[…]` : json}`;
  // I campi del corpo restano anche in `details` (revisione del lotto 1, I5).
  return new StubwiseApiError(`HTTP ${status} ${code}: ${body?.message ?? "errore del server"}${extra}`, status, code, rest);
}

/** I valori di una query di `callAction`: un array ripete la chiave. */
export type ActionQuery = Record<
  string,
  string | number | boolean | Array<string | number | boolean> | undefined
>;

/** Una chiamata a un'azione del catalogo, così come l'ha fatta il server. */
export interface ActionResponse {
  status: number;
  data: unknown;
}

/** Il tetto dei campi in più di un errore del server, nel messaggio. */
const ERROR_EXTRA_MAX_CHARS = 2_000;

/** `.` o `..`, anche con spazi intorno o codificati (`%2e`). */
function isDotSegment(value: string): boolean {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Un `%` isolato: resta com'è, e `encodeURIComponent` lo codifica.
  }
  const t = decoded.trim();
  return t === "." || t === "..";
}

/**
 * L'URL, normalizzato come lo normalizza `fetch`, sta sotto
 * `<percorso del baseUrl><prefisso statico della voce>` e ha tanti segmenti
 * quanti il modello della voce.
 */
function staysWithin(url: string, baseUrl: string, template: string): boolean {
  const base = new URL(baseUrl).pathname.replace(/\/$/, "");
  const pathname = new URL(url).pathname;
  const staticPrefix = template.split("/:")[0]!;
  const segments = (p: string) => p.split("/").filter((x) => x !== "").length;
  return (
    pathname.startsWith(`${base}${staticPrefix}`) &&
    segments(pathname) === segments(base) + segments(template)
  );
}

/**
 * D4 della parità MCP: ogni richiesta dice che arriva da Claude Code. Col PAT
 * `manual` il server ne fa «via Claude Code» accanto all'autore, nella storia
 * del ticket e nel registro delle modifiche (`apps/server/src/mcp/via-client.ts`).
 */
const CLIENT_HEADER = "x-stubwise-client";
const CLIENT_NAME = "claude-code";

export interface StubwiseClientDeps {
  fetch?: typeof fetch;
}

interface RequestOptions {
  method?: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

/** Forma dell'errore standard del server: `{ code?, message }`. */
interface ApiErrorBody {
  code?: string;
  message?: string;
}

/**
 * Client HTTP verso l'API Stubwise. Incapsula baseUrl + token (Bearer) e mappa
 * gli errori HTTP/di rete in `StubwiseApiError` parlanti. Non contiene segreti:
 * tutto arriva dalla `StubwiseConfig`.
 */
export class StubwiseClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  /** Cache in-memory dei progetti per la vita del processo (risoluzione slug→id). */
  private projectsCache: Project[] | null = null;
  /** Il catalogo delle azioni, letto una volta per processo (`getCatalog`). */
  private catalogCache: CatalogAction[] | null = null;

  constructor(config: StubwiseConfig, deps: StubwiseClientDeps = {}) {
    this.baseUrl = config.baseUrl;
    this.token = config.token;
    this.fetchFn = deps.fetch ?? fetch;
  }

  private buildUrl(path: string, query?: RequestOptions["query"]): string {
    const url = `${this.baseUrl}${path}`;
    if (!query) return url;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const qs = params.toString();
    return qs ? `${url}?${qs}` : url;
  }

  private async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { method = "GET", query, body } = options;
    const url = this.buildUrl(path, query);

    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      [CLIENT_HEADER]: CLIENT_NAME,
    };
    let payload: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await this.fetchFn(url, { method, headers, body: payload });
    } catch (err) {
      // fetch lancia (TypeError) su host irraggiungibile / DNS / connessione.
      throw new StubwiseApiError(
        `Impossibile raggiungere Stubwise a ${this.baseUrl} (${(err as Error).message})`,
        0,
        "network_error",
      );
    }

    if (!response.ok) {
      throw await this.toApiError(response);
    }

    // 204 No Content e simili: nessun corpo da leggere.
    if (response.status === 204) return undefined as T;

    const text = await response.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  /**
   * Valida una risposta già parsata contro uno schema zod. Su fallimento lancia
   * un `StubwiseApiError` parlante (`invalid_response`, status 0) invece di
   * lasciar propagare dati di forma sbagliata: chi chiama vede subito che è il
   * SERVER ad aver risposto in modo inatteso, non un bug del client.
   */
  private parseResponse<S extends z.ZodType>(
    schema: S,
    data: unknown,
    operation: string,
  ): z.infer<S> {
    const result = schema.safeParse(data);
    if (!result.success) {
      throw new StubwiseApiError(
        `Risposta inattesa dal server per ${operation}`,
        0,
        "invalid_response",
      );
    }
    return result.data;
  }

  /** Traduce una risposta non-2xx in un `StubwiseApiError` parlante. */
  private async toApiError(response: Response): Promise<StubwiseApiError> {
    const errorBody = await this.readErrorBody(response);
    const serverCode = errorBody?.code;
    const serverMessage = errorBody?.message;

    switch (response.status) {
      case 401:
        return new StubwiseApiError(
          "Token non valido o scaduto: rigenera STUBWISE_TOKEN nelle impostazioni Stubwise",
          401,
          serverCode ?? "unauthorized",
        );
      case 403:
        return new StubwiseApiError(
          "Permessi insufficienti per questa operazione (il token eredita i permessi del tuo utente)",
          403,
          serverCode ?? "forbidden",
        );
      case 404:
        return new StubwiseApiError(
          serverMessage ?? "Risorsa non trovata su Stubwise",
          404,
          serverCode ?? "not_found",
        );
      default:
        return new StubwiseApiError(
          serverMessage ?? `Errore Stubwise (HTTP ${response.status})`,
          response.status,
          serverCode ?? "api_error",
        );
    }
  }

  private async readErrorBody(response: Response): Promise<ApiErrorBody | null> {
    try {
      const text = await response.text();
      if (!text) return null;
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object") return parsed as ApiErrorBody;
      return null;
    } catch {
      return null;
    }
  }

  // --- Catalogo delle azioni (lotto 0 della parità con l'app) -------------

  /**
   * Il catalogo dell'istanza, una volta per processo. Un server che non ha
   * ancora `/api/mcp/catalog` (più vecchio del lotto 0) risponde 404: diventa
   * `catalog_unavailable`, e i tool generici lo dicono.
   */
  async getCatalog(): Promise<CatalogAction[]> {
    if (this.catalogCache) return this.catalogCache;
    let raw: unknown;
    try {
      raw = await this.request<unknown>("/api/mcp/catalog");
    } catch (err) {
      if (err instanceof StubwiseApiError && err.status === 404) {
        throw new StubwiseApiError(
          "Questa istanza di Stubwise non ha ancora il catalogo delle azioni: va aggiornata. Gli altri strumenti funzionano come prima.",
          404,
          "catalog_unavailable",
        );
      }
      throw err;
    }
    const { actions } = this.parseResponse(
      z.object({ actions: z.array(catalogActionSchema) }),
      raw,
      "il catalogo delle azioni",
    );
    this.catalogCache = actions;
    return actions;
  }

  /** Dimentica il catalogo in cache: la prossima `getCatalog` lo rilegge. */
  invalidateCatalog(): void {
    this.catalogCache = null;
  }

  /** Una voce del catalogo con gli schemi (`GET /api/mcp/catalog/:action`). */
  async describeAction(action: string): Promise<CatalogActionDetail> {
    // Come in callAction: un `.`/`..` porterebbe la richiesta fuori dal catalogo (revisione della D4, M5).
    if (isDotSegment(action)) throw new StubwiseApiError("Azione non valida («.» o «..»)", 0, "invalid_params");
    const raw = await this.request<unknown>(`/api/mcp/catalog/${encodeURIComponent(action)}`);
    return this.parseResponse(catalogDetailSchema, raw, `la voce ${action} del catalogo`);
  }

  /**
   * Chiama un'azione del catalogo: i parametri del percorso (`:nome`) da
   * `params`, la query, il corpo JSON. Un errore del server arriva col suo
   * `code` e il suo messaggio (un 401 col messaggio del token), perché il
   * modello li legge così: «forbidden», «already_handled»…
   */
  async callAction(
    entry: Pick<CatalogAction, "method" | "path">,
    input: { params?: Record<string, string | number>; query?: ActionQuery; body?: unknown } = {},
  ): Promise<ActionResponse> {
    const url = this.actionUrl(entry, input);
    const headers = this.actionHeaders();
    let payload: string | undefined;
    if (input.body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(input.body);
    }
    // Un redirect NON si segue (revisione delle correzioni del lotto 2): «Apri in
    // Google Drive» porta a una pagina per il browser, e il suo indirizzo è un
    // link per l'utente. I download, che il redirect lo seguono, passano da
    // `downloadAction`.
    const response = await this.fetchAction(url, { method: entry.method, headers, body: payload, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      // Un Location relativo si completa con l'indirizzo dell'istanza (revisione del lotto 4, M8).
      const location = response.headers.get("location");
      return { status: response.status, data: { redirect: location === null ? null : new URL(location, `${this.baseUrl}/`).toString() } };
    }
    const data = parseActionBody(await response.text());
    if (!response.ok) throw actionError(response.status, data);
    return { status: response.status, data };
  }

  /**
   * Lotto 2 (`upload_file`): manda UN file a una voce multipart del catalogo,
   * nel campo `file`: le rotte multipart del server ne leggono uno solo, senza
   * altri campi (`request.file({ fields: 0 })`). Il tipo lo dice chi chiama.
   */
  async uploadAction(
    entry: Pick<CatalogAction, "method" | "path">,
    input: { params?: Record<string, string | number>; query?: ActionQuery },
    file: { data: Uint8Array<ArrayBuffer>; name: string; type: string },
  ): Promise<ActionResponse> {
    const url = this.actionUrl(entry, input);
    const form = new FormData();
    form.append("file", new Blob([file.data], { type: file.type }), file.name);
    const response = await this.fetchAction(url, { method: entry.method, headers: this.actionHeaders(), body: form });
    const data = parseActionBody(await response.text());
    if (!response.ok) throw actionError(response.status, data);
    return { status: response.status, data };
  }

  /**
   * Lotto 2 (`download_file`): apre una voce binaria del catalogo e ne
   * restituisce il CORPO come stream (chi salva lo conta e lo scrive mentre
   * arriva), col tipo, la lunghezza dichiarata e il nome che dice il server
   * (`Content-Disposition`). Un errore resta JSON, letto come per `callAction`.
   */
  async downloadAction(
    entry: Pick<CatalogAction, "method" | "path">,
    input: { params?: Record<string, string | number>; query?: ActionQuery },
  ): Promise<{
    status: number;
    body: ReadableStream<Uint8Array> | null;
    contentType: string | null;
    contentLength: number | null;
    filename: string | null;
  }> {
    const url = this.actionUrl(entry, input);
    const response = await this.fetchAction(url, { method: entry.method, headers: this.actionHeaders() });
    if (!response.ok) throw actionError(response.status, parseActionBody(await response.text()));
    const length = Number(response.headers.get("content-length"));
    return {
      status: response.status,
      body: response.body,
      contentType: response.headers.get("content-type"),
      contentLength: Number.isFinite(length) && response.headers.has("content-length") ? length : null,
      filename: filenameFromDisposition(response.headers.get("content-disposition")),
    };
  }

  /**
   * L'URL di una voce del catalogo: i parametri del percorso (`:nome`) da
   * `params`, più la query. Lo usano le tre chiamate (JSON, upload, download),
   * così le difese del percorso valgono per tutte.
   */
  private actionUrl(
    entry: Pick<CatalogAction, "method" | "path">,
    input: { params?: Record<string, string | number>; query?: ActionQuery },
  ): string {
    const missing: string[] = [];
    const dotted: string[] = [];
    const path = entry.path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => {
      const value = input.params?.[name];
      if (value === undefined || value === "") {
        missing.push(name);
        return `:${name}`;
      }
      // Un segmento `.` o `..` (anche con spazi o codificato: il fetch di Node
      // normalizza pure `%2e%2e`) porterebbe la chiamata FUORI dalla voce, su
      // rotte che il catalogo non offre (revisione del lotto 0, I1).
      if (isDotSegment(String(value))) dotted.push(name);
      return encodeURIComponent(String(value));
    });
    if (missing.length > 0) {
      throw new StubwiseApiError(
        `Mancano i parametri del percorso: ${missing.join(", ")}`,
        0,
        "missing_params",
      );
    }
    if (dotted.length > 0) {
      throw new StubwiseApiError(
        `Parametri del percorso non validi («.» o «..»): ${dotted.join(", ")}`,
        0,
        "invalid_params",
      );
    }
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value]) query.append(key, String(v));
    }
    const qs = query.toString();
    const url = `${this.baseUrl}${path}${qs ? `?${qs}` : ""}`;
    // Difesa: dopo la normalizzazione l'URL resta sotto il prefisso statico
    // della voce e ha i suoi segmenti, qualunque cosa contenga la voce.
    if (!staysWithin(url, this.baseUrl, entry.path)) {
      throw new StubwiseApiError(
        `Il percorso di «${entry.method} ${entry.path}» esce dalla voce del catalogo`,
        0,
        "invalid_params",
      );
    }
    return url;
  }

  /** Le intestazioni di una chiamata del catalogo: il token e il client («via Claude Code», D4). */
  private actionHeaders(): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, [CLIENT_HEADER]: CLIENT_NAME };
  }

  /** La chiamata di una voce: un host irraggiungibile e un 401 hanno i loro errori. */
  private async fetchAction(url: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchFn(url, init);
    } catch (err) {
      throw new StubwiseApiError(
        `Impossibile raggiungere Stubwise a ${this.baseUrl} (${(err as Error).message})`,
        0,
        "network_error",
      );
    }
    if (response.status === 401) throw await this.toApiError(response);
    return response;
  }

  // --- Profilo e Docs -----------------------------------------------------

  /** L'utente del token (`GET /api/auth/me`): id, email e ruolo. */
  async getMe(): Promise<{ id: string; email: string; role: "admin" | "member" }> {
    const raw = await this.request<unknown>("/api/auth/me");
    const { user } = this.parseResponse(meSchema, raw, "il profilo dell'utente");
    return { id: user.id, email: user.email, role: user.role };
  }

  /** Ricerca nei Docs di un progetto (tutti i repository). */
  async searchProjectDocs(projectId: string, q: string): Promise<DocsPassage[]> {
    const raw = await this.request<unknown>(`/api/projects/${projectId}/docs/search`, {
      query: { q },
    });
    return this.parseResponse(docsSearchSchema, raw, "la ricerca nei Docs").map((r) => ({
      slug: r.slug,
      title: r.title,
      snippet: r.snippet,
      score: r.score,
      repositoryId: r.repositoryId,
      repositoryName: r.repositoryName,
    }));
  }

  /** Una pagina dei Docs di un repository (lo slug può contenere `/`). */
  async getDocPage(
    repositoryId: string,
    slug: string,
  ): Promise<{ title: string; body: string; updatedAt: string }> {
    const raw = await this.request<unknown>(
      `/api/repositories/${repositoryId}/docs/pages/${encodeURIComponent(slug)}`,
    );
    const page = this.parseResponse(docPageReadSchema, raw, "la pagina dei Docs");
    return { title: page.title, body: page.body, updatedAt: page.updatedAt };
  }

  /** Commenti di un ticket, scartati gli eliminati (corpo vuoto). */
  async listTicketComments(ticketId: string): Promise<TicketCommentSummary[]> {
    const raw = await this.request<unknown>(`/api/tickets/${ticketId}/comments`);
    return this.parseResponse(ticketCommentsSchema, raw, "i commenti del ticket")
      .filter((c) => !c.deletedAt)
      .map((c) => ({
        body: c.body,
        author: c.authorType ?? null,
        authorId: c.authorId ?? null,
        createdAt: c.createdAt,
        deletedAt: null,
      }));
  }

  // --- Progetti -----------------------------------------------------------

  async listProjects(): Promise<Project[]> {
    if (this.projectsCache) return this.projectsCache;
    // La risposta reale di GET /api/projects è projectSchema + repositoryCount:
    // valida l'intero projectSchema (i campi extra sono ignorati, lo schema non
    // è strict) così uno slug→id risolto su dati skewed fallisce parlante.
    const raw = await this.request<unknown>("/api/projects");
    // projectSchema è permissivo (id/slug/name + extra ignorati): il suo tipo
    // inferito è più largo di Project, ma la forma reale della lista è quella.
    const projects = this.parseResponse(
      projectSchema.array(),
      raw,
      "l'elenco dei progetti",
    ) as Project[];
    this.projectsCache = projects;
    return projects;
  }

  /** Risolve uno slug in un progetto (o null). Usa la cache di `listProjects`. */
  async getProjectBySlug(slug: string): Promise<Project | null> {
    const projects = await this.listProjects();
    return projects.find((p) => p.slug === slug) ?? null;
  }

  // --- Task, stati, reparti (lotto 7, voce 4) ------------------------------
  //
  // Le letture della nuova app (`/api/tasks`, gli stati per progetto, i
  // reparti, i codici `<PRJ>-<n>` e `<PRJ>-R<n>`). Forma difensiva con cast
  // tipizzato, come le altre liste: il server le valida già in uscita.

  async listTasks(query: TaskListParams): Promise<{ items: TaskItem[]; truncated: boolean }> {
    const csv = (v?: readonly string[]) => (v && v.length > 0 ? v.join(",") : undefined);
    const page = await this.request<{ items: TaskItem[]; truncated?: boolean }>("/api/tasks", {
      query: {
        projectIds: csv(query.projectIds),
        statusIds: csv(query.statusIds),
        families: csv(query.families),
        departmentIds: csv(query.departmentIds),
        sizes: csv(query.sizes),
        assigneeIds: csv(query.assigneeIds),
        clientIds: csv(query.clientIds),
        clientRoles: csv(query.clientRoles),
        taskTypeIds: csv(query.taskTypeIds),
        text: query.text,
        stalled: query.stalled === undefined ? undefined : String(query.stalled),
      },
    });
    return { items: page.items, truncated: page.truncated === true };
  }

  async listProjectStatuses(projectId: string): Promise<ProjectStatusItem[]> {
    return this.request<ProjectStatusItem[]>(`/api/projects/${projectId}/statuses`);
  }

  /** I clienti di un progetto, archiviati compresi (4 dic 2026): i tool li risolvono per nome. */
  async listProjectClients(projectId: string): Promise<ProjectClientItem[]> {
    const page = await this.request<{ items: ProjectClientItem[] }>(`/api/projects/${projectId}/clients`, { query: { archived: "include" } });
    return page.items;
  }

  /** I tipi di task di un progetto, archiviati compresi (Sviluppo prodotti, fetta 1a): i tool li risolvono per nome. */
  async listProjectTaskTypes(projectId: string): Promise<ProjectTaskTypeItem[]> {
    const page = await this.request<{ items: ProjectTaskTypeItem[] }>(`/api/projects/${projectId}/task-types`, { query: { archived: "include" } });
    return page.items;
  }

  async listDepartments(): Promise<DepartmentItem[]> {
    return this.request<DepartmentItem[]>("/api/departments");
  }

  async getTaskByCode(code: string): Promise<TaskItem> {
    return this.request<TaskItem>(`/api/tasks/by-code/${encodeURIComponent(code)}`);
  }

  /** Lotto 2 (`update_task`): le persone che il token vede, compreso l'utente di sistema «Claude». */
  async listPeople(): Promise<PersonItem[]> {
    return this.request<PersonItem[]>("/api/people");
  }

  /** Lotto 2 (`update_task`): `PATCH /api/tasks/:id`, solo i campi mandati. */
  async patchTask(id: string, patch: TaskPatchBody): Promise<TaskItem> {
    return this.request<TaskItem>(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });
  }

  /** Lotto 2 (`update_task`): il giorno (1–5, lun–ven) della task nella sua settimana, per chi ce l'ha in carico. */
  async setTaskDay(id: string, body: { week: string; day: number | null }): Promise<{ taskId: string; week: string; day: number | null }> {
    return this.request(`/api/tasks/${encodeURIComponent(id)}/day`, { method: "PUT", body });
  }

  async getRequestByCode(code: string): Promise<RequestItem> {
    return this.request<RequestItem>(`/api/requests/by-code/${encodeURIComponent(code)}`);
  }

  // --- Backlog ------------------------------------------------------------

  // Risposta di lista grande e con forma difensiva ≠ schema condiviso: cast
  // tipizzato, nessuna validazione runtime (vedi nota sugli schemi sopra).
  async listBacklog(params: ListBacklogParams): Promise<Page<BacklogItemSummary>> {
    return this.request<Page<BacklogItemSummary>>("/api/backlog", {
      query: {
        projectId: params.projectId,
        mine: params.mine ? "true" : undefined,
        status: params.status,
        urgency: params.urgency,
        q: params.q,
        limit: params.limit,
      },
    });
  }

  // Dettaglio grande (document + tickets + refineSession + ...): cast tipizzato sulla
  // forma difensiva {@link BacklogItemDetail}, nessuna validazione runtime.
  async getBacklogItem(id: string): Promise<BacklogItemDetail> {
    return this.request<BacklogItemDetail>(`/api/backlog/${id}`);
  }

  async createBacklogItem(
    params: CreateBacklogItemParams,
  ): Promise<{ queued: true; jobId: string }> {
    const raw = await this.request<unknown>("/api/backlog", { method: "POST", body: params });
    return this.parseResponse(createBacklogResultSchema, raw, "la creazione della voce di backlog");
  }

  /**
   * Crea una voce di backlog da un design doc GIÀ COMPLETO: il server salva il
   * design VERBATIM come corpo della voce (nessuna sintesi AI) e accoda un job
   * async che stima solo i metadati. Risposta piccola ad alto valore → validata
   * runtime (id + URL del dettaglio) come gli altri metodi critici.
   */
  async createBacklogFromDesign(
    projectId: string,
    title: string,
    design: string,
  ): Promise<{ itemId: string; url: string }> {
    const raw = await this.request<unknown>("/api/backlog/from-design", {
      method: "POST",
      body: { projectId, title, design },
    });
    return this.parseResponse(fromDesignResultSchema, raw, "la creazione della voce da design");
  }

  async getBacklogJob(jobId: string): Promise<BacklogJob> {
    const raw = await this.request<unknown>(`/api/backlog/jobs/${jobId}`);
    return this.parseResponse(backlogJobResultSchema, raw, "lo stato del job di backlog");
  }

  async convertBacklogToTicket(id: string): Promise<{ ticketId: string; ticketNumber: number; ticketAppPath?: string }> {
    const raw = await this.request<unknown>(`/api/backlog/${id}/convert`, { method: "POST" });
    return this.parseResponse(convertResultSchema, raw, "la conversione della voce in ticket");
  }

  // --- Ticket -------------------------------------------------------------

  async createTicket(params: CreateTicketParams): Promise<TicketSummary> {
    return this.request<TicketSummary>("/api/tickets", { method: "POST", body: params });
  }

  async getTicket(id: string): Promise<TicketDetail> {
    return this.request<TicketDetail>(`/api/tickets/${id}`);
  }

  async listTickets(params: ListTicketsParams): Promise<Page<TicketSummary>> {
    return this.request<Page<TicketSummary>>("/api/tickets", {
      query: {
        projectId: params.projectId,
        mine: params.mine ? "true" : undefined,
        statuses: params.statuses?.join(","),
        type: params.type,
        priority: params.priority,
        q: params.q,
        limit: params.limit,
      },
    });
  }

  // PATCH risponde con la forma base (`toPublicTicket`), senza i campi
  // design/piano → TicketSummary (non TicketDetail).
  async patchTicket(id: string, patch: TicketPatch): Promise<TicketSummary> {
    return this.request<TicketSummary>(`/api/tickets/${id}`, { method: "PATCH", body: patch });
  }

  /** Scorciatoia per il cambio di stato (PATCH con solo `{ status }`). */
  async setTicketStatus(id: string, status: TicketStatus): Promise<TicketSummary> {
    return this.patchTicket(id, { status });
  }

  /**
   * Avvia l'esecuzione AI del ticket sul worker. `mode: "ai_plan"` forza il
   * flusso triage+pianificazione anche quando il ticket ha un piano salvato
   * (senza `mode`, con un piano salvato, il worker esegue direttamente quello).
   *
   * Risposta piccola ad alto valore (202 `{ jobId, status }`) → validata a
   * runtime come gli altri metodi critici. NON serve un `listTicketJobs`
   * successivo: lo `status` del 202 è già l'informazione che il chiamante deve
   * riportare. Gli errori attesi arrivano come `StubwiseApiError`: 404 (ticket
   * inesistente), 409 `job_in_flight` (un job è già in volo), 403 (permessi).
   */
  async runTicket(id: string, body?: { mode?: "ai_plan"; resumeCorrectionJobId?: string }): Promise<RunTicketResult> {
    const raw = await this.request<unknown>(`/api/tickets/${id}/run-ai`, {
      method: "POST",
      // Corpo sempre inviato (anche vuoto): la rotta accetta `nullish`, ma un
      // oggetto esplicito evita differenze di comportamento tra i due rami.
      body: {
        ...(body?.mode ? { mode: body.mode } : {}),
        // Revisione del lotto 1 (I3): la ripresa ESPLICITA di una correzione ferma.
        ...(body?.resumeCorrectionJobId ? { resumeCorrectionJobId: body.resumeCorrectionJobId } : {}),
      },
    });
    return this.parseResponse(runTicketResultSchema, raw, "l'avvio dell'esecuzione del ticket");
  }

  // --- Inbox --------------------------------------------------------------

  /**
   * Pagina dell'inbox DELL'UTENTE DEL TOKEN (`GET /api/inbox`): l'inbox è
   * per-destinatario, quindi non c'è nessun progetto da risolvere — quello che
   * si vede è ciò che è stato recapitato a chi possiede il PAT.
   *
   * Risposta di lista grande e di forma difensiva ≠ schema condiviso: cast
   * tipizzato, nessuna validazione runtime (stessa scelta di listTickets).
   */
  async listInbox(params: ListInboxParams = {}): Promise<Page<InboxItemSummary>> {
    return this.request<Page<InboxItemSummary>>("/api/inbox", {
      query: { status: params.status, kind: params.kind },
    });
  }

  // --- Brief settimanale ---------------------------------------------------

  /**
   * I brief settimanali di un progetto, dal più recente
   * (`GET /api/projects/:id/briefs`). `limit` 1 = solo l'ultimo, che è il caso
   * del tool `get_project_brief`.
   *
   * Cast tipizzato senza validazione runtime, come le altre letture di questo
   * client: lo schema vive in `@stubwise/shared` e il pacchetto MCP è un bundle
   * autonomo, senza dipendenze `workspace:` a runtime.
   */
  async listProjectBriefs(projectId: string, limit?: number): Promise<ProjectBriefSummary[]> {
    return this.request<ProjectBriefSummary[]>(`/api/projects/${projectId}/briefs`, {
      query: { limit },
    });
  }

  /**
   * Il REGISTRO DECISIONI di un progetto, dalla più recente
   * (`GET /api/projects/:id/decisions`). `source` filtra per origine.
   *
   * Cast tipizzato senza validazione runtime, come `listProjectBriefs`.
   */
  async listProjectDecisions(
    projectId: string,
    options: { limit?: number; source?: string } = {},
  ): Promise<ProjectDecisionSummary[]> {
    return this.request<ProjectDecisionSummary[]>(`/api/projects/${projectId}/decisions`, {
      query: { limit: options.limit, source: options.source },
    });
  }

  // --- Design / piano (backlog e ticket) ----------------------------------
  //
  // Superficie unificata sulle risorse omogenee `backlog`/`ticket`: entrambe
  // espongono gli stessi endpoint `/:id/design` e `/:id/plan`. Il target sceglie
  // solo il prefisso di path. Le risposte (l'oggetto aggiornato) sono grandi e di
  // forma difensiva ≠ schema condiviso → cast tipizzato, nessuna validazione
  // runtime (stessa scelta di getBacklogItem/getTicket).

  /** Prefisso di path per il target (`/api/backlog` o `/api/tickets`). */
  private basePath(target: DesignPlanTarget): string {
    return target === "backlog" ? "/api/backlog" : "/api/tickets";
  }

  /** PUT del design: sostituisce il corpo con `content`, preservando l'origine lato server. */
  async setDesign(
    target: DesignPlanTarget,
    id: string,
    content: string,
  ): Promise<BacklogItemDetail | TicketDetail> {
    return this.request<BacklogItemDetail | TicketDetail>(`${this.basePath(target)}/${id}/design`, {
      method: "PUT",
      body: { content },
    });
  }

  /** DELETE del design: ripristina il corpo d'origine e azzera `originContent` lato server. */
  async deleteDesign(
    target: DesignPlanTarget,
    id: string,
  ): Promise<BacklogItemDetail | TicketDetail> {
    return this.request<BacklogItemDetail | TicketDetail>(`${this.basePath(target)}/${id}/design`, {
      method: "DELETE",
    });
  }

  /** PUT del piano di implementazione: imposta/aggiorna `implementationPlan`. */
  async setPlan(
    target: DesignPlanTarget,
    id: string,
    content: string,
  ): Promise<BacklogItemDetail | TicketDetail> {
    return this.request<BacklogItemDetail | TicketDetail>(`${this.basePath(target)}/${id}/plan`, {
      method: "PUT",
      body: { content },
    });
  }

  /** DELETE del piano di implementazione: azzera `implementationPlan`. */
  async deletePlan(
    target: DesignPlanTarget,
    id: string,
  ): Promise<BacklogItemDetail | TicketDetail> {
    return this.request<BacklogItemDetail | TicketDetail>(`${this.basePath(target)}/${id}/plan`, {
      method: "DELETE",
    });
  }
}
