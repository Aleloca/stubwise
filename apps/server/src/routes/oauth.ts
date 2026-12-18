import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  appPath,
  oauthAppCreatedSchema,
  oauthAppListSchema,
  oauthAppCreateSchema,
  oauthAppSecretSchema,
  oauthAppUpdateSchema,
  oauthAppViewSchema,
  oauthAuthorizeBodySchema,
  oauthAuthorizeInfoSchema,
  oauthAuthorizeParamsSchema,
  oauthAuthorizeResponseSchema,
  oauthGrantListSchema,
  oauthTokenErrorSchema,
  oauthTokenResponseSchema,
} from "@stubwise/shared";
import { requireReauth, type RouteAccess } from "../auth/access.js";
import { apiError } from "../errors.js";
import {
  authorize,
  authorizeInfo,
  authorizeNeedsReauth,
  createApp,
  exchangeCode,
  getApp,
  listApps,
  listGrants,
  OAuthError,
  refreshTokens,
  regenerateSecret,
  revokeAllForApp,
  revokeGrant,
  revokeToken,
  setAppDisabled,
  updateApp,
  type AuthorizeRejection,
  type ClientCredentials,
} from "../services/oauth.js";
import { RoleRuleError } from "../services/roles.js";
import { roleRuleErrorSchema, sendRoleRuleError } from "./roles.js";
import { authErrorResponses, errorSchema, type RateLimitConfig } from "./shared.js";

/**
 * «Accedi con Stubwise» (sviluppo prodotti, fetta 6; `docs/invariants/oauth.md`).
 * Tre gruppi, registrati in `app.ts`:
 *
 * - {@link oauthRoutes} (`/api/oauth`): la pagina del consenso (solo una
 *   sessione del browser) e gli endpoint dei token e della revoca (pubblici,
 *   col client autenticato). L'endpoint dei token è una PORTA
 *   (`credentialDoor`): il secondo fattore l'ha già garantito la sessione da
 *   cui è nato il codice.
 * - {@link oauthAppRoutes} (`/api`, interne `credentials`): l'amministrazione
 *   delle app, `oauth_apps.manage`. Creare, modificare, rigenerare il segreto e
 *   revocare per tutti chiedono la riconferma.
 * - {@link oauthGrantRoutes} (`/api`, interne `person`): le app collegate della
 *   persona.
 */

/** La risposta d'errore della pagina del consenso: niente rimando all'app (D5). */
function rejectAuthorize(reply: FastifyReply, reason: AuthorizeRejection): FastifyReply {
  const message =
    reason === "invalid_client" ? "Unknown app" : reason === "invalid_redirect_uri" ? "This return address is not registered for the app" : "This app is disabled";
  return apiError(reply, 400, reason, message);
}

/** Solo una sessione del browser: né un PAT, né una chiave, né il token di un'app. */
function sessionRequired(reply: FastifyReply): FastifyReply {
  return apiError(reply, 403, "session_required", "This action requires a browser session");
}
const isBrowserSession = (request: FastifyRequest) => {
  const user = request.user!;
  return user.sessionId !== undefined && user.patId === undefined && user.apiKeyId === undefined && user.oauthAppId === undefined;
};

/** Le credenziali del client: HTTP Basic o `client_secret_post` (RFC 6749 §2.3.1). */
function clientCredentials(request: FastifyRequest, body: Record<string, unknown>): ClientCredentials | null {
  const header = request.headers.authorization;
  const basic = header ? /^Basic\s+(.+)$/i.exec(header)?.[1] : undefined;
  if (basic) {
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon < 0) return null;
    try {
      return { clientId: decodeURIComponent(decoded.slice(0, colon)), clientSecret: decodeURIComponent(decoded.slice(colon + 1)) };
    } catch {
      return null;
    }
  }
  const clientId = body.client_id;
  const clientSecret = body.client_secret;
  return typeof clientId === "string" && typeof clientSecret === "string" ? { clientId, clientSecret } : null;
}

/** Un errore dell'endpoint dei token: la coppia RFC e la coppia di Stubwise (D9). */
function sendOAuthError(reply: FastifyReply, error: OAuthError, basic: boolean): FastifyReply {
  if (error.error === "invalid_client" && basic) void reply.header("WWW-Authenticate", 'Basic realm="stubwise"');
  return reply.code(error.status).send({ error: error.error, error_description: error.message, code: error.error, message: error.message });
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

export async function oauthRoutes(instance: FastifyInstance, opts: { rateLimit: RateLimitConfig }): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  // RFC 6749 §4.1.3: il corpo dell'endpoint dei token è `x-www-form-urlencoded`.
  // Il parser vale SOLO in questo plugin.
  instance.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16 * 1024 }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });
  // Un bucket per IP SUO: il backend di un'app rinnova i token di molte persone
  // dallo stesso IP, e quello di `/login` (10 al minuto) lo fermerebbe. I
  // segreti sono casuali a 24 byte e un codice brucia al primo tentativo.
  const tokenRateLimit = instance.rateLimit(opts.rateLimit);

  app.get(
    "/authorize/info",
    {
      config: { access: { kind: "user" }, mcp: { exclude: "session_only" } },
      schema: { querystring: oauthAuthorizeParamsSchema, response: { 200: oauthAuthorizeInfoSchema, 400: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => {
      if (!isBrowserSession(request)) return sessionRequired(reply);
      const result = await authorizeInfo(app.db, request.user!, request.query);
      return result.ok ? result.info : rejectAuthorize(reply, result.reason);
    },
  );

  app.post(
    "/authorize",
    {
      // La riconferma solo al PRIMO consenso (o per progetti nuovi): la chiede l'handler.
      config: { access: { kind: "user" }, partialReauth: true, mcp: { exclude: "session_only" } },
      schema: { body: oauthAuthorizeBodySchema, response: { 200: oauthAuthorizeResponseSchema, 400: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => {
      if (!isBrowserSession(request)) return sessionRequired(reply);
      const user = request.user!;
      if (request.body.decision === "allow" && (await authorizeNeedsReauth(app.db, user, request.body))) {
        if (!(await requireReauth(request, reply))) return reply;
      }
      const result = await authorize(app.db, user, request.body);
      return result.ok ? { redirectTo: result.redirectTo } : rejectAuthorize(reply, result.reason);
    },
  );

  app.post(
    "/token",
    {
      onRequest: tokenRateLimit,
      // Una porta: fuori dal registro dell'MCP da sola (`credentialDoor`), non dichiara nulla.
      config: { access: { kind: "public" }, credentialDoor: true },
      schema: { response: { 200: oauthTokenResponseSchema, 400: oauthTokenErrorSchema, 401: oauthTokenErrorSchema, 429: errorSchema } },
    },
    async (request, reply) => {
      void reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");
      const body = (request.body ?? {}) as Record<string, unknown>;
      const basic = /^Basic\s/i.test(request.headers.authorization ?? "");
      const creds = clientCredentials(request, body);
      try {
        const grantType = str(body.grant_type);
        if (grantType === "authorization_code") {
          const code = str(body.code);
          const redirectUri = str(body.redirect_uri);
          const codeVerifier = str(body.code_verifier);
          if (!code || !redirectUri || !codeVerifier) throw new OAuthError(400, "invalid_request", "code, redirect_uri and code_verifier are required");
          return await exchangeCode(app.db, creds, { code, redirectUri, codeVerifier });
        }
        if (grantType === "refresh_token") {
          const refresh = str(body.refresh_token);
          if (!refresh) throw new OAuthError(400, "invalid_request", "refresh_token is required");
          return await refreshTokens(app.db, creds, refresh);
        }
        throw new OAuthError(400, grantType ? "unsupported_grant_type" : "invalid_request", "grant_type must be authorization_code or refresh_token");
      } catch (error) {
        if (error instanceof OAuthError) return sendOAuthError(reply, error, basic);
        throw error;
      }
    },
  );

  app.post(
    "/revoke",
    {
      onRequest: tokenRateLimit,
      config: { access: { kind: "public" }, mcp: { exclude: "inbound" } },
      schema: { response: { 200: z.object({}), 400: oauthTokenErrorSchema, 401: oauthTokenErrorSchema, 429: errorSchema } },
    },
    async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const basic = /^Basic\s/i.test(request.headers.authorization ?? "");
      try {
        const token = str(body.token);
        if (!token) throw new OAuthError(400, "invalid_request", "token is required");
        await revokeToken(app.db, clientCredentials(request, body), token);
        return {};
      } catch (error) {
        if (error instanceof OAuthError) return sendOAuthError(reply, error, basic);
        throw error;
      }
    },
  );
}

const MANAGE: RouteAccess = { kind: "instance", permission: "oauth_apps.manage" };
const idParams = z.object({ id: z.uuid() });
const errors = { ...authErrorResponses, 400: roleRuleErrorSchema, 403: roleRuleErrorSchema, 404: roleRuleErrorSchema, 409: roleRuleErrorSchema };
const notFound = (reply: FastifyReply) => sendRoleRuleError(reply, new RoleRuleError(404, "not_found", "OAuth app not found"));

async function handle<T>(reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RoleRuleError) return sendRoleRuleError(reply, error);
    throw error;
  }
}

export async function oauthAppRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/oauth-apps",
    {
      config: { access: MANAGE, mcp: { action: "oauthApps.list", summary: "Elenca le app esterne OAuth registrate (URL di ritorno, progetti ammessi, persone collegate); mai il segreto.", effect: "read" } },
      schema: { response: { 200: oauthAppListSchema, ...errors } },
    },
    async () => ({ items: await listApps(app.db) }),
  );

  app.get(
    "/oauth-apps/:id",
    {
      config: { access: MANAGE, mcp: { action: "oauthApps.get", summary: "Il dettaglio di un'app esterna OAuth; mai il segreto.", effect: "read" } },
      schema: { params: idParams, response: { 200: oauthAppViewSchema, ...errors } },
    },
    async (request, reply) => (await getApp(app.db, request.params.id)) ?? notFound(reply),
  );

  app.post(
    "/oauth-apps",
    {
      config: { access: MANAGE, reauth: true },
      schema: { body: oauthAppCreateSchema, response: { 201: oauthAppCreatedSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => reply.code(201).send(await createApp(app.db, request.user!, request.body))),
  );

  // Gli URL di ritorno decidono dove arrivano i codici: riconferma.
  app.patch(
    "/oauth-apps/:id",
    {
      config: { access: MANAGE, reauth: true },
      schema: { params: idParams, body: oauthAppUpdateSchema, response: { 200: oauthAppViewSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => (await updateApp(app.db, request.user!, request.params.id, request.body)) ?? notFound(reply)),
  );

  app.post(
    "/oauth-apps/:id/secret",
    {
      config: { access: MANAGE, reauth: true },
      schema: { params: idParams, response: { 200: oauthAppSecretSchema, ...errors } },
    },
    async (request, reply) => {
      const clientSecret = await regenerateSecret(app.db, request.user!, request.params.id);
      return clientSecret ? { clientSecret } : notFound(reply);
    },
  );

  app.post(
    "/oauth-apps/:id/disable",
    {
      config: { access: MANAGE, mcp: { action: "oauthApps.disable", summary: "Disattiva un'app esterna OAuth: i suoi token smettono di funzionare finché non la riattivi.", effect: "destructive" } },
      schema: { params: idParams, response: { 200: oauthAppViewSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => (await setAppDisabled(app.db, request.user!, request.params.id, true)) ?? notFound(reply)),
  );

  app.post(
    "/oauth-apps/:id/enable",
    {
      config: { access: MANAGE, mcp: { action: "oauthApps.enable", summary: "Riattiva un'app esterna OAuth disattivata.", effect: "write" } },
      schema: { params: idParams, response: { 200: oauthAppViewSchema, ...errors } },
    },
    async (request, reply) => handle(reply, async () => (await setAppDisabled(app.db, request.user!, request.params.id, false)) ?? notFound(reply)),
  );

  app.post(
    "/oauth-apps/:id/revoke-all",
    {
      config: { access: MANAGE, reauth: true },
      schema: { params: idParams, response: { 200: oauthAppViewSchema, ...errors } },
    },
    async (request, reply) => (await revokeAllForApp(app.db, request.user!, request.params.id)) ?? notFound(reply),
  );
}

export async function oauthGrantRoutes(instance: FastifyInstance): Promise<void> {
  const app = instance.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/me/oauth-grants",
    {
      config: { access: { kind: "user" }, mcp: { action: "oauthGrants.list", summary: "Le app esterne collegate al tuo account, coi progetti in cui possono agire per te.", effect: "read" } },
      schema: { response: { 200: oauthGrantListSchema, ...authErrorResponses } },
    },
    async (request) => ({ items: await listGrants(app.db, request.user!) }),
  );

  app.delete(
    "/me/oauth-grants/:appId",
    {
      config: { access: { kind: "user" }, mcp: { action: "oauthGrants.revoke", summary: "Scollega un'app esterna dal tuo account: non potrà più agire per te.", effect: "destructive" } },
      schema: { params: z.object({ appId: z.uuid() }), response: { 204: z.null(), 404: errorSchema, ...authErrorResponses } },
    },
    async (request, reply) => {
      if (!(await revokeGrant(app.db, request.user!, request.params.appId))) return apiError(reply, 404, "not_found", "Connected app not found");
      return reply.code(204).send(null);
    },
  );
}

/**
 * `GET /oauth/authorize` (review della #226, rilievo 7): l'endpoint
 * d'autorizzazione VERO per le librerie OAuth, che mettono la query sul
 * percorso (`/oauth/authorize?client_id=…`). Rimanda (302) alla pagina del
 * consenso dell'app, `/#/oauth/authorize?<la stessa query>`, senza toccarla:
 * niente parse, niente ricodifica, così `redirect_uri` e `state` arrivano alla
 * pagina byte per byte. Caddy inoltra il percorso al server (`@backend`).
 */
export async function oauthAuthorizeRedirectRoutes(instance: FastifyInstance): Promise<void> {
  instance.get(
    "/oauth/authorize",
    { config: { access: { kind: "public" }, mcp: { exclude: "infra" } } },
    async (request, reply) => {
      const raw = request.raw.url ?? "";
      const at = raw.indexOf("?");
      const query = at >= 0 ? raw.slice(at + 1) : "";
      return reply.redirect(appPath({ to: "oauthAuthorize", rawQuery: query }), 302);
    },
  );
}
