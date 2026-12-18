import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6): app esterne, app collegate, consenso.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const APP = "7f1c2a1e-0000-4000-8000-0000000000e1";
const app0 = {
  id: APP,
  name: "App di esempio",
  clientId: "stw_oci_x",
  redirectUris: ["https://app.example.com/cb"],
  projects: [{ id: P, code: "ALFA", name: "Alfa" }],
  rateLimitPerMinute: 600,
  createdAt: "2026-12-17T10:00:00.000Z",
};

function fake(body: unknown, { status = 200 } = {}) {
  const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () =>
    status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  return { c: createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetchImpl }), fetchImpl };
}
const last = (f: ReturnType<typeof fake>["fetchImpl"]) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

describe("endpoints oauthApps", () => {
  it("elenco (i campi nuovi hanno un default), dettaglio, creazione col segreto una volta", async () => {
    const g = fake({ items: [app0] });
    const list = await g.c.oauthApps.list();
    expect(list.items[0]).toMatchObject({ name: "App di esempio", disabledAt: null, connectedCount: 0 });
    expect(last(g.fetchImpl)).toMatchObject({ url: "/api/oauth-apps", method: "GET" });
    const c = fake({ app: app0, clientSecret: "stw_ocs_s" });
    expect((await c.c.oauthApps.create({ name: "App", redirectUris: ["https://app.example.com/cb"], projectIds: [P] })).clientSecret).toBe("stw_ocs_s");
    expect(last(c.fetchImpl)).toMatchObject({ url: "/api/oauth-apps", method: "POST", body: { name: "App", projectIds: [P] } });
  });

  it("modifica, segreto, disattiva, riattiva, revoca per tutti", async () => {
    const g = fake(app0);
    await g.c.oauthApps.update(APP, { name: "Nuovo" });
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/oauth-apps/${APP}`, method: "PATCH", body: { name: "Nuovo" } });
    await g.c.oauthApps.disable(APP);
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/oauth-apps/${APP}/disable`, method: "POST" });
    await g.c.oauthApps.enable(APP);
    expect(last(g.fetchImpl).url).toBe(`/api/oauth-apps/${APP}/enable`);
    await g.c.oauthApps.revokeAll(APP);
    expect(last(g.fetchImpl).url).toBe(`/api/oauth-apps/${APP}/revoke-all`);
    const s = fake({ clientSecret: "stw_ocs_nuovo" });
    expect((await s.c.oauthApps.regenerateSecret(APP)).clientSecret).toBe("stw_ocs_nuovo");
    expect(last(s.fetchImpl)).toMatchObject({ url: `/api/oauth-apps/${APP}/secret`, method: "POST" });
  });
});

describe("endpoints oauthGrants e oauthAuthorize", () => {
  it("le app collegate e «Scollega»", async () => {
    const g = fake({ items: [{ app: { id: APP, name: "App" }, projects: [], createdAt: "2026-12-17T10:00:00.000Z" }] });
    expect((await g.c.oauthGrants.list()).items[0]!.lastUsedAt).toBeNull();
    const d = fake(null, { status: 204 });
    await d.c.oauthGrants.revoke(APP);
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/me/oauth-grants/${APP}`, method: "DELETE" });
  });

  it("la pagina del consenso: info coi parametri in query, poi la decisione", async () => {
    const params = { client_id: "stw_oci_x", redirect_uri: "https://app.example.com/cb", response_type: "code" as const, code_challenge: "a".repeat(43), code_challenge_method: "S256" as const, state: "s" };
    const g = fake({ app: { id: APP, name: "App" }, redirectHost: "app.example.com", projects: [], consented: false });
    expect((await g.c.oauthAuthorize.info(params)).newProjectIds).toEqual([]);
    const url = new URL(last(g.fetchImpl).url, "http://x");
    expect(url.pathname).toBe("/api/oauth/authorize/info");
    expect(url.searchParams.get("redirect_uri")).toBe("https://app.example.com/cb");
    const d = fake({ redirectTo: "https://app.example.com/cb?code=c&state=s" });
    expect((await d.c.oauthAuthorize.decide({ ...params, decision: "allow" })).redirectTo).toContain("code=c");
    expect(last(d.fetchImpl)).toMatchObject({ url: "/api/oauth/authorize", method: "POST", body: { decision: "allow" } });
  });
});
