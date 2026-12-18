import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { oauthAppProjects, oauthApps, oauthGrants, oauthTokens, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createOAuthToken, seedUsers, type SeededUsers } from "../test/fixtures.js";

// «Accedi con Stubwise» (fetta 6, task 4): il token d'accesso di un'app esterna
// come credenziale. La persona, senza permessi d'istanza, solo nei progetti
// dell'app che ha consentito; mai il cookie al posto di un token caduto.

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
  await addMember(app, a, seeded.memberId, "developer");
  await addMember(app, b, seeded.memberId, "developer");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

const projectsOf = async (headers: Record<string, string>) => {
  const res = await app.inject({ method: "GET", url: "/api/projects", headers });
  return { status: res.statusCode, ids: res.statusCode === 200 ? (res.json() as { id: string }[]).map((p) => p.id).sort() : [] };
};

describe("il token d'accesso di un'app OAuth come credenziale", () => {
  it("la persona vede solo i progetti dell'app che ha consentito", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    expect(await projectsOf(tok.headers)).toEqual({ status: 200, ids: [a] });
  });

  it("il full admin col token vede solo i progetti dell'app, non tutti", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.adminId, projectIds: [a] });
    expect(await projectsOf(tok.headers)).toEqual({ status: 200, ids: [a] });
  });

  it("`GET /api/auth/me`: nessun permesso d'istanza, permessi di progetto solo su A, ruolo `member`", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.adminId, projectIds: [a] });
    const res = await app.inject({ method: "GET", url: "/api/auth/me", headers: tok.headers });
    expect(res.statusCode).toBe(200);
    const me = res.json() as { user: { role: string }; instancePermissions?: string[]; projectPermissions?: Record<string, string[]> };
    expect(me.user.role).toBe("member");
    expect(me.instancePermissions ?? []).toEqual([]);
    expect(Object.keys(me.projectPermissions ?? {})).toEqual([a]);
  });

  it("un progetto aggiunto all'app DOPO il consenso non entra finché la persona non riconsente; uno tolto esce subito", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    await t.db.insert(oauthAppProjects).values({ appId: tok.appId, projectId: b });
    expect((await projectsOf(tok.headers)).ids).toEqual([a]);
    await t.db.update(oauthGrants).set({ projectIds: [a, b] }).where(eq(oauthGrants.id, tok.grantId));
    expect((await projectsOf(tok.headers)).ids).toEqual([a, b].sort());
    await t.db.delete(oauthAppProjects).where(eq(oauthAppProjects.projectId, a));
    expect((await projectsOf(tok.headers)).ids).toEqual([b]);
  });

  it("scaduto, revocato, consenso revocato, app disattivata, persona disattivata: 401", async () => {
    const expired = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a], accessExpiresAt: new Date(Date.now() - 1000) });
    expect((await projectsOf(expired.headers)).status).toBe(401);

    const revoked = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    await t.db.update(oauthTokens).set({ revokedAt: new Date() }).where(eq(oauthTokens.id, revoked.accessTokenId));
    expect((await projectsOf(revoked.headers)).status).toBe(401);

    const grant = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    await t.db.update(oauthGrants).set({ revokedAt: new Date() }).where(eq(oauthGrants.id, grant.grantId));
    expect((await projectsOf(grant.headers)).status).toBe(401);

    const disabled = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    await t.db.update(oauthApps).set({ disabledAt: new Date() }).where(eq(oauthApps.id, disabled.appId));
    expect((await projectsOf(disabled.headers)).status).toBe(401);

    const [u] = await t.db.insert(users).values({ email: `d-${randomBytes(3).toString("hex")}@example.com`, passwordHash: "x", role: "member" }).returning();
    const deactivated = await createOAuthToken(app, { userId: u!.id, projectIds: [a] });
    expect((await projectsOf(deactivated.headers)).status).toBe(200);
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, u!.id));
    expect((await projectsOf(deactivated.headers)).status).toBe(401);
  });

  it("il refresh come Bearer è 401; un `stw_o…` sbagliato con un cookie valido è 401 e non ricade sul cookie", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    expect((await projectsOf({ authorization: `Bearer ${tok.refresh}` })).status).toBe(401);
    expect((await projectsOf({ authorization: `Bearer ${tok.clientSecret}` })).status).toBe(401);
    const res = await app.inject({ method: "GET", url: "/api/projects", headers: { authorization: "Bearer stw_oat_sbagliato", cookie: seeded.adminCookie } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "unauthorized" });
  });

  it("`last_used_at` del token si scrive una volta in 5 minuti", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const lastUsed = async () => (await t.db.select({ at: oauthTokens.lastUsedAt }).from(oauthTokens).where(eq(oauthTokens.id, tok.accessTokenId)))[0]!.at;
    expect(await lastUsed()).toBeNull();
    await projectsOf(tok.headers);
    const first = await lastUsed();
    expect(first).not.toBeNull();
    await projectsOf(tok.headers);
    expect((await lastUsed())!.getTime()).toBe(first!.getTime());
  });

  it("lo stesso membro col cookie vede ancora A e B (il token non tocca la persona)", async () => {
    await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const res = await app.inject({ method: "GET", url: "/api/projects", headers: { cookie: seeded.memberCookie } });
    expect((res.json() as { id: string }[]).map((p) => p.id).sort()).toEqual([a, b].sort());
  });
});
