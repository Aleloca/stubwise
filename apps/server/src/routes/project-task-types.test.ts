import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { changeLog, projects, projectTaskTypes, tickets } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// I tipi di task del progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`, Task 3): la sezione
// «Task types» delle impostazioni. Leggere: ogni membro; scrivere:
// `project.settings.manage`; nessun DELETE, nessun «riattiva».

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let projectId: string;
let otherProjectId: string;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let dev: U;
let outsider: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  await seedUsers(app);
  ({ projectId } = await seedRepository(t.db));
  const [other] = await t.db.insert(projects).values({ name: "Altro", slug: `altro-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  otherProjectId = other!.id;
  lead = await createUserWithSession(app, "lead-tt@example.com");
  dev = await createUserWithSession(app, "dev-tt@example.com");
  outsider = await createUserWithSession(app, "outsider-tt@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, dev.id, "developer");
  await addMember(app, otherProjectId, lead.id, "project_lead");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const base = (p = projectId) => `/api/projects/${p}/task-types`;

type TaskType = { id: string; projectId: string; name: string; position: number; archivedAt: string | null; taskCount: number };
let seq = 0;
const unique = (name: string) => `${name} ${++seq}`;
async function create(u: U, name: string, p = projectId): Promise<TaskType> {
  const res = await as(u, "POST", base(p), { name });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as TaskType;
}
const list = async (u: U, query = "", p = projectId) => ((await as(u, "GET", `${base(p)}${query}`)).json() as { items: TaskType[] }).items;
const logOf = async (subjectId: string) =>
  (await t.db.select({ type: changeLog.type, data: changeLog.data }).from(changeLog).where(eq(changeLog.subjectId, subjectId)).orderBy(asc(changeLog.at), asc(changeLog.id))).map(
    (r) => r as { type: string; data: Record<string, unknown> },
  );

/** Un progetto nuovo, col lead membro: per gli elenchi e il riordino, che guardano TUTTI i tipi del progetto. */
async function freshProject(): Promise<string> {
  const [p] = await t.db.insert(projects).values({ name: "Fasi", slug: `fasi-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  await addMember(app, p!.id, lead.id, "project_lead");
  await addMember(app, p!.id, dev.id, "developer");
  return p!.id;
}

describe("creare e leggere i tipi", () => {
  it("un tipo nuovo va in fondo; l'elenco è nell'ordine, con il conteggio delle task; lo legge anche chi non gestisce", async () => {
    const p = await freshProject();
    const a = await create(lead, "Fase · Analisi", p);
    const b = await create(lead, "  Fase · Budget  ", p);
    expect(a).toMatchObject({ name: "Fase · Analisi", position: 1, archivedAt: null, taskCount: 0, projectId: p });
    expect(b).toMatchObject({ name: "Fase · Budget", position: 2 });
    await t.db.insert(tickets).values({ projectId: p, number: 1, title: "T", type: "task", priority: "medium", source: "manual", taskTypeId: b.id });
    const items = await list(dev, "", p);
    expect(items.map((x) => [x.name, x.taskCount])).toEqual([
      ["Fase · Analisi", 0],
      ["Fase · Budget", 1],
    ]);
    expect((await logOf(a.id)).map((e) => e.type)).toEqual(["project.task_type_created"]);
  });

  it("un nome già usato da un tipo VIVO del progetto (maiuscole diverse) è 409 `name_taken`; in un altro progetto passa", async () => {
    const name = unique("Fase");
    await create(lead, name);
    const dup = await as(lead, "POST", base(), { name: name.toUpperCase() });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ code: "name_taken" });
    await create(lead, name, otherProjectId);
  });

  it("chi non gestisce il progetto riceve 403 sulle scritture; chi non è membro 404 anche in lettura", async () => {
    const tt = await create(lead, unique("Fase"));
    expect((await as(dev, "POST", base(), { name: unique("No") })).statusCode).toBe(403);
    expect((await as(dev, "PATCH", `${base()}/${tt.id}`, { name: unique("No") })).statusCode).toBe(403);
    expect((await as(dev, "POST", `${base()}/${tt.id}/archive`)).statusCode).toBe(403);
    expect((await as(dev, "PUT", `${base()}/order`, { ids: [tt.id] })).statusCode).toBe(403);
    expect((await as(outsider, "GET", base())).statusCode).toBe(404);
    expect((await as(outsider, "POST", base(), { name: unique("No") })).statusCode).toBe(404);
  });

  it("un tipo di un ALTRO progetto nell'URL è 404, come uno che non esiste; nessun DELETE", async () => {
    const foreign = await create(lead, unique("Estero"), otherProjectId);
    expect((await as(lead, "PATCH", `${base()}/${foreign.id}`, { name: unique("X") })).statusCode).toBe(404);
    expect((await as(lead, "POST", `${base()}/${foreign.id}/archive`)).statusCode).toBe(404);
    expect((await as(lead, "DELETE", `${base(otherProjectId)}/${foreign.id}`)).statusCode).toBe(404);
  });
});

describe("il conteggio delle task (review della #215)", () => {
  it("chi non ha `tickets.view_all` conta solo le task che vede (le sue)", async () => {
    const p = await freshProject();
    const contributor = await createUserWithSession(app, `contrib-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, p, contributor.id, "contributor");
    const tt = await create(lead, "Fase · Conta", p);
    const row = (n: number, requestedByUserId: string) => ({ projectId: p, number: n, title: "T", type: "task" as const, priority: "medium" as const, source: "manual" as const, taskTypeId: tt.id, requestedByUserId });
    await t.db.insert(tickets).values([row(1, lead.id), row(2, lead.id), row(3, contributor.id)]);
    expect((await list(lead, "", p))[0]!.taskCount).toBe(3);
    expect((await list(contributor, "", p))[0]!.taskCount).toBe(1);
  });
});

describe("rinominare e archiviare", () => {
  it("rinominare scrive la voce con prima e dopo; lo stesso nome non scrive niente", async () => {
    const tt = await create(lead, unique("Vecchio"));
    const name = unique("Nuovo");
    const res = await as(lead, "PATCH", `${base()}/${tt.id}`, { name });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: tt.id, name });
    expect((await as(lead, "PATCH", `${base()}/${tt.id}`, { name })).statusCode).toBe(200);
    const log = await logOf(tt.id);
    expect(log.map((e) => e.type)).toEqual(["project.task_type_created", "project.task_type_updated"]);
    expect(log[1]!.data).toMatchObject({ before: tt.name, after: name });
  });

  it("archiviare: sparisce dall'elenco dei vivi (resta con `archived=include`), le task lo tengono, il nome torna libero; una seconda volta è 400", async () => {
    const tt = await create(lead, unique("Via"));
    const [task] = await t.db
      .insert(tickets)
      .values({ projectId, number: 9000 + seq, title: "T", type: "task", priority: "medium", source: "manual", taskTypeId: tt.id })
      .returning();
    const res = await as(lead, "POST", `${base()}/${tt.id}/archive`);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as TaskType).archivedAt).not.toBeNull();
    expect((await list(lead)).some((x) => x.id === tt.id)).toBe(false);
    expect((await list(lead, "?archived=include")).find((x) => x.id === tt.id)).toMatchObject({ taskCount: 1 });
    const [after] = await t.db.select({ taskTypeId: tickets.taskTypeId }).from(tickets).where(eq(tickets.id, task!.id));
    expect(after!.taskTypeId).toBe(tt.id);
    await create(lead, tt.name);
    const again = await as(lead, "POST", `${base()}/${tt.id}/archive`);
    expect(again.statusCode).toBe(400);
    expect(again.json()).toMatchObject({ code: "task_type_archived" });
    // Un archiviato non si rinomina (e niente «riattiva»: la PATCH non lo prevede).
    expect((await as(lead, "PATCH", `${base()}/${tt.id}`, { name: unique("X") })).json()).toMatchObject({ code: "task_type_archived" });
    expect((await logOf(tt.id)).map((e) => e.type)).toEqual(["project.task_type_created", "project.task_type_archived"]);
  });
});

describe("riordinare", () => {
  it("il nuovo ordine dei vivi: posizioni 1..n, una voce del registro; lo stesso ordine non ne scrive", async () => {
    const p = await freshProject();
    const [a, b, c] = [await create(lead, "A", p), await create(lead, "B", p), await create(lead, "C", p)];
    const res = await as(lead, "PUT", `${base(p)}/order`, { ids: [c.id, a.id, b.id] });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { items: TaskType[] }).items.map((x) => [x.name, x.position])).toEqual([
      ["C", 1],
      ["A", 2],
      ["B", 3],
    ]);
    await as(lead, "PUT", `${base(p)}/order`, { ids: [c.id, a.id, b.id] });
    const entries = await t.db
      .select({ type: changeLog.type })
      .from(changeLog)
      .where(and(eq(changeLog.projectId, p), eq(changeLog.type, "project.task_types_reordered")));
    expect(entries).toHaveLength(1);
  });

  it("un elenco che non è ESATTAMENTE i vivi (uno manca, uno archiviato, un doppione, uno di un altro progetto) è 400 e non tocca niente", async () => {
    const p = await freshProject();
    const [a, b] = [await create(lead, "A", p), await create(lead, "B", p)];
    const gone = await create(lead, "Via", p);
    await as(lead, "POST", `${base(p)}/${gone.id}/archive`);
    const foreign = await create(lead, unique("Estero"), otherProjectId);
    for (const ids of [[b.id], [b.id, a.id, gone.id], [b.id, b.id], [b.id, foreign.id]]) {
      const res = await as(lead, "PUT", `${base(p)}/order`, { ids });
      expect(res.statusCode, JSON.stringify(ids)).toBe(400);
      expect(res.json()).toMatchObject({ code: "invalid_order" });
    }
    const rows = await t.db.select({ name: projectTaskTypes.name, position: projectTaskTypes.position }).from(projectTaskTypes).where(eq(projectTaskTypes.projectId, p)).orderBy(asc(projectTaskTypes.position));
    expect(rows.map((r) => r.name)).toEqual(["A", "B", "Via"]);
  });
});
