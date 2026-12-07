import { describe, expect, it } from "vitest";
import { apiKeyWebhookDeliverySchema, apiKeyWebhookViewSchema, createApiKeyWebhookBodySchema, updateApiKeyWebhookBodySchema } from "./api-key-webhooks.js";

// I webhook delle chiavi API (fetta 3 di «API pubbliche»): il contratto.

const view = {
  id: "7f1c2a1e-0000-4000-8000-0000000000a1",
  apiKeyId: "7f1c2a1e-0000-4000-8000-0000000000a2",
  name: "Dashboard",
  url: "https://example.com/hook",
  events: ["task.created"],
  enabled: true,
  consecutiveFailures: 0,
  lastSuccessAt: null,
  lastFailureAt: null,
  secretRotatedAt: "2026-12-07T10:00:00.000Z",
  createdBy: null,
  createdAt: "2026-12-07T10:00:00.000Z",
};

describe("webhook delle chiavi: il contratto", () => {
  it("l'URL è solo https; gli eventi almeno uno e senza doppioni; il nome 1–80", () => {
    const ok = { name: "Hook", url: "https://example.com/x", events: ["task.created"] };
    expect(createApiKeyWebhookBodySchema.safeParse(ok).success).toBe(true);
    expect(createApiKeyWebhookBodySchema.safeParse({ ...ok, url: "http://x" }).success).toBe(false);
    expect(createApiKeyWebhookBodySchema.safeParse({ ...ok, events: [] }).success).toBe(false);
    expect(createApiKeyWebhookBodySchema.safeParse({ ...ok, events: ["task.created", "task.created"] }).success).toBe(false);
    expect(createApiKeyWebhookBodySchema.safeParse({ ...ok, events: ["webhook.ping"] }).success).toBe(false);
    expect(createApiKeyWebhookBodySchema.safeParse({ ...ok, name: " " }).success).toBe(false);
    expect(updateApiKeyWebhookBodySchema.parse({})).toEqual({});
  });

  it("una vista SENZA `disabledReason` si legge con null", () => {
    expect(apiKeyWebhookViewSchema.parse(view).disabledReason).toBeNull();
  });

  it("una consegna senza `skipReason` si legge con null", () => {
    const d = apiKeyWebhookDeliverySchema.parse({
      id: view.id,
      eventId: view.id,
      eventType: "task.created",
      projectId: view.apiKeyId,
      status: "pending",
      attempts: 0,
      createdAt: view.createdAt,
    });
    expect(d).toMatchObject({ skipReason: null, lastError: null, resendOf: null, sentAt: null });
  });
});
