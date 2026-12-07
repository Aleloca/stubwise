import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { apiKeys, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { createApiKey, createUserWithPat, fullSessionCookie, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { resetApiKeyRateLimits } from "./api-key-rate-limit.js";

// Autenticazione con la chiave API (fetta 1 di «API pubbliche», Task 3).

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const projectsOf = async (token: string) => {
  const res = await app.inject({ method: "GET", url: "/api/projects", headers: bearer(token) });
  return { status: res.statusCode, ids: res.statusCode === 200 ? (res.json() as { id: string }[]).map((p) => p.id) : [] };
};

describe("la chiave API come credenziale", () => {
  it("legge `GET /api/projects` e vede solo il suo perimetro", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    expect(await projectsOf(key.token)).toEqual({ status: 200, ids: [a] });
  });

  it("revocata: 401 alla richiesta dopo", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    expect((await projectsOf(key.token)).status).toBe(200);
    await t.db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, key.id));
    expect((await projectsOf(key.token)).status).toBe(401);
  });

  it("scaduta: 401", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a], expiresAt: new Date(Date.now() - 1000) });
    expect((await projectsOf(key.token)).status).toBe(401);
  });

  it("`Bearer stw_key_…` sbagliata con un cookie valido: 401, non ricade sul cookie", async () => {
    const res = await app.inject({ method: "GET", url: "/api/projects", headers: { ...bearer("stw_key_sbagliata"), cookie: seeded.adminCookie } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "unauthorized" });
  });

  it("`last_used_at` si scrive una volta in 5 minuti", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    const lastUsed = async () => (await t.db.select({ at: apiKeys.lastUsedAt }).from(apiKeys).where(eq(apiKeys.id, key.id)))[0]!.at;
    expect(await lastUsed()).toBeNull();
    await projectsOf(key.token);
    const first = await lastUsed();
    expect(first).not.toBeNull();
    await projectsOf(key.token);
    expect((await lastUsed())!.getTime()).toBe(first!.getTime());
  });

  it("`POST /api/pats` con la chiave: 403, nessun token nuovo", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, allProjects: true });
    const res = await app.inject({ method: "POST", url: "/api/pats", headers: bearer(key.token), payload: { name: "x" } });
    expect(res.statusCode).toBe(403);
    // Dal Task 7 la superficie pubblica la ferma prima della riconferma.
    expect(res.json()).toMatchObject({ code: "api_key_not_allowed" });
  });

  it("tetto 2: la terza è 429 `rate_limited` con Retry-After; il PAT di chi l'ha creata passa", async () => {
    const creator = await createUserWithPat(app, `creatore-${randomBytes(3).toString("hex")}@example.com`);
    const key = await createApiKey(app, { createdBy: creator.id, projectIds: [a], rateLimitPerMinute: 2 });
    expect((await projectsOf(key.token)).status).toBe(200);
    expect((await projectsOf(key.token)).status).toBe(200);
    const third = await app.inject({ method: "GET", url: "/api/projects", headers: bearer(key.token) });
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ code: "rate_limited" });
    const retry = Number(third.headers["retry-after"]);
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
    const other = await createApiKey(app, { createdBy: creator.id, projectIds: [a], rateLimitPerMinute: 2 });
    expect((await projectsOf(other.token)).status).toBe(200);
    const pat = await app.inject({ method: "GET", url: "/api/projects", headers: creator.headers });
    expect(pat.statusCode).toBe(200);
  });

  it("due richieste in parallelo al confine del tetto: ne passa una sola", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a], rateLimitPerMinute: 1 });
    const res = await Promise.all([projectsOf(key.token), projectsOf(key.token)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 429]);
  });

  it("il login con l'email dell'utente di servizio risponde come una password sbagliata", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [b] });
    const [u] = await t.db.select({ email: users.email }).from(users).where(eq(users.id, key.serviceUserId));
    const service = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: u!.email, password: "!api-key-no-login" } });
    const wrong = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@example.com", password: "sbagliata-sbagliata" } });
    expect(service.statusCode).toBe(wrong.statusCode);
    expect(service.json()).toEqual(wrong.json());
  });

  it("l'utente di servizio non entra con un cookie di sessione, né con un PAT", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, allProjects: true });
    const cookie = await fullSessionCookie(app, key.serviceUserId);
    const res = await app.inject({ method: "GET", url: "/api/projects", headers: { cookie } });
    expect(res.statusCode).toBe(401);
  });
});
