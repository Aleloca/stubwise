import { randomBytes } from "node:crypto";
import { personalAccessTokens } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createOAuthToken, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { resetApiKeyRateLimits } from "./api-key-rate-limit.js";

// «Accedi con Stubwise» (fetta 6, task 7): il token di un'app chiama solo la
// superficie PUBBLICA (come una chiave), non conia token, non apre la
// cassaforte, non soddisfa mai una riconferma, e ha il tetto della sua app.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  await addMember(app, a, seeded.memberId, "developer");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

describe("la superficie del token di un'app", () => {
  it("`POST /api/pats`: 403 `oauth_not_allowed`, nessun PAT nuovo", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const before = await t.db.select().from(personalAccessTokens).where(eq(personalAccessTokens.userId, seeded.memberId));
    const res = await app.inject({ method: "POST", url: "/api/pats", headers: tok.headers, payload: { name: "x" } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "oauth_not_allowed" });
    expect(await t.db.select().from(personalAccessTokens).where(eq(personalAccessTokens.userId, seeded.memberId))).toHaveLength(before.length);
  });

  it("la cassaforte e una rotta interna della persona: 403 `oauth_not_allowed`", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    for (const url of ["/api/vault/status", "/api/me/notification-prefs", "/api/inbox"]) {
      const res = await app.inject({ method: "GET", url, headers: tok.headers });
      expect(res.statusCode, url).toBe(403);
      expect(res.json(), url).toMatchObject({ code: "oauth_not_allowed" });
    }
  });

  it("una rotta pubblica passa: `GET /api/auth/me` e i progetti", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: tok.headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/projects", headers: tok.headers })).statusCode).toBe(200);
  });

  it("il tetto dell'app: la terza è 429 `rate_limited` con Retry-After; un'altra app e il cookie passano", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a], rateLimitPerMinute: 2 });
    const other = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const call = (headers: Record<string, string>) => app.inject({ method: "GET", url: "/api/auth/me", headers });
    expect((await call(tok.headers)).statusCode).toBe(200);
    expect((await call(tok.headers)).statusCode).toBe(200);
    const third = await call(tok.headers);
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ code: "rate_limited" });
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
    expect((await call(other.headers)).statusCode).toBe(200);
    expect((await call({ cookie: seeded.memberCookie })).statusCode).toBe(200);
  });
});
