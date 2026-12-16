import { randomBytes } from "node:crypto";
import { dataEvents, projects, projectTaskTypes, ticketEvents, tickets } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedKeyWebhook, seedRepository, startTestDb } from "@stubwise/db/testing";
import { taskViewSchema } from "@stubwise/shared";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, seedUsers, type SeededUsers } from "../test/fixtures.js";

// Il tipo di task del progetto sulle task (Sviluppo prodotti, fetta 1a, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`, Task 4): la regola delle
// scritture su `/api/tasks` (singola e di massa) e `/api/tickets`, il filtro,
// la vista e la storia. Decisioni di 46: D1 (un tipo porta la task ad
// attività), D4 (il cambio nella storia, col nome).

let testDb: TestDb;
let app: FastifyInstance;
let users: SeededUsers;
let projectId: string;
let otherProjectId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({ db: testDb.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  users = await seedUsers(app);
  ({ projectId } = await seedRepository(testDb.db));
  await addMember(app, projectId, users.memberId, "project_lead");
  const [other] = await testDb.db.insert(projects).values({ name: "Altro", slug: `altro-tt-${Date.now()}`, ingestionKey: randomBytes(8).toString("hex") }).returning();
  otherProjectId = other!.id;
  await addMember(app, otherProjectId, users.memberId, "project_lead");
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

const send = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: users.memberCookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });

let pos = 1;
async function seedType(pid: string, name: string, archived = false): Promise<string> {
  const [row] = await testDb.db
    .insert(projectTaskTypes)
    .values({ projectId: pid, name: `${name} ${pos}`, position: pos++, ...(archived ? { archivedAt: new Date() } : {}) })
    .returning();
  return row!.id;
}
async function createTask(body: Record<string, unknown> = {}, pid = projectId) {
  const res = await send("POST", "/api/tasks", { projectId: pid, title: "Nuova", type: "activity", ...body });
  expect(res.statusCode, res.body).toBe(201);
  return taskViewSchema.parse(res.json());
}
const rowOf = async (id: string) => (await testDb.db.select({ type: tickets.type, taskTypeId: tickets.taskTypeId, title: tickets.title }).from(tickets).where(eq(tickets.id, id)))[0]!;

describe("il tipo di task su /api/tasks", () => {
  it("nuova attività con un tipo vivo del progetto: la vista porta `taskType`; la PATCH lo cambia e `null` lo toglie", async () => {
    const a = await seedType(projectId, "Fase · Analisi");
    const b = await seedType(projectId, "Fase · Budget");
    const task = await createTask({ taskTypeId: a });
    expect(task.taskType).toMatchObject({ id: a, archived: false });
    expect(task.type).toBe("activity");
    const changed = await send("PATCH", `/api/tasks/${task.id}`, { taskTypeId: b });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(taskViewSchema.parse(changed.json()).taskType).toMatchObject({ id: b });
    const cleared = await send("PATCH", `/api/tasks/${task.id}`, { taskTypeId: null });
    expect(taskViewSchema.parse(cleared.json()).taskType).toBeNull();
  });

  it("D1: un tipo su un bug, senza `type`, porta la task ad attività nello stesso UPDATE", async () => {
    const a = await seedType(projectId, "Fase");
    const bug = await createTask({ type: "bug" });
    const res = await send("PATCH", `/api/tasks/${bug.id}`, { taskTypeId: a });
    expect(res.statusCode, res.body).toBe(200);
    expect(taskViewSchema.parse(res.json())).toMatchObject({ type: "activity", taskType: { id: a } });
    expect(await rowOf(bug.id)).toMatchObject({ type: "task", taskTypeId: a });
  });

  it("anche una `review` (che si mostra già come attività) diventa `task` scegliendo un tipo", async () => {
    const a = await seedType(projectId, "Revisione");
    const [review] = await testDb.db.insert(tickets).values({ projectId, number: 7000, title: "R", type: "review", priority: "medium", source: "manual" }).returning();
    const res = await send("PATCH", `/api/tasks/${review!.id}`, { taskTypeId: a, type: "activity" });
    expect(res.statusCode, res.body).toBe(200);
    expect(await rowOf(review!.id)).toMatchObject({ type: "task", taskTypeId: a });
  });

  it("un tipo con un `type` esplicito che non è attività: 400 `invalid_task_type`, nulla scritto (nuova task e patch)", async () => {
    const a = await seedType(projectId, "Fase");
    const before = (await testDb.db.select().from(tickets).where(eq(tickets.projectId, projectId))).length;
    const created = await send("POST", "/api/tasks", { projectId, title: "No", type: "bug", taskTypeId: a });
    expect(created.statusCode).toBe(400);
    expect(created.json()).toMatchObject({ code: "invalid_task_type" });
    expect((await testDb.db.select().from(tickets).where(eq(tickets.projectId, projectId))).length).toBe(before);
    const task = await createTask();
    const patch = await send("PATCH", `/api/tasks/${task.id}`, { taskTypeId: a, type: "feature", title: "Cambiato" });
    expect(patch.statusCode).toBe(400);
    expect(await rowOf(task.id)).toMatchObject({ type: "task", taskTypeId: null, title: "Nuova" });
  });

  it("un tipo di un ALTRO progetto o archiviato: 400; ma quello archiviato resta sulle task che già lo avevano", async () => {
    const foreign = await seedType(otherProjectId, "Estero");
    const archived = await seedType(projectId, "Archiviato", true);
    const live = await seedType(projectId, "Poi archiviato");
    const task = await createTask({ taskTypeId: live });
    for (const taskTypeId of [foreign, archived]) {
      const res = await send("PATCH", `/api/tasks/${task.id}`, { taskTypeId });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: "invalid_task_type" });
    }
    await testDb.db.update(projectTaskTypes).set({ archivedAt: new Date() }).where(eq(projectTaskTypes.id, live));
    // Rimandare lo stesso tipo (ora archiviato) non è un cambio: passa.
    const same = await send("PATCH", `/api/tasks/${task.id}`, { taskTypeId: live, title: "Ancora" });
    expect(same.statusCode, same.body).toBe(200);
    expect(taskViewSchema.parse(same.json()).taskType).toMatchObject({ id: live, archived: true });
  });

  it("cambiare il tipo neutro a bug toglie il tipo di progetto (il trigger), e la storia lo dice col nome", async () => {
    const a = await seedType(projectId, "Fase · Grafiche");
    const task = await createTask({ taskTypeId: a });
    const res = await send("PATCH", `/api/tasks/${task.id}`, { type: "bug" });
    expect(taskViewSchema.parse(res.json())).toMatchObject({ type: "bug", taskType: null });
    const events = await testDb.db.select({ kind: ticketEvents.kind, payload: ticketEvents.payload }).from(ticketEvents).where(eq(ticketEvents.ticketId, task.id)).orderBy(asc(ticketEvents.createdAt));
    const name = (await testDb.db.select({ name: projectTaskTypes.name }).from(projectTaskTypes).where(eq(projectTaskTypes.id, a)))[0]!.name;
    expect(events.filter((e) => e.kind === "type_changed").map((e) => e.payload)).toEqual([{ from: "task", to: "bug", fromTaskType: name, toTaskType: null }]);
  });

  it("D4: la storia mostra il NOME del tipo (un cambio fra due tipi, senza cambio del tipo neutro)", async () => {
    const a = await seedType(projectId, "Fase · Ordine");
    const b = await seedType(projectId, "Fase · Consegna");
    const task = await createTask({ taskTypeId: a });
    await send("PATCH", `/api/tasks/${task.id}`, { taskTypeId: b });
    const activity = await send("GET", `/api/tasks/${task.id}/activity`);
    expect(activity.statusCode, activity.body).toBe(200);
    const names = await testDb.db.select({ id: projectTaskTypes.id, name: projectTaskTypes.name }).from(projectTaskTypes).where(and(eq(projectTaskTypes.projectId, projectId)));
    const nameOf = (id: string) => names.find((n) => n.id === id)!.name;
    const typeEntries = (activity.json() as { field?: string; from: string | null; to: string | null }[]).filter((e) => e.field === "type");
    expect(typeEntries.map((e) => [e.from, e.to])).toEqual([[nameOf(a), nameOf(b)]]);
  });

  it("bulk: il tipo vale per OGNI task (tutto o niente); il bug della selezione diventa attività", async () => {
    const a = await seedType(projectId, "Fase · Massa");
    const one = await createTask();
    const bug = await createTask({ type: "bug" });
    const ok = await send("PATCH", "/api/tasks/bulk", { ids: [one.id, bug.id], patch: { taskTypeId: a } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await rowOf(bug.id)).toMatchObject({ type: "task", taskTypeId: a });
    const elsewhere = await createTask({}, otherProjectId);
    const mixed = await send("PATCH", "/api/tasks/bulk", { ids: [one.id, elsewhere.id], patch: { taskTypeId: null, size: "XL" } });
    expect(mixed.statusCode, mixed.body).toBe(200);
    const fresh = await createTask();
    const bad = await send("PATCH", "/api/tasks/bulk", { ids: [fresh.id, elsewhere.id], patch: { taskTypeId: a } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: "invalid_task_type" });
    expect((await rowOf(fresh.id)).taskTypeId).toBeNull();
  });

  it("il filtro `taskTypeIds`, con `none`", async () => {
    const a = await seedType(projectId, "Fase · Filtro");
    const typed = await createTask({ taskTypeId: a });
    const plain = await createTask();
    const ids = async (q: string) => ((await send("GET", `/api/tasks?projectIds=${projectId}&taskTypeIds=${q}`)).json() as { items: { id: string }[] }).items.map((x) => x.id);
    expect(await ids(a)).toEqual([typed.id]);
    const none = await ids("none");
    expect(none).toContain(plain.id);
    expect(none).not.toContain(typed.id);
    expect((await ids(`${a},none`)).sort()).toEqual([...none, typed.id].sort());
  });
});

describe("i filtri salvati", () => {
  it("un filtro si salva raggruppato per `taskType` e coi criteri `taskTypeIds`", async () => {
    const a = await seedType(projectId, "Fase · Salvata");
    const res = await send("POST", "/api/filters", { name: "Fasi", visibility: "private", criteria: { taskTypeIds: [a, "none"] }, view: "list", groupBy: "taskType" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ groupBy: "taskType", criteria: { taskTypeIds: [a, "none"] } });
  });
});

describe("il tipo di task su /api/tickets", () => {
  it("POST e PATCH: un tipo su un `task`; con `type: bug` è 400; PATCH `type: bug` lo toglie", async () => {
    const a = await seedType(projectId, "Fase · Ticket");
    const created = await send("POST", "/api/tickets", { projectId, title: "Via API", type: "task", taskTypeId: a });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { id: string }).id;
    expect(await rowOf(id)).toMatchObject({ type: "task", taskTypeId: a });
    const bad = await send("POST", "/api/tickets", { projectId, title: "No", type: "bug", taskTypeId: a });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: "invalid_task_type" });
    const toBug = await send("PATCH", `/api/tickets/${id}`, { type: "bug" });
    expect(toBug.statusCode, toBug.body).toBe(200);
    expect(await rowOf(id)).toMatchObject({ type: "bug", taskTypeId: null });
    const back = await send("PATCH", `/api/tickets/${id}`, { taskTypeId: a });
    expect(back.statusCode, back.body).toBe(200);
    expect(await rowOf(id)).toMatchObject({ type: "task", taskTypeId: a });
    const foreign = await seedType(otherProjectId, "Estero");
    const wrong = await send("PATCH", `/api/tickets/${id}`, { taskTypeId: foreign });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ code: "invalid_task_type" });
  });
});

describe("review della #215: il tipo nell'INSERT e dentro la transazione", () => {
  it("creare con un tipo fa UN solo evento, `task.created`, e la riga nasce col tipo (/api/tasks e /api/tickets)", async () => {
    await seedKeyWebhook(testDb.db, { events: ["task.created", "task.updated"] });
    const a = await seedType(projectId, "Fase · Evento");
    const viaTasks = await createTask({ taskTypeId: a });
    const viaTickets = await send("POST", "/api/tickets", { projectId, title: "Via API", type: "task", taskTypeId: a });
    expect(viaTickets.statusCode, viaTickets.body).toBe(201);
    for (const id of [viaTasks.id, (viaTickets.json() as { id: string }).id]) {
      const events = await testDb.db.select({ type: dataEvents.type }).from(dataEvents).where(eq(dataEvents.objectId, id));
      expect(events.map((e) => e.type), id).toEqual(["task.created"]);
      expect((await rowOf(id)).taskTypeId).toBe(a);
    }
  });

  it("un tipo archiviato mentre la scrittura aspetta non entra: la riga del tipo è bloccata in condivisione", async () => {
    const a = await seedType(projectId, "Fase · Gara");
    const task = await createTask();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let archived!: () => void;
    const locked = new Promise<void>((r) => (archived = r));
    // Una transazione archivia il tipo e resta aperta: la PATCH deve aspettarla.
    const archiving = testDb.db.transaction(async (tx) => {
      await tx.update(projectTaskTypes).set({ archivedAt: new Date() }).where(eq(projectTaskTypes.id, a));
      archived();
      await gate;
    });
    await locked;
    const patch = send("PATCH", `/api/tasks/${task.id}`, { taskTypeId: a });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await archiving;
    const res = await patch;
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_task_type" });
    expect((await rowOf(task.id)).taskTypeId).toBeNull();
  });
});
