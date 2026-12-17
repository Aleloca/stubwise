import { z } from "zod";

/**
 * «Accedi con Stubwise» (sviluppo prodotti, fetta 6, 17 dic 2026; piano
 * `docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`). OAuth 2.0
 * authorization code + PKCE (S256) per le app esterne CONFIDENZIALI. Il
 * segreto di un'app esce UNA volta (creazione, rigenerazione); il token
 * agisce come la persona, solo nei progetti dell'app che lei ha consentito.
 */

export const OAUTH_ACCESS_TTL_SECONDS = 3600;
/** Il refresh scade dopo 30 giorni SENZA uso: ogni uso ne emette uno nuovo con 30 giorni davanti. */
export const OAUTH_REFRESH_IDLE_DAYS = 30;
export const OAUTH_CODE_TTL_SECONDS = 120;
export const OAUTH_REDIRECT_URIS_MAX = 5;
export const OAUTH_RATE_LIMIT_DEFAULT = 600;
export const OAUTH_RATE_LIMIT_MAX = 6000;

const refSchema = z.object({ id: z.uuid(), name: z.string() });

/** Un URL di ritorno (D5): https, o http solo verso il proprio computer; niente frammento né credenziali. */
export const oauthRedirectUriSchema = z
  .string()
  .max(2000)
  .refine((value) => isAllowedRedirectUri(value), { message: "redirect URI must be https (or http on localhost), without fragment or credentials" });

export function isAllowedRedirectUri(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash !== "" || value.includes("#") || url.username !== "" || url.password !== "") return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

/** I parametri di una richiesta d'autorizzazione (RFC 6749 §4.1.1, RFC 7636). */
export const oauthAuthorizeParamsSchema = z.object({
  client_id: z.string().min(1).max(100),
  redirect_uri: z.string().min(1).max(2000),
  response_type: z.literal("code"),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  code_challenge_method: z.literal("S256"),
  state: z.string().min(1).max(500),
});
export type OAuthAuthorizeParams = z.infer<typeof oauthAuthorizeParamsSchema>;

/** Ciò che la pagina del consenso mostra: solo i progetti che la persona vede davvero (D2). */
export const oauthAuthorizeInfoSchema = z.object({
  app: refSchema,
  /** L'host del `redirect_uri`: «tornerai su …». */
  redirectHost: z.string(),
  projects: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })),
  /** I progetti che il consenso già dato NON copre (evidenziati); vuoto se `consented`. */
  newProjectIds: z.array(z.uuid()).default([]),
  /** Il consenso c'è già e copre tutto: la pagina rimanda subito, senza riconferma. */
  consented: z.boolean(),
});
export type OAuthAuthorizeInfo = z.infer<typeof oauthAuthorizeInfoSchema>;

export const oauthAuthorizeBodySchema = oauthAuthorizeParamsSchema.extend({
  decision: z.enum(["allow", "deny"]),
});
export type OAuthAuthorizeBody = z.infer<typeof oauthAuthorizeBodySchema>;
export const oauthAuthorizeResponseSchema = z.object({ redirectTo: z.string() });
export type OAuthAuthorizeResponse = z.infer<typeof oauthAuthorizeResponseSchema>;

/** La risposta dell'endpoint dei token (RFC 6749 §5.1). */
export const oauthTokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int(),
  refresh_token: z.string(),
});
/** Un errore dell'endpoint dei token: la coppia RFC e la coppia di Stubwise (D9). */
export const oauthTokenErrorSchema = z.object({
  error: z.string(),
  error_description: z.string(),
  code: z.string(),
  message: z.string(),
});

/** Un'app nell'amministrazione: mai il segreto né il suo hash. */
export const oauthAppViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  clientId: z.string(),
  redirectUris: z.array(z.string()),
  projects: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })),
  rateLimitPerMinute: z.number().int(),
  disabledAt: z.iso.datetime().nullable().default(null),
  secretRotatedAt: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
  createdBy: refSchema.nullable().default(null),
  /** Le persone con un consenso vivo. */
  connectedCount: z.number().int().min(0).default(0),
});
export type OAuthAppView = z.infer<typeof oauthAppViewSchema>;

/**
 * Il corpo di creazione e modifica: lo schema lascia passare, le REGOLE le
 * controlla il servizio coi loro codici (`invalid_name`,
 * `invalid_redirect_uri`, `empty_projects`, `invalid_rate_limit`), così la UI
 * li dice uno per uno invece di un `FST_ERR_VALIDATION` generico (review della
 * #226, rilievo 8). Restano solo i tetti di forma.
 */
export const oauthAppCreateSchema = z.object({
  name: z.string().max(500),
  redirectUris: z.array(z.string().max(2000)).max(50),
  projectIds: z.array(z.uuid()).max(500),
  rateLimitPerMinute: z.number().int().optional(),
});
export type OAuthAppCreateInput = z.input<typeof oauthAppCreateSchema>;
export const oauthAppUpdateSchema = oauthAppCreateSchema.partial();
export type OAuthAppUpdateInput = z.input<typeof oauthAppUpdateSchema>;
export const oauthAppListSchema = z.object({ items: z.array(oauthAppViewSchema) });
export type OAuthAppList = z.infer<typeof oauthAppListSchema>;
/** Il segreto, UNA volta: alla creazione e alla rigenerazione. */
export const oauthAppCreatedSchema = z.object({ app: oauthAppViewSchema, clientSecret: z.string() });
export type OAuthAppCreated = z.infer<typeof oauthAppCreatedSchema>;
export const oauthAppSecretSchema = z.object({ clientSecret: z.string() });
export type OAuthAppSecret = z.infer<typeof oauthAppSecretSchema>;

/** Un'app collegata della persona (Preferenze → App collegate). */
export const oauthGrantViewSchema = z.object({
  app: refSchema,
  projects: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable().default(null),
});
export type OAuthGrantView = z.infer<typeof oauthGrantViewSchema>;
export const oauthGrantListSchema = z.object({ items: z.array(oauthGrantViewSchema) });
export type OAuthGrantList = z.infer<typeof oauthGrantListSchema>;
