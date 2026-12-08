import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectAccessPermissionsSql, projectAccessRowCounts } from "./member-permissions.js";
import {
  apiKeyProjects,
  apiKeys,
  changeLog,
  departmentMembers,
  departmentProjectPermissions,
  departments,
  projectAccess,
  projects,
  roles,
  users,
} from "./schema.js";
import { expectSqlState, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0259 (chiavi API, fetta 1 di «API pubbliche», 7 dic 2026):
 * `users.is_api_key`, `api_keys`, `api_key_projects`, il ruolo d'istanza
 * vuoto `api_key_base`, la terza fonte `api_key` della vista
 * `project_access`, `actor_kind = 'api_key'` nel registro.
 */
let t: TestDb;
let creator: string;
const roleId = async (presetKey: string) => (await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, presetKey)))[0]!.id;
const mkProject = async (name: string) =>
  (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;

/** Una chiave come la scriverà il servizio (Task 3): utente di servizio + riga + perimetro. */
async function mkKey(opts: { allProjects: boolean; projectIds?: string[]; projectRole?: string; revoked?: boolean }) {
  const [u] = await t.db
    .insert(users)
    .values({ email: `api-key-${randomUUID()}@api-key.stubwise.invalid`, passwordHash: "!api-key-no-login", role: "member", isApiKey: true, instanceRoleId: await roleId("api_key_base") })
    .returning();
  const [k] = await t.db
    .insert(apiKeys)
    .values({
      name: "Chiave",
      serviceUserId: u!.id,
      tokenHash: randomUUID(),
      allProjects: opts.allProjects,
      projectRoleId: await roleId(opts.projectRole ?? "viewer"),
      createdByUserId: creator,
      ...(opts.revoked ? { revokedAt: new Date() } : {}),
    })
    .returning();
  for (const projectId of opts.projectIds ?? []) await t.db.insert(apiKeyProjects).values({ apiKeyId: k!.id, projectId });
  return { keyId: k!.id, userId: u!.id };
}
const accessRows = (userId: string) =>
  t.db.select({ projectId: projectAccess.projectId, roleId: projectAccess.roleId, source: projectAccess.source }).from(projectAccess).where(eq(projectAccess.userId, userId));
const permsOf = async (projectId: string, userId: string) =>
  (await t.db.execute<{ p: string[] | null }>(sql`select ${projectAccessPermissionsSql(sql`${projectId}::uuid`, sql`${userId}::uuid`)} as p`))[0]!.p;

beforeAll(async () => {
  t = await startTestDb();
  creator = (await t.db.insert(users).values({ email: `c-${randomUUID()}@acme.test`, passwordHash: "x", role: "member" }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

describe("migrazione 0259", () => {
  it("il ruolo d'istanza `api_key_base` esiste, vuoto", async () => {
    const [r] = await t.db.select().from(roles).where(eq(roles.presetKey, "api_key_base"));
    expect(r).toMatchObject({ scope: "instance", permissions: [] });
  });

  it("una chiave «tutti»: anche un progetto creato DOPO ha la riga `api_key` col ruolo di progetto", async () => {
    const { userId } = await mkKey({ allProjects: true });
    const later = await mkProject("Dopo");
    const rows = await accessRows(userId);
    expect(rows.find((r) => r.projectId === later)).toEqual({ projectId: later, roleId: await roleId("viewer"), source: "api_key" });
  });

  it("una chiave a elenco: solo i suoi progetti; i permessi sono quelli del ruolo, null fuori perimetro", async () => {
    const a = await mkProject("A");
    const b = await mkProject("B");
    const { userId } = await mkKey({ allProjects: false, projectIds: [a], projectRole: "developer" });
    expect((await accessRows(userId)).map((r) => r.projectId)).toEqual([a]);
    const [dev] = await t.db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.presetKey, "developer"));
    expect([...(await permsOf(a, userId))!].sort()).toEqual([...dev!.permissions].sort());
    expect(await permsOf(b, userId)).toBeNull();
  });

  it("una chiave revocata non ha righe", async () => {
    const a = await mkProject("Revocata");
    const { userId } = await mkKey({ allProjects: false, projectIds: [a], revoked: true });
    const all = await mkKey({ allProjects: true, revoked: true });
    expect(await accessRows(userId)).toEqual([]);
    expect(await accessRows(all.userId)).toEqual([]);
  });

  it("chi legge PERSONE dalla vista con `projectAccessRowCounts` non vede mai l'utente di servizio", async () => {
    const a = await mkProject("Persone");
    const { userId } = await mkKey({ allProjects: false, projectIds: [a] });
    const rows = await t.db.select({ userId: projectAccess.userId }).from(projectAccess).where(and(eq(projectAccess.projectId, a), projectAccessRowCounts));
    expect(rows.map((r) => r.userId)).not.toContain(userId);
  });

  it("l'utente di servizio non entra nel reparto di ripiego, e un reparto non gli aggiunge permessi", async () => {
    const a = await mkProject("Reparti");
    const { userId } = await mkKey({ allProjects: false, projectIds: [a] });
    expect(await t.db.select().from(departmentMembers).where(eq(departmentMembers.userId, userId))).toEqual([]);
    // Anche messo a mano in un reparto con un permesso di progetto, la chiave resta col suo ruolo.
    const [dept] = await t.db.select({ id: departments.id }).from(departments).where(eq(departments.isDefault, true));
    await t.db.insert(departmentMembers).values({ departmentId: dept!.id, userId, position: 0 });
    await t.db.insert(departmentProjectPermissions).values({ departmentId: dept!.id, permission: "release.merge" }).onConflictDoNothing();
    expect(await permsOf(a, userId)).not.toContain("release.merge");
  });

  it("il trigger dello scope: un ruolo d'istanza come ruolo di progetto, e viceversa, è rifiutato", async () => {
    const { keyId } = await mkKey({ allProjects: true });
    await expectSqlState(t.db.update(apiKeys).set({ projectRoleId: await roleId("user") }).where(eq(apiKeys.id, keyId)), "23514");
    await expectSqlState(t.db.update(apiKeys).set({ instanceRoleId: await roleId("viewer") }).where(eq(apiKeys.id, keyId)), "23514");
    await t.db.update(apiKeys).set({ instanceRoleId: await roleId("user") }).where(eq(apiKeys.id, keyId));
  });

  it("una chiave viva ha sempre il suo ruolo di progetto; una revocata lo perde se il ruolo si elimina", async () => {
    const [r] = await t.db.insert(roles).values({ name: `Ruolo ${randomUUID().slice(0, 6)}`, scope: "project", permissions: [] }).returning();
    const live = await mkKey({ allProjects: true });
    await expectSqlState(t.db.update(apiKeys).set({ projectRoleId: null }).where(eq(apiKeys.id, live.keyId)), "23514");
    const revoked = await mkKey({ allProjects: true, revoked: true });
    await t.db.update(apiKeys).set({ projectRoleId: r!.id }).where(eq(apiKeys.id, revoked.keyId));
    await t.db.delete(roles).where(eq(roles.id, r!.id));
    const [k] = await t.db.select({ role: apiKeys.projectRoleId }).from(apiKeys).where(eq(apiKeys.id, revoked.keyId));
    expect(k!.role).toBeNull();
  });

  it("i CHECK: nome vuoto, tetto fuori da 1–6000", async () => {
    const { keyId } = await mkKey({ allProjects: true });
    await expectSqlState(t.db.update(apiKeys).set({ name: "  " }).where(eq(apiKeys.id, keyId)), "23514");
    await expectSqlState(t.db.update(apiKeys).set({ rateLimitPerMinute: 0 }).where(eq(apiKeys.id, keyId)), "23514");
    await expectSqlState(t.db.update(apiKeys).set({ rateLimitPerMinute: 6001 }).where(eq(apiKeys.id, keyId)), "23514");
    const [k] = await t.db.select({ rate: apiKeys.rateLimitPerMinute }).from(apiKeys).where(eq(apiKeys.id, keyId));
    expect(k!.rate).toBe(600);
  });

  it("il registro ammette l'attore `api_key`, non `foo`", async () => {
    const row = { actorEmail: "k@api-key.stubwise.invalid", type: "api_key.created", subjectKind: "api_key", subjectId: randomUUID() };
    await t.db.insert(changeLog).values({ ...row, actorKind: "api_key" });
    await expectSqlState(t.db.insert(changeLog).values({ ...row, actorKind: "foo" as "api_key" }), "23514");
  });

  it("cancellare un progetto toglie il perimetro (cascade), non la chiave", async () => {
    const a = await mkProject("Via");
    const { keyId } = await mkKey({ allProjects: false, projectIds: [a] });
    await t.db.delete(projects).where(eq(projects.id, a));
    expect(await t.db.select().from(apiKeyProjects).where(eq(apiKeyProjects.apiKeyId, keyId))).toEqual([]);
    expect(await t.db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.id, keyId))).toHaveLength(1);
  });
});
