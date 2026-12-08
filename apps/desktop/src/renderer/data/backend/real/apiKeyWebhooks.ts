import { ApiError } from "@stubwise/api-client";
import {
  DATA_EVENT_TYPES,
  type ApiKeyWebhookDelivery as ServerDelivery,
  type ApiKeyWebhookView as ServerView,
  type DataEventType,
  type Reader,
} from "@stubwise/shared";
import type * as Fake from "../../api";
import type { ApiKeyWebhookDelivery, ApiKeyWebhookView } from "../../instance/apiKeyWebhooks";
import type { InstanceResult } from "../../instance/types";
import { appClient } from "./client";

// I webhook delle chiavi nella build app (API pubbliche, fetta 3, Task 9) sul
// gruppo `apiKeyWebhooks` dell'api-client (`/api/api-keys/:keyId/webhooks`).
// Il server decide tutto: chi gestisce (404 per chi non gestisce la chiave su
// tutto il perimetro), la riconferma (crea, rigenera, URL nuovo), l'URL
// (`invalid_url`, `blocked_address`), il tetto (`webhook_limit`), un webhook
// spento (`webhook_disabled`). Il segreto esce solo da crea e rigenera: qui
// passa al risultato, staccato dalla vista. I rifiuti nelle parole del
// prototipo, come `webhooks.ts` delle chiavi.

type Instance = typeof Fake.instance;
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

const KNOWN: ReadonlySet<string> = new Set(DATA_EVENT_TYPES);
const STATUSES: ReadonlySet<string> = new Set(["pending", "sent", "failed", "skipped"]);
const SKIPS: ReadonlySet<string> = new Set(["not_visible", "gone", "webhook_disabled", "key_inactive"]);

/**
 * La vista del server, senza il segreto (che esce a parte, una volta). Un
 * evento che questo client non conosce (`readerSchema` lo apre) resta fuori,
 * e `unknownEvents` dice alla pagina di non riscrivere gli eventi.
 */
const viewOf = (w: Reader<ServerView> & { secret?: string }): ApiKeyWebhookView => {
  const { events, disabledReason, ...withSecret } = w;
  // Il segreto non entra mai nella vista (esce a parte, una volta).
  const rest: Omit<typeof withSecret, "secret"> & { secret?: string } = { ...withSecret };
  delete rest.secret;
  const known = events.filter((e): e is DataEventType => KNOWN.has(e));
  return {
    ...rest,
    events: known,
    disabledReason: disabledReason === "manual" || disabledReason === "failures" ? disabledReason : null,
    ...(known.length !== events.length ? { unknownEvents: true } : {}),
  };
};
const deliveryOf = (d: Reader<ServerDelivery>): ApiKeyWebhookDelivery => ({
  ...d,
  status: STATUSES.has(d.status) ? (d.status as ApiKeyWebhookDelivery["status"]) : "unknown",
  skipReason: d.skipReason === null ? null : SKIPS.has(d.skipReason) ? (d.skipReason as ApiKeyWebhookDelivery["skipReason"]) : "unknown",
});

const client = () => appClient().apiKeyWebhooks;

export const liveApiKeyWebhooks = {
  listKeyWebhooks: (async (keyId) => ((await client().list(keyId)).items ?? []).map(viewOf)) as Instance["listKeyWebhooks"],
  getKeyWebhook: (async (keyId, webhookId) => viewOf(await client().get(keyId, webhookId))) as Instance["getKeyWebhook"],
  listKeyWebhookDeliveries: (async (keyId, webhookId, query = {}) => {
    const page = await client().deliveries(keyId, webhookId, {
      ...(query.status ? { status: query.status } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
    });
    return { items: (page.items ?? []).map(deliveryOf), nextCursor: page.nextCursor ?? null };
  }) as Instance["listKeyWebhookDeliveries"],
  createKeyWebhook: ((keyId, input) =>
    result(async () => {
      const w = await client().create(keyId, input);
      return { webhook: viewOf(w), secret: w.secret };
    })) as Instance["createKeyWebhook"],
  updateKeyWebhook: ((keyId, webhookId, patch) =>
    result(async () => ({ webhook: viewOf(await client().update(keyId, webhookId, patch)) }))) as Instance["updateKeyWebhook"],
  rotateKeyWebhookSecret: ((keyId, webhookId) =>
    result(async () => {
      const w = await client().rotateSecret(keyId, webhookId);
      return { webhook: viewOf(w), secret: w.secret };
    })) as Instance["rotateKeyWebhookSecret"],
  deleteKeyWebhook: ((keyId, webhookId) =>
    result(async () => {
      await client().remove(keyId, webhookId);
      return {};
    })) as Instance["deleteKeyWebhook"],
  testKeyWebhook: ((keyId, webhookId) =>
    result(async () => ({ delivery: deliveryOf(await client().test(keyId, webhookId)) }))) as Instance["testKeyWebhook"],
  resendKeyWebhookDelivery: ((keyId, webhookId, deliveryId) =>
    result(async () => ({ delivery: deliveryOf(await client().resend(keyId, webhookId, deliveryId)) }))) as Instance["resendKeyWebhookDelivery"],
};
