import { registerPersonMask } from "../services/people-known.js";
import { backlogItems, backlogJobs, projects, projectHasCode } from "@stubwise/db";
import {
  acceptBacklogItemSuggested,
  dismissBacklogItemSuggested,
  updateRequestFields,
} from "@stubwise/notifications";
import {
  effortFromSize,
  newRequestBodySchema,
  projectRequestSummarySchema,
  projectRequestViewSchema,
  requestJobViewSchema,
  requestPatchBodySchema,
  type ProjectRequestView,
} from "@stubwise/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { routePermissions, visibleProjectIds, inProjects } from "../auth/access.js";
import { backlogItemAccess, fromBacklogJob, fromBody, fromQuery } from "../auth/project-resolvers.js";
import { apiError } from "../errors.js";
import { applyBacklogMerge, MergeAiError, MergeChangedError, mergedDocumentOf, readMergeSnapshot } from "../services/backlog-merge.js";
import { enqueueBacklogIntake } from "../services/backlog-intake.js";
import { archiveRequest, reopenRequest } from "../services/project-request-writes.js";
import { loadRequestSummaries, loadRequestViews, requestView, requestVisibility } from "../services/project-requests.js";
import { assertLiveClientOfProject, ProjectClientError } from "../services/project-clients.js";
import { authErrorResponses, errorSchema } from "./shared.js";
import { messageLinkable } from "../chat/links.js";
import type { Db } from "@stubwise/db";
import { ProductDocsError } from "../services/product-docs.js";
import { ProductQuestionConflictError, checkProductDocOrigin, closeQuestionWithRequest } from "../services/product-question-origin.js";

/**
 * Le richieste dell'app nuova (integrazione area 2, fetta 4): la sezione
 * Requests (il Backlog del web vecchio) nella forma `ProjectRequest` del
 * prototipo. Le regole sono quelle del prototipo (`data/api-mutations.ts`),
 * tranne due decisioni del maintainer che non vanno «corrette»:
 * - la creazione passa dall'INTAKE come oggi (asincrona: 202 e un job), che
 *   può fondere la richiesta in una esistente; l'esito lo dice
 *   `GET /api/requests/jobs/:jobId` (nuova o fusa, e in quale);
 * - «Fondi in…» riscrive la destinazione col modello; se il modello non
 *   risponde, nessuna delle due voci cambia (502 `merge_failed`).
 * Trasformare in task è `POST /api/tasks` con `requestId` (fetta 1).
 * Le rotte del backlog del web vecchio restano com'erano.
 */

const OPEN = ["new", "refining", "ready"] as const;
const idParams = z.object({ id: z.uuid() });
const viewOr404 = { 200: projectRequestViewSchema, 404: errorSchema, 409: errorSchema, ...authErrorResponses };

/** Registro, A11 r.1414: le chiavi delle risposte che portano una persona. */
const REQUEST_PERSON_KEYS: ReadonlySet<string> = new Set(["requesterIds"]);

export async function projectRequestRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  // Registro, A11 r.1414: chi guarda non riceve l'id di chi non conosce.
  registerPersonMask(app, REQUEST_PERSON_KEYS);

  app.get(
    "/requests",
    {
      config: { access: { kind: "project", permission: "member", project: fromQuery("projectId") }, mcp: { action: "requests.list", summary: "Le richieste di un progetto, con filtri per stato e testo.", effect: "read" } },
      schema: {
        // `clientId` (4 dic 2026): un cliente del progetto, o `none` per le richieste senza cliente.
        querystring: z.object({ projectId: z.uuid(), clientId: z.union([z.uuid(), z.literal("none")]).optional() }),
        response: { 200: z.array(projectRequestSummarySchema), 400: errorSchema, ...authErrorResponses },
      },
    },
    // Leggero: un estratto al posto di descrizione, design e piano (il dettaglio li porta interi).
    async (request) =>
      loadRequestSummaries(app.db, request.user!, [
        eq(backlogItems.projectId, request.query.projectId),
        await requestVisibility(app.db, request.user!),
        request.query.clientId === undefined
          ? undefined
          : request.query.clientId === "none"
            ? isNull(backlogItems.clientId)
            : eq(backlogItems.clientId, request.query.clientId),
      ]),
  );

  // Letterali PRIMA di `/requests/:id` (trappola di routing).
  app.get(
    "/requests/by-code/:code",
    {
      config: { access: { kind: "user" }, mcp: { action: "requests.getByCode", summary: "Il dettaglio di una richiesta dal suo codice.", effect: "read" } },
      schema: { params: z.object({ code: z.string().max(40) }), response: { 200: projectRequestViewSchema, 404: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => {
      const match = /^([A-Za-z][A-Za-z0-9]{1,5})-R(\d{1,9})$/.exec(request.params.code);
      if (!match) return apiError(reply, 404, "not_found", "Request not found");
      const [project] = await app.db
        .select({ id: projects.id })
        .from(projects)
        .where(and(projectHasCode(match[1]!.toUpperCase()), inProjects(projects.id, await visibleProjectIds(app.db, request.user!))));
      if (!project) return apiError(reply, 404, "not_found", "Request not found");
      const [view] = await loadRequestViews(app.db, request.user!, [
        eq(backlogItems.projectId, project.id),
        eq(backlogItems.number, Number(match[2])),
        await requestVisibility(app.db, request.user!),
      ]);
      return view ?? apiError(reply, 404, "not_found", "Request not found");
    },
  );

  /**
   * L'esito dell'intake di una richiesta creata dall'app: `merged` se la voce
   * prodotta esisteva già prima del job (l'intake ha fuso la richiesta in
   * lei), `created` se è nata col job. Chi non vede la voce prodotta né ha
   * accodato il job riceve 404, come per un job che non esiste.
   */
  app.get(
    "/requests/jobs/:jobId",
    {
      config: { access: { kind: "project", permission: "member", project: fromBacklogJob("jobId") }, mcp: { action: "requests.job", summary: "L'esito dell'intake di una richiesta appena creata: nata nuova o fusa in una esistente.", effect: "read" } },
      schema: { params: z.object({ jobId: z.uuid() }), response: { 200: requestJobViewSchema, 404: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => {
      const [job] = await app.db
        .select({
          status: backlogJobs.status,
          resultItemId: backlogJobs.resultItemId,
          payload: backlogJobs.payload,
          createdAt: backlogJobs.createdAt,
        })
        .from(backlogJobs)
        .where(eq(backlogJobs.id, request.params.jobId));
      if (!job) return apiError(reply, 404, "job_not_found", "Job not found");
      const view = job.resultItemId ? await requestView(app.db, request.user!, job.resultItemId) : null;
      const requester = "requestedByUserId" in job.payload ? job.payload.requestedByUserId : undefined;
      if (!routePermissions(request).has("backlog.view_all") && requester !== request.user!.id && !view) {
        return apiError(reply, 404, "job_not_found", "Job not found");
      }
      if (job.status !== "done" || !job.resultItemId) return { status: job.status, outcome: null, request: null };
      const [item] = await app.db
        .select({ createdAt: backlogItems.createdAt })
        .from(backlogItems)
        .where(eq(backlogItems.id, job.resultItemId));
      const outcome: "merged" | "created" = item && item.createdAt.getTime() < job.createdAt.getTime() ? "merged" : "created";
      return { status: job.status, outcome, request: view };
    },
  );

  app.post(
    "/requests",
    {
      config: { access: { kind: "project", permission: "backlog.create", project: fromBody("projectId") }, mcp: { action: "requests.create", summary: "Apre una richiesta in un progetto; l'intake la confronta con quelle che ci sono e può fonderla in una esistente.", effect: "write", note: "L'esito arriva dopo: leggilo con `requests.job`." } },
      schema: {
        body: newRequestBodySchema,
        response: {
          202: z.object({ jobId: z.uuid() }),
          400: errorSchema,
          404: errorSchema,
          // Area 11, F5: un'origine `product_doc` (la domanda di Claude) già risposta, o non valida.
          409: z.object({ code: z.string(), message: z.string(), byId: z.uuid().nullable().optional(), byName: z.string().nullable().optional() }),
          422: errorSchema,
          ...authErrorResponses,
        },
      },
    },
    async (request, reply) => {
      const { projectId, title, description, chatMessageId, origin } = request.body;
      // Da un messaggio della Chat: chi chiede lo deve leggere, e non dev'essere eliminato.
      if (chatMessageId && !(await messageLinkable(app.db, request.user!, chatMessageId))) {
        return apiError(reply, 400, "chat_message_not_found", "Chat message not found");
      }
      const enqueue = (db: Db) =>
        enqueueBacklogIntake(db, {
          projectId,
          title,
          body: description,
          requestedByUserId: request.user!.id,
          ...(chatMessageId ? { chatMessageId } : {}),
        });
      try {
        // Area 11, F5: da una domanda di Claude, l'origine si controlla PRIMA e la domanda si chiude col job, in UNA transazione.
        const result = origin
          ? await app.db.transaction(async (txRaw) => {
              const tx = txRaw as unknown as Db;
              await checkProductDocOrigin(tx, request.user!, projectId, origin);
              const queued = await enqueue(tx);
              if (queued.ok) await closeQuestionWithRequest(tx, request.user!, origin, queued.jobId);
              return queued;
            })
          : await enqueue(app.db);
        if (!result.ok) return apiError(reply, 404, "project_not_found", "Project not found");
        return reply.code(202).send({ jobId: result.jobId });
      } catch (error) {
        if (error instanceof ProductQuestionConflictError) return reply.code(409).send({ code: error.code, message: error.message, byId: error.by.id, byName: error.by.name });
        if (error instanceof ProductDocsError) return apiError(reply, error.status, error.code, error.message);
        throw error;
      }
    },
  );

  app.get(
    "/requests/:id",
    {
      config: { access: backlogItemAccess("id", "member"), mcp: { action: "requests.get", summary: "Il dettaglio di una richiesta per id: testo, metadati, proposte dell'intake e task nate.", effect: "read" } },
      schema: { params: idParams, response: { 200: projectRequestViewSchema, 404: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) =>
      (await requestView(app.db, request.user!, request.params.id)) ?? apiError(reply, 404, "not_found", "Request not found"),
  );

  /** Titolo, descrizione e metadati (`backlog.edit`). Trasformata o archiviata, la richiesta è in sola lettura (il titolo no). */
  app.patch(
    "/requests/:id",
    {
      config: { access: backlogItemAccess("id", "backlog.edit"), mcp: { action: "requests.update", summary: "Modifica titolo, descrizione e metadati di una richiesta aperta.", effect: "write" } },
      schema: { params: idParams, body: requestPatchBodySchema, response: { ...viewOr404, 400: errorSchema } },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { title, description, urgency, size, risk, riskNote, clientId } = request.body;
      // Il cliente di progetto (4 dic 2026): uno VIVO dello stesso progetto; lo stesso che ha già (anche archiviato) non è un cambio.
      if (typeof clientId === "string") {
        const [current] = await app.db
          .select({ projectId: backlogItems.projectId, clientId: backlogItems.clientId })
          .from(backlogItems)
          .where(eq(backlogItems.id, id));
        if (current && current.clientId !== clientId) {
          try {
            await assertLiveClientOfProject(app.db, current.projectId, clientId);
          } catch (error) {
            if (error instanceof ProjectClientError) return apiError(reply, error.status, error.code, error.message);
            throw error;
          }
        }
      }
      // Cambiata la descrizione, l'embedding segue (titolo + descrizione, come
      // l'intake: è ciò con cui il dedup confronta le richieste nuove). Si
      // calcola FUORI transazione ed è fail-open: se cade, la descrizione si
      // salva lo stesso e l'embedding resta quello di prima.
      let embedding: number[] | undefined;
      if (description !== undefined) {
        const [current] = await app.db
          .select({ title: backlogItems.title, status: backlogItems.status })
          .from(backlogItems)
          .where(eq(backlogItems.id, id));
        if (current && current.status !== "converted" && current.status !== "archived") {
          const text = `${title ?? current.title}\n\n${description}`;
          try {
            [embedding] = await app.embeddingClient.embed([text]);
          } catch (error) {
            request.log.warn({ err: error, itemId: id }, "embedding della descrizione non riuscito: resta quello di prima");
          }
        }
      }
      // Una scrittura sola, sotto il lock della voce: lo stato si ricontrolla lì.
      const res = await updateRequestFields(
        app.db,
        id,
        {
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(urgency !== undefined ? { urgency } : {}),
          ...(size !== undefined ? { effort: effortFromSize(size) } : {}),
          ...(risk !== undefined ? { risk } : {}),
          ...(riskNote !== undefined ? { riskNote: riskNote ? riskNote : null } : {}),
          ...(clientId !== undefined ? { clientId } : {}),
        },
        { readOnlyClosed: true, ...(embedding ? { embedding } : {}) },
      );
      if (res === "not_found") return apiError(reply, 404, "not_found", "Request not found");
      if (res === "read_only") {
        return apiError(reply, 409, "request_read_only", "A converted or archived request cannot change its metadata");
      }
      return (await requestView(app.db, request.user!, id)) ?? apiError(reply, 404, "not_found", "Request not found");
    },
  );

  // Le proposte dell'intake: accettate diventano i metadati, scartate spariscono.
  // Gli scrittori sono quelli di `backlog-item-writes.ts` (voce in lock), gli
  // stessi delle rotte del backlog; qui una trasformata o archiviata è in sola lettura.
  for (const [action, write, mcp] of [
    ["accept", acceptBacklogItemSuggested, { action: "requests.acceptSuggestions", summary: "Accetta i metadati proposti dall'intake su una richiesta.", effect: "write" }],
    ["dismiss", dismissBacklogItemSuggested, { action: "requests.dismissSuggestions", summary: "Scarta i metadati proposti dall'intake su una richiesta.", effect: "write" }],
  ] as const) {
    app.post(
      `/requests/:id/suggestions/${action}`,
      { config: { access: backlogItemAccess("id", "backlog.edit"), mcp }, schema: { params: idParams, response: viewOr404 } },
      async (request, reply) => {
        const { id } = request.params;
        const res = await write(app.db, id, { readOnlyClosed: true });
        if (res === "not_found") return apiError(reply, 404, "not_found", "Request not found");
        if (res === "read_only") {
          return apiError(reply, 409, "request_read_only", "A converted or archived request cannot change its metadata");
        }
        if (res === "no_suggested") return apiError(reply, 409, "no_suggested", "There are no suggestions to " + action);
        return (await requestView(app.db, request.user!, id))!;
      },
    );
  }

  /** Archivia una richiesta aperta; la sua sessione di refinement si chiude. */
  app.post(
    "/requests/:id/archive",
    { config: { access: backlogItemAccess("id", "backlog.edit"), mcp: { action: "requests.archive", summary: "Archivia una richiesta aperta.", effect: "write" } }, schema: { params: idParams, response: viewOr404 } },
    async (request, reply) => {
      const { id } = request.params;
      const changed = await archiveRequest(app.db, id);
      if (!changed) return apiError(reply, 409, "invalid_status", "Only an open request can be archived");
      return (await requestView(app.db, request.user!, id))!;
    },
  );

  /** Riapre un'archiviata (anche fusa): torna «nuova», e non è più fusa in niente. */
  app.post(
    "/requests/:id/reopen",
    { config: { access: backlogItemAccess("id", "backlog.edit"), mcp: { action: "requests.reopen", summary: "Riapre una richiesta archiviata o fusa: torna nuova.", effect: "write" } }, schema: { params: idParams, response: viewOr404 } },
    async (request, reply) => {
      const { id } = request.params;
      const row = await reopenRequest(app.db, id);
      if (!row) return apiError(reply, 409, "invalid_status", "Only an archived request can be reopened");
      return (await requestView(app.db, request.user!, id))!;
    },
  );

  /**
   * L'«Annulla» di un'archiviazione a mano: torna allo stato aperto di prima,
   * che lo decide il SERVER (`archived_from`, scritto dal trigger della 0122).
   * Il `status` del body resta accettato per i client di prima, ma non conta.
   * Un'archiviata di prima della 0122 (stato precedente ignoto) torna «nuova».
   * Una fusa si riapre, non si ripristina.
   */
  app.post(
    "/requests/:id/restore",
    {
      config: { access: backlogItemAccess("id", "backlog.edit"), mcp: { action: "requests.restore", summary: "Annulla l'archiviazione a mano di una richiesta: torna allo stato di prima.", effect: "write" } },
      schema: { params: idParams, body: z.object({ status: z.enum(OPEN).optional() }).nullish(), response: viewOr404 },
    },
    async (request, reply) => {
      const { id } = request.params;
      const [row] = await app.db
        .update(backlogItems)
        .set({ status: sql`coalesce(${backlogItems.archivedFrom}, 'new'::backlog_item_status)` })
        .where(
          and(
            eq(backlogItems.id, id),
            eq(backlogItems.status, "archived"),
            isNull(backlogItems.mergedIntoId),
            or(isNull(backlogItems.archivedFrom), inArray(backlogItems.archivedFrom, [...OPEN])),
          ),
        )
        .returning({ id: backlogItems.id });
      if (!row) return apiError(reply, 409, "invalid_status", "Only a request archived by hand can be restored");
      return (await requestView(app.db, request.user!, id))!;
    },
  );

  /**
   * «Fondi in…»: questa richiesta (aperta) si fonde in `intoId` (stesso
   * progetto, non archiviata né trasformata). La destinazione la riscrive il
   * modello, FUORI transazione; se non risponde, 502 `merge_failed` e niente
   * cambia, così l'app offre «Riprova». Se nel frattempo una delle due è
   * cambiata, 409 `request_changed` e niente cambia.
   */
  app.post(
    "/requests/:id/merge",
    {
      config: { access: backlogItemAccess("id", "backlog.edit"), mcp: { action: "requests.merge", summary: "Fonde una richiesta aperta in un'altra dello stesso progetto; il testo della destinazione lo riscrive il modello.", effect: "destructive", note: "Il testo della destinazione viene riscritto e non torna com'era; la voce fusa si riapre con `requests.reopen`." } },
      schema: {
        params: idParams,
        body: z.object({ intoId: z.uuid() }),
        response: { ...viewOr404, 400: errorSchema, 502: errorSchema, 503: errorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const { intoId } = request.body;
      const source = await requestView(app.db, request.user!, id);
      const target = id === intoId ? null : await requestView(app.db, request.user!, intoId);
      if (!source) return apiError(reply, 404, "not_found", "Request not found");
      if (!target || target.projectId !== source.projectId) {
        return apiError(reply, 400, "invalid_target", "Merge into another request of the same project");
      }
      if (!(OPEN as readonly string[]).includes(source.status) || target.status === "archived" || target.status === "converted") {
        return apiError(reply, 409, "invalid_status", "These requests cannot be merged");
      }
      if (app.chatLlm.isAvailable) {
        const availability = await app.chatLlm.isAvailable();
        if (!availability.available) return apiError(reply, 503, "chat_unavailable", "Merging needs an API-key AI provider");
      }
      const before = await readMergeSnapshot(app.db, id, intoId);
      if (!before) return apiError(reply, 409, "request_changed", "One of the two requests changed; nothing was merged");
      let merged: string;
      try {
        merged = await mergedDocumentOf(app.chatLlm, before.target, before.absorbed, target.projectId);
        await applyBacklogMerge(app.db, before, merged);
      } catch (error) {
        if (error instanceof MergeAiError) {
          return apiError(reply, 502, "merge_failed", "The AI could not merge the two requests; nothing was changed");
        }
        if (error instanceof MergeChangedError) {
          return apiError(reply, 409, "request_changed", "One of the two requests changed while merging; nothing was merged");
        }
        throw error;
      }
      return (await requestView(app.db, request.user!, intoId)) as ProjectRequestView;
    },
  );
}
