import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// Le chiavi API (fetta 1 di «API pubbliche», 7 dic 2026): le sette rotte.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const K = "7f1c2a1e-0000-4000-8000-0000000000d1";
const R = "7f1c2a1e-0000-4000-8000-0000000000a1";
const key0 = {
  id: K,
  name: "Dashboard Acme",
  allProjects: false,
  projects: [{ id: P, code: "AUD", name: "Audin" }],
  hiddenProjectCount: 0,
  projectRole: { id: R, name: "Viewer" },
  instanceRole: null,
  rateLimitPerMinute: 600,
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: "2026-12-07T10:00:00.000Z",
  createdBy: null,
  serviceUserId: R,
  canManage: true,
};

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

describe("endpoints apiKeys", () => {
  it("elenco d'istanza e di progetto, con e senza revocate; dettaglio", async () => {
    const g = fake({ items: [key0] });
    expect((await g.c.apiKeys.list()).items[0]!.name).toBe("Dashboard Acme");
    expect(last(g.fetchImpl)).toMatchObject({ url: "/api/api-keys", method: "GET" });
    await g.c.apiKeys.list({ revoked: "include" });
    expect(last(g.fetchImpl).url).toBe("/api/api-keys?revoked=include");
    await g.c.apiKeys.listForProject(P);
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/api-keys`, method: "GET" });
    await g.c.apiKeys.listForProject(P, { revoked: "include" });
    expect(last(g.fetchImpl).url).toBe(`/api/projects/${P}/api-keys?revoked=include`);
    const d = fake(key0);
    await d.c.apiKeys.get(K);
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/api-keys/${K}`, method: "GET" });
  });

  it("crea e rigenera (col token), modifica, revoca", async () => {
    const w = fake({ key: key0, token: "stw_key_x" });
    const body = { name: "Dashboard Acme", allProjects: false, projectIds: [P], projectRoleId: R };
    expect((await w.c.apiKeys.create(body)).token).toBe("stw_key_x");
    expect(last(w.fetchImpl)).toMatchObject({ url: "/api/api-keys", method: "POST", body: JSON.stringify(body) });
    await w.c.apiKeys.regenerate(K);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/api-keys/${K}/regenerate`, method: "POST" });
    const u = fake(key0);
    await u.c.apiKeys.update(K, { rateLimitPerMinute: 60 });
    expect(last(u.fetchImpl)).toMatchObject({ url: `/api/api-keys/${K}`, method: "PATCH", body: JSON.stringify({ rateLimitPerMinute: 60 }) });
    const r = fake(null, { status: 204 });
    await r.c.apiKeys.revoke(K);
    expect(last(r.fetchImpl)).toMatchObject({ url: `/api/api-keys/${K}/revoke`, method: "POST" });
  });
});
