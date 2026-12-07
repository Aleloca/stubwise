import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { projects, roles, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { API_KEY_BASE_ROLE_PRESET } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { addMember, createApiKey, createUserWithSession, presetRoleId, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { projectIdsWithPermission, projectPermissionsFor, projectPermissionsMap, visibleProjectIds } from "./access.js";
import { findApiKeyUser } from "./session.js";
import { insertApiKeyRows } from "../services/api-keys.js";
import { isLastActiveFullAdmin } from "../services/roles.js";

// Il perimetro delle chiavi API nei permessi e nei ruoli (fetta 1 di «API
// pubbliche», Task 4): nessuna funzione di `access.ts` cambia, il perimetro
// arriva dalla vista `project_access`.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

const keyUser = async (token: string) => (await findApiKeyUser(t.db, `Bearer ${token}`))!;

describe("il perimetro di una chiave nelle funzioni di accesso", () => {
  it("chiave «tutti» col Viewer: un progetto creato DOPO c'è ovunque, coi permessi del Viewer; un archiviato no", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, allProjects: true });
    const { projectId: later } = await seedRepository(t.db);
    const { projectId: archived } = await seedRepository(t.db);
    await t.db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, archived));
    const user = await keyUser(key.token);
    const visible = await visibleProjectIds(t.db, user);
    expect(visible).not.toBe("all");
    expect(visible as string[]).toContain(later);
    expect(visible as string[]).not.toContain(archived);
    expect(Object.keys(await projectPermissionsMap(t.db, user))).toContain(later);
    expect(Object.keys(await projectPermissionsMap(t.db, user))).not.toContain(archived);
    expect(await projectIdsWithPermission(t.db, user, "tickets.view_all")).toContain(later);
    const [viewer] = await t.db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.presetKey, "viewer"));
    expect([...(await projectPermissionsFor(t.db, user, later))!].sort()).toEqual([...viewer!.permissions].sort());
    expect(await projectPermissionsFor(t.db, user, archived)).toBeNull();
  });

  it("chiave a elenco su A: `GET /api/projects/<B>` è 404, A risponde", async () => {
    const { projectId: a } = await seedRepository(t.db);
    const { projectId: b } = await seedRepository(t.db);
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    const headers = { authorization: `Bearer ${key.token}` };
    expect((await app.inject({ method: "GET", url: `/api/projects/${a}`, headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/projects/${b}`, headers })).statusCode).toBe(404);
  });

  it("i permessi d'istanza di una chiave senza ruolo d'istanza sono vuoti", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, allProjects: true });
    expect([...(await keyUser(key.token)).instancePermissions]).toEqual([]);
  });
});

describe("i ruoli usati da una chiave", () => {
  /** Un ruolo di progetto personalizzato coi permessi del Viewer. */
  async function customProjectRole(): Promise<string> {
    const [viewer] = await t.db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.presetKey, "viewer"));
    const [r] = await t.db.insert(roles).values({ name: `Chiave ${randomUUID().slice(0, 6)}`, scope: "project", permissions: viewer!.permissions }).returning();
    return r!.id;
  }
  /** Una persona con `roles.manage` d'istanza, Viewer su `viewerIn` e Project Lead su `leadIn`. */
  async function roleManager(viewerIn: string, leadIn: string) {
    const person = await createUserWithSession(app, `ruoli-${randomUUID().slice(0, 6)}@example.com`);
    const [r] = await t.db.insert(roles).values({ name: `Gestore ruoli ${randomUUID().slice(0, 6)}`, scope: "instance", permissions: ["roles.manage"] }).returning();
    await t.db.update(users).set({ instanceRoleId: r!.id }).where(eq(users.id, person.id));
    await addMember(app, viewerIn, person.id, "viewer");
    await addMember(app, leadIn, person.id, "project_lead");
    return person;
  }

  it("aggiungere un permesso a un ruolo usato SOLO da una chiave su P, senza averlo in P: 403 `escalation`", async () => {
    const { projectId: p } = await seedRepository(t.db);
    const { projectId: q } = await seedRepository(t.db);
    const role = await customProjectRole();
    await t.db.transaction((tx) =>
      insertApiKeyRows(tx, { name: "Solo P", allProjects: false, projectIds: [p], projectRoleId: role, instanceRoleId: null, rateLimitPerMinute: 600, expiresAt: null, createdBy: seeded.adminId }),
    );
    const person = await roleManager(p, q);
    const [current] = await t.db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.id, role));
    const res = await app.inject({ method: "PATCH", url: `/api/roles/${role}`, headers: person.headers, payload: { permissions: [...current!.permissions, "release.merge"] } });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject({ code: "escalation" });
  });

  it("un ruolo usato da una chiave è in uso: eliminarlo è 409 `role_in_use`", async () => {
    const role = await customProjectRole();
    const { projectId: p } = await seedRepository(t.db);
    await t.db.transaction((tx) =>
      insertApiKeyRows(tx, { name: "In uso", allProjects: false, projectIds: [p], projectRoleId: role, instanceRoleId: null, rateLimitPerMinute: 600, expiresAt: null, createdBy: seeded.adminId }),
    );
    const res = await app.inject({ method: "DELETE", url: `/api/roles/${role}`, headers: { cookie: seeded.adminCookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "role_in_use" });
  });

  it("anche un ruolo usato da una chiave «tutti» è in uso, e vale in ogni progetto per l'anti-escalation", async () => {
    const role = await customProjectRole();
    const { projectId: p } = await seedRepository(t.db);
    const { projectId: q } = await seedRepository(t.db);
    await t.db.transaction((tx) =>
      insertApiKeyRows(tx, { name: "Tutti", allProjects: true, projectIds: [], projectRoleId: role, instanceRoleId: null, rateLimitPerMinute: 600, expiresAt: null, createdBy: seeded.adminId }),
    );
    const del = await app.inject({ method: "DELETE", url: `/api/roles/${role}`, headers: { cookie: seeded.adminCookie } });
    expect(del.statusCode).toBe(409);
    const person = await roleManager(p, q);
    const [current] = await t.db.select({ permissions: roles.permissions }).from(roles).where(eq(roles.id, role));
    const res = await app.inject({ method: "PATCH", url: `/api/roles/${role}`, headers: person.headers, payload: { permissions: [...current!.permissions, "release.merge"] } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "escalation" });
  });

  it("una chiave Project Lead non salva l'ultimo gestore: togliere l'ultimo umano è 409 `last_manager`", async () => {
    const { projectId: p } = await seedRepository(t.db);
    const lead = await createUserWithSession(app, `lead-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, p, lead.id, "project_lead");
    await createApiKey(app, { createdBy: seeded.adminId, projectIds: [p], projectRolePreset: "project_lead" });
    const res = await app.inject({ method: "DELETE", url: `/api/projects/${p}/members/${lead.id}`, headers: { cookie: seeded.adminCookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "last_manager" });
  });

  it("`api_key_base` non si elenca, non si assegna a una persona, non si modifica né si elimina", async () => {
    const base = await presetRoleId(app, API_KEY_BASE_ROLE_PRESET);
    const list = await app.inject({ method: "GET", url: "/api/roles", headers: { cookie: seeded.adminCookie } });
    expect((list.json() as { id: string }[]).map((r) => r.id)).not.toContain(base);
    const assign = await app.inject({ method: "PATCH", url: `/api/users/${seeded.memberId}/instance-role`, headers: { cookie: seeded.adminCookie }, payload: { roleId: base } });
    expect(assign.statusCode).toBe(404);
    expect(assign.json()).toMatchObject({ code: "role_not_found" });
    const edit = await app.inject({ method: "PATCH", url: `/api/roles/${base}`, headers: { cookie: seeded.adminCookie }, payload: { name: "Mio" } });
    expect(edit.statusCode).toBe(409);
    expect(edit.json()).toMatchObject({ code: "role_required_by_system" });
    const del = await app.inject({ method: "DELETE", url: `/api/roles/${base}`, headers: { cookie: seeded.adminCookie } });
    expect(del.statusCode).toBe(409);
    expect(del.json()).toMatchObject({ code: "role_required_by_system" });
  });

  it("il conteggio dei full admin non conta l'utente di servizio", async () => {
    const [admin] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "admin"));
    const key = await createApiKey(app, { createdBy: seeded.adminId, allProjects: true });
    // A mano: una chiave non riceve mai `instance.full_admin` dalle rotte (Task 6); qui si prova la difesa del conteggio.
    await t.db.update(users).set({ instanceRoleId: admin!.id }).where(eq(users.id, key.serviceUserId));
    expect(await isLastActiveFullAdmin(t.db, seeded.adminId)).toBe(true);
    expect(await isLastActiveFullAdmin(t.db, key.serviceUserId)).toBe(false);
    await t.db.update(users).set({ instanceRoleId: await presetRoleId(app, API_KEY_BASE_ROLE_PRESET) }).where(eq(users.id, key.serviceUserId));
  });
});
