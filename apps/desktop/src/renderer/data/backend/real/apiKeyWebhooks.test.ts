import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveApiKeyWebhooks } from "./apiKeyWebhooks";
import { setAppClientForTests } from "./client";
import { installFakeServer, ME_ID, PROJECT_ID } from "./fakeServer";

// I webhook delle chiavi nella build app (API pubbliche, fetta 3, Task 9): le
// rotte del Task 6 sotto /api/api-keys/:keyId/webhooks e i rifiuti del server
// nelle parole della pagina (`InstanceResult`).

const KEY = "abababab-1111-4111-8111-111111111111";
const HOOK = "cdcdcdcd-2222-4222-8222-222222222222";
const DELIVERY = "efefefef-3333-4333-8333-333333333333";
const EVENT = "12121212-4444-4444-8444-444444444444";
const base = `/api/api-keys/${KEY}/webhooks`;

const serverHook = (over: Record<string, unknown> = {}) => ({
  id: HOOK,
  apiKeyId: KEY,
  name: "Dashboard",
  url: "https://hooks.example.com/x",
  events: ["task.created"],
  enabled: true,
  disabledReason: null,
  consecutiveFailures: 0,
  lastSuccessAt: null,
  lastFailureAt: null,
  secretRotatedAt: "2026-12-07T09:00:00.000Z",
  createdBy: { id: ME_ID, name: "Ada" },
  createdAt: "2026-12-07T09:00:00.000Z",
  ...over,
});
const serverDelivery = (over: Record<string, unknown> = {}) => ({
  id: DELIVERY,
  eventId: EVENT,
  eventType: "webhook.ping",
  projectId: "00000000-0000-0000-0000-000000000000",
  status: "pending",
  attempts: 0,
  createdAt: "2026-12-07T09:00:00.000Z",
  ...over,
});

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("webhook delle chiavi nella build app", () => {
  it("le letture: elenco, dettaglio, consegne (con stato e cursore), coi default di un server di prima", async () => {
    const { seen } = installFakeServer({
      [`GET ${base}`]: { body: { items: [serverHook()] } },
      [`GET ${base}/${HOOK}`]: { body: serverHook() },
      [`GET ${base}/${HOOK}/deliveries`]: { body: { items: [serverDelivery({ projectId: PROJECT_ID })], nextCursor: "c2" } },
    });
    expect(await liveApiKeyWebhooks.listKeyWebhooks(KEY)).toEqual([expect.objectContaining({ id: HOOK, name: "Dashboard" })]);
    expect((await liveApiKeyWebhooks.getKeyWebhook(KEY, HOOK)).enabled).toBe(true);
    const page = await liveApiKeyWebhooks.listKeyWebhookDeliveries(KEY, HOOK, { status: "failed", cursor: "c1" });
    expect(page.nextCursor).toBe("c2");
    expect(page.items[0]).toMatchObject({ id: DELIVERY, skipReason: null, lastError: null, resendOf: null });
    expect(seen.map((r) => r.path)).toEqual([base, `${base}/${HOOK}`, `${base}/${HOOK}/deliveries?status=failed&cursor=c1`]);
  });

  it("un server più nuovo con un evento che questo client non conosce: resta fuori, e unknownEvents lo dice", async () => {
    installFakeServer({ [`GET ${base}`]: { body: { items: [serverHook({ events: ["task.created", "milestone.reached"] })] } } });
    const [w] = await liveApiKeyWebhooks.listKeyWebhooks(KEY);
    expect(w).toMatchObject({ events: ["task.created"], unknownEvents: true });
  });

  it("le scritture: rotte, metodi, corpi; il segreto una volta", async () => {
    const { seen } = installFakeServer({
      [`POST ${base}`]: { status: 201, body: { ...serverHook(), secret: "whsec_new" } },
      [`PATCH ${base}/${HOOK}`]: { body: serverHook({ enabled: false, disabledReason: "manual" }) },
      [`POST ${base}/${HOOK}/secret`]: { body: { ...serverHook(), secret: "whsec_rot" } },
      [`POST ${base}/${HOOK}/test`]: { body: serverDelivery() },
      [`POST ${base}/${HOOK}/deliveries/${DELIVERY}/resend`]: { body: serverDelivery({ resendOf: DELIVERY, id: EVENT }) },
      [`DELETE ${base}/${HOOK}`]: { status: 204 },
    });
    const created = await liveApiKeyWebhooks.createKeyWebhook(KEY, { name: "Dashboard", url: "https://hooks.example.com/x", events: ["task.created"] });
    expect(created).toMatchObject({ ok: true, secret: "whsec_new", webhook: { id: HOOK } });
    expect(created.ok && "secret" in created.webhook).toBe(false);
    expect(await liveApiKeyWebhooks.updateKeyWebhook(KEY, HOOK, { enabled: false })).toMatchObject({ ok: true, webhook: { disabledReason: "manual" } });
    expect(await liveApiKeyWebhooks.rotateKeyWebhookSecret(KEY, HOOK)).toMatchObject({ ok: true, secret: "whsec_rot" });
    expect(await liveApiKeyWebhooks.testKeyWebhook(KEY, HOOK)).toMatchObject({ ok: true, delivery: { eventType: "webhook.ping", status: "pending" } });
    expect(await liveApiKeyWebhooks.resendKeyWebhookDelivery(KEY, HOOK, DELIVERY)).toMatchObject({ ok: true, delivery: { resendOf: DELIVERY } });
    expect(await liveApiKeyWebhooks.deleteKeyWebhook(KEY, HOOK)).toEqual({ ok: true });
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST ${base}`,
      `PATCH ${base}/${HOOK}`,
      `POST ${base}/${HOOK}/secret`,
      `POST ${base}/${HOOK}/test`,
      `POST ${base}/${HOOK}/deliveries/${DELIVERY}/resend`,
      `DELETE ${base}/${HOOK}`,
    ]);
    expect(seen[1]!.body).toEqual({ enabled: false });
  });

  it.each([
    [403, { code: "reauth_required", message: "x" }, { ok: false, error: "reauth_required" }],
    [403, { code: "session_required", message: "x" }, { ok: false, error: "reauth_required" }],
    [404, { code: "not_found", message: "x" }, { ok: false, error: "not_found" }],
    [400, { code: "invalid_url", message: "x" }, { ok: false, error: "invalid", reason: "invalid_url" }],
    [400, { code: "blocked_address", message: "x" }, { ok: false, error: "invalid", reason: "blocked_address" }],
    [409, { code: "webhook_limit", message: "x" }, { ok: false, error: "invalid", reason: "webhook_limit" }],
    [409, { code: "webhook_disabled", message: "x" }, { ok: false, error: "invalid", reason: "webhook_disabled" }],
    [403, { code: "forbidden", message: "x" }, { ok: false, error: "forbidden" }],
  ])("il rifiuto %i %o diventa %o", async (status, body, expected) => {
    installFakeServer({ [`POST ${base}`]: { status, body } });
    expect(await liveApiKeyWebhooks.createKeyWebhook(KEY, { name: "x", url: "https://a.example.com", events: ["task.created"] })).toEqual(expected);
  });
});
