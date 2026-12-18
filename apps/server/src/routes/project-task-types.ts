import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  createProjectTaskTypeBodySchema,
  projectTaskTypeListQuerySchema,
  projectTaskTypeListSchema,
  projectTaskTypeSchema,
  reorderProjectTaskTypesBodySchema,
  taskTypeReviewerChoicesSchema,
  updateProjectTaskTypeBodySchema,
} from "@stubwise/shared";
import { reviewerChoices } from "@stubwise/notifications";
import type { RouteAccess } from "../auth/access.js";
import { fromParam } from "../auth/project-resolvers.js";
import { apiError } from "../errors.js";
import {
  archiveProjectTaskType,
  createProjectTaskType,
  listProjectTaskTypes,
  ProjectTaskTypeError,
  reorderProjectTaskTypes,
  updateProjectTaskType,
} from "../services/project-task-types.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * I tipi di task di un progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026), sotto
 * `/api/projects`. Leggere: ogni membro. Scrivere: `project.settings.manage`.
 * Un tipo di un altro progetto nell'URL: 404. Nessun DELETE: si archivia.
 */

const MEMBER: RouteAccess = { kind: "project", permission: "member", project: fromParam("projectId") };
const MANAGE: RouteAccess = { kind: "project", permission: "project.settings.manage", project: fromParam("projectId") };
const projectParams = z.object({ projectId: z.uuid() });
const typeParams = z.object({ projectId: z.uuid(), taskTypeId: z.uuid() });
const errors = { ...authErrorResponses, 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ProjectTaskTypeError) return apiError(reply, error.status, error.code, error.message);
    throw error;
  }
}

export async function projectTaskTypeRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/:projectId/task-types",
    {
      config: { access: MEMBER, mcp: { action: "taskTypes.list", summary: "I tipi di task di un progetto (sottotipi dell'«attività»), nell'ordine del progetto.", effect: "read" } },
      schema: { params: projectParams, querystring: projectTaskTypeListQuerySchema, response: { 200: projectTaskTypeListSchema, ...errors } },
    },
    async (request) => listProjectTaskTypes(app.db, request.user!, request.params.projectId, { includeArchived: request.query.archived === "include" }),
  );

  app.post(
    "/:projectId/task-types",
    {
      config: { access: MANAGE, mcp: { action: "taskTypes.create", summary: "Aggiungi un tipo di task al progetto, in fondo all'elenco (anche il lavoro di Claude: codice o analisi dal web, le istruzioni per Claude, chi rivede).", effect: "write" } },
      schema: { params: projectParams, body: createProjectTaskTypeBodySchema, response: { 201: projectTaskTypeSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => reply.code(201).send(await createProjectTaskType(app.db, request.user!, request.params.projectId, request.body))),
  );

  // Sviluppo prodotti, fetta 4b (verifica della review, C2): chi può rivedere un'analisi lo
  // decide il SERVER coi permessi effettivi; la finestra delle impostazioni lo legge e basta.
  // Letterale, quindi prima delle rotte con `:taskTypeId`.
  app.get(
    "/:projectId/task-types/reviewer-choices",
    {
      config: {
        access: MANAGE,
        mcp: {
          action: "taskTypes.reviewerChoices",
          summary: "Chi può rivedere un'analisi di Claude nel progetto: le persone e i ruoli di progetto che possono confermare le bozze (`tickets.edit`).",
          effect: "read",
          note: "Il valore da mandare come `reviewer` di `taskTypes.update`: `{ personId }` per una persona, `{ role }` col campo `role` di un ruolo.",
        },
      },
      schema: { params: projectParams, response: { 200: taskTypeReviewerChoicesSchema, ...errors } },
    },
    async (request) => reviewerChoices(app.db, request.params.projectId),
  );

  // La rotta letterale prima di quella con `:taskTypeId` (la regola di CLAUDE.md sulle rotte di Fastify).
  app.put(
    "/:projectId/task-types/order",
    {
      config: {
        access: MANAGE,
        mcp: { action: "taskTypes.reorder", summary: "Riordina i tipi di task del progetto.", effect: "write", note: "Manda TUTTI i tipi attivi del progetto, una volta ciascuno, nel nuovo ordine." },
      },
      schema: { params: projectParams, body: reorderProjectTaskTypesBodySchema, response: { 200: projectTaskTypeListSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => reorderProjectTaskTypes(app.db, request.user!, request.params.projectId, request.body.ids)),
  );

  app.patch(
    "/:projectId/task-types/:taskTypeId",
    {
      config: { access: MANAGE, mcp: {
          action: "taskTypes.update",
          summary: "Modifica un tipo di task del progetto: il nome, e il lavoro di Claude sulle sue task (codice o analisi dal web), le istruzioni per Claude, chi rivede (una persona o un ruolo che può confermare).",
          effect: "write",
          note: "claudeWork 'analysis': assegnare Claude a una task del tipo fa cercare sul web e scrivere le bozze dei campi, che una persona conferma. reviewer: { personId } o { role }, oppure null (chi ha assegnato Claude).",
        },
      },
      schema: { params: typeParams, body: updateProjectTaskTypeBodySchema, response: { 200: projectTaskTypeSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => updateProjectTaskType(app.db, request.user!, request.params.projectId, request.params.taskTypeId, request.body)),
  );

  app.post(
    "/:projectId/task-types/:taskTypeId/archive",
    {
      config: { access: MANAGE, mcp: { action: "taskTypes.archive", summary: "Archivia un tipo di task: sparisce dalle scelte, le task che lo hanno lo tengono.", effect: "write" } },
      schema: { params: typeParams, response: { 200: projectTaskTypeSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => archiveProjectTaskType(app.db, request.user!, request.params.projectId, request.params.taskTypeId)),
  );
}
