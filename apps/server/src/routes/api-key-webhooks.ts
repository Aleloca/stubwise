import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  apiKeyWebhookDeliveryListSchema,
  apiKeyWebhookDeliveryQuerySchema,
  apiKeyWebhookDeliverySchema,
  apiKeyWebhookListSchema,
  apiKeyWebhookViewSchema,
  apiKeyWebhookWithSecretSchema,
  createApiKeyWebhookBodySchema,
  updateApiKeyWebhookBodySchema,
} from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import { apiKeyWebhooks } from "@stubwise/db";
import { requireReauth, type RouteAccess } from "../auth/access.js";
import {
  createKeyWebhook,
  deleteKeyWebhook,
  getKeyWebhook,
  listKeyWebhookDeliveries,
  listKeyWebhooks,
  queueKeyWebhookPing,
  resendKeyWebhookDelivery,
  rotateKeyWebhookSecret,
  updateKeyWebhook,
} from "../services/api-key-webhooks.js";
import { RoleRuleError } from "../services/roles.js";
import { roleRuleErrorSchema, sendRoleRuleError } from "./roles.js";
import { authErrorResponses } from "./shared.js";

/**
 * I webhook delle chiavi API (fetta 3 di «API pubbliche», 7 dic 2026), sotto
 * `/api/api-keys/:keyId/webhooks`. Ogni rotta è `user`: chi gestisce la chiave
 * lo decide il servizio (`canManageApiKey`), e per gli altri è 404. Creare e
 * rigenerare il segreto lo restituiscono: riconferma, solo dall'app. Cambiare
 * l'URL chiede la riconferma (`partialReauth`, come i webhook d'istanza).
 * L'MCP nasconde gli URL (`redact`): possono essere credenziali al portatore.
 */

const USER: RouteAccess = { kind: "user" };
const keyParams = z.object({ keyId: z.uuid() });
const hookParams = keyParams.extend({ webhookId: z.uuid() });
const deliveryParams = hookParams.extend({ deliveryId: z.uuid() });
const errors = { ...authErrorResponses, 400: roleRuleErrorSchema, 403: roleRuleErrorSchema, 404: roleRuleErrorSchema, 409: roleRuleErrorSchema };
const URL_NOTE = "Gli URL dei webhook possono essere credenziali al portatore: l'MCP li nasconde, si vedono dall'app.";

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RoleRuleError) return sendRoleRuleError(reply, error);
    throw error;
  }
}

export async function apiKeyWebhookRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const base = "/api-keys/:keyId/webhooks";

  app.get(
    base,
    {
      config: { access: USER, mcp: { action: "apiKeys.webhooks", summary: "I webhook di una chiave API: nome, eventi, stato, ultimi esiti (gli URL nascosti).", effect: "read", note: URL_NOTE, redact: ["items.[].url"] } },
      schema: { params: keyParams, response: { 200: apiKeyWebhookListSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => ({ items: await listKeyWebhooks(app.db, request.user!, request.params.keyId) })),
  );

  app.post(
    base,
    {
      config: { access: USER, reauth: true },
      schema: { params: keyParams, body: createApiKeyWebhookBodySchema, response: { 201: apiKeyWebhookWithSecretSchema, ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () => reply.code(201).send(await createKeyWebhook(app.db, request.user!, request.params.keyId, request.body, app.encryptionKey, app.publicHttps))),
  );

  app.get(
    `${base}/:webhookId`,
    {
      config: { access: USER, mcp: { action: "apiKeys.webhook", summary: "Un webhook di una chiave API (l'URL nascosto).", effect: "read", note: URL_NOTE, redact: ["url"] } },
      schema: { params: hookParams, response: { 200: apiKeyWebhookViewSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => getKeyWebhook(app.db, request.user!, request.params.keyId, request.params.webhookId)),
  );

  app.patch(
    `${base}/:webhookId`,
    {
      config: {
        access: USER,
        partialReauth: true,
        mcp: {
          action: "apiKeys.updateWebhook",
          summary: "Modifica un webhook di una chiave API: nome, eventi, acceso o spento (riaccenderlo azzera gli errori).",
          effect: "write",
          note: `Un URL nuovo chiede la riconferma: da qui session_required. ${URL_NOTE}`,
          redact: ["url"],
        },
      },
      schema: { params: hookParams, body: updateApiKeyWebhookBodySchema, response: { 200: apiKeyWebhookViewSchema, ...errors } },
    },
    async (request, reply) => {
      // Cambiare l'URL chiede la riconferma; nome, eventi e interruttore no.
      if (request.body.url !== undefined) {
        const [current] = await app.db
          .select({ url: apiKeyWebhooks.url })
          .from(apiKeyWebhooks)
          .where(and(eq(apiKeyWebhooks.id, request.params.webhookId), eq(apiKeyWebhooks.apiKeyId, request.params.keyId)));
        if (current && current.url !== request.body.url && !(await requireReauth(request, reply))) return reply;
      }
      return handle(reply, () => updateKeyWebhook(app.db, request.user!, request.params.keyId, request.params.webhookId, request.body, app.publicHttps));
    },
  );

  app.post(
    `${base}/:webhookId/secret`,
    {
      config: { access: USER, reauth: true },
      schema: { params: hookParams, response: { 200: apiKeyWebhookWithSecretSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => rotateKeyWebhookSecret(app.db, request.user!, request.params.keyId, request.params.webhookId, app.encryptionKey)),
  );

  app.delete(
    `${base}/:webhookId`,
    {
      config: { access: USER, mcp: { action: "apiKeys.deleteWebhook", summary: "Elimina un webhook di una chiave API, col suo storico delle consegne.", effect: "destructive" } },
      schema: { params: hookParams, response: { 204: z.null(), ...errors } },
    },
    async (request, reply) =>
      handle(reply, async () => {
        await deleteKeyWebhook(app.db, request.user!, request.params.keyId, request.params.webhookId);
        return reply.code(204).send(null);
      }),
  );

  app.post(
    `${base}/:webhookId/test`,
    {
      config: { access: USER, mcp: { action: "apiKeys.testWebhook", summary: "Manda una prova (un ping) a un webhook di una chiave API: compare nello storico.", effect: "write", note: "Parte una chiamata vera verso fuori." } },
      schema: { params: hookParams, response: { 200: apiKeyWebhookDeliverySchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => queueKeyWebhookPing(app.db, request.user!, request.params.keyId, request.params.webhookId)),
  );

  app.get(
    `${base}/:webhookId/deliveries`,
    {
      config: { access: USER, mcp: { action: "apiKeys.webhookDeliveries", summary: "Lo storico delle consegne di un webhook di una chiave API (ultimi 30 giorni): stato, codice, durata, errore.", effect: "read" } },
      schema: { params: hookParams, querystring: apiKeyWebhookDeliveryQuerySchema, response: { 200: apiKeyWebhookDeliveryListSchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => listKeyWebhookDeliveries(app.db, request.user!, request.params.keyId, request.params.webhookId, request.query)),
  );

  app.post(
    `${base}/:webhookId/deliveries/:deliveryId/resend`,
    {
      config: { access: USER, mcp: { action: "apiKeys.resendWebhookDelivery", summary: "Rinvia una consegna di un webhook di una chiave API: una consegna nuova dello stesso evento.", effect: "write", note: "Parte una chiamata vera verso fuori." } },
      schema: { params: deliveryParams, response: { 200: apiKeyWebhookDeliverySchema, ...errors } },
    },
    async (request, reply) => handle(reply, () => resendKeyWebhookDelivery(app.db, request.user!, request.params.keyId, request.params.webhookId, request.params.deliveryId)),
  );
}
