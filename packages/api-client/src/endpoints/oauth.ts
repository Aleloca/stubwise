import {
  oauthAppCreatedSchema,
  oauthAppListSchema,
  oauthAppSecretSchema,
  oauthAppViewSchema,
  oauthAuthorizeInfoSchema,
  oauthAuthorizeResponseSchema,
  oauthGrantListSchema,
} from "@stubwise/shared";
import type {
  OAuthAppCreated,
  OAuthAppCreateInput,
  OAuthAppList,
  OAuthAppSecret,
  OAuthAppUpdateInput,
  OAuthAppView,
  OAuthAuthorizeBody,
  OAuthAuthorizeInfo,
  OAuthAuthorizeParams,
  OAuthAuthorizeResponse,
  OAuthGrantList,
  Reader,
} from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * «Accedi con Stubwise» (sviluppo prodotti, fetta 6). Tre gruppi:
 *
 * - `oauthApps`: l'amministrazione delle app esterne (`oauth_apps.manage`).
 *   Creare, modificare, rigenerare il segreto e «revoca per tutti» chiedono
 *   la riconferma (403 `reauth_required`); creare e rigenerare restituiscono
 *   il segreto UNA volta. Errori: 400 `invalid_redirect_uri`, 404 `not_found`,
 *   409 `name_taken`.
 * - `oauthGrants`: le app collegate della persona.
 * - `oauthAuthorize`: la pagina del consenso, solo da una sessione del browser
 *   (403 `session_required`). 400 `invalid_client` / `invalid_redirect_uri` /
 *   `app_disabled` = la pagina NON rimanda all'app. Il primo consenso chiede la
 *   riconferma.
 */
export function createOAuthAppsEndpoints(request: ApiRequest) {
  return {
    list(): Promise<Reader<OAuthAppList>> {
      return request("GET", "/api/oauth-apps", undefined, oauthAppListSchema);
    },
    get(id: string): Promise<Reader<OAuthAppView>> {
      return request("GET", `/api/oauth-apps/${seg(id)}`, undefined, oauthAppViewSchema);
    },
    create(body: OAuthAppCreateInput): Promise<Reader<OAuthAppCreated>> {
      return request("POST", "/api/oauth-apps", body, oauthAppCreatedSchema);
    },
    update(id: string, patch: OAuthAppUpdateInput): Promise<Reader<OAuthAppView>> {
      return request("PATCH", `/api/oauth-apps/${seg(id)}`, patch, oauthAppViewSchema);
    },
    /** Un segreto nuovo: il vecchio smette subito. */
    regenerateSecret(id: string): Promise<Reader<OAuthAppSecret>> {
      return request("POST", `/api/oauth-apps/${seg(id)}/secret`, undefined, oauthAppSecretSchema);
    },
    disable(id: string): Promise<Reader<OAuthAppView>> {
      return request("POST", `/api/oauth-apps/${seg(id)}/disable`, undefined, oauthAppViewSchema);
    },
    enable(id: string): Promise<Reader<OAuthAppView>> {
      return request("POST", `/api/oauth-apps/${seg(id)}/enable`, undefined, oauthAppViewSchema);
    },
    /** Consensi e token di tutti revocati: ognuno rientra e riconsente. */
    revokeAll(id: string): Promise<Reader<OAuthAppView>> {
      return request("POST", `/api/oauth-apps/${seg(id)}/revoke-all`, undefined, oauthAppViewSchema);
    },
  };
}

export function createOAuthGrantsEndpoints(request: ApiRequest) {
  return {
    list(): Promise<Reader<OAuthGrantList>> {
      return request("GET", "/api/me/oauth-grants", undefined, oauthGrantListSchema);
    },
    /** «Scollega»: l'app non può più agire per la persona. */
    revoke(appId: string): Promise<void> {
      return request("DELETE", `/api/me/oauth-grants/${seg(appId)}`);
    },
  };
}

export function createOAuthAuthorizeEndpoints(request: ApiRequest) {
  return {
    info(params: OAuthAuthorizeParams): Promise<Reader<OAuthAuthorizeInfo>> {
      return request("GET", `/api/oauth/authorize/info${toQuery({ ...params })}`, undefined, oauthAuthorizeInfoSchema);
    },
    /** «Consenti» o «Annulla»: l'indirizzo dove mandare il browser. */
    decide(body: OAuthAuthorizeBody): Promise<Reader<OAuthAuthorizeResponse>> {
      return request("POST", "/api/oauth/authorize", body, oauthAuthorizeResponseSchema);
    },
  };
}
