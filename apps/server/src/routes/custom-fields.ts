import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  createCustomFieldBodySchema,
  createCustomFieldGroupBodySchema,
  customFieldGroupSchema,
  customFieldListQuerySchema,
  customFieldListSchema,
  customFieldSchema,
  reorderCustomFieldGroupsBodySchema,
  reorderCustomFieldsBodySchema,
  updateCustomFieldBodySchema,
  updateCustomFieldGroupBodySchema,
} from "@stubwise/shared";
import type { RouteAccess } from "../auth/access.js";
import { fromParam } from "../auth/project-resolvers.js";
import { apiError } from "../errors.js";
import {
  archiveCustomField,
  archiveCustomFieldGroup,
  createCustomField,
  createCustomFieldGroup,
  CustomFieldError,
  listCustomFields,
  reorderCustomFieldGroups,
  reorderCustomFields,
  updateCustomField,
  updateCustomFieldGroup,
} from "../services/custom-fields.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * Le definizioni dei campi personalizzati di un progetto (Sviluppo prodotti, fetta 1b, 14 dic
 * 2026), sotto `/api/projects`. Leggere: ogni membro. Scrivere:
 * `project.settings.manage`. Un gruppo o un campo di un altro progetto
 * nell'URL: 404. Nessun DELETE: si archivia.
 */

const MEMBER: RouteAccess = { kind: "project", permission: "member", project: fromParam("projectId") };
const MANAGE: RouteAccess = { kind: "project", permission: "project.settings.manage", project: fromParam("projectId") };
const projectParams = z.object({ projectId: z.uuid() });
const groupParams = z.object({ projectId: z.uuid(), groupId: z.uuid() });
const fieldParams = z.object({ projectId: z.uuid(), fieldId: z.uuid() });
const errors = { ...authErrorResponses, 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof CustomFieldError) return apiError(reply, error.status, error.code, error.message);
    throw error;
  }
}

export async function customFieldRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/:projectId/fields",
    {
      config: { access: MEMBER, mcp: { action: "fields.list", summary: "I campi personalizzati di un progetto: i gruppi (dei traguardi o di un tipo di task) coi loro campi, nell'ordine.", effect: "read" } },
      schema: { params: projectParams, querystring: customFieldListQuerySchema, response: { 200: customFieldListSchema, ...errors } },
    },
    async (request) => listCustomFields(app.db, request.params.projectId, { includeArchived: request.query.archived === "include" }),
  );

  // Le rotte letterali prima di quelle con un parametro (la regola di CLAUDE.md sulle rotte di Fastify).
  app.post(
    "/:projectId/fields/groups",
    {
      config: { access: MANAGE, mcp: { action: "fieldGroups.create", summary: "Aggiungi un gruppo di campi personalizzati ai traguardi o a un tipo di task del progetto.", effect: "write" } },
      schema: { params: projectParams, body: createCustomFieldGroupBodySchema, response: { 201: customFieldGroupSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => reply.code(201).send(await createCustomFieldGroup(app.db, request.user!, request.params.projectId, request.body))),
  );

  app.put(
    "/:projectId/fields/groups/order",
    {
      config: {
        access: MANAGE,
        mcp: { action: "fieldGroups.reorder", summary: "Riordina i gruppi di campi di un bersaglio (i traguardi o un tipo di task).", effect: "write", note: "Manda TUTTI i gruppi attivi di quel bersaglio, una volta ciascuno, nel nuovo ordine." },
      },
      schema: { params: projectParams, body: reorderCustomFieldGroupsBodySchema, response: { 200: customFieldListSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => reorderCustomFieldGroups(app.db, request.user!, request.params.projectId, request.body)),
  );

  app.patch(
    "/:projectId/fields/groups/:groupId",
    {
      config: { access: MANAGE, mcp: { action: "fieldGroups.update", summary: "Rinomina un gruppo di campi personalizzati.", effect: "write" } },
      schema: { params: groupParams, body: updateCustomFieldGroupBodySchema, response: { 200: customFieldGroupSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => updateCustomFieldGroup(app.db, request.user!, request.params.projectId, request.params.groupId, request.body)),
  );

  app.post(
    "/:projectId/fields/groups/:groupId/archive",
    {
      config: { access: MANAGE, mcp: { action: "fieldGroups.archive", summary: "Archivia un gruppo di campi: sparisce coi suoi campi.", effect: "write" } },
      schema: { params: groupParams, response: { 200: customFieldGroupSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => archiveCustomFieldGroup(app.db, request.user!, request.params.projectId, request.params.groupId)),
  );

  app.post(
    "/:projectId/fields",
    {
      config: {
        access: MANAGE,
        mcp: { action: "fields.create", summary: "Aggiungi un campo personalizzato a un gruppo (tipo e chiave non cambiano più).", effect: "write", note: "Senza `key` la propone il server dall'etichetta." },
      },
      schema: { params: projectParams, body: createCustomFieldBodySchema, response: { 201: customFieldSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => reply.code(201).send(await createCustomField(app.db, request.user!, request.params.projectId, request.body))),
  );

  app.put(
    "/:projectId/fields/order",
    {
      config: {
        access: MANAGE,
        mcp: { action: "fields.reorder", summary: "Riordina i campi di un gruppo.", effect: "write", note: "Manda TUTTI i campi attivi del gruppo, una volta ciascuno, nel nuovo ordine." },
      },
      schema: { params: projectParams, body: reorderCustomFieldsBodySchema, response: { 200: customFieldGroupSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => reorderCustomFields(app.db, request.user!, request.params.projectId, request.body)),
  );

  app.patch(
    "/:projectId/fields/:fieldId",
    {
      config: {
        access: MANAGE,
        mcp: {
          action: "fields.update",
          summary: "Cambia etichetta, obbligatorietà o configurazione di un campo personalizzato.",
          effect: "write",
          note: "Le opzioni di una scelta si mandano TUTTE: le esistenti col loro id, le nuove senza; un'esistente omessa si archivia.",
        },
      },
      schema: { params: fieldParams, body: updateCustomFieldBodySchema, response: { 200: customFieldSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => updateCustomField(app.db, request.user!, request.params.projectId, request.params.fieldId, request.body)),
  );

  app.post(
    "/:projectId/fields/:fieldId/archive",
    {
      config: { access: MANAGE, mcp: { action: "fields.archive", summary: "Archivia un campo personalizzato: sparisce e la sua chiave si libera.", effect: "write" } },
      schema: { params: fieldParams, response: { 200: customFieldSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => archiveCustomField(app.db, request.user!, request.params.projectId, request.params.fieldId)),
  );
}
