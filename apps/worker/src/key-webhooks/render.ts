import { and, eq, isNotNull } from "drizzle-orm";
import {
  backlogItems,
  comments,
  decisionRequests,
  docPageCodes,
  docPages,
  issueWebhookRenderToken,
  milestones,
  productPages,
  projectClients,
  projectDecisions,
  projects,
  releaseNotesWritten,
  releases,
  tickets,
  type Db,
} from "@stubwise/db";
import { DATA_EVENT_CATALOG, type DataEventType } from "@stubwise/shared";

/**
 * La RESA di `data` di un evento (fetta 3 di «API pubbliche»): il worker chiede
 * AL SERVER la rotta GET pubblica dell'oggetto, col token di resa che agisce
 * COME LA CHIAVE (`stw_whr_`). Così `data` ha la stessa forma della GET per
 * costruzione, e passa dalla stessa funzione dei permessi: nessuna copia del
 * loader nel worker. Le cancellazioni e il ping non passano di qui: portano la
 * fotografia scritta dal trigger.
 */

export interface RenderDeps {
  serverUrl: string;
  encryptionKey: Buffer;
  db: Db;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface RenderableEvent {
  type: DataEventType;
  projectId: string;
  objectId: string | null;
  payload: Record<string, unknown>;
}

export type RenderResult = { ok: true; data: unknown } | { ok: false; reason: "not_visible" | "gone" } | { ok: false; retry: true };

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const seg = (v: string) => encodeURIComponent(v);

/** Il percorso della resa, dalla fotografia; null se manca un pezzo (l'oggetto non c'è più). */
export async function renderPath(db: Db, event: RenderableEvent): Promise<string | null> {
  const route = DATA_EVENT_CATALOG[event.type].render;
  if (!route) return null;
  const p = event.payload;
  switch (event.type) {
    case "task.created":
    case "task.updated":
      return str(p.code) ? `/api/tasks/by-code/${seg(str(p.code)!)}` : null;
    case "request.created":
    case "request.updated":
      return str(p.id) ? `/api/requests/${seg(str(p.id)!)}` : null;
    case "comment.created":
    case "comment.updated":
      return str(p.ticketId) && str(p.id) ? `/api/tickets/${seg(str(p.ticketId)!)}/comments/${seg(str(p.id)!)}` : null;
    case "doc_page.created":
    case "doc_page.updated":
      return str(p.repositoryId) && str(p.slug) ? `/api/repositories/${seg(str(p.repositoryId)!)}/docs/pages/${seg(str(p.slug)!)}` : null;
    case "product_page.created":
    case "product_page.updated": {
      // Il codice della pagina nasce in `doc_page_codes`, anche dopo la pagina: si legge ORA.
      const id = str(p.id);
      if (!id) return null;
      const [row] = await db
        .select({ project: projects.code, number: docPageCodes.number })
        .from(docPageCodes)
        .innerJoin(projects, eq(projects.id, docPageCodes.projectId))
        .where(and(eq(docPageCodes.productPageId, id), isNotNull(projects.code)));
      return row ? `/api/product-pages/by-code/${seg(`${row.project}-D${row.number}`)}` : null;
    }
    case "release.created":
      return str(p.code) ? `/api/releases/${seg(str(p.code)!)}` : null;
    case "release.note_published":
      return str(p.id) ? `/api/release-notes/${seg(str(p.id)!)}` : null;
    // Sviluppo prodotti, fetta 7 (0278).
    case "milestone.created":
    case "milestone.updated":
      return str(p.id) ? `/api/milestones/${seg(str(p.id)!)}` : null;
    case "decision_request.created":
    case "decision_request.answered":
    case "decision_request.withdrawn":
      return str(p.id) ? `/api/decisions/${seg(str(p.id)!)}` : null;
    case "decision.recorded":
    case "decision.updated":
      return str(p.id) && str(p.projectId) ? `/api/projects/${seg(str(p.projectId)!)}/decisions/${seg(str(p.id)!)}` : null;
    case "company.created":
    case "company.updated":
    case "company.archived":
      return str(p.id) && str(p.projectId) ? `/api/projects/${seg(str(p.projectId)!)}/clients/${seg(str(p.id)!)}` : null;
    default:
      return null;
  }
}

/** L'oggetto c'è ancora nel DB? Distingue «non lo vedi» da «non c'è più». */
async function objectExists(db: Db, event: RenderableEvent): Promise<boolean> {
  const id = event.objectId;
  if (!id) return false;
  const one = async (q: Promise<unknown[]>) => (await q).length > 0;
  switch (DATA_EVENT_CATALOG[event.type].group) {
    case "tasks":
      return one(db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, id)));
    case "requests":
      return one(db.select({ id: backlogItems.id }).from(backlogItems).where(eq(backlogItems.id, id)));
    case "comments":
      return one(db.select({ id: comments.id }).from(comments).where(eq(comments.id, id)));
    case "docs":
      return event.type.startsWith("product_page.")
        ? one(db.select({ id: productPages.id }).from(productPages).where(eq(productPages.id, id)))
        : one(db.select({ id: docPages.id }).from(docPages).where(eq(docPages.id, id)));
    case "releases":
      return event.type === "release.created"
        ? one(db.select({ id: releases.id }).from(releases).where(eq(releases.id, id)))
        : one(db.select({ id: releaseNotesWritten.id }).from(releaseNotesWritten).where(eq(releaseNotesWritten.id, id)));
    case "milestones":
      return one(db.select({ id: milestones.id }).from(milestones).where(eq(milestones.id, id)));
    case "decisions":
      return event.type.startsWith("decision_request.")
        ? one(db.select({ id: decisionRequests.id }).from(decisionRequests).where(eq(decisionRequests.id, id)))
        : one(db.select({ id: projectDecisions.id }).from(projectDecisions).where(eq(projectDecisions.id, id)));
    case "companies":
      return one(db.select({ id: projectClients.id }).from(projectClients).where(eq(projectClients.id, id)));
    default:
      return false;
  }
}

/**
 * `data` di un evento, come lo vede la chiave ADESSO. 404/403 → `not_visible`
 * (o `gone` se l'oggetto non c'è più); 5xx, timeout, rete → `retry`: il server
 * che non risponde non è un fallimento del destinatario.
 */
export async function renderEventData(deps: RenderDeps, apiKeyId: string, event: RenderableEvent): Promise<RenderResult> {
  const path = await renderPath(deps.db, event);
  if (!path) return { ok: false, reason: "gone" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 5_000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${deps.serverUrl.replace(/\/+$/, "")}${path}`, {
      headers: { authorization: `Bearer ${issueWebhookRenderToken(deps.encryptionKey, apiKeyId)}`, accept: "application/json" },
      signal: controller.signal,
    });
    if (res.status === 404 || res.status === 403) return { ok: false, reason: (await objectExists(deps.db, event)) ? "not_visible" : "gone" };
    if (res.status === 401) return { ok: false, reason: "not_visible" };
    if (!res.ok) return { ok: false, retry: true };
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false, retry: true };
  } finally {
    clearTimeout(timer);
  }
}
