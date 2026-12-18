import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { createRouteCollector } from "../mcp/catalog.js";
import { isMcpAction } from "../mcp/route-mcp.js";
import { createApiKey, createUserWithPat, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { API_INTERNAL_REASONS, type ApiInternalReason } from "./public-surface.js";

/**
 * La superficie pubblica dell'API (fetta 1 di «API pubbliche», Task 7). La
 * regola attesa sta QUI, in UN posto, in ordine: chi aggiunge una rotta della
 * persona la dichiara interna sulla rotta (o col suo plugin), e questo test
 * dice se ha scelto il motivo giusto. Una rotta nuova sui dati è pubblica, e
 * da lì entra nel contratto (fetta 2).
 */
export function expectedInternal(method: string, url: string, owner: string | undefined): ApiInternalReason | null {
  if (owner === "mcp") return "mcp_client";
  if (/^\/api\/inbox(\/|$)/.test(url)) return "notifications";
  if (/^\/api\/me\/(mail|calendar|meetings|google)(\/|$|-)/.test(url)) return "mail_calendar";
  if (/^\/api\/chat(\/|$|s)/.test(url) || /^\/api\/claude\//.test(url)) return "conversation";
  if (/^\/api\/pats(\/|$)/.test(url) || /^\/api\/api-keys(\/|$)/.test(url) || url === "/api/projects/:projectId/api-keys") return "credentials";
  // «Accedi con Stubwise» (fetta 6): le app OAuth sono credenziali d'istanza.
  if (/^\/api\/oauth-apps(\/|$)/.test(url)) return "credentials";
  // Review della #195: la cassaforte (le sue rotte, le voci, quelle di un progetto) e il registro di sicurezza di una persona.
  if (/^\/api\/(vault|credentials)(\/|$)/.test(url) || /^\/api\/projects\/:projectId\/credentials(\/|$)/.test(url)) return "vault";
  if (url === "/api/users/:id/security-events") return "person";
  if (/^\/api\/me(\/|$)/.test(url)) return "person";
  if (/^\/api\/auth\//.test(url) && !(method === "GET" && url === "/api/auth/me")) return "person";
  if (/^\/api\/search\/history(\/|$)/.test(url)) return "person";
  if (/\/follow(s)?$/.test(url)) return "person";
  return null;
}

describe("il registro: ogni azione MCP dichiara se è interna, col motivo atteso", async () => {
  const collector = createRouteCollector();
  const app = buildApp({ onRoute: collector.hook });
  await app.ready();
  await app.close();
  const routes = collector.routes().flatMap((r) => (Array.isArray(r.method) ? r.method : [r.method]).map((method) => ({ method, url: r.url, config: r.config })));

  it("ogni azione MCP ha esattamente il `config.api` atteso", () => {
    const mismatches = routes
      .filter((r) => r.method !== "HEAD" && isMcpAction(r.config?.mcp))
      .map((r) => {
        const mcp = r.config!.mcp as { owner?: string };
        const expected = expectedInternal(r.method, r.url, mcp.owner);
        const actual = r.config?.api?.internal ?? null;
        return expected === actual ? null : `${r.method} ${r.url}: atteso ${expected ?? "pubblica"}, dichiarato ${actual ?? "pubblica"}`;
      })
      .filter((x): x is string => x !== null);
    expect(mismatches).toEqual([]);
  });

  it("i motivi stanno nell'elenco chiuso", () => {
    const reasons = new Set(routes.map((r) => r.config?.api?.internal).filter((x) => x !== undefined));
    expect([...reasons].filter((r) => !(API_INTERNAL_REASONS as readonly string[]).includes(r!))).toEqual([]);
  });

  it("nessuna rotta che non è un'azione MCP dichiara `config.api`", () => {
    expect(routes.filter((r) => !isMcpAction(r.config?.mcp) && r.config?.api !== undefined).map((r) => `${r.method} ${r.url}`)).toEqual([]);
  });

  it("la superficie non è vuota né tutta interna", () => {
    const actions = routes.filter((r) => isMcpAction(r.config?.mcp));
    expect(actions.filter((r) => r.config?.api === undefined).length).toBeGreaterThan(100);
    expect(actions.filter((r) => r.config?.api !== undefined).length).toBeGreaterThan(20);
  });
});

describe("una chiave sulle rotte interne", () => {
  let t: TestDb;
  let app: ReturnType<typeof buildApp>;
  let seeded: SeededUsers;
  let key: { token: string };
  beforeAll(async () => {
    t = await startTestDb();
    app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
    seeded = await seedUsers(app);
    const { projectId } = await seedRepository(t.db);
    key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [projectId] });
  }, 400_000);
  afterAll(async () => {
    await app?.close();
    await t?.stop();
  });
  beforeEach(() => resetApiKeyRateLimits());
  const asKey = (method: "GET" | "POST", url: string) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${key.token}` }, ...(method === "POST" ? { payload: { name: "x" } } : {}) });

  it("inbox, /me, le chiavi, i PAT: 403 `api_key_not_allowed`", async () => {
    for (const [method, url] of [
      ["GET", "/api/inbox"],
      ["GET", "/api/me/home"],
      ["GET", "/api/api-keys"],
      ["POST", "/api/pats"],
    ] as const) {
      const res = await asKey(method, url);
      expect([res.statusCode, res.json().code], `${method} ${url}`).toEqual([403, "api_key_not_allowed"]);
    }
  });

  it("`GET /api/auth/me` (i propri permessi) e `GET /api/projects` restano aperti", async () => {
    const me = await asKey("GET", "/api/auth/me");
    expect(me.statusCode).toBe(200);
    expect(me.json()).toHaveProperty("projectPermissions");
    expect((await asKey("GET", "/api/projects")).statusCode).toBe(200);
  });

  it("la classificazione non tocca i PAT: lo stesso `GET /api/inbox` con un PAT è 200", async () => {
    const pat = await createUserWithPat(app, "pat-inbox@example.com");
    expect((await app.inject({ method: "GET", url: "/api/inbox", headers: pat.headers })).statusCode).toBe(200);
  });
});
