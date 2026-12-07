import { apiKeyCreatedSchema, apiKeyListSchema, apiKeyViewSchema } from "@stubwise/shared";
import type { ApiKeyCreated, ApiKeyList, ApiKeyView, CreateApiKeyInput, Reader, UpdateApiKeyInput } from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * Le chiavi API (fetta 1 di «API pubbliche», 7 dic 2026). Creare e rigenerare
 * chiedono la riconferma (403 `reauth_required`; con un PAT
 * `session_required`) e restituiscono il segreto UNA volta. Errori: 400
 * `empty_perimeter` / `full_admin_not_allowed` / `invalid_expiry` /
 * `invalid_role_scope`, 403 `escalation` / `forbidden`, 404 `not_found`, 409
 * `revoked`.
 */
export function createApiKeysEndpoints(request: ApiRequest) {
  return {
    /** Le chiavi che chi chiede può vedere; con `revoked: "include"` anche le revocate. */
    list(opts: { revoked?: "include" } = {}): Promise<Reader<ApiKeyList>> {
      return request("GET", `/api/api-keys${toQuery({ revoked: opts.revoked })}`, undefined, apiKeyListSchema);
    },
    /** Le chiavi di un progetto, anche quelle su «tutti i progetti» (`project.settings.manage`). */
    listForProject(projectId: string, opts: { revoked?: "include" } = {}): Promise<Reader<ApiKeyList>> {
      return request("GET", `/api/projects/${seg(projectId)}/api-keys${toQuery({ revoked: opts.revoked })}`, undefined, apiKeyListSchema);
    },
    get(id: string): Promise<Reader<ApiKeyView>> {
      return request("GET", `/api/api-keys/${seg(id)}`, undefined, apiKeyViewSchema);
    },
    create(body: CreateApiKeyInput): Promise<Reader<ApiKeyCreated>> {
      return request("POST", "/api/api-keys", body, apiKeyCreatedSchema);
    },
    /** Un segreto nuovo: il vecchio smette subito. */
    regenerate(id: string): Promise<Reader<ApiKeyCreated>> {
      return request("POST", `/api/api-keys/${seg(id)}/regenerate`, undefined, apiKeyCreatedSchema);
    },
    update(id: string, patch: UpdateApiKeyInput): Promise<Reader<ApiKeyView>> {
      return request("PATCH", `/api/api-keys/${seg(id)}`, patch, apiKeyViewSchema);
    },
    /** Revoca: vale dalla richiesta successiva; la chiave resta nell'elenco con `revoked: "include"`. */
    revoke(id: string): Promise<void> {
      return request("POST", `/api/api-keys/${seg(id)}/revoke`);
    },
  };
}
