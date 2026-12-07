import { apiKeyWebhookDeliveryListSchema, apiKeyWebhookDeliverySchema, apiKeyWebhookListSchema, apiKeyWebhookViewSchema, apiKeyWebhookWithSecretSchema } from "@stubwise/shared";
import type {
  ApiKeyWebhookDelivery,
  ApiKeyWebhookDeliveryList,
  ApiKeyWebhookDeliveryQuery,
  ApiKeyWebhookList,
  ApiKeyWebhookView,
  ApiKeyWebhookWithSecret,
  CreateApiKeyWebhookInput,
  Reader,
  UpdateApiKeyWebhookInput,
} from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * I webhook di una chiave API (fetta 3 di «API pubbliche», 7 dic 2026), sotto
 * `/api/api-keys/:keyId/webhooks`. Li gestisce chi gestisce la chiave (404
 * `not_found` per gli altri). Creare, rigenerare il segreto e cambiare l'URL
 * chiedono la riconferma; il segreto esce solo da `create` e `rotateSecret`.
 * Errori: 400 `invalid_url` / `blocked_address`, 409 `webhook_limit` /
 * `webhook_disabled`.
 */
export function createApiKeyWebhooksEndpoints(request: ApiRequest) {
  const base = (keyId: string) => `/api/api-keys/${seg(keyId)}/webhooks`;
  const one = (keyId: string, webhookId: string) => `${base(keyId)}/${seg(webhookId)}`;
  return {
    list(keyId: string): Promise<Reader<ApiKeyWebhookList>> {
      return request("GET", base(keyId), undefined, apiKeyWebhookListSchema);
    },
    get(keyId: string, webhookId: string): Promise<Reader<ApiKeyWebhookView>> {
      return request("GET", one(keyId, webhookId), undefined, apiKeyWebhookViewSchema);
    },
    create(keyId: string, body: CreateApiKeyWebhookInput): Promise<Reader<ApiKeyWebhookWithSecret>> {
      return request("POST", base(keyId), body, apiKeyWebhookWithSecretSchema);
    },
    update(keyId: string, webhookId: string, body: UpdateApiKeyWebhookInput): Promise<Reader<ApiKeyWebhookView>> {
      return request("PATCH", one(keyId, webhookId), body, apiKeyWebhookViewSchema);
    },
    /** Un segreto nuovo: il vecchio smette subito. */
    rotateSecret(keyId: string, webhookId: string): Promise<Reader<ApiKeyWebhookWithSecret>> {
      return request("POST", `${one(keyId, webhookId)}/secret`, undefined, apiKeyWebhookWithSecretSchema);
    },
    remove(keyId: string, webhookId: string): Promise<void> {
      return request("DELETE", one(keyId, webhookId));
    },
    /** Accoda un `webhook.ping`: la consegna compare nello storico. */
    test(keyId: string, webhookId: string): Promise<Reader<ApiKeyWebhookDelivery>> {
      return request("POST", `${one(keyId, webhookId)}/test`, undefined, apiKeyWebhookDeliverySchema);
    },
    deliveries(keyId: string, webhookId: string, query: Pick<ApiKeyWebhookDeliveryQuery, "status" | "cursor"> & { limit?: number } = {}): Promise<Reader<ApiKeyWebhookDeliveryList>> {
      return request("GET", `${one(keyId, webhookId)}/deliveries${toQuery({ status: query.status, cursor: query.cursor, limit: query.limit })}`, undefined, apiKeyWebhookDeliveryListSchema);
    },
    resend(keyId: string, webhookId: string, deliveryId: string): Promise<Reader<ApiKeyWebhookDelivery>> {
      return request("POST", `${one(keyId, webhookId)}/deliveries/${seg(deliveryId)}/resend`, undefined, apiKeyWebhookDeliverySchema);
    },
  };
}
