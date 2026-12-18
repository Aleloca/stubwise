import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  addProjectClientContactBodySchema,
  createProjectClientBodySchema,
  projectClientListQuerySchema,
  projectClientListSchema,
  projectClientSchema,
  updateProjectClientBodySchema,
} from "@stubwise/shared";
import { routePermissions, type RouteAccess } from "../auth/access.js";
import { fromParam } from "../auth/project-resolvers.js";
import { apiError } from "../errors.js";
import {
  addProjectClientContact,
  archiveProjectClient,
  createProjectClient,
  getProjectClient,
  listProjectClients,
  ProjectClientError,
  removeProjectClientContact,
  updateProjectClient,
} from "../services/project-clients.js";
import { DriveError } from "../drive/service.js";
import { authErrorResponses, errorSchema } from "./shared.js";

/**
 * I clienti di un progetto (fetta 2 di clienti e cartelle del Drive, 4 dic
 * 2026), dalla fetta 3 dello sviluppo prodotti le AZIENDE con i loro ruoli, sotto `/api/projects`. Leggere: ogni membro (i contatti solo chi
 * gestisce, lo decide il servizio coi permessi della rotta). Scrivere:
 * `project.settings.manage`. Un cliente di un altro progetto nell'URL: 404.
 */

const MEMBER: RouteAccess = { kind: "project", permission: "member", project: fromParam("projectId") };
const MANAGE: RouteAccess = { kind: "project", permission: "project.settings.manage", project: fromParam("projectId") };
const projectParams = z.object({ projectId: z.uuid() });
const clientParams = z.object({ projectId: z.uuid(), clientId: z.uuid() });
const contactParams = clientParams.extend({ contactId: z.uuid() });
const errors = { ...authErrorResponses, 400: errorSchema, 403: errorSchema, 404: errorSchema, 409: errorSchema };

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ProjectClientError || error instanceof DriveError) return apiError(reply, error.status, error.code, error.message);
    throw error;
  }
}

export async function projectClientRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/:projectId/clients",
    {
      config: { access: MEMBER, mcp: { action: "clients.list", summary: "Le aziende di un progetto (clienti, fornitori, partner: `roles`); i contatti solo a chi gestisce il progetto.", effect: "read" } },
      schema: { params: projectParams, querystring: projectClientListQuerySchema, response: { 200: projectClientListSchema, ...errors } },
    },
    async (request) => listProjectClients(app.db, routePermissions(request), request.params.projectId, { includeArchived: request.query.archived === "include" }),
  );

  // Sviluppo prodotti, fetta 7: un'azienda per id, archiviata compresa (la resa dei webhook `company.*`).
  app.get(
    "/:projectId/clients/:clientId",
    {
      config: { access: MEMBER, mcp: { action: "clients.get", summary: "Un'azienda del progetto per id (anche archiviata), coi ruoli; i contatti solo a chi gestisce il progetto.", effect: "read" } },
      schema: { params: clientParams, response: { 200: projectClientSchema, ...errors } },
    },
    async (request, reply) =>
      (await getProjectClient(app.db, routePermissions(request), request.params.projectId, request.params.clientId)) ?? apiError(reply, 404, "not_found", "Not found"),
  );

  app.post(
    "/:projectId/clients",
    {
      config: { access: MANAGE, mcp: { action: "clients.create", summary: "Aggiungi un'azienda al progetto (nome, ruoli cliente/fornitore/partner, responsabile, contatti); nasce anche la sua cartella nel Drive, sotto «Clienti», «Fornitori» o «Partner».", effect: "write" } },
      schema: { params: projectParams, body: createProjectClientBodySchema, response: { 201: projectClientSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => reply.code(201).send(await createProjectClient(app.db, request.user!, request.params.projectId, request.body))),
  );

  app.patch(
    "/:projectId/clients/:clientId",
    {
      config: { access: MANAGE, mcp: { action: "clients.update", summary: "Rinomina un'azienda del progetto, cambiane i ruoli (cliente, fornitore, partner) o il responsabile.", effect: "write" } },
      schema: { params: clientParams, body: updateProjectClientBodySchema, response: { 200: projectClientSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => updateProjectClient(app.db, request.user!, request.params.projectId, request.params.clientId, request.body)),
  );

  app.post(
    "/:projectId/clients/:clientId/archive",
    {
      config: { access: MANAGE, mcp: { action: "clients.archive", summary: "Archivia un'azienda del progetto: sparisce dalle scelte, la cartella resta.", effect: "write" } },
      schema: { params: clientParams, response: { 200: projectClientSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => archiveProjectClient(app.db, request.user!, request.params.projectId, request.params.clientId)),
  );

  app.post(
    "/:projectId/clients/:clientId/contacts",
    {
      config: { access: MANAGE, mcp: { action: "clients.addContact", summary: "Aggiungi un contatto (email o dominio) a un'azienda del progetto.", effect: "write" } },
      schema: { params: clientParams, body: addProjectClientContactBodySchema, response: { 201: projectClientSchema, ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () =>
        reply.code(201).send(await addProjectClientContact(app.db, request.user!, request.params.projectId, request.params.clientId, request.body)),
      ),
  );

  app.delete(
    "/:projectId/clients/:clientId/contacts/:contactId",
    {
      config: { access: MANAGE, mcp: { action: "clients.removeContact", summary: "Togli un contatto da un'azienda del progetto.", effect: "destructive" } },
      schema: { params: contactParams, response: { 204: z.null(), ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () => {
        await removeProjectClientContact(app.db, request.user!, request.params.projectId, request.params.clientId, request.params.contactId);
        return reply.code(204).send(null);
      }),
  );
}
