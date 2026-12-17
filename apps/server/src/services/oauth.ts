import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  oauthAppProjects,
  oauthApps,
  oauthCodes,
  oauthGrants,
  oauthTokens,
  projects,
  users,
  type Db,
} from "@stubwise/db";
import {
  isAllowedRedirectUri,
  OAUTH_ACCESS_TTL_SECONDS,
  OAUTH_CODE_TTL_SECONDS,
  OAUTH_RATE_LIMIT_DEFAULT,
  OAUTH_RATE_LIMIT_MAX,
  OAUTH_REDIRECT_URIS_MAX,
  OAUTH_REFRESH_IDLE_DAYS,
  type OAuthAppView,
  type OAuthAuthorizeInfo,
  type OAuthAuthorizeParams,
  type OAuthGrantView,
} from "@stubwise/shared";
import { and, asc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { publishSecurityAlert } from "../auth/second-factor/alerts.js";
import { recordSecurityEvent } from "../auth/second-factor/security-events.js";
import { visibleProjectIds, isAllProjects, type ProjectScope } from "../auth/access.js";
import type { SessionUser } from "../auth/session.js";
import {
  generateOAuthValue,
  hashServerKey,
  OAUTH_ACCESS_PREFIX,
  OAUTH_CLIENT_ID_PREFIX,
  OAUTH_CLIENT_SECRET_PREFIX,
  OAUTH_CODE_PREFIX,
  OAUTH_REFRESH_PREFIX,
} from "../routes/shared.js";
import { recordChange } from "./change-log.js";
import { personName } from "./people.js";
import { RoleRuleError } from "./roles.js";

/**
 * «Accedi con Stubwise» (sviluppo prodotti, fetta 6; piano
 * `docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`;
 * `docs/invariants/oauth.md`). OAuth 2.0 authorization code + PKCE (S256), solo
 * client confidenziali. Tutto ciò che emette o consuma un codice o un token sta
 * QUI; le rotte (`routes/oauth.ts`) traducono soltanto.
 *
 * - Il codice nasce solo da una sessione COMPLETA del browser (il secondo
 *   fattore c'è già stato); il primo consenso chiede anche la riconferma (la
 *   rotta, `partialReauth`). Monouso, 2 minuti, legato ad app, URI e challenge,
 *   e si BRUCIA prima di guardare client, URI e verifier (lo stampo è
 *   `desktop-exchange`).
 * - Accesso 1 ora; refresh a rotazione, 30 giorni senza uso; il riuso di un
 *   refresh già usato revoca la famiglia intera (D6) e avvisa la persona.
 * - Solo hash nel DB; il segreto dell'app esce una volta.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = Pick<SessionUser, "id" | "email" | "instancePermissions">;

const sha256Base64Url = (value: string) => createHash("sha256").update(value).digest("base64url");
const DAY_MS = 86_400_000;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Un errore OAuth: `error` è quello dell'RFC, `status` lo stato HTTP. */
export class OAuthError extends Error {
  constructor(
    readonly status: 400 | 401,
    readonly error: "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "unauthorized_client",
    message: string,
  ) {
    super(message);
  }
}

/* ------------------------------------------------------------------ */
/* L'autorizzazione (pagina del consenso)                              */
/* ------------------------------------------------------------------ */

/**
 * Perché la pagina NON rimanda all'app (RFC 6749 §4.1.2.1): un `client_id`
 * ignoto, un'app disattivata o un `redirect_uri` non registrato. Un URI non
 * registrato non riceve mai niente, nemmeno l'errore.
 */
export type AuthorizeRejection = "invalid_client" | "invalid_redirect_uri" | "app_disabled";

interface AppRow {
  id: string;
  name: string;
  redirectUris: string[];
  disabledAt: Date | null;
}

async function appForAuthorize(db: Db | Tx, params: Pick<OAuthAuthorizeParams, "client_id" | "redirect_uri">): Promise<{ ok: true; app: AppRow } | { ok: false; reason: AuthorizeRejection }> {
  const [app] = await db
    .select({ id: oauthApps.id, name: oauthApps.name, redirectUris: oauthApps.redirectUris, disabledAt: oauthApps.disabledAt })
    .from(oauthApps)
    .where(eq(oauthApps.clientId, params.client_id));
  if (!app) return { ok: false, reason: "invalid_client" };
  // Confronto ESATTO (RFC 9700): niente prefissi, niente normalizzazioni.
  if (!app.redirectUris.includes(params.redirect_uri)) return { ok: false, reason: "invalid_redirect_uri" };
  if (app.disabledAt) return { ok: false, reason: "app_disabled" };
  return { ok: true, app };
}

/** I progetti dell'app che la persona vede davvero (D2: gli altri non si mostrano), con codice e nome. */
async function visibleAppProjects(db: Db | Tx, user: Actor, appId: string): Promise<{ id: string; code: string; name: string }[]> {
  const scope: ProjectScope = await visibleProjectIds(db as Db, user);
  const rows = await db
    .select({ id: projects.id, code: projects.code, name: projects.name })
    .from(oauthAppProjects)
    .innerJoin(projects, eq(projects.id, oauthAppProjects.projectId))
    .where(and(eq(oauthAppProjects.appId, appId), isNull(projects.archivedAt)))
    .orderBy(asc(projects.name));
  if (isAllProjects(scope)) return rows.filter((r) => !scope.archived.includes(r.id));
  const visible = new Set(scope);
  return rows.filter((r) => visible.has(r.id));
}

async function liveGrant(db: Db | Tx, appId: string, userId: string) {
  const [grant] = await db
    .select({ id: oauthGrants.id, projectIds: oauthGrants.projectIds })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.appId, appId), eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
  return grant ?? null;
}

/** La pagina del consenso: cosa chiede l'app, e se il consenso c'è già. */
export async function authorizeInfo(
  db: Db,
  user: Actor,
  params: OAuthAuthorizeParams,
): Promise<{ ok: true; info: OAuthAuthorizeInfo } | { ok: false; reason: AuthorizeRejection }> {
  const found = await appForAuthorize(db, params);
  if (!found.ok) return found;
  const shown = await visibleAppProjects(db, user, found.app.id);
  const grant = await liveGrant(db, found.app.id, user.id);
  const consented = new Set(grant?.projectIds ?? []);
  const newProjectIds = grant ? shown.filter((p) => !consented.has(p.id)).map((p) => p.id) : [];
  return {
    ok: true,
    info: {
      app: { id: found.app.id, name: found.app.name },
      redirectHost: new URL(params.redirect_uri).host,
      projects: shown,
      newProjectIds,
      consented: grant !== null && newProjectIds.length === 0,
    },
  };
}

/** L'URL di ritorno con i parametri (quelli già nell'URI registrato restano). */
function redirectWith(uri: string, values: Record<string, string>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(values)) url.searchParams.set(k, v);
  return url.toString();
}

/**
 * Il clic su «Consenti» o «Annulla». `needsReauth` dice alla rotta se deve
 * chiedere la riconferma PRIMA di chiamare `authorize` con `reauthDone`:
 * serve al primo consenso e quando l'app chiede progetti nuovi, mai dopo.
 */
export async function authorizeNeedsReauth(db: Db, user: Actor, params: OAuthAuthorizeParams): Promise<boolean> {
  const info = await authorizeInfo(db, user, params);
  return info.ok && !info.info.consented;
}

export async function authorize(
  db: Db,
  user: Actor,
  params: OAuthAuthorizeParams & { decision: "allow" | "deny" },
): Promise<{ ok: true; redirectTo: string } | { ok: false; reason: AuthorizeRejection }> {
  const found = await appForAuthorize(db, params);
  if (!found.ok) return found;
  if (params.decision === "deny") {
    return { ok: true, redirectTo: redirectWith(params.redirect_uri, { error: "access_denied", state: params.state }) };
  }
  const shown = await visibleAppProjects(db, user, found.app.id);
  const code = generateOAuthValue(OAUTH_CODE_PREFIX);
  await db.transaction(async (tx) => {
    // Il consenso: uno vivo per persona e app. Copre i progetti che la persona
    // ha VISTO adesso (D2), più quelli già consentiti prima.
    const grant = await liveGrant(tx, found.app.id, user.id);
    const projectIds = [...new Set([...(grant?.projectIds ?? []), ...shown.map((p) => p.id)])].sort();
    let grantId: string;
    let consentChanged = false;
    if (grant) {
      grantId = grant.id;
      if (projectIds.length !== grant.projectIds.length) {
        await tx.update(oauthGrants).set({ projectIds }).where(eq(oauthGrants.id, grant.id));
        consentChanged = true;
      }
    } else {
      const [created] = await tx.insert(oauthGrants).values({ appId: found.app.id, userId: user.id, projectIds }).returning({ id: oauthGrants.id });
      grantId = created!.id;
      consentChanged = true;
    }
    await tx.insert(oauthCodes).values({
      appId: found.app.id,
      userId: user.id,
      grantId,
      codeHash: hashServerKey(code),
      codeChallenge: params.code_challenge,
      redirectUri: params.redirect_uri,
      expiresAt: new Date(Date.now() + OAUTH_CODE_TTL_SECONDS * 1000),
    });
    if (consentChanged) {
      await recordSecurityEvent(tx, { kind: "oauth_consent", user, detail: found.app.name });
      // D7: l'avviso alla persona, fuori dalle preferenze.
      await publishSecurityAlert(tx, user.id, "oauth_app_connected", null);
    }
  });
  return { ok: true, redirectTo: redirectWith(params.redirect_uri, { code, state: params.state }) };
}

/* ------------------------------------------------------------------ */
/* L'endpoint dei token                                                */
/* ------------------------------------------------------------------ */

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** L'app di un client autenticato (segreto giusto, app attiva), o `invalid_client`. */
async function authenticateClient(db: Db | Tx, creds: ClientCredentials | null): Promise<{ id: string; name: string }> {
  if (!creds || !creds.clientId.startsWith(OAUTH_CLIENT_ID_PREFIX)) throw new OAuthError(401, "invalid_client", "Client authentication failed");
  const [app] = await db
    .select({ id: oauthApps.id, name: oauthApps.name, secretHash: oauthApps.secretHash, disabledAt: oauthApps.disabledAt })
    .from(oauthApps)
    .where(eq(oauthApps.clientId, creds.clientId));
  if (!app || app.disabledAt || !safeEqual(hashServerKey(creds.clientSecret), app.secretHash)) {
    throw new OAuthError(401, "invalid_client", "Client authentication failed");
  }
  return { id: app.id, name: app.name };
}

export interface TokenPair {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
}

async function issuePair(tx: Tx, grantId: string, familyId: string): Promise<TokenPair> {
  const access = generateOAuthValue(OAUTH_ACCESS_PREFIX);
  const refresh = generateOAuthValue(OAUTH_REFRESH_PREFIX);
  await tx.insert(oauthTokens).values([
    { grantId, familyId, kind: "access", tokenHash: hashServerKey(access), expiresAt: new Date(Date.now() + OAUTH_ACCESS_TTL_SECONDS * 1000) },
    { grantId, familyId, kind: "refresh", tokenHash: hashServerKey(refresh), expiresAt: new Date(Date.now() + OAUTH_REFRESH_IDLE_DAYS * DAY_MS) },
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: OAUTH_ACCESS_TTL_SECONDS, refresh_token: refresh };
}

/** Il consenso è vivo, l'app attiva, la persona attiva (mai Claude né una chiave)? */
async function grantUsable(db: Db | Tx, grantId: string, appId: string): Promise<{ userId: string; email: string } | null> {
  const [row] = await db
    .select({ userId: users.id, email: users.email })
    .from(oauthGrants)
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .innerJoin(oauthApps, eq(oauthApps.id, oauthGrants.appId))
    .where(
      and(
        eq(oauthGrants.id, grantId),
        eq(oauthGrants.appId, appId),
        isNull(oauthGrants.revokedAt),
        isNull(oauthApps.disabledAt),
        isNull(users.deactivatedAt),
        eq(users.isAgent, false),
        eq(users.isApiKey, false),
      ),
    );
  return row ?? null;
}

/** `grant_type=authorization_code`: codice + verifier → accesso e refresh, una famiglia nuova. */
export async function exchangeCode(
  db: Db,
  creds: ClientCredentials | null,
  input: { code: string; redirectUri: string; codeVerifier: string },
): Promise<TokenPair> {
  const app = await authenticateClient(db, creds);
  // Pulizia senza poller, come `desktop-exchange`.
  await db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, sql`now() - interval '1 day'`));
  // Il codice si CONSUMA prima di guardare app, URI e verifier: un tentativo
  // sbagliato lo brucia, e non se ne fa un secondo.
  const [code] = await db
    .update(oauthCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(oauthCodes.codeHash, hashServerKey(input.code)), isNull(oauthCodes.usedAt), gt(oauthCodes.expiresAt, sql`now()`)))
    .returning();
  const invalid = () => new OAuthError(400, "invalid_grant", "The authorization code is not valid");
  if (!code) throw invalid();
  if (code.appId !== app.id || code.redirectUri !== input.redirectUri) throw invalid();
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier) || !safeEqual(sha256Base64Url(input.codeVerifier), code.codeChallenge)) throw invalid();
  if (!(await grantUsable(db, code.grantId, app.id))) throw invalid();
  return db.transaction(async (tx) => {
    await tx.delete(oauthCodes).where(eq(oauthCodes.id, code.id));
    return issuePair(tx, code.grantId, randomUUID());
  });
}

/** `grant_type=refresh_token`: rotazione; il riuso revoca la famiglia (D6). */
export async function refreshTokens(db: Db, creds: ClientCredentials | null, refreshToken: string): Promise<TokenPair> {
  const app = await authenticateClient(db, creds);
  const invalid = () => new OAuthError(400, "invalid_grant", "The refresh token is not valid");
  if (!refreshToken.startsWith(OAUTH_REFRESH_PREFIX)) throw invalid();
  const [row] = await db
    .select({ id: oauthTokens.id, grantId: oauthTokens.grantId, familyId: oauthTokens.familyId, usedAt: oauthTokens.usedAt, revokedAt: oauthTokens.revokedAt, expiresAt: oauthTokens.expiresAt, appId: oauthGrants.appId })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .where(and(eq(oauthTokens.tokenHash, hashServerKey(refreshToken)), eq(oauthTokens.kind, "refresh")));
  if (!row || row.appId !== app.id || row.revokedAt) throw invalid();
  const reuse = async () => {
    const holder = await grantUsable(db, row.grantId, app.id);
    await db.update(oauthTokens).set({ revokedAt: new Date() }).where(and(eq(oauthTokens.familyId, row.familyId), isNull(oauthTokens.revokedAt)));
    if (holder) {
      const user = { id: holder.userId, email: holder.email };
      await recordSecurityEvent(db, { kind: "oauth_refresh_reuse", user, detail: app.name });
      await publishSecurityAlert(db, user.id, "oauth_refresh_reuse", null);
    }
    return invalid();
  };
  if (row.usedAt) throw await reuse();
  if (row.expiresAt.getTime() <= Date.now()) throw invalid();
  // Rotazione e revoca SERIALIZZATE sul consenso (review della #226, rilievo 4):
  // il consenso si blocca `FOR UPDATE` (le revoche lo bloccano anch'esse, prima
  // dei token), poi l'UPDATE guardato consuma il refresh, poi si ricontrolla
  // tutto prima di emettere. Una revoca a metà non lascia un token nuovo vivo.
  const outcome = await db.transaction(async (tx) => {
    const [grant] = await tx.select({ revokedAt: oauthGrants.revokedAt }).from(oauthGrants).where(eq(oauthGrants.id, row.grantId)).for("update");
    if (!grant || grant.revokedAt) return "invalid" as const;
    // Due rinnovi in parallelo con lo stesso refresh: uno solo passa, l'altro è un riuso.
    const [used] = await tx
      .update(oauthTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.usedAt), isNull(oauthTokens.revokedAt)))
      .returning({ id: oauthTokens.id });
    if (!used) return "reuse" as const;
    if (!(await grantUsable(tx, row.grantId, app.id))) return "invalid" as const;
    // L'accesso vecchio della famiglia smette: ne vale uno per volta.
    await tx.update(oauthTokens).set({ revokedAt: new Date() }).where(and(eq(oauthTokens.familyId, row.familyId), eq(oauthTokens.kind, "access"), isNull(oauthTokens.revokedAt)));
    return issuePair(tx, row.grantId, row.familyId);
  });
  if (outcome === "invalid") throw invalid();
  if (outcome === "reuse") throw await reuse();
  return outcome;
}

/** RFC 7009: revoca un accesso (solo lui) o un refresh (la famiglia). Un token ignoto non è un errore. */
export async function revokeToken(db: Db, creds: ClientCredentials | null, token: string): Promise<void> {
  const app = await authenticateClient(db, creds);
  const [row] = await db
    .select({ id: oauthTokens.id, kind: oauthTokens.kind, familyId: oauthTokens.familyId, grantId: oauthTokens.grantId, appId: oauthGrants.appId })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .where(eq(oauthTokens.tokenHash, hashServerKey(token)));
  if (!row || row.appId !== app.id) return;
  const target = row.kind === "refresh" ? eq(oauthTokens.familyId, row.familyId) : eq(oauthTokens.id, row.id);
  await db.transaction(async (tx) => {
    // Lo stesso ordine della rotazione: prima il consenso, poi i token.
    await tx.select({ id: oauthGrants.id }).from(oauthGrants).where(eq(oauthGrants.id, row.grantId)).for("update");
    await tx.update(oauthTokens).set({ revokedAt: new Date() }).where(and(target, isNull(oauthTokens.revokedAt)));
  });
}

/* ------------------------------------------------------------------ */
/* Revoche dalla sicurezza e dalla persona                             */
/* ------------------------------------------------------------------ */

export { revokeUserOAuthTokens } from "./oauth-revoke.js";

async function revokeGrantRows(tx: Tx, grantIds: readonly string[]): Promise<void> {
  if (grantIds.length === 0) return;
  // Prima il consenso (`FOR UPDATE`), poi i token: lo stesso ordine della rotazione.
  await tx.select({ id: oauthGrants.id }).from(oauthGrants).where(inArray(oauthGrants.id, [...grantIds])).for("update");
  await tx.update(oauthGrants).set({ revokedAt: new Date() }).where(and(inArray(oauthGrants.id, [...grantIds]), isNull(oauthGrants.revokedAt)));
  await tx.update(oauthTokens).set({ revokedAt: new Date() }).where(and(inArray(oauthTokens.grantId, [...grantIds]), isNull(oauthTokens.revokedAt)));
  await tx.delete(oauthCodes).where(inArray(oauthCodes.grantId, [...grantIds]));
}

/** Le app collegate della persona, coi progetti consentiti che vede ancora. */
export async function listGrants(db: Db, user: Actor): Promise<OAuthGrantView[]> {
  const rows = await db
    .select({ grantId: oauthGrants.id, appId: oauthApps.id, appName: oauthApps.name, projectIds: oauthGrants.projectIds, createdAt: oauthGrants.createdAt })
    .from(oauthGrants)
    .innerJoin(oauthApps, eq(oauthApps.id, oauthGrants.appId))
    .where(and(eq(oauthGrants.userId, user.id), isNull(oauthGrants.revokedAt)))
    .orderBy(asc(oauthApps.name));
  if (rows.length === 0) return [];
  const scope = await visibleProjectIds(db, user);
  const allIds = [...new Set(rows.flatMap((r) => r.projectIds))];
  const names = allIds.length === 0 ? [] : await db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(and(inArray(projects.id, allIds), isNull(projects.archivedAt)));
  const visible = (id: string) => (isAllProjects(scope) ? !scope.archived.includes(id) : scope.includes(id));
  const lastUsed = await db
    .select({ grantId: oauthTokens.grantId, at: sql<Date | null>`max(${oauthTokens.lastUsedAt})` })
    .from(oauthTokens)
    .where(inArray(oauthTokens.grantId, rows.map((r) => r.grantId)))
    .groupBy(oauthTokens.grantId);
  const lastUsedOf = new Map(lastUsed.map((r) => [r.grantId, r.at]));
  return rows.map((r) => {
    const at = lastUsedOf.get(r.grantId);
    return {
      app: { id: r.appId, name: r.appName },
      projects: names.filter((p) => r.projectIds.includes(p.id) && visible(p.id)).sort((x, y) => x.name.localeCompare(y.name)),
      createdAt: r.createdAt.toISOString(),
      lastUsedAt: at ? new Date(at).toISOString() : null,
    };
  });
}

/** «Scollega»: consenso e token revocati. `false` se non c'era un consenso vivo (404). */
export async function revokeGrant(db: Db, user: Actor, appId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const grant = await liveGrant(tx, appId, user.id);
    if (!grant) return false;
    const [app] = await tx.select({ name: oauthApps.name }).from(oauthApps).where(eq(oauthApps.id, appId));
    await revokeGrantRows(tx, [grant.id]);
    await recordSecurityEvent(tx, { kind: "oauth_revoked", user, detail: app?.name ?? null });
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* L'amministrazione delle app (`oauth_apps.manage`)                   */
/* ------------------------------------------------------------------ */

async function appViews(db: Db | Tx, where?: ReturnType<typeof eq>): Promise<OAuthAppView[]> {
  const rows = await db
    .select({
      id: oauthApps.id,
      name: oauthApps.name,
      clientId: oauthApps.clientId,
      redirectUris: oauthApps.redirectUris,
      rateLimitPerMinute: oauthApps.rateLimitPerMinute,
      disabledAt: oauthApps.disabledAt,
      secretRotatedAt: oauthApps.secretRotatedAt,
      createdAt: oauthApps.createdAt,
      creatorId: users.id,
      creatorEmail: users.email,
      creatorName: users.displayName,
    })
    .from(oauthApps)
    .leftJoin(users, eq(users.id, oauthApps.createdByUserId))
    .where(where)
    .orderBy(asc(oauthApps.name), asc(oauthApps.id));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const projectRows = await db
    .select({ appId: oauthAppProjects.appId, id: projects.id, code: projects.code, name: projects.name })
    .from(oauthAppProjects)
    .innerJoin(projects, eq(projects.id, oauthAppProjects.projectId))
    .where(inArray(oauthAppProjects.appId, ids))
    .orderBy(asc(projects.name));
  const counts = await db
    .select({ appId: oauthGrants.appId, n: sql<number>`count(*)::int` })
    .from(oauthGrants)
    .where(and(inArray(oauthGrants.appId, ids), isNull(oauthGrants.revokedAt)))
    .groupBy(oauthGrants.appId);
  const countOf = new Map(counts.map((c) => [c.appId, c.n]));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    clientId: r.clientId,
    redirectUris: r.redirectUris,
    projects: projectRows.filter((p) => p.appId === r.id).map((p) => ({ id: p.id, code: p.code, name: p.name })),
    rateLimitPerMinute: r.rateLimitPerMinute,
    disabledAt: r.disabledAt?.toISOString() ?? null,
    secretRotatedAt: r.secretRotatedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    createdBy: r.creatorId && r.creatorEmail ? { id: r.creatorId, name: personName({ email: r.creatorEmail, displayName: r.creatorName }) } : null,
    connectedCount: countOf.get(r.id) ?? 0,
  }));
}

export const listApps = (db: Db): Promise<OAuthAppView[]> => appViews(db);

export async function getApp(db: Db | Tx, id: string): Promise<OAuthAppView | null> {
  return (await appViews(db, eq(oauthApps.id, id)))[0] ?? null;
}

function assertRedirectUris(uris: readonly string[]): string[] {
  const unique = [...new Set(uris.map((u) => u.trim()).filter(Boolean))];
  if (unique.length === 0 || unique.length > OAUTH_REDIRECT_URIS_MAX || unique.some((u) => !isAllowedRedirectUri(u))) {
    throw new RoleRuleError(400, "invalid_redirect_uri", "Give 1 to 5 return addresses: https, or http only on localhost, without a fragment");
  }
  return unique;
}

/** Le regole che lo schema lascia al servizio (rilievo 8): nome, progetti, tetto. */
function assertAppFields(input: { name?: string; projectIds?: readonly string[]; rateLimitPerMinute?: number }): void {
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 1 || name.length > 80) throw new RoleRuleError(400, "invalid_name", "The name must be 1 to 80 characters");
  }
  if (input.projectIds !== undefined && input.projectIds.length === 0) throw new RoleRuleError(400, "empty_projects", "Choose at least one project");
  if (input.rateLimitPerMinute !== undefined && (input.rateLimitPerMinute < 1 || input.rateLimitPerMinute > OAUTH_RATE_LIMIT_MAX)) {
    throw new RoleRuleError(400, "invalid_rate_limit", `The limit must be 1 to ${OAUTH_RATE_LIMIT_MAX} requests a minute`);
  }
}

/** I progetti di un'app: esistenti e aperti (404 `not_found` altrimenti). */
async function assertProjects(db: Db | Tx, projectIds: readonly string[]): Promise<string[]> {
  const unique = [...new Set(projectIds)];
  const found = await db.select({ id: projects.id }).from(projects).where(and(inArray(projects.id, unique), isNull(projects.archivedAt)));
  if (found.length !== unique.length) throw new RoleRuleError(404, "not_found", "Project not found");
  return unique;
}

const appObject = (app: { id: string; name: string }) => ({ type: "oauth_app", id: app.id, label: app.name });

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } }).cause;
  return (error as { code?: string }).code === "23505" || cause?.code === "23505";
}

export async function createApp(
  db: Db,
  actor: Actor,
  input: { name: string; redirectUris: string[]; projectIds: string[]; rateLimitPerMinute?: number },
): Promise<{ app: OAuthAppView; clientSecret: string }> {
  assertAppFields(input);
  const redirectUris = assertRedirectUris(input.redirectUris);
  const clientSecret = generateOAuthValue(OAUTH_CLIENT_SECRET_PREFIX);
  try {
    return await db.transaction(async (tx) => {
      const projectIds = await assertProjects(tx, input.projectIds);
      const [row] = await tx
        .insert(oauthApps)
        .values({
          name: input.name.trim(),
          clientId: generateOAuthValue(OAUTH_CLIENT_ID_PREFIX),
          secretHash: hashServerKey(clientSecret),
          redirectUris,
          rateLimitPerMinute: input.rateLimitPerMinute ?? OAUTH_RATE_LIMIT_DEFAULT,
          createdByUserId: actor.id,
        })
        .returning({ id: oauthApps.id, name: oauthApps.name });
      await tx.insert(oauthAppProjects).values(projectIds.map((projectId) => ({ appId: row!.id, projectId })));
      await recordChange(tx, {
        type: "oauth_app.created",
        actor,
        projectId: null,
        data: { object: appObject(row!), params: { redirectUris: redirectUris.join(" "), projects: String(projectIds.length) } },
      });
      return { app: (await getApp(tx, row!.id))!, clientSecret };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new RoleRuleError(409, "name_taken", "An active app with this name already exists");
    throw error;
  }
}

export async function updateApp(
  db: Db,
  actor: Actor,
  id: string,
  patch: { name?: string; redirectUris?: string[]; projectIds?: string[]; rateLimitPerMinute?: number },
): Promise<OAuthAppView | null> {
  assertAppFields(patch);
  const redirectUris = patch.redirectUris ? assertRedirectUris(patch.redirectUris) : undefined;
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx.select({ id: oauthApps.id, name: oauthApps.name }).from(oauthApps).where(eq(oauthApps.id, id)).for("update");
      if (!current) return null;
      const set: Partial<typeof oauthApps.$inferInsert> = {};
      if (patch.name !== undefined) set.name = patch.name.trim();
      if (redirectUris) set.redirectUris = redirectUris;
      if (patch.rateLimitPerMinute !== undefined) set.rateLimitPerMinute = patch.rateLimitPerMinute;
      if (Object.keys(set).length > 0) await tx.update(oauthApps).set(set).where(eq(oauthApps.id, id));
      if (patch.projectIds) {
        // Togliere un progetto vale SUBITO (lo scope si rilegge a ogni richiesta);
        // aggiungerne uno chiede un nuovo consenso (non è nei consentiti).
        const projectIds = await assertProjects(tx, patch.projectIds);
        await tx.delete(oauthAppProjects).where(eq(oauthAppProjects.appId, id));
        await tx.insert(oauthAppProjects).values(projectIds.map((projectId) => ({ appId: id, projectId })));
      }
      await recordChange(tx, { type: "oauth_app.updated", actor, projectId: null, data: { object: appObject({ id, name: set.name ?? current.name }) } });
      return getApp(tx, id);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new RoleRuleError(409, "name_taken", "An active app with this name already exists");
    throw error;
  }
}

/** Rigenera il segreto: il vecchio smette subito. `null` = app inesistente. */
export async function regenerateSecret(db: Db, actor: Actor, id: string): Promise<string | null> {
  const clientSecret = generateOAuthValue(OAUTH_CLIENT_SECRET_PREFIX);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(oauthApps)
      .set({ secretHash: hashServerKey(clientSecret), secretRotatedAt: new Date() })
      .where(eq(oauthApps.id, id))
      .returning({ id: oauthApps.id, name: oauthApps.name });
    if (!row) return null;
    await recordChange(tx, { type: "oauth_app.secret_regenerated", actor, projectId: null, data: { object: appObject(row) } });
    return clientSecret;
  });
}

/** Disattiva o riattiva: disattivata, i suoi token sono rifiutati (non revocati). */
export async function setAppDisabled(db: Db, actor: Actor, id: string, disabled: boolean): Promise<OAuthAppView | null> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .update(oauthApps)
        .set({ disabledAt: disabled ? new Date() : null })
        .where(eq(oauthApps.id, id))
        .returning({ id: oauthApps.id, name: oauthApps.name });
      if (!row) return null;
      await recordChange(tx, { type: disabled ? "oauth_app.disabled" : "oauth_app.enabled", actor, projectId: null, data: { object: appObject(row) } });
      return getApp(tx, id);
    });
  } catch (error) {
    // Riattivarne una col nome di un'altra attiva.
    if (isUniqueViolation(error)) throw new RoleRuleError(409, "name_taken", "An active app with this name already exists");
    throw error;
  }
}

/** «Revoca per tutti»: consensi e token di tutti; ognuno rientra e riconsente. */
export async function revokeAllForApp(db: Db, actor: Actor, id: string): Promise<OAuthAppView | null> {
  return db.transaction(async (tx) => {
    const [app] = await tx.select({ id: oauthApps.id, name: oauthApps.name }).from(oauthApps).where(eq(oauthApps.id, id));
    if (!app) return null;
    const grants = await tx
      .select({ id: oauthGrants.id, userId: oauthGrants.userId, email: users.email })
      .from(oauthGrants)
      .innerJoin(users, eq(users.id, oauthGrants.userId))
      .where(and(eq(oauthGrants.appId, id), isNull(oauthGrants.revokedAt)));
    await revokeGrantRows(tx, grants.map((g) => g.id));
    for (const g of grants) {
      await recordSecurityEvent(tx, { kind: "oauth_revoked", user: { id: g.userId, email: g.email }, actor: { id: actor.id, email: actor.email }, detail: app.name });
    }
    await recordChange(tx, { type: "oauth_app.tokens_revoked", actor, projectId: null, data: { object: appObject(app) } });
    return getApp(tx, id);
  });
}
