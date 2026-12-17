import { isAllowedRedirectUri, OAUTH_RATE_LIMIT_DEFAULT, OAUTH_RATE_LIMIT_MAX, OAUTH_REDIRECT_URIS_MAX } from "@stubwise/shared";
import { hasFreshReauth } from "../auth/reauth";
import { forgetSecret, storeSecret } from "../admin/secrets";
import { canI, nameOf, refuse } from "../admin/common";
import type { AdminRefusal } from "../admin/types";
import { recordChange } from "../changelog/index";
import { gate, now, state, visibleProjectIds } from "../store";
import { writer } from "../writer";
import { reauthRefusal } from "./common";
import type { OAuthAppRecord, OAuthGrantRecord } from "./state";
import type { InstanceResult } from "./types";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6; piano
// `docs/plans/2026-12-17-sviluppo-prodotti-6-accedi-plan.md`) nel prototipo.
// Le regole del server, in piccolo:
// - le app le gestisce chi ha `oauth_apps.manage` (il full admin); creare,
//   modificare, rigenerare il segreto e «revoca per tutti» chiedono la
//   riconferma; il segreto (`stw_ocs_…`) esce UNA volta;
// - le app non si eliminano: si disattivano;
// - la persona vede le sue app collegate (solo i progetti che vede) e le scollega;
// - la pagina del consenso mostra SOLO i progetti dell'app che la persona vede;
//   il primo consenso (o uno con progetti nuovi) chiede la riconferma, i
//   successivi no.

const MANAGE = "oauth_apps.manage";
const NAME_MAX = 80;

/** Un'app come la vede l'amministrazione: mai il segreto. */
export interface OAuthAppView {
  id: string;
  name: string;
  clientId: string;
  redirectUris: string[];
  projects: { id: string; code: string; name: string }[];
  rateLimitPerMinute: number;
  disabledAt: string | null;
  secretRotatedAt: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  connectedCount: number;
}

export interface OAuthAppInput {
  name: string;
  redirectUris: string[];
  projectIds: string[];
  rateLimitPerMinute?: number;
}

/** Un'app collegata della persona. */
export interface OAuthGrantView {
  app: { id: string; name: string };
  projects: { id: string; code: string; name: string }[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface OAuthAuthorizeParams {
  client_id: string;
  redirect_uri: string;
  response_type: "code";
  code_challenge: string;
  code_challenge_method: "S256";
  state: string;
}

export interface OAuthAuthorizeInfo {
  app: { id: string; name: string };
  redirectHost: string;
  projects: { id: string; code: string; name: string }[];
  newProjectIds: string[];
  consented: boolean;
}

/** Perché la pagina NON rimanda all'app: client ignoto, indirizzo non registrato, app disattivata. */
export type OAuthAuthorizeRejection = "invalid_client" | "invalid_redirect_uri" | "app_disabled";
export type OAuthAuthorizeResult<T extends object> = ({ ok: true } & T) | { ok: false; error: OAuthAuthorizeRejection | "reauth_required" };

const apps = (): OAuthAppRecord[] => state.instance.oauthApps;
const grants = (): OAuthGrantRecord[] => state.instance.oauthGrants;
let counter = 0;

const projectRef = (id: string) => {
  const p = state.projects.find((x) => x.id === id);
  return p ? { id: p.id, code: p.code, name: p.name } : null;
};

function viewOf(a: OAuthAppRecord): OAuthAppView {
  return {
    id: a.id,
    name: a.name,
    clientId: a.clientId,
    redirectUris: [...a.redirectUris],
    projects: a.projectIds.flatMap((id) => projectRef(id) ?? []).sort((x, y) => x.name.localeCompare(y.name)),
    rateLimitPerMinute: a.rateLimitPerMinute,
    disabledAt: a.disabledAt,
    secretRotatedAt: a.secretRotatedAt,
    createdAt: a.createdAt,
    createdBy: a.createdById ? { id: a.createdById, name: nameOf(a.createdById) ?? a.createdById } : null,
    connectedCount: grants().filter((g) => g.appId === a.id && g.revokedAt === null).length,
  };
}

const record = (me: string, verb: string, a: OAuthAppRecord, params: Record<string, string> = {}) =>
  recordChange({ kind: `oauth_app.${verb}`, actorId: me, projectId: null, object: { type: "oauth_app", id: a.id, label: a.name }, params });

function invalidOf(input: Partial<OAuthAppInput>, selfId?: string): string | null {
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > NAME_MAX) return "invalid_name";
    if (apps().some((a) => a.id !== selfId && a.disabledAt === null && a.name.trim().toLowerCase() === name.toLowerCase())) return "name_taken";
  }
  if (input.redirectUris !== undefined) {
    if (input.redirectUris.length === 0 || input.redirectUris.length > OAUTH_REDIRECT_URIS_MAX) return "invalid_redirect_uri";
    if (input.redirectUris.some((u) => !isAllowedRedirectUri(u))) return "invalid_redirect_uri";
  }
  if (input.projectIds !== undefined) {
    if (input.projectIds.length === 0) return "empty_projects";
    if (input.projectIds.some((id) => !state.projects.some((p) => p.id === id))) return "not_found";
  }
  if (input.rateLimitPerMinute !== undefined && (input.rateLimitPerMinute < 1 || input.rateLimitPerMinute > OAUTH_RATE_LIMIT_MAX)) return "invalid_rate_limit";
  return null;
}

function managed(me: string, id: string): OAuthAppRecord | AdminRefusal {
  if (!canI(me, MANAGE)) return refuse.forbidden();
  return apps().find((a) => a.id === id) ?? refuse.notFound();
}
const isRefusal = (x: OAuthAppRecord | AdminRefusal): x is AdminRefusal => "ok" in x;

// --- l'amministrazione -----------------------------------------------------------

export async function listOAuthApps(): Promise<OAuthAppView[]> {
  const me = await gate("instance.listOAuthApps");
  if (!canI(me, MANAGE)) return [];
  return apps()
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(viewOf);
}

export async function createOAuthApp(input: OAuthAppInput): Promise<InstanceResult<{ app: OAuthAppView; clientSecret: string }>> {
  const me = await writer("instance.createOAuthApp");
  if (!canI(me, MANAGE)) return refuse.forbidden();
  const bad = invalidOf(input);
  if (bad) return bad === "not_found" ? refuse.notFound() : refuse.invalid(bad);
  const reauth = reauthRefusal(me, "instance.createOAuthApp");
  if (reauth) return reauth;
  const n = ++counter;
  const id = `oauth-app-${n}-${Date.parse(now())}`;
  const secret = storeSecret("oauth_app", id);
  const a: OAuthAppRecord = {
    id,
    name: input.name.trim(),
    clientId: `stw_oci_${n}${Date.parse(now()).toString(16)}`,
    redirectUris: [...new Set(input.redirectUris)],
    projectIds: [...new Set(input.projectIds)],
    rateLimitPerMinute: input.rateLimitPerMinute ?? OAUTH_RATE_LIMIT_DEFAULT,
    disabledAt: null,
    secretRotatedAt: null,
    createdAt: now(),
    createdById: me,
    secretId: secret.id,
  };
  apps().push(a);
  record(me, "created", a, { redirectUris: a.redirectUris.join(" "), projects: String(a.projectIds.length) });
  return { ok: true, app: viewOf(a), clientSecret: secret.value };
}

export async function updateOAuthApp(id: string, patch: Partial<OAuthAppInput>): Promise<InstanceResult<{ app: OAuthAppView }>> {
  const me = await writer("instance.updateOAuthApp");
  const a = managed(me, id);
  if (isRefusal(a)) return a;
  const bad = invalidOf(patch, a.id);
  if (bad) return bad === "not_found" ? refuse.notFound() : refuse.invalid(bad);
  const reauth = reauthRefusal(me, "instance.updateOAuthApp");
  if (reauth) return reauth;
  if (patch.name !== undefined) a.name = patch.name.trim();
  if (patch.redirectUris !== undefined) a.redirectUris = [...new Set(patch.redirectUris)];
  if (patch.projectIds !== undefined) a.projectIds = [...new Set(patch.projectIds)];
  if (patch.rateLimitPerMinute !== undefined) a.rateLimitPerMinute = patch.rateLimitPerMinute;
  record(me, "updated", a);
  return { ok: true, app: viewOf(a) };
}

/** Un segreto nuovo: il vecchio smette subito. */
export async function regenerateOAuthAppSecret(id: string): Promise<InstanceResult<{ clientSecret: string }>> {
  const me = await writer("instance.regenerateOAuthAppSecret");
  const a = managed(me, id);
  if (isRefusal(a)) return a;
  const reauth = reauthRefusal(me, "instance.regenerateOAuthAppSecret");
  if (reauth) return reauth;
  forgetSecret(a.secretId);
  const secret = storeSecret("oauth_app", a.id);
  a.secretId = secret.id;
  a.secretRotatedAt = now();
  record(me, "secret_regenerated", a);
  return { ok: true, clientSecret: secret.value };
}

/** Disattiva o riattiva: disattivata, i suoi token sono rifiutati. */
export async function setOAuthAppDisabled(id: string, disabled: boolean): Promise<InstanceResult<{ app: OAuthAppView }>> {
  const me = await writer("instance.setOAuthAppDisabled");
  const a = managed(me, id);
  if (isRefusal(a)) return a;
  if (!disabled && apps().some((x) => x.id !== a.id && x.disabledAt === null && x.name.trim().toLowerCase() === a.name.trim().toLowerCase())) {
    return refuse.invalid("name_taken");
  }
  a.disabledAt = disabled ? now() : null;
  record(me, disabled ? "disabled" : "enabled", a);
  return { ok: true, app: viewOf(a) };
}

/** «Revoca per tutti»: consensi e token di tutti; ognuno rientra e riconsente. */
export async function revokeOAuthAppForAll(id: string): Promise<InstanceResult<{ app: OAuthAppView }>> {
  const me = await writer("instance.revokeOAuthAppForAll");
  const a = managed(me, id);
  if (isRefusal(a)) return a;
  const reauth = reauthRefusal(me, "instance.revokeOAuthAppForAll");
  if (reauth) return reauth;
  for (const g of grants()) if (g.appId === a.id && g.revokedAt === null) g.revokedAt = now();
  record(me, "tokens_revoked", a);
  return { ok: true, app: viewOf(a) };
}

// --- la persona ------------------------------------------------------------------

const visibleTo = (me: string) => new Set(visibleProjectIds(me));

/** Le mie app collegate: solo i progetti consentiti che vedo ancora. */
export async function listOAuthGrants(): Promise<OAuthGrantView[]> {
  const me = await gate("me.listOAuthGrants");
  const visible = visibleTo(me);
  return grants()
    .filter((g) => g.personId === me && g.revokedAt === null)
    .flatMap((g) => {
      const a = apps().find((x) => x.id === g.appId);
      if (!a) return [];
      return [
        {
          app: { id: a.id, name: a.name },
          projects: g.projectIds.filter((id) => visible.has(id)).flatMap((id) => projectRef(id) ?? []).sort((x, y) => x.name.localeCompare(y.name)),
          createdAt: g.createdAt,
          lastUsedAt: g.lastUsedAt,
        },
      ];
    })
    .sort((x, y) => x.app.name.localeCompare(y.app.name));
}

/** «Scollega»: l'app non può più agire per me. */
export async function revokeOAuthGrant(appId: string): Promise<{ ok: true } | { ok: false; error: "not_found" }> {
  const me = await writer("me.revokeOAuthGrant");
  const g = grants().find((x) => x.appId === appId && x.personId === me && x.revokedAt === null);
  if (!g) return { ok: false, error: "not_found" };
  g.revokedAt = now();
  return { ok: true };
}

function appFor(params: Pick<OAuthAuthorizeParams, "client_id" | "redirect_uri">): OAuthAppRecord | OAuthAuthorizeRejection {
  const a = apps().find((x) => x.clientId === params.client_id);
  if (!a) return "invalid_client";
  if (!a.redirectUris.includes(params.redirect_uri)) return "invalid_redirect_uri";
  if (a.disabledAt) return "app_disabled";
  return a;
}

function infoFor(me: string, a: OAuthAppRecord, params: OAuthAuthorizeParams): OAuthAuthorizeInfo {
  const visible = visibleTo(me);
  const shown = a.projectIds.filter((id) => visible.has(id)).flatMap((id) => projectRef(id) ?? []).sort((x, y) => x.name.localeCompare(y.name));
  const g = grants().find((x) => x.appId === a.id && x.personId === me && x.revokedAt === null);
  const newProjectIds = g ? shown.filter((p) => !g.projectIds.includes(p.id)).map((p) => p.id) : [];
  return { app: { id: a.id, name: a.name }, redirectHost: new URL(params.redirect_uri).host, projects: shown, newProjectIds, consented: g !== undefined && newProjectIds.length === 0 };
}

/** La pagina del consenso: cosa chiede l'app, e se il consenso c'è già. */
export async function getOAuthAuthorizeInfo(params: OAuthAuthorizeParams): Promise<OAuthAuthorizeResult<{ info: OAuthAuthorizeInfo }>> {
  const me = await gate("me.getOAuthAuthorizeInfo");
  const a = appFor(params);
  if (typeof a === "string") return { ok: false, error: a };
  return { ok: true, info: infoFor(me, a, params) };
}

/** «Consenti» o «Annulla»: l'indirizzo dove mandare il browser (il codice qui è finto). */
export async function decideOAuthAuthorize(params: OAuthAuthorizeParams & { decision: "allow" | "deny" }): Promise<OAuthAuthorizeResult<{ redirectTo: string }>> {
  const me = await writer("me.decideOAuthAuthorize");
  const a = appFor(params);
  if (typeof a === "string") return { ok: false, error: a };
  const url = new URL(params.redirect_uri);
  url.searchParams.set("state", params.state);
  if (params.decision === "deny") {
    url.searchParams.set("error", "access_denied");
    return { ok: true, redirectTo: url.toString() };
  }
  const info = infoFor(me, a, params);
  // Il primo consenso, o progetti nuovi: la riconferma, come sul server.
  if (!info.consented && !hasFreshReauth(me)) return { ok: false, error: "reauth_required" };
  const g = grants().find((x) => x.appId === a.id && x.personId === me && x.revokedAt === null);
  if (g) g.projectIds = [...new Set([...g.projectIds, ...info.projects.map((p) => p.id)])];
  else grants().push({ appId: a.id, personId: me, projectIds: info.projects.map((p) => p.id), createdAt: now(), revokedAt: null, lastUsedAt: null });
  url.searchParams.set("code", `stw_occ_prototipo_${++counter}`);
  return { ok: true, redirectTo: url.toString() };
}
