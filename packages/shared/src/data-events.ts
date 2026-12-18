import { z } from "zod";
import type { ProjectPermission } from "./permissions.js";

/**
 * Gli eventi sui DATI che i webhook delle chiavi API ricevono (fetta 3 di
 * «API pubbliche», 7 dic 2026; design
 * `docs/plans/2026-12-07-api-pubbliche-design.md`, «Webhook delle chiavi»).
 * Nascono nei trigger di `data_events` (0260) e solo lì; `data` si costruisce
 * all'INVIO chiedendo al server la rotta GET pubblica come la chiave (la
 * stessa forma, lo stesso filtro dei permessi), tranne le cancellazioni e il
 * ping, che portano la fotografia scritta dal trigger.
 */

/** Elenco chiuso, ordine stabile. `webhook.ping` lo produce solo la rotta di prova, mai un trigger. */
export const DATA_EVENT_TYPES = [
  "task.created",
  "task.updated",
  "task.deleted",
  "request.created",
  "request.updated",
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "doc_page.created",
  "doc_page.updated",
  "doc_page.deleted",
  "product_page.created",
  "product_page.updated",
  "product_page.deleted",
  "release.created",
  "release.note_published",
  // Sviluppo prodotti, fetta 7 (0278): l'app esterna. `company.*` sono le aziende di
  // `clients`/`clientId` dell'API.
  "milestone.created",
  "milestone.updated",
  "milestone.deleted",
  "decision_request.created",
  "decision_request.answered",
  "decision_request.withdrawn",
  "decision.recorded",
  "decision.updated",
  "company.created",
  "company.updated",
  "company.archived",
  "webhook.ping",
] as const;
export type DataEventType = (typeof DATA_EVENT_TYPES)[number];
export const dataEventTypeSchema = z.enum(DATA_EVENT_TYPES);

/** I tipi che un trigger scrive in `data_events` (tutti tranne il ping). */
export const STORED_DATA_EVENT_TYPES = DATA_EVENT_TYPES.filter((t) => t !== "webhook.ping");

export interface DataEventEntry {
  group: "tasks" | "requests" | "comments" | "docs" | "releases" | "milestones" | "decisions" | "companies" | "ping";
  /** La fotografia è il `data`: all'invio la riga non c'è più. */
  deletion: boolean;
  /** Il permesso che la chiave deve avere nel progetto (`null` = basta vederlo). La rotta resta l'autorità. */
  readPermission: ProjectPermission | null;
  /** La rotta GET pubblica (pattern Fastify) che dà `data`; `null` = la fotografia. */
  render: string | null;
}

const TASK = "/api/tasks/by-code/:code";
const REQUEST = "/api/requests/:id";
const COMMENT = "/api/tickets/:ticketId/comments/:commentId";
const DOC_PAGE = "/api/repositories/:repositoryId/docs/pages/:slug";
const PRODUCT_PAGE = "/api/product-pages/by-code/:code";
const RELEASE = "/api/releases/:code";
const RELEASE_NOTE = "/api/release-notes/:id";
const MILESTONE = "/api/milestones/:id";
const DECISION_REQUEST = "/api/decisions/:id";
const DECISION = "/api/projects/:projectId/decisions/:decisionId";
const COMPANY = "/api/projects/:projectId/clients/:clientId";

export const DATA_EVENT_CATALOG: Readonly<Record<DataEventType, DataEventEntry>> = {
  "task.created": { group: "tasks", deletion: false, readPermission: null, render: TASK },
  "task.updated": { group: "tasks", deletion: false, readPermission: null, render: TASK },
  "task.deleted": { group: "tasks", deletion: true, readPermission: null, render: null },
  "request.created": { group: "requests", deletion: false, readPermission: null, render: REQUEST },
  "request.updated": { group: "requests", deletion: false, readPermission: null, render: REQUEST },
  "comment.created": { group: "comments", deletion: false, readPermission: null, render: COMMENT },
  "comment.updated": { group: "comments", deletion: false, readPermission: null, render: COMMENT },
  "comment.deleted": { group: "comments", deletion: true, readPermission: null, render: null },
  "doc_page.created": { group: "docs", deletion: false, readPermission: "docs.view", render: DOC_PAGE },
  "doc_page.updated": { group: "docs", deletion: false, readPermission: "docs.view", render: DOC_PAGE },
  "doc_page.deleted": { group: "docs", deletion: true, readPermission: "docs.view", render: null },
  "product_page.created": { group: "docs", deletion: false, readPermission: "docs.view", render: PRODUCT_PAGE },
  "product_page.updated": { group: "docs", deletion: false, readPermission: "docs.view", render: PRODUCT_PAGE },
  "product_page.deleted": { group: "docs", deletion: true, readPermission: "docs.view", render: null },
  "release.created": { group: "releases", deletion: false, readPermission: null, render: RELEASE },
  "release.note_published": { group: "releases", deletion: false, readPermission: null, render: RELEASE_NOTE },
  "milestone.created": { group: "milestones", deletion: false, readPermission: null, render: MILESTONE },
  "milestone.updated": { group: "milestones", deletion: false, readPermission: null, render: MILESTONE },
  "milestone.deleted": { group: "milestones", deletion: true, readPermission: null, render: null },
  "decision_request.created": { group: "decisions", deletion: false, readPermission: null, render: DECISION_REQUEST },
  "decision_request.answered": { group: "decisions", deletion: false, readPermission: null, render: DECISION_REQUEST },
  "decision_request.withdrawn": { group: "decisions", deletion: false, readPermission: null, render: DECISION_REQUEST },
  "decision.recorded": { group: "decisions", deletion: false, readPermission: null, render: DECISION },
  "decision.updated": { group: "decisions", deletion: false, readPermission: null, render: DECISION },
  "company.created": { group: "companies", deletion: false, readPermission: null, render: COMPANY },
  "company.updated": { group: "companies", deletion: false, readPermission: null, render: COMPANY },
  "company.archived": { group: "companies", deletion: false, readPermission: null, render: COMPANY },
  "webhook.ping": { group: "ping", deletion: false, readPermission: null, render: null },
};

/** L'allowlist del token di resa: le sole rotte che il worker chiede al server come la chiave. */
export const WEBHOOK_RENDER_ROUTES: ReadonlySet<string> = new Set([TASK, REQUEST, COMMENT, DOC_PAGE, PRODUCT_PAGE, RELEASE, RELEASE_NOTE, MILESTONE, DECISION_REQUEST, DECISION, COMPANY]);

export const WEBHOOK_LIMIT_PER_KEY = 10;
/** 1 tentativo subito, poi questi 7 (≈ 23 h 36′); dopo, `failed`. */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [60_000, 300_000, 1_800_000, 7_200_000, 18_000_000, 28_800_000, 28_800_000];
/** Spegnimento automatico: nessun 2xx da 24 h E almeno 10 fallimenti di fila. */
export const WEBHOOK_DISABLE_AFTER = { failures: 10, hours: 24 } as const;
export const WEBHOOK_DELIVERY_RETENTION_DAYS = 30;
export const DATA_EVENT_RETENTION_DAYS = 7;

/** Il corpo di una consegna. Chi riceve deduplica su `id` (l'evento); l'ordine non è garantito. */
export const dataEventEnvelopeSchema = z.object({
  id: z.uuid(),
  type: dataEventTypeSchema,
  occurredAt: z.iso.datetime(),
  projectId: z.uuid(),
  /** Sui `*.updated`: i campi dell'API cambiati, fissati quando è successo. */
  changes: z.array(z.string()).optional(),
  data: z.unknown(),
});
export type DataEventEnvelope = z.infer<typeof dataEventEnvelopeSchema>;
