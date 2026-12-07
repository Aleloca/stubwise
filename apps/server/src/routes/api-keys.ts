import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { apiKeyCreatedSchema, apiKeyListQuerySchema, apiKeyListSchema, apiKeyViewSchema, createApiKeyBodySchema, updateApiKeyBodySchema } from "@stubwise/shared";
import type { RouteAccess } from "../auth/access.js";
import { fromParam } from "../auth/project-resolvers.js";
import { createApiKey, getApiKey, listApiKeys, regenerateApiKey, revokeApiKey, updateApiKey } from "../services/api-keys.js";
import { RoleRuleError } from "../services/roles.js";
import { roleRuleErrorSchema, sendRoleRuleError } from "./roles.js";
import { authErrorResponses } from "./shared.js";

/**
 * Le chiavi API (fetta 1 di «API pubbliche», 7 dic 2026; invariante
 * `docs/invariants/api-keys.md`), sotto `/api`. Ogni rotta è `user`: chi può
 * vedere e gestire una chiave lo decide il servizio con LA regola della
 * creazione (`canManageApiKey`). Creare e rigenerare consegnano il segreto
 * UNA volta: riconferma (`config.reauth`), quindi solo dall'app (l'MCP le
 * esclude per costruzione, come `POST /api/pats`).
 */

const USER: RouteAccess = { kind: "user" };
const MANAGE_PROJECT: RouteAccess = { kind: "project", permission: "project.settings.manage", project: fromParam("projectId") };
const idParams = z.object({ id: z.uuid() });
const errors = { ...authErrorResponses, 400: roleRuleErrorSchema, 403: roleRuleErrorSchema, 404: roleRuleErrorSchema, 409: roleRuleErrorSchema };

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RoleRuleError) return sendRoleRuleError(reply, error);
    throw error;
  }
}

export async function apiKeyRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/api-keys",
    {
      config: { access: USER, mcp: { action: "apiKeys.list", summary: "Elenca le chiavi API che vedi (nome, perimetro, ruoli, tetto, ultimo uso); mai il segreto.", effect: "read" } },
      schema: { querystring: apiKeyListQuerySchema, response: { 200: apiKeyListSchema, ...errors } },
    },
    async (request) => ({ items: await listApiKeys(app.db, request.user!, { revoked: request.query.revoked }) }),
  );

  app.post(
    "/api-keys",
    {
      config: { access: USER, reauth: true },
      schema: { body: createApiKeyBodySchema, response: { 201: apiKeyCreatedSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => reply.code(201).send(await createApiKey(app.db, request.user!, request.body))),
  );

  app.get(
    "/api-keys/:id",
    {
      config: { access: USER, mcp: { action: "apiKeys.get", summary: "Il dettaglio di una chiave API (perimetro, ruoli, tetto, scadenza); mai il segreto.", effect: "read" } },
      schema: { params: idParams, response: { 200: apiKeyViewSchema, ...errors } },
    },
    async (request, reply) => (await getApiKey(app.db, request.user!, request.params.id)) ?? sendRoleRuleError(reply, new RoleRuleError(404, "not_found", "API key not found")),
  );

  app.post(
    "/api-keys/:id/regenerate",
    {
      config: { access: USER, reauth: true },
      schema: { params: idParams, response: { 200: apiKeyCreatedSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => regenerateApiKey(app.db, request.user!, request.params.id)),
  );

  app.patch(
    "/api-keys/:id",
    {
      config: { access: USER, mcp: { action: "apiKeys.update", summary: "Modifica una chiave API: nome, perimetro di progetti, ruoli, tetto di chiamate al minuto, scadenza.", effect: "write" } },
      schema: { params: idParams, body: updateApiKeyBodySchema, response: { 200: apiKeyViewSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => updateApiKey(app.db, request.user!, request.params.id, request.body)),
  );

  app.post(
    "/api-keys/:id/revoke",
    {
      config: { access: USER, mcp: { action: "apiKeys.revoke", summary: "Revoca una chiave API: smette di funzionare dalla richiesta successiva.", effect: "destructive" } },
      schema: { params: idParams, response: { 204: z.null(), ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () => {
        await revokeApiKey(app.db, request.user!, request.params.id);
        return reply.code(204).send(null);
      }),
  );

  app.get(
    "/projects/:projectId/api-keys",
    {
      config: { access: MANAGE_PROJECT, mcp: { action: "apiKeys.listForProject", summary: "Le chiavi API di un progetto, comprese quelle su tutti i progetti.", effect: "read" } },
      schema: { params: z.object({ projectId: z.uuid() }), querystring: apiKeyListQuerySchema, response: { 200: apiKeyListSchema, ...errors } },
    },
    async (request) => ({ items: await listApiKeys(app.db, request.user!, { revoked: request.query.revoked, projectId: request.params.projectId }) }),
  );
}
