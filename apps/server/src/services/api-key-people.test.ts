import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { notifications, ticketFollowers } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { projectViewerIds } from "@stubwise/notifications";
import { buildApp } from "../app.js";
import { addMember, createApiKey, createUserWithSession, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";

// L'utente di servizio di una chiave API non è una persona (fetta 1 di «API
// pubbliche», Task 5): non è membro, gestore, assegnatario, follower né
// destinatario; compare solo in `GET /api/people` (`isApiKey`) e nel registro.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let p: string;
let key: { id: string; token: string; serviceUserId: string };
let lead: { id: string; headers: { cookie: string } };
let outsider: { id: string; headers: { cookie: string } };

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: p } = await seedRepository(t.db));
  key = await createApiKey(app, { createdBy: seeded.adminId, name: "Dashboard Acme", projectIds: [p], projectRolePreset: "project_lead" });
  lead = await createUserWithSession(app, `lead-${randomUUID().slice(0, 6)}@example.com`);
  await addMember(app, p, lead.id, "project_lead");
  outsider = await createUserWithSession(app, `fuori-${randomUUID().slice(0, 6)}@example.com`);
  const { projectId: other } = await seedRepository(t.db);
  await addMember(app, other, outsider.id, "project_lead");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

const get = (url: string, headers: Record<string, string>) => app.inject({ method: "GET", url, headers });

describe("l'utente di servizio non compare fra le persone", () => {
  it("non è nei membri del progetto, in Users, in People dell'Amministrazione, in «Chi può farlo?», fra i lettori del progetto", async () => {
    const admin = { cookie: seeded.adminCookie };
    for (const url of [`/api/projects/${p}/members`, `/api/projects/${p}/members/view`, "/api/users", "/api/admin/people", `/api/access/who-can?permission=tickets.view_all&projectId=${p}`]) {
      const res = await get(url, admin);
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      expect(res.body, url).not.toContain(key.serviceUserId);
    }
    expect(await projectViewerIds(t.db, p)).not.toContain(key.serviceUserId);
  });

  it("è in `GET /api/people` con `isApiKey` per un membro del progetto, non per chi non lo vede", async () => {
    const mine = (await get("/api/people", lead.headers)).json() as { id: string; name: string; isApiKey: boolean }[];
    expect(mine.find((x) => x.id === key.serviceUserId)).toMatchObject({ name: "Dashboard Acme", isApiKey: true });
    const theirs = (await get("/api/people", outsider.headers)).json() as { id: string }[];
    expect(theirs.map((x) => x.id)).not.toContain(key.serviceUserId);
    expect(((await get("/api/people", { cookie: seeded.adminCookie })).json() as { id: string }[]).map((x) => x.id)).toContain(key.serviceUserId);
  });
});

describe("l'utente di servizio non lavora come una persona", () => {
  it("assegnargli una task: 400 `assignee_not_found`", async () => {
    const res = await app.inject({ method: "POST", url: "/api/tasks", headers: lead.headers, payload: { projectId: p, title: "A una chiave", type: "bug", assigneeId: key.serviceUserId } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "assignee_not_found" });
  });

  it("una task creata con la chiave: la chiave non la segue e nessuna notifica le arriva", async () => {
    resetApiKeyRateLimits();
    const res = await app.inject({ method: "POST", url: "/api/tasks", headers: { authorization: `Bearer ${key.token}` }, payload: { projectId: p, title: "Dalla dashboard", type: "bug", assigneeId: lead.id } });
    expect(res.statusCode, res.body).toBe(201);
    const taskId = (res.json() as { id: string }).id;
    const followers = (await t.db.select({ userId: ticketFollowers.userId }).from(ticketFollowers).where(eq(ticketFollowers.ticketId, taskId))).map((r) => r.userId);
    expect(followers).not.toContain(key.serviceUserId);
    expect(followers).toContain(lead.id);
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, key.serviceUserId))).toEqual([]);
  });

  it("le rotte di gestione di un utente non lo trovano: `/api/users/<id>/deactivate` è 404", async () => {
    const res = await app.inject({ method: "POST", url: `/api/users/${key.serviceUserId}/deactivate`, headers: { cookie: seeded.adminCookie }, payload: {} });
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toMatchObject({ code: "user_not_found" });
  });

  it("una voce del registro scritta con la chiave si legge con `kind: api_key` e il nome della chiave, anche da chi non la conosce", async () => {
    resetApiKeyRateLimits();
    const created = await app.inject({ method: "POST", url: `/api/projects/${p}/clients`, headers: { authorization: `Bearer ${key.token}` }, payload: { name: `Cliente ${randomUUID().slice(0, 6)}` } });
    expect(created.statusCode, created.body).toBe(201);
    const page = (await get(`/api/projects/${p}/change-log`, lead.headers)).json() as { entries: { type: string; actor: { id: string | null; name: string | null; kind: string } }[] };
    const entry = page.entries.find((e) => e.type === "project.client_created");
    expect(entry?.actor).toEqual({ id: key.serviceUserId, name: "Dashboard Acme", kind: "api_key" });
  });
});
