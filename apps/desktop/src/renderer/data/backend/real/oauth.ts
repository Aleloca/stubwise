import { ApiError } from "@stubwise/api-client";
import type * as Fake from "../../api";
import type { InstanceResult } from "../../instance/types";
import type { OAuthAuthorizeRejection } from "../../instance/oauthApps";
import { appClient } from "./client";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6) nella build app, sui
// gruppi `oauthApps`, `oauthGrants` e `oauthAuthorize` dell'api-client. Il
// server decide tutto (permessi, riconferma, progetti mostrati, consenso già
// dato); qui i rifiuti diventano le parole del prototipo. Il segreto di
// un'app passa al risultato di `create` e `regenerate`, una volta.

type Instance = typeof Fake.instance;
type Me = typeof Fake.me;
type Refusal = Extract<InstanceResult, { ok: false }>;

function refusalOf(error: unknown): Refusal {
  if (!(error instanceof ApiError)) throw error;
  const code = error.code ?? "";
  if (code === "reauth_required" || code === "session_required") return { ok: false, error: "reauth_required" };
  if (error.status === 404) return { ok: false, error: "not_found" };
  if (error.status === 403) return { ok: false, error: "forbidden" };
  if (error.status === 400 || error.status === 409) return { ok: false, error: "invalid", reason: code || "invalid" };
  throw error;
}

async function result<T extends object>(run: () => Promise<T>): Promise<InstanceResult<T>> {
  try {
    return { ok: true as const, ...(await run()) };
  } catch (error) {
    return refusalOf(error);
  }
}

export const liveOAuthApps = {
  listOAuthApps: (async () => (await appClient().oauthApps.list()).items) as Instance["listOAuthApps"],
  createOAuthApp: ((input) => result(async () => await appClient().oauthApps.create(input))) as Instance["createOAuthApp"],
  updateOAuthApp: ((id, patch) => result(async () => ({ app: await appClient().oauthApps.update(id, patch) }))) as Instance["updateOAuthApp"],
  regenerateOAuthAppSecret: ((id) => result(async () => await appClient().oauthApps.regenerateSecret(id))) as Instance["regenerateOAuthAppSecret"],
  setOAuthAppDisabled: ((id, disabled) =>
    result(async () => ({ app: await (disabled ? appClient().oauthApps.disable(id) : appClient().oauthApps.enable(id)) }))) as Instance["setOAuthAppDisabled"],
  revokeOAuthAppForAll: ((id) => result(async () => ({ app: await appClient().oauthApps.revokeAll(id) }))) as Instance["revokeOAuthAppForAll"],
};

const REJECTIONS = new Set<string>(["invalid_client", "invalid_redirect_uri", "app_disabled"]);
function authorizeRefusal(error: unknown): { ok: false; error: OAuthAuthorizeRejection | "reauth_required" } {
  if (error instanceof ApiError && REJECTIONS.has(error.code ?? "")) return { ok: false, error: error.code as OAuthAuthorizeRejection };
  if (error instanceof ApiError && (error.code === "reauth_required" || error.code === "session_required")) return { ok: false, error: "reauth_required" };
  throw error;
}

export const liveOAuthMe = {
  listOAuthGrants: (async () => (await appClient().oauthGrants.list()).items) as Me["listOAuthGrants"],
  revokeOAuthGrant: (async (appId) => {
    try {
      await appClient().oauthGrants.revoke(appId);
      return { ok: true as const };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { ok: false as const, error: "not_found" as const };
      throw error;
    }
  }) as Me["revokeOAuthGrant"],
  getOAuthAuthorizeInfo: (async (params) => {
    try {
      return { ok: true as const, info: await appClient().oauthAuthorize.info(params) };
    } catch (error) {
      return authorizeRefusal(error);
    }
  }) as Me["getOAuthAuthorizeInfo"],
  decideOAuthAuthorize: (async (body) => {
    try {
      return { ok: true as const, redirectTo: (await appClient().oauthAuthorize.decide(body)).redirectTo };
    } catch (error) {
      return authorizeRefusal(error);
    }
  }) as Me["decideOAuthAuthorize"],
};
