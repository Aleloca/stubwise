import { randomBytes, randomUUID } from "node:crypto";
import { customFieldGroups, customFields, customFieldValues, decisionRequests, milestones, projectTaskTypes, tickets } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { projectBulkSchema, type ProjectBulk } from "@stubwise/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { addMember, createApiKey, createOAuthToken, createUserWithSession, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { decodeBulkCursor, encodeBulkCursor } from "./project-bulk.js";

/**
 * La lettura in blocco per l'app esterna (Sviluppo prodotti, fetta 7, Task 5):
 * `GET /api/projects/:projectId/bulk`. I test girano con
 * `STUBWISE_STRICT_RESPONSES=1` (un campo filtrato dallo schema è un errore).
 */
let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let dev: U;
let n = 1;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
  await addMember(app, a, seeded.memberId, "project_lead");
  await addMember(app, b, seeded.memberId, "project_lead");
  dev = await createUserWithSession(app, "dev-bulk@example.com");
  await addMember(app, a, dev.id, "developer");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

const bulk = async (pid: string, headers: Record<string, string>, query = "") => {
  const res = await app.inject({ method: "GET", url: `/api/projects/${pid}/bulk${query}`, headers });
  return res;
};
const member = () => ({ cookie: seeded.memberCookie });
const page = async (pid: string, query = "", headers: Record<string, string> = member()): Promise<ProjectBulk> => {
  const res = await bulk(pid, headers, query);
  expect(res.statusCode, res.body).toBe(200);
  return projectBulkSchema.parse(res.json());
};
const ticket = async (pid: string, values: Partial<typeof tickets.$inferInsert> = {}) =>
  (await t.db.insert(tickets).values({ projectId: pid, number: n++, title: "T", type: "task", priority: "medium", source: "manual", ...values }).returning())[0]!;

describe("la lettura in blocco", () => {
  it("la prima pagina ha le definizioni, le aziende, i traguardi coi campi e le richieste; le task per numero", async () => {
    const { projectId: p } = await seedRepository(t.db);
    await addMember(app, p, seeded.memberId, "project_lead");
    const [type] = await t.db.insert(projectTaskTypes).values({ projectId: p, name: "Fase", position: 1 }).returning();
    const [g] = await t.db.insert(customFieldGroups).values({ projectId: p, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
    const [f] = await t.db.insert(customFields).values({ projectId: p, groupId: g!.id, key: "budget", label: "Budget", type: "text", position: 1 }).returning();
    const [m] = await t.db.insert(milestones).values({ projectId: p, name: "Prodotto uno" }).returning();
    await t.db.insert(customFieldValues).values({ projectId: p, milestoneId: m!.id, fieldId: f!.id, value: "1000", updatedAt: new Date() });
    const company = await app.inject({ method: "POST", url: `/api/projects/${p}/clients`, headers: member(), payload: { name: "Fornitrice", roles: ["supplier"] } });
    expect(company.statusCode, company.body).toBe(201);
    const tk = await ticket(p, { taskTypeId: type!.id, milestoneId: m!.id });
    await t.db.insert(decisionRequests).values({ ticketId: tk.id, askedOfUserId: seeded.adminId, question: "Approvi?", options: ["Sì", "No"] });

    const res = await page(p);
    expect(res.first).toBeDefined();
    const first = res.first!;
    expect(first.project.id).toBe(p);
    expect(first.statuses.length).toBeGreaterThan(0);
    expect(first.taskTypes.map((x) => x.name)).toEqual(["Fase"]);
    expect(first.fieldGroups.map((x) => x.name)).toEqual(["Prodotto"]);
    expect(first.companies.map((c) => [c.name, c.roles])).toEqual([["Fornitrice", ["supplier"]]]);
    expect(first.milestones.map((x) => x.name)).toEqual(["Prodotto uno"]);
    expect(first.milestones[0]!.customFields).toHaveLength(1);
    expect(first.decisionRequests).toMatchObject({ truncated: false, items: [{ question: "Approvi?", taskId: tk.id }] });
    expect(res.tasks.map((x) => x.id)).toEqual([tk.id]);
    expect(res.tasks[0]).toMatchObject({ taskType: { id: type!.id }, milestoneId: m!.id });
    expect(res.nextCursor).toBeNull();
    expect(Date.parse(res.asOf)).not.toBeNaN();
  });

  it("2500 task in pagine da 1000: tre pagine, le seguenti senza `first`, nessun buco né doppione", async () => {
    const { projectId: p } = await seedRepository(t.db);
    await addMember(app, p, seeded.memberId, "project_lead");
    await t.db.insert(tickets).values(Array.from({ length: 2500 }, (_, i) => ({ projectId: p, number: i + 1, title: `T${i}`, type: "task" as const, priority: "medium" as const, source: "manual" as const })));
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: ProjectBulk = await page(p, `?limit=1000${cursor ? `&cursor=${cursor}` : ""}`);
      if (pages > 0) expect(res.first).toBeUndefined();
      seen.push(...res.tasks.map((x) => x.number));
      cursor = res.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(Array.from({ length: 2500 }, (_, i) => i + 1));
  }, 120_000);

  it("una bozza esce solo come segnale: il suo contenuto non compare da nessuna parte (P2)", async () => {
    const { projectId: p } = await seedRepository(t.db);
    await addMember(app, p, seeded.memberId, "project_lead");
    const [g] = await t.db.insert(customFieldGroups).values({ projectId: p, name: "Analisi", appliesTo: "milestone", position: 1 }).returning();
    const [f] = await t.db.insert(customFields).values({ projectId: p, groupId: g!.id, key: "note", label: "Note", type: "text", position: 1 }).returning();
    const [m] = await t.db.insert(milestones).values({ projectId: p, name: "Con bozza" }).returning();
    const secret = `BOZZA-${randomUUID()}`;
    await t.db.insert(customFieldValues).values({ projectId: p, milestoneId: m!.id, fieldId: f!.id, value: null, draftValue: secret, draftMeta: { sources: [], estimate: false, note: null }, draftAt: new Date(), draftByUserId: seeded.adminId });
    const res = await bulk(p, member());
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(secret);
    const fields = projectBulkSchema.parse(res.json()).first!.milestones[0]!.customFields;
    expect(fields).toHaveLength(1);
  });

  it("i contatti delle aziende solo a chi gestisce il progetto", async () => {
    const res = await app.inject({ method: "POST", url: `/api/projects/${a}/clients`, headers: member(), payload: { name: `Con contatti ${n++}`, contacts: [{ kind: "domain", value: "contatti.it" }] } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { id: string }).id;
    const byLead = (await page(a)).first!.companies.find((c) => c.id === id)!;
    expect(byLead.contacts).toHaveLength(1);
    const byDev = (await page(a, "", dev.headers)).first!.companies.find((c) => c.id === id)!;
    expect(byDev.contacts).toBeNull();
  });

  it("le richieste di decisione oltre il tetto: `truncated`", async () => {
    const { projectId: p } = await seedRepository(t.db);
    await addMember(app, p, seeded.memberId, "project_lead");
    const tk = await ticket(p);
    await t.db.insert(decisionRequests).values(Array.from({ length: 2001 }, (_, i) => ({ ticketId: tk.id, askedOfUserId: seeded.adminId, question: `D${i}` })));
    const first = (await page(p)).first!;
    expect(first.decisionRequests.truncated).toBe(true);
    expect(first.decisionRequests.items).toHaveLength(2000);
  }, 60_000);

  it("un cursore manomesso è 400 `invalid_cursor`; uno «di un altro progetto» porta un numero, e le task restano di QUESTO", async () => {
    for (const cursor of ["non-un-cursore", Buffer.from('{"n":-1}').toString("base64url"), Buffer.from('{"x":3}').toString("base64url")]) {
      const res = await bulk(a, member(), `?cursor=${cursor}`);
      expect(res.statusCode, cursor).toBe(400);
      expect(res.json()).toMatchObject({ code: "invalid_cursor" });
    }
    await ticket(b);
    const res = await page(a, `?cursor=${encodeBulkCursor(0)}`);
    expect(res.tasks.every((x) => x.projectId === a)).toBe(true);
    expect(decodeBulkCursor(encodeBulkCursor(42))).toBe(42);
  });

  it("un progetto che non si vede è 404, come uno che non c'è", async () => {
    const { projectId: p } = await seedRepository(t.db);
    expect((await bulk(p, dev.headers)).statusCode).toBe(404);
    expect((await bulk(randomUUID(), member())).statusCode).toBe(404);
  });
});

describe("con una chiave API e col token di un'app", () => {
  it("una chiave di sola lettura sul progetto: 200; un progetto fuori perimetro: 404", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    const headers = { authorization: `Bearer ${key.token}` };
    expect((await page(a, "", headers)).first!.project.id).toBe(a);
    expect((await bulk(b, headers)).statusCode).toBe(404);
  });

  it("col token: il progetto dello scope sì; quello fuori scope 404, anche per un full admin", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    expect((await page(a, "", tok.headers)).tasks.every((x) => x.projectId === a)).toBe(true);
    expect((await bulk(b, tok.headers)).statusCode).toBe(404);
    const admin = await createOAuthToken(app, { userId: seeded.adminId, projectIds: [a] });
    expect((await bulk(b, admin.headers)).statusCode).toBe(404);
  });
});
