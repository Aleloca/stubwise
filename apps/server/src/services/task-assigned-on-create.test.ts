import { randomBytes } from "node:crypto";
import { notifications, projectStatuses, projects, tickets, users } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedBacklogItem, seedRepository, startTestDb } from "@stubwise/db/testing";
import { assignedOnCreateRecipient, createTicket, publishTaskAssigned } from "@stubwise/notifications";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createExternalTicket } from "../ingest/processor.js";
import { addMember, createUserWithSession, seedUsers, type SeededUsers } from "../test/fixtures.js";

/**
 * L'avviso di assegnazione nasce con la task (1 dic 2026, decisione del
 * maintainer; `docs/invariants/tasks.md`). `task.assigned` va a chi riceve da
 * un altro una task APERTA, da ogni porta che crea: qui l'app (`POST
 * /api/tasks`, anche dalla conversione di una richiesta) e REST/MCP (`POST
 * /api/tickets`). Le eccezioni sono provate in NEGATIVO: chi se la dà da sé,
 * una task nata chiusa, Claude, le sorgenti esterne (webhook in entrata,
 * ingestion SDK). Conferma e «Già fatta» delle proposte stanno in
 * `routes/me-mail-proposals-already-done.test.ts`; l'automazione nel worker
 * (`automations/executor.test.ts`).
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";

type U = { id: string; headers: { cookie: string } };
let testDb: TestDb;
let app: FastifyInstance;
let users_: SeededUsers;
let projectId: string;
let lead: U;
let dev: U;
let claudeId: string;
let n = 0;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({ db: testDb.db, sessionSecret: SESSION_SECRET, encryptionKey: randomBytes(32).toString("base64") });
  users_ = await seedUsers(app);
  ({ projectId } = await seedRepository(testDb.db));
  lead = await createUserWithSession(app, "lead-nascita@example.com");
  dev = await createUserWithSession(app, "dev-nascita@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, dev.id, "developer");
  const [claude] = await testDb.db.select({ id: users.id }).from(users).where(eq(users.isAgent, true));
  claudeId = claude!.id;
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

const title = () => `Nascita ${++n}`;

const assignedCards = (ticketId: string, userId?: string) =>
  testDb.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.ticketId, ticketId), eq(notifications.kind, "task.assigned"), ...(userId ? [eq(notifications.userId, userId)] : [])));

const newTask = (who: U, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/tasks", headers: { cookie: who.headers.cookie }, payload: { projectId, type: "activity", ...payload } });

const newTicket = (who: U, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/tickets", headers: { cookie: who.headers.cookie }, payload: { projectId, type: "task", priority: "medium", ...payload } });

describe("task.assigned alla nascita: le porte", () => {
  it("app (POST /api/tasks): aperta e assegnata a un altro → esattamente un task.assigned a lui, con la forma della riassegnazione", async () => {
    const res = await newTask(lead, { title: title(), assigneeId: dev.id });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { id: string }).id;
    const cards = await assignedCards(id);
    expect(cards.map((c) => c.userId)).toEqual([dev.id]);
    const [row] = await testDb.db.select({ number: tickets.number }).from(tickets).where(eq(tickets.id, id));
    const [project] = await testDb.db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
    expect(cards[0]!.event).toEqual({
      kind: "task.assigned",
      ticketId: id,
      ticketNumber: row!.number,
      projectId,
      projectCode: project!.code,
      actorUserId: lead.id,
    });
  });

  it("REST/MCP (POST /api/tickets): assegnato a un altro → un task.assigned a lui", async () => {
    const res = await newTicket(lead, { title: title(), assigneeId: dev.id });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { id: string }).id;
    expect((await assignedCards(id)).map((c) => c.userId)).toEqual([dev.id]);
  });

  it("conversione di una richiesta (POST /api/tasks con requestId) con un assegnatario → un task.assigned", async () => {
    const { itemId } = await seedBacklogItem(testDb.db, { projectId, status: "ready" });
    const res = await newTask(lead, { title: title(), assigneeId: dev.id, requestId: itemId });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { id: string }).id;
    expect((await assignedCards(id)).map((c) => c.userId)).toEqual([dev.id]);
  });
});

describe("task.assigned alla nascita: le eccezioni (NEGATIVI)", () => {
  it("chi se la assegna da sé → nessun task.assigned (app e REST)", async () => {
    const a = await newTask(dev, { title: title(), assigneeId: dev.id });
    expect(a.statusCode, a.body).toBe(201);
    expect(await assignedCards((a.json() as { id: string }).id)).toHaveLength(0);
    const b = await newTicket(dev, { title: title(), assigneeId: dev.id });
    expect(b.statusCode, b.body).toBe(201);
    expect(await assignedCards((b.json() as { id: string }).id)).toHaveLength(0);
    // Al livello della regola, non solo perché `publishNotification` toglie l'attore.
    const [row] = await testDb.db.select().from(tickets).where(eq(tickets.id, (b.json() as { id: string }).id));
    expect(await assignedOnCreateRecipient(testDb.db, { ...row!, status: "open" }, dev.id)).toBeNull();
  });

  it("nata chiusa (uno stato della famiglia closed scelto alla creazione) → nessun task.assigned", async () => {
    const [done] = await testDb.db
      .select({ id: projectStatuses.id })
      .from(projectStatuses)
      .where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, "closed")))
      .orderBy(asc(projectStatuses.position))
      .limit(1);
    const res = await newTask(lead, { title: title(), assigneeId: dev.id, statusId: done!.id });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { id: string }).id;
    const [row] = await testDb.db.select({ a: tickets.assigneeId, closedAt: tickets.closedAt }).from(tickets).where(eq(tickets.id, id));
    expect(row!.a).toBe(dev.id);
    expect(row!.closedAt).not.toBeNull();
    expect(await assignedCards(id)).toHaveLength(0);
  });

  it("Claude come assegnatario → nessun task.assigned, e la regola non lo sceglie nemmeno", async () => {
    const ticket = await createTicket(testDb.db, {
      projectId,
      title: title(),
      type: "task",
      priority: "medium",
      source: "manual",
      assigneeId: claudeId,
      actorId: lead.id,
    });
    expect(await assignedCards(ticket.id)).toHaveLength(0);
    // Al livello della regola, non solo del filtro degli agenti in `publishNotification`.
    expect(await assignedOnCreateRecipient(testDb.db, ticket, lead.id)).toBeNull();
  });

  it("webhook in entrata con un reporter che è un utente (assegnato a lui) → nessun task.assigned", async () => {
    const slug = `nascita-${randomBytes(4).toString("hex")}`;
    const ingestionKey = randomBytes(16).toString("hex");
    await testDb.db.update(projects).set({ slug, ingestionKey }).where(eq(projects.id, projectId));
    const [admin] = await testDb.db.select({ email: users.email }).from(users).where(eq(users.id, users_.adminId));
    const res = await app.inject({
      method: "POST",
      url: `/api/inbound/${slug}/ticket`,
      headers: { "x-stubwise-key": ingestionKey },
      payload: { title: title(), body: "Da fuori", type: "bug", priority: "high", reporterEmail: admin!.email },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { id: string }).id;
    const [row] = await testDb.db.select({ a: tickets.assigneeId, source: tickets.source }).from(tickets).where(eq(tickets.id, id));
    expect(row).toEqual({ a: users_.adminId, source: "webhook" });
    expect(await assignedCards(id)).toHaveLength(0);
  });

  it("ingestion SDK (source api) con un assegnatario → nessun task.assigned", async () => {
    const ticket = await createExternalTicket(testDb.db, { id: projectId }, {
      title: title(),
      type: "bug",
      priority: "medium",
      source: "api",
      assigneeId: dev.id,
    });
    expect(ticket.assigneeId).toBe(dev.id);
    expect(await assignedCards(ticket.id)).toHaveLength(0);
  });

  it("anche con una persona come attore, una sorgente esterna non avvisa (la regola delle sorgenti, non solo `actorId: null`)", async () => {
    for (const source of ["webhook", "api", "sdk_error", "sdk_feedback", "automation"] as const) {
      const ticket = await createTicket(testDb.db, { projectId, title: title(), type: "task", priority: "medium", source, assigneeId: dev.id, actorId: lead.id });
      expect(await assignedCards(ticket.id), source).toHaveLength(0);
    }
  });
});

describe("task.assigned: un errore dell'avviso non rompe la transazione di chi chiama (revisione della #175)", () => {
  it("la lettura di publishTaskAssigned che fallisce sta in un savepoint: la transazione del chiamante continua e committa", async () => {
    const result = await testDb.db.transaction(async (tx) => {
      // Un id che Postgres rifiuta (uuid malformato): la SELECT fallisce dentro l'avviso.
      await publishTaskAssigned(tx, { ticketId: "non-un-uuid", actorUserId: lead.id, recipientUserId: dev.id });
      // Senza il savepoint qui Postgres risponderebbe «current transaction is aborted».
      const ticket = await createTicket(tx, { actorId: lead.id, projectId, title: title(), body: "", type: "task", priority: "medium", source: "manual", assigneeId: dev.id });
      return ticket.id;
    });
    const [row] = await testDb.db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, result));
    expect(row?.id).toBe(result);
    expect(await assignedCards(result, dev.id)).toHaveLength(1);
  });
});
