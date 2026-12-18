import { randomBytes } from "node:crypto";
import { automations, taskFilters } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import type { RouteOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { isPublicRoute } from "../api/public-surface.js";
import { createRouteCollector } from "../mcp/catalog.js";
import { addMember, createOAuthToken, seedUsers, type SeededUsers } from "../test/fixtures.js";
import type { RouteAccess } from "./access.js";
import { resetApiKeyRateLimits } from "./api-key-rate-limit.js";
import { OAUTH_USER_ROUTES, oauthRouteRefusal } from "./oauth-routes.js";

/**
 * «Accedi con Stubwise» (review di sicurezza della #226, rilievi 1 e 2): quali
 * rotte raggiunge il token di un'app, FAIL-CLOSED. Ogni rotta `user` pubblica
 * sta nell'elenco chiuso, permessa o negata col motivo; una nuova fa fallire
 * questo test finché non la si classifica. D10: niente contenuto personale.
 * D11: le automazioni si leggono, non si scrivono né si eseguono.
 */

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
const collector = createRouteCollector();
type Route = { key: string; config: RouteOptions["config"] & { access?: RouteAccess } };
let routes: Route[] = [];

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64"), onRoute: collector.hook });
  seeded = await seedUsers(app);
  routes = collector
    .routes()
    .flatMap((r) => (Array.isArray(r.method) ? r.method : [r.method]).filter((m) => m !== "HEAD").map((m) => ({ key: `${m} ${r.url}`, config: r.config as Route["config"] })));
  ({ projectId: a } = await seedRepository(t.db));
  await addMember(app, a, seeded.memberId, "project_lead");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

describe("la classificazione chiusa delle rotte per il token di un'app", () => {
  it("ogni rotta `user` pubblica è classificata, e ogni voce dell'elenco esiste", () => {
    const userPublic = routes.filter((r) => isPublicRoute(r.config) && r.config.access?.kind === "user").map((r) => r.key);
    expect(userPublic.length).toBeGreaterThan(100);
    expect(userPublic.filter((k) => !(k in OAUTH_USER_ROUTES))).toEqual([]);
    const keys = new Set(routes.map((r) => r.key));
    expect(Object.keys(OAUTH_USER_ROUTES).filter((k) => !keys.has(k))).toEqual([]);
    // Ogni voce ha il suo motivo.
    expect(Object.entries(OAUTH_USER_ROUTES).filter(([, e]) => e.why.trim() === "").map(([k]) => k)).toEqual([]);
  });

  it("fail-closed: una rotta `user` non classificata, o non pubblica, è negata", () => {
    const user = { access: { kind: "user" }, mcp: { action: "x.y", summary: "s", effect: "read" } } as Route["config"];
    expect(oauthRouteRefusal("GET", "/api/rotta-nuova", user)).toMatchObject({ code: "oauth_not_allowed" });
    expect(oauthRouteRefusal("GET", "/api/inbox", { access: { kind: "user" } } as Route["config"])).toMatchObject({ code: "oauth_not_allowed" });
    const project = { access: { kind: "project" }, mcp: { action: "x.y", summary: "s", effect: "read" } } as unknown as Route["config"];
    expect(oauthRouteRefusal("GET", "/api/qualunque", project)).toBeNull();
  });

  it("D10 e D11 nell'elenco: posta, Google, filtri, esecuzioni negati; le scritture delle automazioni col loro codice", () => {
    const code = (key: string) => {
      const e = OAUTH_USER_ROUTES[key];
      return e && !e.allow ? e.code : null;
    };
    expect(code("GET /api/drive/google/outside")).toBe("oauth_personal_content");
    expect(code("GET /api/drive/google/links")).toBe("oauth_personal_content");
    expect(code("POST /api/projects/:projectId/drive/google/files")).toBe("oauth_personal_content");
    expect(code("GET /api/filters")).toBe("oauth_personal_content");
    expect(code("GET /api/automation-runs")).toBe("oauth_personal_content");
    // Seconda verifica della review: le chiusure portano la mail fonte e agiscono sulle proposte della casella.
    for (const key of ["GET /api/closures/", "POST /api/closures/:id/confirm", "POST /api/closures/:id/dismiss", "POST /api/closures/:id/reopen"]) {
      expect(code(key), key).toBe("oauth_personal_content");
    }
    for (const key of [
      "POST /api/automations",
      "PATCH /api/automations/:code",
      "POST /api/automations/:code/publish",
      "POST /api/automations/:code/activate",
      "POST /api/automations/:code/runs",
    ]) {
      expect(code(key), key).toBe("oauth_automation_not_allowed");
    }
    expect(OAUTH_USER_ROUTES["GET /api/automations"]?.allow).toBe(true);
    expect(OAUTH_USER_ROUTES["GET /api/automations/:code"]?.allow).toBe(true);
  });
});

describe("D11 e D10 via HTTP, coi corpi validi", () => {
  it("col token le automazioni si leggono ma non si creano, modificano, pubblicano, accendono né eseguono; col cookie sì", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const as = (headers: Record<string, string>) => ({ headers: { ...headers, "content-type": "application/json" } });
    const create = await app.inject({ method: "POST", url: "/api/automations", ...as(tok.headers), payload: { name: "Dal token", projectId: a } });
    expect(create.statusCode, create.body).toBe(403);
    expect(create.json()).toMatchObject({ code: "oauth_automation_not_allowed" });
    expect(await t.db.select().from(automations).where(eq(automations.name, "Dal token"))).toHaveLength(0);

    const viaCookie = await app.inject({ method: "POST", url: "/api/automations", headers: { cookie: seeded.memberCookie }, payload: { name: "Dal browser", projectId: a } });
    expect(viaCookie.statusCode, viaCookie.body).toBe(201);
    const code = (viaCookie.json() as { code: string }).code;

    for (const [method, url, payload] of [
      ["PATCH", `/api/automations/${code}`, { name: "Rinominata" }],
      ["POST", `/api/automations/${code}/publish`, {}],
      ["POST", `/api/automations/${code}/activate`, {}],
      ["POST", `/api/automations/${code}/runs`, {}],
    ] as const) {
      const res = await app.inject({ method, url, ...as(tok.headers), payload });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
      expect(res.json()).toMatchObject({ code: "oauth_automation_not_allowed" });
    }
    const [row] = await t.db.select().from(automations).where(eq(automations.code, code));
    expect(row!.name).toBe("Dal browser");
    const read = await app.inject({ method: "GET", url: `/api/automations/${code}`, headers: tok.headers });
    expect(read.statusCode, read.body).toBe(200);
  });

  it("i filtri salvati e il Drive personale: 403 `oauth_personal_content`, e il filtro resta della persona", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    await t.db.insert(taskFilters).values({ ownerId: seeded.memberId, name: "Mio", visibility: "private", criteria: {}, view: "list", groupBy: "none" });
    for (const url of ["/api/filters", "/api/drive/google/outside", "/api/drive/google/links", "/api/automation-runs"]) {
      const res = await app.inject({ method: "GET", url, headers: tok.headers });
      expect(res.statusCode, url).toBe(403);
      expect(res.json(), url).toMatchObject({ code: "oauth_personal_content" });
    }
    expect((await app.inject({ method: "GET", url: "/api/filters", headers: { cookie: seeded.memberCookie } })).statusCode).toBe(200);
  });
});
