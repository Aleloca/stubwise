import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// I webhook di una chiave API (fetta 3 di «API pubbliche»): le nove rotte.

const K = "7f1c2a1e-0000-4000-8000-0000000000d1";
const W = "7f1c2a1e-0000-4000-8000-0000000000d2";
const D = "7f1c2a1e-0000-4000-8000-0000000000d3";
const hook = {
  id: W,
  apiKeyId: K,
  name: "Dashboard",
  url: "https://example.com/hook",
  events: ["task.created"],
  enabled: true,
  consecutiveFailures: 0,
  secretRotatedAt: "2026-12-07T10:00:00.000Z",
  createdAt: "2026-12-07T10:00:00.000Z",
};
const delivery = { id: D, eventId: D, eventType: "webhook.ping", projectId: K, status: "pending", attempts: 0, createdAt: "2026-12-07T10:00:00.000Z" };

function fake(body: unknown, { status = 200 } = {}) {
  const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () =>
    status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  return { c: createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetchImpl }), fetchImpl };
}
const last = (f: ReturnType<typeof fake>["fetchImpl"]) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: String(url), method: init?.method ?? "GET", body: init?.body };
};
const base = `/api/api-keys/${K}/webhooks`;

describe("endpoints apiKeyWebhooks", () => {
  it("elenco, dettaglio, crea, modifica, rigenera il segreto", async () => {
    const l = fake({ items: [hook] });
    expect((await l.c.apiKeyWebhooks.list(K)).items[0]!.disabledReason).toBeNull();
    expect(last(l.fetchImpl)).toMatchObject({ url: base, method: "GET" });
    const g = fake(hook);
    await g.c.apiKeyWebhooks.get(K, W);
    expect(last(g.fetchImpl)).toMatchObject({ url: `${base}/${W}`, method: "GET" });
    const body = { name: "Dashboard", url: "https://example.com/hook", events: ["task.created"] };
    const w = fake({ ...hook, secret: "whsec_x" });
    expect((await w.c.apiKeyWebhooks.create(K, body)).secret).toBe("whsec_x");
    expect(last(w.fetchImpl)).toMatchObject({ url: base, method: "POST", body: JSON.stringify(body) });
    await w.c.apiKeyWebhooks.rotateSecret(K, W);
    expect(last(w.fetchImpl)).toMatchObject({ url: `${base}/${W}/secret`, method: "POST" });
    const u = fake(hook);
    await u.c.apiKeyWebhooks.update(K, W, { enabled: false });
    expect(last(u.fetchImpl)).toMatchObject({ url: `${base}/${W}`, method: "PATCH", body: JSON.stringify({ enabled: false }) });
  });

  it("elimina, prova, storico (con la query), rinvia", async () => {
    const r = fake(null, { status: 204 });
    await r.c.apiKeyWebhooks.remove(K, W);
    expect(last(r.fetchImpl)).toMatchObject({ url: `${base}/${W}`, method: "DELETE" });
    const t = fake(delivery);
    await t.c.apiKeyWebhooks.test(K, W);
    expect(last(t.fetchImpl)).toMatchObject({ url: `${base}/${W}/test`, method: "POST" });
    await t.c.apiKeyWebhooks.resend(K, W, D);
    expect(last(t.fetchImpl)).toMatchObject({ url: `${base}/${W}/deliveries/${D}/resend`, method: "POST" });
    const h = fake({ items: [delivery], nextCursor: null });
    await h.c.apiKeyWebhooks.deliveries(K, W, { status: "failed", limit: 20 });
    expect(last(h.fetchImpl)).toMatchObject({ url: `${base}/${W}/deliveries?status=failed&limit=20`, method: "GET" });
  });
});
