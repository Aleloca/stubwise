import { randomBytes } from "node:crypto";
import {
  backlogItems,
  backlogItemTickets,
  backlogJobs,
  departmentMembers,
  dataEvents,
  departments,
  driveFolders,
  projectClients,
  projectStatuses,
  projects,
  ticketEvents,
  ticketFollowers,
  tickets, ticketStatusSql, ticketColumns } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { addDepartmentMember, seedBacklogItem, seedDepartment, seedKeyWebhook, seedRepository, startTestDb } from "@stubwise/db/testing";
import { stalledTaskViewSchema, taskViewSchema } from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers, type SeededUsers } from "../test/fixtures.js";

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";

let testDb: TestDb;
let app: FastifyInstance;
let users: SeededUsers;
/** Progetto col backlog acceso, in cui il member è Project Lead. */
let projectId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({
    db: testDb.db,
    sessionSecret: SESSION_SECRET,
    encryptionKey: randomBytes(32).toString("base64"),
  });
  users = await seedUsers(app);
  ({ projectId } = await seedRepository(testDb.db));
  await testDb.db.update(projects).set({ backlogEnabled: true }).where(eq(projects.id, projectId));
  await addMember(app, projectId, users.memberId, "project_lead");
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function statusId(pid: string, name: string): Promise<string> {
  const [row] = await testDb.db
    .select({ id: projectStatuses.id })
    .from(projectStatuses)
    .where(and(eq(projectStatuses.projectId, pid), eq(projectStatuses.name, name)));
  return row!.id;
}

const send = (method: "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: unknown, cookie = users.memberCookie) =>
  app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function createTask(body: Record<string, unknown> = {}, cookie = users.memberCookie) {
  const res = await send("POST", "/api/tasks", { projectId, title: "Nuova", type: "bug", ...body }, cookie);
  expect(res.statusCode, res.body).toBe(201);
  return taskViewSchema.parse(res.json());
}

describe("POST /api/tasks", () => {
  it("una feature creata da /api/tasks su un progetto col backlog acceso NON va all'intake", async () => {
    const task = await createTask({ type: "feature" });
    expect(task.type).toBe("feature");
    const [row] = await testDb.db.select({ type: tickets.type }).from(tickets).where(eq(tickets.id, task.id));
    expect(row!.type).toBe("feature");
    expect(await testDb.db.select().from(backlogJobs)).toHaveLength(0);
  });

  it("nasce nel primo reparto di chi crea e nel primo todo; chi crea e l'assegnatario seguono", async () => {
    const first = await seedDepartment(testDb.db, { name: "Primo" });
    const second = await seedDepartment(testDb.db, { name: "Secondo" });
    const person = await createUserWithSession(app, "creatrice@example.com");
    await addMember(app, projectId, person.id, "project_lead");
    // La migrazione l'ha messa nel ripiego a 0: i suoi reparti, in ordine, diventano Primo, Secondo, General.
    await testDb.db.delete(departmentMembers).where(eq(departmentMembers.userId, person.id));
    await addDepartmentMember(testDb.db, second.id, person.id, 1);
    await addDepartmentMember(testDb.db, first.id, person.id, 0);
    const task = await createTask({ assigneeId: users.memberId }, person.headers.cookie);
    expect(task.departmentId).toBe(first.id);
    expect(task.statusId).toBe(await statusId(projectId, "To do"));
    expect(task.createdById).toBe(person.id);
    expect([...task.followerIds].sort()).toEqual([person.id, users.memberId].sort());
  });

  it("una persona senza reparti crea nel ripiego", async () => {
    await testDb.db.delete(departmentMembers).where(eq(departmentMembers.userId, users.memberId));
    const [general] = await testDb.db.select({ id: departments.id }).from(departments).where(eq(departments.isDefault, true));
    const task = await createTask();
    expect(task.departmentId).toBe(general!.id);
    await addDepartmentMember(testDb.db, general!.id, users.memberId, 0);
  });

  it("stato, taglia, scadenza e richiesta d'origine dal body", async () => {
    const { itemId } = await seedBacklogItem(testDb.db, { projectId });
    const inProgress = await statusId(projectId, "In progress");
    const task = await createTask({ statusId: inProgress, size: "L", requestId: itemId, type: "activity" });
    expect(task).toMatchObject({ statusId: inProgress, size: "L", requestId: itemId, type: "activity" });
    const [row] = await testDb.db
      .select({ effort: tickets.effort, status: ticketStatusSql, type: tickets.type })
      .from(tickets)
      .where(eq(tickets.id, task.id));
    expect(row).toEqual({ effort: 4, status: "in_progress", type: "task" });
    const links = await testDb.db.select().from(backlogItemTickets).where(eq(backlogItemTickets.ticketId, task.id));
    expect(links).toMatchObject([{ itemId, role: "converted_to" }]);
  });

  it("uno stato di un altro progetto → 400 e nessun ticket", async () => {
    const other = (await seedRepository(testDb.db)).projectId;
    const before = (await testDb.db.select(ticketColumns).from(tickets)).length;
    const res = await send("POST", "/api/tasks", {
      projectId,
      title: "x",
      type: "bug",
      statusId: await statusId(other, "To do"),
    });
    expect(res.statusCode).toBe(400);
    expect((await testDb.db.select(ticketColumns).from(tickets)).length).toBe(before);
  });

  it("un Viewer senza tickets.create → 403 e nessun ticket", async () => {
    const { projectId: pid } = await seedRepository(testDb.db);
    await addMember(app, pid, users.memberId, "viewer");
    const before = (await testDb.db.select(ticketColumns).from(tickets)).length;
    const res = await send("POST", "/api/tasks", { projectId: pid, title: "x", type: "bug" });
    expect(res.statusCode).toBe(403);
    expect((await testDb.db.select(ticketColumns).from(tickets)).length).toBe(before);
  });
});

describe("PATCH /api/tasks/:ticketId", () => {
  it("PATCH statusId riscrive l'enum (via trigger) e scrive status_changed con gli id degli stati", async () => {
    const task = await createTask();
    const inReview = await statusId(projectId, "In review");
    const res = await send("PATCH", `/api/tasks/${task.id}`, { statusId: inReview });
    expect(res.statusCode).toBe(200);
    expect(taskViewSchema.parse(res.json()).statusId).toBe(inReview);
    const [row] = await testDb.db.select({ status: ticketStatusSql }).from(tickets).where(eq(tickets.id, task.id));
    expect(row!.status).toBe("in_review");
    const events = await testDb.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, task.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "status_changed",
      actorId: users.memberId,
      payload: { from: "open", to: "in_review", fromStatusId: task.statusId, toStatusId: inReview },
    });
  });

  it("PATCH type feature su un feedback non lo riscrive; activity lo riscrive come task", async () => {
    const task = await createTask();
    await testDb.db.update(tickets).set({ type: "feedback" }).where(eq(tickets.id, task.id));
    await send("PATCH", `/api/tasks/${task.id}`, { type: "feature" });
    const read = async () =>
      (await testDb.db.select({ type: tickets.type }).from(tickets).where(eq(tickets.id, task.id)))[0]!.type;
    expect(await read()).toBe("feedback");
    await send("PATCH", `/api/tasks/${task.id}`, { type: "activity" });
    expect(await read()).toBe("task");
  });

  it("la settimana pianificata si scrive come YYYY-Www e si salva come lunedì", async () => {
    const task = await createTask({ plannedWeek: "2030-W02" });
    expect(task.plannedWeek).toBe("2030-W02");
    const res = await send("PATCH", `/api/tasks/${task.id}`, { plannedWeek: "2030-W05" });
    expect(taskViewSchema.parse(res.json()).plannedWeek).toBe("2030-W05");
    const [row] = await testDb.db.select({ w: tickets.plannedWeek }).from(tickets).where(eq(tickets.id, task.id));
    expect(row!.w).toBe("2030-01-28");
    const bad = await send("PATCH", `/api/tasks/${task.id}`, { plannedWeek: "2027-W53" });
    expect(bad.statusCode).toBe(400);
    const cleared = await send("PATCH", `/api/tasks/bulk`, { ids: [task.id], patch: { plannedWeek: null } });
    expect(taskViewSchema.array().parse(cleared.json())[0]!.plannedWeek).toBeNull();
  });

  it("una scadenza impostata si rilegge, e si toglie", async () => {
    const task = await createTask();
    const set = await send("PATCH", `/api/tasks/${task.id}`, { dueDate: "2026-12-24" });
    expect(taskViewSchema.parse(set.json()).dueDate).toBe("2026-12-24");
    const cleared = await send("PATCH", `/api/tasks/${task.id}`, { dueDate: null });
    expect(taskViewSchema.parse(cleared.json()).dueDate).toBeNull();
  });

  it("un nuovo assegnatario diventa follower; taglia e reparto si salvano", async () => {
    const task = await createTask();
    const dept = await seedDepartment(testDb.db, { name: "Patch" });
    const res = await send("PATCH", `/api/tasks/${task.id}`, {
      assigneeId: users.adminId,
      size: "XS",
      departmentId: dept.id,
    });
    const view = taskViewSchema.parse(res.json());
    expect(view).toMatchObject({ assigneeId: users.adminId, size: "XS", departmentId: dept.id });
    expect(view.followerIds).toContain(users.adminId);
  });

  it("un Viewer non modifica → 403 e task invariata", async () => {
    const task = await createTask();
    const viewer = await createUserWithSession(app, "solo-lettura@example.com");
    await addMember(app, projectId, viewer.id, "viewer");
    const res = await send("PATCH", `/api/tasks/${task.id}`, { title: "Cambiato" }, viewer.headers.cookie);
    expect(res.statusCode).toBe(403);
    const [row] = await testDb.db.select({ title: tickets.title }).from(tickets).where(eq(tickets.id, task.id));
    expect(row!.title).toBe("Nuova");
  });
});

describe("PATCH /api/tasks/bulk", () => {
  it("bulk con una task non modificabile → 403 e nessuna task cambiata", async () => {
    const mine = await createTask();
    const { projectId: pid } = await seedRepository(testDb.db);
    await addMember(app, pid, users.memberId, "viewer");
    const [theirs] = await testDb.db
      .insert(tickets)
      .values({ projectId: pid, number: 1, title: "Altrui", type: "bug", priority: "medium", source: "manual" })
      .returning({ id: tickets.id });
    const res = await send("PATCH", "/api/tasks/bulk", { ids: [mine.id, theirs!.id], patch: { size: "XL" } });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { codes: string[] }).codes).toHaveLength(1);
    const rows = await testDb.db.select({ effort: tickets.effort }).from(tickets).where(eq(tickets.id, mine.id));
    expect(rows[0]!.effort).toBeNull();
  });

  it("bulk su task modificabili le cambia tutte", async () => {
    const a = await createTask();
    const b = await createTask();
    const done = await statusId(projectId, "Done");
    const res = await send("PATCH", "/api/tasks/bulk", { ids: [a.id, b.id], patch: { statusId: done, size: "S" } });
    expect(res.statusCode).toBe(200);
    const views = taskViewSchema.array().parse(res.json());
    expect(views.map((v) => [v.statusId, v.size])).toEqual([
      [done, "S"],
      [done, "S"],
    ]);
  });

  it("statusId su task di progetti diversi → 400 status_cross_project", async () => {
    const a = await createTask();
    const { projectId: pid } = await seedRepository(testDb.db);
    await addMember(app, pid, users.memberId, "project_lead");
    const b = await createTask({ projectId: pid });
    const res = await send("PATCH", "/api/tasks/bulk", {
      ids: [a.id, b.id],
      patch: { statusId: await statusId(projectId, "Done") },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "status_cross_project" });
  });
});

describe("ferma a mano e follow", () => {
  it("manual-stall si imposta e si toglie, e compare in /stalled", async () => {
    const task = await createTask();
    const put = await send("PUT", `/api/tasks/${task.id}/manual-stall`, { reason: "Aspetta il cliente", note: "mail" });
    expect(put.statusCode).toBe(200);
    expect(taskViewSchema.parse(put.json()).manualStall).toMatchObject({
      reason: "Aspetta il cliente",
      note: "mail",
      byId: users.memberId,
    });
    const stalled = async () =>
      stalledTaskViewSchema
        .array()
        .parse((await app.inject({ method: "GET", url: `/api/tasks/stalled?projectIds=${projectId}`, headers: { cookie: users.memberCookie } })).json())
        .map((s) => s.task.id);
    expect(await stalled()).toContain(task.id);
    const del = await send("DELETE", `/api/tasks/${task.id}/manual-stall`);
    expect(del.statusCode).toBe(200);
    expect(taskViewSchema.parse(del.json()).manualStall).toBeNull();
    expect(await stalled()).not.toContain(task.id);
  });

  it("follow e unfollow sono idempotenti", async () => {
    const task = await createTask();
    const followers = async () =>
      (await testDb.db.select().from(ticketFollowers).where(eq(ticketFollowers.ticketId, task.id))).map((f) => f.userId);
    for (let i = 0; i < 2; i++) {
      expect((await send("PUT", `/api/tasks/${task.id}/follow`, undefined, users.adminCookie)).statusCode).toBe(204);
    }
    expect(await followers()).toContain(users.adminId);
    for (let i = 0; i < 2; i++) {
      expect((await send("DELETE", `/api/tasks/${task.id}/follow`, undefined, users.adminCookie)).statusCode).toBe(204);
    }
    expect(await followers()).not.toContain(users.adminId);
  });

  it("una task invisibile non si segue → 404", async () => {
    const { projectId: pid } = await seedRepository(testDb.db);
    const [hidden] = await testDb.db
      .insert(tickets)
      .values({ projectId: pid, number: 1, title: "Nascosta", type: "bug", priority: "medium", source: "manual" })
      .returning({ id: tickets.id });
    expect((await send("PUT", `/api/tasks/${hidden!.id}/follow`)).statusCode).toBe(404);
  });
});

// Il cliente di progetto sulle task (fetta 2 di clienti e cartelle del Drive, 4 dic 2026).
describe("il cliente sulla task", () => {
  async function seedClient(pid: string, name: string, archived = false): Promise<string> {
    const [folder] = await testDb.db.insert(driveFolders).values({ projectId: pid, name: `${name} ${Math.random()}` }).returning();
    const [c] = await testDb.db
      .insert(projectClients)
      .values({ projectId: pid, name: `${name} ${Math.random()}`, rootFolderId: folder!.id, ...(archived ? { archivedAt: new Date() } : {}) })
      .returning();
    return c!.id;
  }
  let otherProjectId: string;
  beforeAll(async () => {
    const [other] = await testDb.db.insert(projects).values({ name: "Altro cliente", slug: `altro-cl-${Date.now()}`, ingestionKey: randomBytes(8).toString("hex") }).returning();
    otherProjectId = other!.id;
    await addMember(app, otherProjectId, users.memberId, "project_lead");
  });
  const clientOf = async (id: string) => (await testDb.db.select({ clientId: tickets.clientId }).from(tickets).where(eq(tickets.id, id)))[0]!.clientId;

  it("nuova task e patch con un cliente vivo dello stesso progetto: la vista porta `client`; `null` lo toglie", async () => {
    const acme = await seedClient(projectId, "Acme");
    const task = await createTask({ clientId: acme });
    expect(task.client).toMatchObject({ id: acme, archived: false });
    expect(await clientOf(task.id)).toBe(acme);
    const cleared = await send("PATCH", `/api/tasks/${task.id}`, { clientId: null });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(taskViewSchema.parse(cleared.json()).client).toBeNull();
    const set = await send("PATCH", `/api/tasks/${task.id}`, { clientId: acme });
    expect(taskViewSchema.parse(set.json()).client).toMatchObject({ id: acme });
  });

  it("Sviluppo prodotti, fetta 3 (D12, rimando della 1a): creare con un'azienda fa UN solo evento, `task.created`, e la vista porta i ruoli", async () => {
    await seedKeyWebhook(testDb.db, { events: ["task.created", "task.updated"] });
    const acme = await seedClient(projectId, "Evento");
    await testDb.db.update(projectClients).set({ roles: ["client", "supplier"] }).where(eq(projectClients.id, acme));
    const task = await createTask({ clientId: acme });
    expect(task.client).toMatchObject({ id: acme, roles: ["client", "supplier"] });
    const events = await testDb.db.select({ type: dataEvents.type }).from(dataEvents).where(eq(dataEvents.objectId, task.id));
    expect(events.map((e) => e.type)).toEqual(["task.created"]);
  });

  it("un cliente di un ALTRO progetto: 400 `invalid_client`, e niente scritto (patch, nuova task, bulk)", async () => {
    const foreign = await seedClient(otherProjectId, "Estero");
    const task = await createTask();
    const patch = await send("PATCH", `/api/tasks/${task.id}`, { clientId: foreign, title: "Cambiato" });
    expect(patch.statusCode).toBe(400);
    expect(patch.json()).toMatchObject({ code: "invalid_client" });
    const [row] = await testDb.db.select({ title: tickets.title, clientId: tickets.clientId }).from(tickets).where(eq(tickets.id, task.id));
    expect(row).toEqual({ title: "Nuova", clientId: null });
    const before = (await testDb.db.select().from(tickets).where(eq(tickets.projectId, projectId))).length;
    const created = await send("POST", "/api/tasks", { projectId, title: "Con estero", type: "bug", clientId: foreign });
    expect(created.statusCode).toBe(400);
    expect(created.json()).toMatchObject({ code: "invalid_client" });
    expect((await testDb.db.select().from(tickets).where(eq(tickets.projectId, projectId))).length).toBe(before);
    const bulk = await send("PATCH", "/api/tasks/bulk", { ids: [task.id], patch: { clientId: foreign, size: "XL" } });
    expect(bulk.statusCode).toBe(400);
    expect(bulk.json()).toMatchObject({ code: "invalid_client" });
    expect(await clientOf(task.id)).toBeNull();
  });

  it("un cliente archiviato: 400 `invalid_client`; ma resta sulle task che già lo avevano, con `archived`", async () => {
    const live = await seedClient(projectId, "Poi archiviato");
    const task = await createTask({ clientId: live });
    await testDb.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, live));
    const archived = await seedClient(projectId, "Archiviato", true);
    const res = await send("PATCH", `/api/tasks/${task.id}`, { clientId: archived });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_client" });
    // Rimettere lo stesso cliente archiviato che già aveva non è un cambio: passa.
    const same = await send("PATCH", `/api/tasks/${task.id}`, { clientId: live, title: "Ancora" });
    expect(same.statusCode, same.body).toBe(200);
    expect(taskViewSchema.parse(same.json()).client).toMatchObject({ id: live, archived: true });
  });

  // Decisione del maintainer del 5 dic 2026: la task nata da una richiesta
  // eredita il cliente della richiesta se è ancora vivo; un clientId esplicito vince.
  describe("la task nata da una richiesta eredita il cliente", () => {
    async function requestWith(clientId: string | null) {
      const { itemId } = await seedBacklogItem(testDb.db, { projectId });
      if (clientId) await testDb.db.update(backlogItems).set({ clientId }).where(eq(backlogItems.id, itemId));
      return itemId;
    }

    it("cliente vivo della richiesta: la task lo eredita (POST /api/tasks e conversione)", async () => {
      const c = await seedClient(projectId, "Ereditato");
      const task = await createTask({ requestId: await requestWith(c) });
      expect(task.client).toMatchObject({ id: c, archived: false });
      const converted = await send("POST", `/api/backlog/${await requestWith(c)}/convert`);
      expect(converted.statusCode, converted.body).toBe(200);
      expect(await clientOf((converted.json() as { ticketId: string }).ticketId)).toBe(c);
    });

    it("cliente archiviato della richiesta: la task nasce senza cliente (POST /api/tasks e conversione)", async () => {
      const c = await seedClient(projectId, "Archiviato poi", false);
      const first = await requestWith(c);
      const second = await requestWith(c);
      await testDb.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, c));
      const task = await createTask({ requestId: first });
      expect(task.client).toBeNull();
      expect(await clientOf(task.id)).toBeNull();
      const converted = await send("POST", `/api/backlog/${second}/convert`);
      expect(converted.statusCode, converted.body).toBe(200);
      expect(await clientOf((converted.json() as { ticketId: string }).ticketId)).toBeNull();
    });

    it("un clientId esplicito vince sul cliente della richiesta, anche `null`; e passa dalla validazione di sempre", async () => {
      const inherited = await seedClient(projectId, "Della richiesta");
      const explicit = await seedClient(projectId, "Esplicito");
      const task = await createTask({ requestId: await requestWith(inherited), clientId: explicit });
      expect(await clientOf(task.id)).toBe(explicit);
      const none = await createTask({ requestId: await requestWith(inherited), clientId: null });
      expect(await clientOf(none.id)).toBeNull();
      const archived = await seedClient(projectId, "Esplicito archiviato", true);
      const item = await requestWith(inherited);
      const bad = await send("POST", "/api/tasks", { projectId, title: "Nuova", type: "bug", requestId: item, clientId: archived });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ code: "invalid_client" });
      const [row] = await testDb.db.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, item));
      expect(row!.status).not.toBe("converted");
    });
  });

  it("bulk con lo stesso cliente archiviato che TUTTE le task hanno già: accettata; se una non ce l'ha, invalid_client (review #193)", async () => {
    const c = await seedClient(projectId, "Archiviato in massa");
    const a = await createTask({ clientId: c });
    const b = await createTask({ clientId: c });
    await testDb.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, c));
    const ok = await send("PATCH", "/api/tasks/bulk", { ids: [a.id, b.id], patch: { clientId: c, size: "S" } });
    expect(ok.statusCode, ok.body).toBe(200);
    const other = await createTask();
    const mixed = await send("PATCH", "/api/tasks/bulk", { ids: [a.id, other.id], patch: { clientId: c } });
    expect(mixed.statusCode).toBe(400);
    expect(mixed.json()).toMatchObject({ code: "invalid_client" });
    expect(await clientOf(other.id)).toBeNull();
  });

  it("bulk con un cliente vivo lo mette su tutte", async () => {
    const acme = await seedClient(projectId, "Massa");
    const a = await createTask();
    const b = await createTask();
    const res = await send("PATCH", "/api/tasks/bulk", { ids: [a.id, b.id], patch: { clientId: acme } });
    expect(res.statusCode, res.body).toBe(200);
    expect([await clientOf(a.id), await clientOf(b.id)]).toEqual([acme, acme]);
  });
});
