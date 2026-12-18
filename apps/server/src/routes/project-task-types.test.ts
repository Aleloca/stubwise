import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { changeLog, projectMemberPermissions, projectMembers, projects, projectTaskTypes, roles, tickets, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";
import { agentUserId } from "../services/claude-assign.js";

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
let adminId: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  ({ adminId } = await seedUsers(app));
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

// Sviluppo prodotti, fetta 4b (piano `docs/plans/2026-12-18-sviluppo-prodotti-4b-analisi-plan.md`):
// la strada del lavoro di Claude, le istruzioni e chi rivede, sul tipo.
describe("le impostazioni di Claude del tipo (fetta 4b)", () => {
  type WithClaude = TaskType & { claudeWork: string; claudeInstructions: string | null; reviewer: { personId: string } | { role: string } | null };
  const patch = (u: U, id: string, body: Record<string, unknown>) => as(u, "PATCH", `${base()}/${id}`, body);

  it("un tipo nasce sulla strada del codice; si crea e si modifica come analisi, con istruzioni e chi rivede", async () => {
    const plain = (await create(lead, unique("Codice"))) as WithClaude;
    expect(plain).toMatchObject({ claudeWork: "code", claudeInstructions: null, reviewer: null });
    const res = await as(lead, "POST", base(), { name: unique("Analisi"), claudeWork: "analysis", claudeInstructions: "  Cerca 5 concorrenti.  ", reviewer: { role: "project_lead" } });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ claudeWork: "analysis", claudeInstructions: "Cerca 5 concorrenti.", reviewer: { role: "project_lead" } });
    const upd = await patch(lead, plain.id, { claudeWork: "analysis", reviewer: { personId: dev.id } });
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json()).toMatchObject({ claudeWork: "analysis", reviewer: { personId: dev.id }, name: plain.name });
    // Istruzioni vuote = nessuna; reviewer null lo toglie.
    expect((await patch(lead, plain.id, { claudeInstructions: "   ", reviewer: null })).json()).toMatchObject({ claudeInstructions: null, reviewer: null });
  });

  it("ogni impostazione cambiata lascia la sua voce (`params.setting`); lo stesso valore non ne scrive", async () => {
    const tt = (await create(lead, unique("Registro"))) as WithClaude;
    await patch(lead, tt.id, { claudeWork: "analysis", claudeInstructions: "Prezzi", reviewer: { role: "project_lead" } });
    await patch(lead, tt.id, { claudeWork: "analysis", claudeInstructions: "Prezzi" });
    const log = (await logOf(tt.id)).filter((e) => e.type === "project.task_type_updated");
    // Review B2: i valori leggibili nei parametri; le istruzioni mai stampate, né prima/dopo grezzi.
    expect(log.map((e) => [e.data.params, e.data.before ?? null, e.data.after ?? null])).toEqual([
      [{ setting: "claudeWork", work: "analysis" }, null, null],
      [{ setting: "claudeInstructions" }, null, null],
      [{ setting: "reviewer", reviewerRole: "project_lead" }, null, null],
    ]);
    expect(JSON.stringify(log)).not.toContain("Prezzi");
  });

  it("verifica della review, C2: le scelte di «chi rivede» le decide il server coi permessi EFFETTIVI", async () => {
    const [custom] = await t.db
      .insert(roles)
      .values({ name: `Confermano ${randomUUID().slice(0, 6)}`, scope: "project", permissions: ["project.view", "tickets.edit"] })
      .returning({ id: roles.id, name: roles.name });
    const [readOnly] = await t.db
      .insert(roles)
      .values({ name: `Leggono ${randomUUID().slice(0, 6)}`, scope: "project", permissions: ["project.view"] })
      .returning({ id: roles.id });
    // Chi ha il ruolo personalizzato, chi ha `tickets.edit` solo come permesso personale, chi solo legge.
    const byRole = await createUserWithSession(app, `ruolo-${randomUUID().slice(0, 6)}@example.com`);
    const granted = await createUserWithSession(app, `extra-${randomUUID().slice(0, 6)}@example.com`);
    const reader = await createUserWithSession(app, `legge-${randomUUID().slice(0, 6)}@example.com`);
    await t.db.insert(projectMembers).values([
      { projectId, userId: byRole.id, roleId: custom!.id },
      { projectId, userId: granted.id, roleId: readOnly!.id },
      { projectId, userId: reader.id, roleId: readOnly!.id },
    ]);
    await t.db.insert(projectMemberPermissions).values({ projectId, userId: granted.id, permission: "tickets.edit" });

    const res = await as(lead, "GET", `${base()}/reviewer-choices`);
    expect(res.statusCode, res.body).toBe(200);
    const choices = res.json() as { people: { id: string }[]; roles: { role: string; presetKey: string | null; name: string }[] };
    const people = choices.people.map((p) => p.id);
    // Il full admin, il ruolo personalizzato, il permesso personale: sì. Chi solo legge, Claude, chi è fuori: no.
    for (const id of [adminId, byRole.id, granted.id, lead.id]) expect(people, id).toContain(id);
    for (const id of [reader.id, (await agentUserId(t.db))!, outsider.id]) expect(people, id).not.toContain(id);
    expect(choices.roles).toContainEqual({ role: custom!.id, presetKey: null, name: custom!.name });
    expect(choices.roles.some((r) => r.role === readOnly!.id)).toBe(false);
    expect(choices.roles.find((r) => r.presetKey === "project_lead")?.role).toBe("project_lead");
    // Il server accetta ogni scelta che offre (la stessa regola).
    const tt = (await create(lead, unique("Scelte"))) as WithClaude;
    for (const reviewer of [{ personId: granted.id }, { personId: byRole.id }, { personId: adminId }, { role: custom!.id }]) {
      expect((await patch(lead, tt.id, { reviewer })).statusCode, JSON.stringify(reviewer)).toBe(200);
    }
    // Leggerle è di chi gestisce il progetto.
    expect((await as(dev, "GET", `${base()}/reviewer-choices`)).statusCode).toBe(403);
  });

  it("verifica della review, B2: un ruolo personalizzato entra nel registro col suo NOME, mai con l'id", async () => {
    const [custom] = await t.db
      .insert(roles)
      .values({ name: `Revisori ${randomUUID().slice(0, 6)}`, scope: "project", permissions: ["project.view", "tickets.edit"] })
      .returning({ id: roles.id, name: roles.name });
    const tt = (await create(lead, unique("Ruolo"))) as WithClaude;
    const res = await patch(lead, tt.id, { claudeWork: "analysis", reviewer: { role: custom!.id } });
    expect(res.statusCode, res.body).toBe(200);
    const log = (await logOf(tt.id)).filter((e) => e.type === "project.task_type_updated" && (e.data.params as { setting?: string }).setting === "reviewer");
    expect(log.map((e) => e.data.params)).toEqual([{ setting: "reviewer", reviewerName: custom!.name }]);
    expect(JSON.stringify(log)).not.toContain(custom!.id);
  });

  it("chi rivede: un full admin va bene; Claude, un disattivato, chi non vede il progetto, un ruolo che non c'è sono 400 `invalid_reviewer`", async () => {
    const tt = (await create(lead, unique("Rivede"))) as WithClaude;
    expect((await patch(lead, tt.id, { reviewer: { personId: adminId } })).statusCode).toBe(200);
    const gone = await createUserWithSession(app, `gone-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, projectId, gone.id, "developer");
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone.id));
    for (const reviewer of [{ personId: (await agentUserId(t.db))! }, { personId: gone.id }, { personId: outsider.id }, { role: "ruolo_che_non_esiste" }]) {
      const res = await patch(lead, tt.id, { reviewer });
      expect([res.statusCode, (res.json() as { code: string }).code], JSON.stringify(reviewer)).toEqual([400, "invalid_reviewer"]);
    }
    // Niente è cambiato: chi rivede resta l'admin.
    expect(((await list(lead)).find((x) => x.id === tt.id) as WithClaude | undefined)?.reviewer).toEqual({ personId: adminId });
  });

  it("review B1: chi rivede deve poter confermare — un Viewer (persona) e il ruolo viewer sono `invalid_reviewer`; un ruolo d'istanza no", async () => {
    const tt = (await create(lead, unique("Conferma"))) as WithClaude;
    const viewer = await createUserWithSession(app, `viewer-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, projectId, viewer.id, "viewer");
    for (const reviewer of [{ personId: viewer.id }, { role: "viewer" }, { role: "admin" }]) {
      const res = await patch(lead, tt.id, { reviewer });
      expect([res.statusCode, (res.json() as { code: string }).code], JSON.stringify(reviewer)).toEqual([400, "invalid_reviewer"]);
    }
    expect((await patch(lead, tt.id, { reviewer: { role: "developer" } })).statusCode).toBe(200);
  });

  it("chi non gestisce il progetto non cambia le impostazioni di Claude (403); una strada sconosciuta o istruzioni troppo lunghe sono 400", async () => {
    const tt = await create(lead, unique("Permessi"));
    expect((await patch(dev, tt.id, { claudeWork: "analysis" })).statusCode).toBe(403);
    expect((await patch(lead, tt.id, { claudeWork: "docs" })).statusCode).toBe(400);
    expect((await patch(lead, tt.id, { claudeInstructions: "a".repeat(4001) })).statusCode).toBe(400);
    const [row] = await t.db.select().from(projectTaskTypes).where(eq(projectTaskTypes.id, tt.id));
    expect(row).toMatchObject({ claudeWork: "code", claudeInstructions: null });
  });
});
