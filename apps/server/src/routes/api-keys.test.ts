import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { apiKeys, changeLog, roles, sessions, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { apiKeyCreatedSchema, apiKeyListSchema, apiKeyViewSchema } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { addMember, createUserWithPat, createUserWithSession, presetRoleId, seedUsers, type SeededUsers } from "../test/fixtures.js";

// Servizio e rotte delle chiavi API (fetta 1 di «API pubbliche», Task 6).

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;
let viewerRole: string;
let leadRole: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
  viewerRole = await presetRoleId(app, "viewer");
  leadRole = await presetRoleId(app, "project_lead");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

const admin = () => ({ cookie: seeded.adminCookie });
const send = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, headers: Record<string, string>, payload?: object) =>
  app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const create = async (headers: Record<string, string>, body: object) => {
  const res = await send("POST", "/api/api-keys", headers, body);
  expect(res.statusCode, res.body).toBe(201);
  return apiKeyCreatedSchema.parse(res.json());
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const person = async (prefix: string) => createUserWithSession(app, `${prefix}-${randomUUID().slice(0, 6)}@example.com`);
const logOf = async (keyId: string) =>
  t.db.select({ type: changeLog.type, projectId: changeLog.projectId, data: changeLog.data }).from(changeLog).where(eq(changeLog.subjectId, keyId)).orderBy(changeLog.at);

describe("creare una chiave", () => {
  it("un full admin crea una chiave «tutti»: 201 col token `stw_key_…`, che funziona; il token non è in GET né nel registro", async () => {
    const created = await create(admin(), { name: "Report direzione", allProjects: true, projectRoleId: viewerRole });
    expect(created.token).toMatch(/^stw_key_[0-9a-f]{48}$/);
    expect(created.key).toMatchObject({ name: "Report direzione", allProjects: true, projectRole: { id: viewerRole }, instanceRole: null, rateLimitPerMinute: 600, canManage: true });
    expect((await send("GET", "/api/projects", bearer(created.token))).statusCode).toBe(200);
    const list = await send("GET", "/api/api-keys", admin());
    expect(list.body).not.toContain(created.token);
    expect((await send("GET", `/api/api-keys/${created.key.id}`, admin())).body).not.toContain(created.token);
    const withToken = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from ${changeLog} where ${changeLog.data}::text like ${`%${created.token.slice(8, 30)}%`}`);
    expect(withToken[0]!.n).toBe(0);
    const [row] = await t.db.select({ hash: apiKeys.tokenHash }).from(apiKeys).where(eq(apiKeys.id, created.key.id));
    const withHash = await t.db.execute<{ n: number }>(sql`select count(*)::int as n from ${changeLog} where ${changeLog.data}::text like ${`%${row!.hash}%`}`);
    expect(withHash[0]!.n).toBe(0);
    expect((await logOf(created.key.id)).map((e) => e.type)).toEqual(["api_key.created"]);
  });

  it("senza riconferma: 403 `reauth_required`; con un PAT: 403 `session_required`; nessuna riga", async () => {
    const stale = await person("stale");
    await t.db.update(users).set({ instanceRoleId: await presetRoleId(app, "admin") }).where(eq(users.id, stale.id));
    await t.db.update(sessions).set({ secondFactorAt: new Date(Date.now() - 3_600_000) }).where(eq(sessions.userId, stale.id));
    const before = (await t.db.select().from(apiKeys)).length;
    const res = await send("POST", "/api/api-keys", stale.headers, { name: "x", allProjects: true, projectRoleId: viewerRole });
    expect([res.statusCode, res.json().code]).toEqual([403, "reauth_required"]);
    const pat = await createUserWithPat(app, `pat-${randomUUID().slice(0, 6)}@example.com`);
    const viaPat = await send("POST", "/api/api-keys", pat.headers, { name: "x", allProjects: true, projectRoleId: viewerRole });
    expect([viaPat.statusCode, viaPat.json().code]).toEqual([403, "session_required"]);
    expect((await t.db.select().from(apiKeys)).length).toBe(before);
  });

  it("un Project Lead di A crea su A col Viewer: 201, con una voce d'istanza e una di progetto; con un ruolo d'istanza: 403 `forbidden`", async () => {
    const lead = await person("lead");
    await addMember(app, a, lead.id, "project_lead");
    const created = await create(lead.headers, { name: "Dashboard Acme", allProjects: false, projectIds: [a], projectRoleId: viewerRole });
    expect(created.key.projects.map((p) => p.id)).toEqual([a]);
    expect((await logOf(created.key.id)).map((e) => [e.type, e.projectId])).toEqual([["api_key.created", null], ["project.api_key_created", a]]);
    const userRole = await presetRoleId(app, "user");
    const res = await send("POST", "/api/api-keys", lead.headers, { name: "Con istanza", allProjects: false, projectIds: [a], projectRoleId: viewerRole, instanceRoleId: userRole });
    expect([res.statusCode, res.json().code]).toEqual([403, "forbidden"]);
    const all = await send("POST", "/api/api-keys", lead.headers, { name: "Tutti", allProjects: true, projectRoleId: viewerRole });
    expect([all.statusCode, all.json().code]).toEqual([403, "forbidden"]);
  });

  it("chi ha `project.settings.manage` su A ma è Developer, e chiede il Project Lead: 403 `escalation` col permesso che manca", async () => {
    const dev = await person("dev");
    await addMember(app, a, dev.id, "developer");
    const [custom] = await t.db
      .insert(roles)
      .values({ name: `Dev che gestisce ${randomUUID().slice(0, 6)}`, scope: "project", permissions: [...(await t.db.select({ p: roles.permissions }).from(roles).where(eq(roles.presetKey, "developer")))[0]!.p, "project.settings.manage"] })
      .returning();
    await t.db.execute(sql`update project_members set role_id = ${custom!.id} where project_id = ${a} and user_id = ${dev.id}`);
    const res = await send("POST", "/api/api-keys", dev.headers, { name: "Troppo", allProjects: false, projectIds: [a], projectRoleId: leadRole });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject({ code: "escalation" });
    expect(res.json().missing.length).toBeGreaterThan(0);
  });

  it("un ruolo d'istanza con `instance.full_admin` (anche personalizzato), da un full admin: 400 `full_admin_not_allowed`, nessuna riga", async () => {
    const [custom] = await t.db.insert(roles).values({ name: `Quasi admin ${randomUUID().slice(0, 6)}`, scope: "instance", permissions: ["instance.full_admin", "users.manage"] }).returning();
    const keys = (await t.db.select().from(apiKeys)).length;
    const people = (await t.db.select().from(users)).length;
    for (const roleId of [await presetRoleId(app, "admin"), custom!.id]) {
      const res = await send("POST", "/api/api-keys", admin(), { name: "Admin", allProjects: false, projectIds: [a], projectRoleId: viewerRole, instanceRoleId: roleId });
      expect([res.statusCode, res.json().code]).toEqual([400, "full_admin_not_allowed"]);
    }
    expect((await t.db.select().from(apiKeys)).length).toBe(keys);
    expect((await t.db.select().from(users)).length).toBe(people);
  });

  it("perimetro vuoto: 400 `empty_perimeter`; scadenza passata: 400 `invalid_expiry`; ruolo di scope sbagliato: 400 `invalid_role_scope`", async () => {
    const empty = await send("POST", "/api/api-keys", admin(), { name: "Vuota", allProjects: false, projectIds: [], projectRoleId: viewerRole });
    expect([empty.statusCode, empty.json().code]).toEqual([400, "empty_perimeter"]);
    const past = await send("POST", "/api/api-keys", admin(), { name: "Scaduta", allProjects: true, projectRoleId: viewerRole, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect([past.statusCode, past.json().code]).toEqual([400, "invalid_expiry"]);
    const scope = await send("POST", "/api/api-keys", admin(), { name: "Scope", allProjects: true, projectRoleId: await presetRoleId(app, "user") });
    expect([scope.statusCode, scope.json().code]).toEqual([400, "invalid_role_scope"]);
  });

  it("su A+B, Project Lead su A e Developer su B: 403 `forbidden` (su B non gestisce le impostazioni), anche se il Viewer non è un'escalation", async () => {
    const both = await person("lead-dev");
    await addMember(app, a, both.id, "project_lead");
    await addMember(app, b, both.id, "developer");
    const res = await send("POST", "/api/api-keys", both.headers, { name: "Due", allProjects: false, projectIds: [a, b], projectRoleId: viewerRole });
    expect([res.statusCode, res.json().code]).toEqual([403, "forbidden"]);
  });

  it("un progetto che chi crea non vede: 404 `not_found`", async () => {
    const lead = await person("lead2");
    await addMember(app, a, lead.id, "project_lead");
    const res = await send("POST", "/api/api-keys", lead.headers, { name: "Fuori", allProjects: false, projectIds: [b], projectRoleId: viewerRole });
    expect([res.statusCode, res.json().code]).toEqual([404, "not_found"]);
  });
});

describe("vedere e gestire", () => {
  it("una chiave su A+B vista da chi gestisce solo A: in sola lettura, B contato fra i nascosti; PATCH, rigenera, revoca → 403", async () => {
    const created = await create(admin(), { name: "Due progetti", allProjects: false, projectIds: [a, b], projectRoleId: viewerRole });
    const lead = await person("solo-a");
    await addMember(app, a, lead.id, "project_lead");
    const list = apiKeyListSchema.parse((await send("GET", "/api/api-keys", lead.headers)).json());
    expect(list.items.find((k) => k.id === created.key.id)).toMatchObject({ canManage: false, projects: [{ id: a }], hiddenProjectCount: 1 });
    const forProject = apiKeyListSchema.parse((await send("GET", `/api/projects/${a}/api-keys`, lead.headers)).json());
    expect(forProject.items.map((k) => k.id)).toContain(created.key.id);
    for (const [method, url, payload] of [
      ["PATCH", `/api/api-keys/${created.key.id}`, { name: "Mia" }],
      ["POST", `/api/api-keys/${created.key.id}/regenerate`, undefined],
      ["POST", `/api/api-keys/${created.key.id}/revoke`, undefined],
    ] as const) {
      const res = await send(method, url, lead.headers, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    const outsider = await person("nessuno");
    expect((await send("GET", `/api/api-keys/${created.key.id}`, outsider.headers)).statusCode).toBe(404);
  });

  it("rigenerare: il token vecchio è 401, il nuovo passa", async () => {
    const created = await create(admin(), { name: "Da rigenerare", allProjects: false, projectIds: [a], projectRoleId: viewerRole });
    const res = await send("POST", `/api/api-keys/${created.key.id}/regenerate`, admin());
    expect(res.statusCode, res.body).toBe(200);
    const again = apiKeyCreatedSchema.parse(res.json());
    expect(again.token).not.toBe(created.token);
    expect((await send("GET", "/api/projects", bearer(created.token))).statusCode).toBe(401);
    expect((await send("GET", "/api/projects", bearer(again.token))).statusCode).toBe(200);
    expect((await logOf(created.key.id)).map((e) => e.type)).toEqual(["api_key.created", "project.api_key_created", "api_key.regenerated", "project.api_key_regenerated"]);
  });

  it("revocare: 401 alla richiesta dopo, `revokedAt`, fuori dall'elenco salvo `revoked=include`, utente di servizio disattivato; poi PATCH e rigenera → 409", async () => {
    const created = await create(admin(), { name: "Da revocare", allProjects: false, projectIds: [a], projectRoleId: viewerRole });
    expect((await send("POST", `/api/api-keys/${created.key.id}/revoke`, admin())).statusCode).toBe(204);
    expect((await send("GET", "/api/projects", bearer(created.token))).statusCode).toBe(401);
    const active = apiKeyListSchema.parse((await send("GET", "/api/api-keys", admin())).json());
    expect(active.items.map((k) => k.id)).not.toContain(created.key.id);
    const all = apiKeyListSchema.parse((await send("GET", "/api/api-keys?revoked=include", admin())).json());
    expect(all.items.find((k) => k.id === created.key.id)?.revokedAt).not.toBeNull();
    const [u] = await t.db.select({ deactivatedAt: users.deactivatedAt }).from(users).where(eq(users.id, created.key.serviceUserId));
    expect(u!.deactivatedAt).not.toBeNull();
    const patch = await send("PATCH", `/api/api-keys/${created.key.id}`, admin(), { name: "No" });
    expect([patch.statusCode, patch.json().code]).toEqual([409, "revoked"]);
    const regen = await send("POST", `/api/api-keys/${created.key.id}/regenerate`, admin());
    expect([regen.statusCode, regen.json().code]).toEqual([409, "revoked"]);
  });

  it("rinominare cambia il nome nel registro e in `GET /api/people`; modificare il perimetro scrive una voce in ogni progetto toccato", async () => {
    const created = await create(admin(), { name: "Vecchio nome", allProjects: false, projectIds: [a], projectRoleId: leadRole });
    const client = await send("POST", `/api/projects/${a}/clients`, bearer(created.token), { name: `Cliente ${randomUUID().slice(0, 6)}` });
    expect(client.statusCode, client.body).toBe(201);
    const res = await send("PATCH", `/api/api-keys/${created.key.id}`, admin(), { name: "Nome nuovo", projectIds: [a, b], rateLimitPerMinute: 60 });
    expect(res.statusCode, res.body).toBe(200);
    expect(apiKeyViewSchema.parse(res.json())).toMatchObject({ name: "Nome nuovo", rateLimitPerMinute: 60 });
    const people = (await send("GET", "/api/people", admin())).json() as { id: string; name: string }[];
    expect(people.find((p) => p.id === created.key.serviceUserId)?.name).toBe("Nome nuovo");
    const updates = (await logOf(created.key.id)).filter((e) => e.type.endsWith("api_key_updated") || e.type === "api_key.updated");
    expect(updates.map((e) => e.projectId).sort()).toEqual([null, a, b].sort());
    // Il nome nella voce scritta DALLA chiave è quello attuale.
    const page = (await send("GET", "/api/change-log", admin())).json() as { entries: { actor: { id: string | null; name: string | null } }[] };
    const byKey = page.entries.find((e) => e.actor.id === created.key.serviceUserId);
    expect(byKey?.actor.name).toBe("Nome nuovo");
  });

  it("`GET /api/projects/<A>/api-keys` per un Developer senza `project.settings.manage`: 403", async () => {
    const dev = await person("dev-only");
    await addMember(app, a, dev.id, "developer");
    expect((await send("GET", `/api/projects/${a}/api-keys`, dev.headers)).statusCode).toBe(403);
  });

  it("una chiave «tutti» compare nell'elenco del progetto", async () => {
    const created = await create(admin(), { name: "Tutti i progetti", allProjects: true, projectRoleId: viewerRole });
    const forProject = apiKeyListSchema.parse((await send("GET", `/api/projects/${b}/api-keys`, admin())).json());
    expect(forProject.items.map((k) => k.id)).toContain(created.key.id);
  });
});

describe("review della #194", () => {
  it("un ruolo d'istanza di una chiave viva non diventa full admin (409), e la chiave non vede fuori dal perimetro nemmeno se il ruolo lo diventa a mano", async () => {
    const [x] = await t.db.insert(roles).values({ name: `Istanza chiave ${randomUUID().slice(0, 6)}`, scope: "instance", permissions: ["users.invite"] }).returning();
    const created = await create(admin(), { name: "Con istanza", allProjects: false, projectIds: [a], projectRoleId: viewerRole, instanceRoleId: x!.id });
    const patch = await send("PATCH", `/api/roles/${x!.id}`, admin(), { permissions: ["users.invite", "instance.full_admin"] });
    expect([patch.statusCode, patch.json().code]).toEqual([409, "full_admin_not_allowed"]);
    expect((await t.db.select({ p: roles.permissions }).from(roles).where(eq(roles.id, x!.id)))[0]!.p).toEqual(["users.invite"]);
    // Difesa in profondità: anche scritto a mano, il full admin non arriva alla chiave.
    await t.db.update(roles).set({ permissions: ["users.invite", "instance.full_admin"] }).where(eq(roles.id, x!.id));
    expect((await send("GET", `/api/projects/${b}`, bearer(created.token))).statusCode).toBe(404);
    expect((await send("GET", `/api/projects/${a}`, bearer(created.token))).statusCode).toBe(200);
    await t.db.update(roles).set({ permissions: ["users.invite"] }).where(eq(roles.id, x!.id));
  });

  it("l'utente di servizio non entra come membro di un progetto: PUT del membro → 404 `user_not_found`", async () => {
    const created = await create(admin(), { name: "Non membro", allProjects: false, projectIds: [a], projectRoleId: viewerRole });
    const res = await send("PUT", `/api/projects/${b}/members/${created.key.serviceUserId}`, admin(), { roleId: leadRole });
    expect([res.statusCode, res.json().code]).toEqual([404, "user_not_found"]);
    expect((await send("GET", `/api/projects/${b}`, bearer(created.token))).statusCode).toBe(404);
  });

  it("un ruolo usato solo da chiavi revocate si elimina; la chiave resta nell'elenco senza ruolo, e l'utente di servizio torna al ruolo vuoto", async () => {
    const [pr] = await t.db.insert(roles).values({ name: `Progetto revocata ${randomUUID().slice(0, 6)}`, scope: "project", permissions: ["tickets.view_all"] }).returning();
    const [ir] = await t.db.insert(roles).values({ name: `Istanza revocata ${randomUUID().slice(0, 6)}`, scope: "instance", permissions: ["users.invite"] }).returning();
    const created = await create(admin(), { name: "Da revocare col ruolo", allProjects: false, projectIds: [a], projectRoleId: pr!.id, instanceRoleId: ir!.id });
    expect((await send("DELETE", `/api/roles/${pr!.id}`, admin())).statusCode).toBe(409);
    expect((await send("POST", `/api/api-keys/${created.key.id}/revoke`, admin())).statusCode).toBe(204);
    const [u] = await t.db.select({ roleId: users.instanceRoleId }).from(users).where(eq(users.id, created.key.serviceUserId));
    expect(u!.roleId).toBe(await presetRoleId(app, "api_key_base"));
    for (const id of [pr!.id, ir!.id]) {
      const del = await app.inject({ method: "DELETE", url: `/api/roles/${id}`, headers: admin() });
      expect(del.statusCode, del.body).toBeLessThan(300);
    }
    const all = apiKeyListSchema.parse((await send("GET", "/api/api-keys?revoked=include", admin())).json());
    expect(all.items.find((k) => k.id === created.key.id)).toMatchObject({ projectRole: null, instanceRole: null });
  });
});
