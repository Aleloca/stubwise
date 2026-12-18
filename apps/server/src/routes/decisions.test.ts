import { randomBytes, randomUUID } from "node:crypto";
import { automationRuns, automations, decisionRequests, notifications, projectDecisions, projects, ticketFollowers, tickets, roleUpdate } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, startTestDb } from "@stubwise/db/testing";
import { decisionRequestViewSchema, projectDecisionSchema } from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createOAuthToken, createUserWithSession, seedUsers, type SeededUsers } from "../test/fixtures.js";

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";

let testDb: TestDb;
let app: FastifyInstance;
let users: SeededUsers;
let projectId: string;
let target: { id: string; headers: { cookie: string } };
let third: { id: string; headers: { cookie: string } };
let outsider: { id: string; headers: { cookie: string } };
let n = 0;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({
    db: testDb.db,
    sessionSecret: SESSION_SECRET,
    encryptionKey: randomBytes(32).toString("base64"),
  });
  users = await seedUsers(app);
  ({ projectId } = await seedRepository(testDb.db));
  target = await createUserWithSession(app, "decide@example.com");
  third = await createUserWithSession(app, "terzo@example.com");
  outsider = await createUserWithSession(app, "fuori@example.com");
  await addMember(app, projectId, users.memberId, "project_lead");
  await addMember(app, projectId, target.id, "project_lead");
  await addMember(app, projectId, third.id, "project_lead");
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function task(): Promise<string> {
  n += 1;
  const [row] = await testDb.db
    .insert(tickets)
    .values({ projectId, number: n, title: `T${n}`, type: "bug", priority: "medium", source: "manual" })
    .returning({ id: tickets.id });
  return row!.id;
}

const post = (url: string, payload: unknown, cookie = users.memberCookie) =>
  app.inject({ method: "POST", url, headers: { cookie }, payload: payload as object });

const notificationsOf = (userId: string, kind: "decision.requested" | "decision.answered" | "ticket.activity") =>
  testDb.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.kind, kind)));

async function ask(ticketId: string, payload: Record<string, unknown> = {}) {
  const res = await post(`/api/tasks/${ticketId}/decisions`, {
    askedOfId: target.id,
    question: "30 o 90 giorni?",
    options: ["30", "90"],
    ...payload,
  });
  expect(res.statusCode, res.body).toBe(201);
  return decisionRequestViewSchema.parse(res.json());
}

describe("richieste di decisione", () => {
  it("chiedere pubblica decision.requested al destinatario", async () => {
    const ticketId = await task();
    const before = (await notificationsOf(target.id, "decision.requested")).length;
    const decision = await ask(ticketId);
    expect(decision).toMatchObject({ askedById: users.memberId, askedOfId: target.id, answer: null, withdrawnAt: null });
    const after = await notificationsOf(target.id, "decision.requested");
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)!.event).toMatchObject({ decisionId: decision.id, question: "30 o 90 giorni?" });
    expect(await notificationsOf(users.memberId, "decision.requested")).toHaveLength(0);
  });

  it("chiedere a chi non vede la task → 400 decision_target_cannot_see", async () => {
    const ticketId = await task();
    const res = await post(`/api/tasks/${ticketId}/decisions`, { askedOfId: outsider.id, question: "?", options: [] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "decision_target_cannot_see" });
  });

  it("rispondere pubblica decision.answered a chi ha chiesto e chiude la richiesta", async () => {
    const ticketId = await task();
    const decision = await ask(ticketId);
    const res = await post(`/api/decisions/${decision.id}/answer`, { optionIndex: 1 }, target.headers.cookie);
    expect(res.statusCode).toBe(200);
    expect(decisionRequestViewSchema.parse(res.json()).answer).toMatchObject({ optionIndex: 1, text: null, byId: target.id });
    const answered = await notificationsOf(users.memberId, "decision.answered");
    expect(answered.at(-1)!.event).toMatchObject({ decisionId: decision.id, answerSummary: "90" });
    const again = await post(`/api/decisions/${decision.id}/answer`, { text: "altro" }, target.headers.cookie);
    expect(again.statusCode).toBe(409);
  });

  it("«Altro…»: una risposta a testo libero", async () => {
    const decision = await ask(await task());
    const res = await post(`/api/decisions/${decision.id}/answer`, { text: "Dipende dal cliente" }, target.headers.cookie);
    expect(decisionRequestViewSchema.parse(res.json()).answer).toMatchObject({ optionIndex: null, text: "Dipende dal cliente" });
  });

  it("un terzo non può rispondere → 403 e richiesta aperta", async () => {
    const decision = await ask(await task());
    const res = await post(`/api/decisions/${decision.id}/answer`, { optionIndex: 0 }, third.headers.cookie);
    expect(res.statusCode).toBe(403);
    const [row] = await testDb.db.select().from(decisionRequests).where(eq(decisionRequests.id, decision.id));
    expect(row!.answeredAt).toBeNull();
  });

  it("ritirare due volte → 409; solo chi ha chiesto ritira", async () => {
    const decision = await ask(await task());
    expect((await post(`/api/decisions/${decision.id}/withdraw`, {}, target.headers.cookie)).statusCode).toBe(403);
    expect((await post(`/api/decisions/${decision.id}/withdraw`, {})).statusCode).toBe(200);
    expect((await post(`/api/decisions/${decision.id}/withdraw`, {})).statusCode).toBe(409);
  });

  it("più richieste aperte verso persone diverse, e l'elenco delle mie aperte", async () => {
    const ticketId = await task();
    await ask(ticketId);
    await ask(ticketId, { askedOfId: third.id });
    const mine = await app.inject({
      method: "GET",
      url: `/api/decisions?askedOfId=me&open=true&taskId=${ticketId}`,
      headers: { cookie: target.headers.cookie },
    });
    expect(mine.statusCode).toBe(200);
    const list = decisionRequestViewSchema.array().parse(mine.json());
    expect(list.map((d) => d.askedOfId)).toEqual([target.id]);
    // Area 10, F8: il codice della task, derivato (CODICE-numero).
    const [t] = await testDb.db.select({ number: tickets.number, code: projects.code }).from(tickets).innerJoin(projects, eq(projects.id, tickets.projectId)).where(eq(tickets.id, ticketId));
    expect(list[0]!.taskCode).toBe(`${t!.code}-${t!.number}`);
    const all = await app.inject({ method: "GET", url: `/api/decisions?taskId=${ticketId}`, headers: { cookie: users.memberCookie } });
    const both = decisionRequestViewSchema.array().parse(all.json());
    expect(both).toHaveLength(2);
    // Le più recenti per prime: il tetto dell'elenco taglia le più vecchie.
    expect(both.map((d) => d.askedOfId)).toEqual([third.id, target.id]);
    const blind = await app.inject({ method: "GET", url: `/api/decisions?taskId=${ticketId}`, headers: { cookie: outsider.headers.cookie } });
    expect(decisionRequestViewSchema.array().parse(blind.json())).toEqual([]);
  });

  it("una decisione di una task invisibile → 404", async () => {
    const decision = await ask(await task());
    expect((await post(`/api/decisions/${decision.id}/answer`, { optionIndex: 0 }, outsider.headers.cookie)).statusCode).toBe(404);
  });
});

describe("notifiche ai follower", () => {
  it("un commento notifica i follower tranne l'autore", async () => {
    const ticketId = await task();
    await testDb.db.insert(ticketFollowers).values([
      { ticketId, userId: users.memberId },
      { ticketId, userId: third.id },
      { ticketId, userId: outsider.id },
    ]);
    const res = await post(`/api/tickets/${ticketId}/comments`, { body: "Ci guardo io" });
    expect(res.statusCode).toBe(201);
    const thirds = await notificationsOf(third.id, "ticket.activity");
    const created = res.json() as { id: string };
    // Nell'evento il riferimento al commento, MAI il suo testo.
    expect(thirds.at(-1)!.event).toMatchObject({ change: "comment", commentId: created.id, ticketId });
    expect(JSON.stringify(thirds.at(-1)!.event)).not.toContain("Ci guardo io");
    expect((await notificationsOf(users.memberId, "ticket.activity")).filter((x) => x.ticketId === ticketId)).toHaveLength(0);
    // Chi non vede più il progetto non riceve card.
    expect((await notificationsOf(outsider.id, "ticket.activity")).filter((x) => x.ticketId === ticketId)).toHaveLength(0);
  });

  it("commento eliminato: la card non ha più il testo", async () => {
    const ticketId = await task();
    await testDb.db.insert(ticketFollowers).values({ ticketId, userId: third.id });
    const res = await post(`/api/tickets/${ticketId}/comments`, { body: "Testo riservato del commento" });
    const commentId = (res.json() as { id: string }).id;
    const cardText = async () => {
      const inbox = await app.inject({ method: "GET", url: "/api/inbox", headers: { cookie: third.headers.cookie } });
      const items = (inbox.json() as { items: { kind: string; ticketId: string | null; text: string }[] }).items;
      return items.find((i) => i.kind === "ticket.activity" && i.ticketId === ticketId)!.text;
    };
    // L'estratto si deriva a lettura dal commento.
    expect(await cardText()).toContain("Testo riservato del commento");
    const del = await app.inject({
      method: "DELETE",
      url: `/api/tickets/${ticketId}/comments/${commentId}`,
      headers: { cookie: users.memberCookie },
    });
    expect(del.statusCode).toBeLessThan(300);
    const after = await cardText();
    expect(after).not.toContain("Testo riservato del commento");
    expect(after).toMatch(/comment deleted/i);
  });

  it("il push non contiene il testo del commento", async () => {
    const ticketId = await task();
    await testDb.db.insert(ticketFollowers).values({ ticketId, userId: third.id });
    await post(`/api/tickets/${ticketId}/comments`, { body: "Segreto nel push" });
    const card = (await notificationsOf(third.id, "ticket.activity")).find((x) => x.ticketId === ticketId)!;
    const { buildPushPayload } = await import("@stubwise/notifications");
    const payload = buildPushPayload(card.event as never, "en", { notificationId: card.id, unreadCount: 1 } as never);
    expect(JSON.stringify(payload)).not.toContain("Segreto nel push");
    expect(payload.body).toMatch(/^New comment on [A-Z][A-Z0-9]{1,5}-\d+$/);
  });

  it("un cambio di stato e di assegnatario dall'app nuova notifica i follower", async () => {
    const ticketId = await task();
    await testDb.db.insert(ticketFollowers).values({ ticketId, userId: third.id });
    const statuses = await app.inject({ method: "GET", url: `/api/projects/${projectId}/statuses`, headers: { cookie: users.memberCookie } });
    const done = (statuses.json() as { id: string; name: string }[]).find((s) => s.name === "Done")!;
    await app.inject({
      method: "PATCH",
      url: `/api/tasks/${ticketId}`,
      headers: { cookie: users.memberCookie },
      payload: { statusId: done.id, assigneeId: target.id },
    });
    const events = (await notificationsOf(third.id, "ticket.activity"))
      .filter((x) => x.ticketId === ticketId)
      .map((x) => x.event as { change: string; summary: string });
    expect(events.map((e) => [e.change, e.summary]).sort()).toEqual([
      ["assignee", "decide"],
      ["status", "Done"],
    ]);
  });

  it("un Contributor assegnato a una task altrui non riceve ticket.activity", async () => {
    const contributor = await createUserWithSession(app, `contributor-${n}@example.com`);
    await addMember(app, projectId, contributor.id, "contributor");
    const ticketId = await task();
    // Assegnare resta permesso, ma chi non vede la task (senza tickets.view_all,
    // e non è lui ad averla chiesta) non ne diventa follower…
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${ticketId}`,
      headers: { cookie: users.memberCookie },
      payload: { assigneeId: contributor.id },
    });
    expect(patch.statusCode).toBe(200);
    const followers = await testDb.db.select().from(ticketFollowers).where(eq(ticketFollowers.ticketId, ticketId));
    expect(followers.map((f) => f.userId)).not.toContain(contributor.id);
    // …e anche un follow di prima (scritto quando la vedeva) non gli porta card.
    await testDb.db.insert(ticketFollowers).values({ ticketId, userId: contributor.id });
    await post(`/api/tickets/${ticketId}/comments`, { body: "Aggiornamento" });
    expect((await notificationsOf(contributor.id, "ticket.activity")).filter((x) => x.ticketId === ticketId)).toHaveLength(0);
  });

  it("una decisione chiesta e risposta arriva ai follower, tranne attore e destinatario diretto", async () => {
    const ticketId = await task();
    await testDb.db.insert(ticketFollowers).values([
      { ticketId, userId: users.memberId },
      { ticketId, userId: target.id },
      { ticketId, userId: third.id },
    ]);
    const activityOf = async (userId: string) =>
      (await notificationsOf(userId, "ticket.activity"))
        .filter((x) => x.ticketId === ticketId)
        .map((x) => x.event as { change: string; summary: string });
    const decision = await ask(ticketId);
    // Il terzo (follower) lo sa; chi chiede (attore) no; chi deve decidere ha già decision.requested.
    expect(await activityOf(third.id)).toEqual([expect.objectContaining({ change: "decision", summary: "requested" })]);
    expect(await activityOf(users.memberId)).toEqual([]);
    expect(await activityOf(target.id)).toEqual([]);
    await post(`/api/decisions/${decision.id}/answer`, { optionIndex: 0 }, target.headers.cookie);
    // Alla risposta: il terzo sì; chi risponde (attore) no; chi aveva chiesto ha già decision.answered.
    expect((await activityOf(third.id)).map((e) => e.summary)).toEqual(["requested", "answered"]);
    expect(await activityOf(target.id)).toEqual([]);
    expect(await activityOf(users.memberId)).toEqual([]);
    // La domanda non entra nell'evento.
    const all = await notificationsOf(third.id, "ticket.activity");
    expect(JSON.stringify(all.map((x) => x.event))).not.toContain("30 o 90 giorni?");
  });

  it("la pipeline che porta a in_review non notifica i follower", async () => {
    const ticketId = await task();
    await testDb.db.insert(ticketFollowers).values({ ticketId, userId: third.id });
    const { recordTicketStatusChange } = await import("@stubwise/db");
    await testDb.db.update(tickets).set({ ...roleUpdate("in_review") }).where(eq(tickets.id, ticketId));
    await recordTicketStatusChange(testDb.db, { ticketId, from: "open", to: "in_review", actorId: null });
    expect((await notificationsOf(third.id, "ticket.activity")).filter((x) => x.ticketId === ticketId)).toHaveLength(0);
  });
});

describe("la card decision.requested porta la richiesta, derivata a lettura (revisione del lotto 1 della parità MCP, I2)", () => {
  it("id, domanda, opzioni e se è aperta: dalla riga di adesso, per rispondere dall'MCP", async () => {
    const ticketId = await task();
    const asked = await post(`/api/tasks/${ticketId}/decisions`, { askedOfId: target.id, question: "Quale colore?", options: ["Rosso", "Blu"] });
    expect(asked.statusCode, asked.body).toBe(201);
    const decisionId = (asked.json() as { id: string }).id;
    const card = async () => {
      const res = await app.inject({ method: "GET", url: "/api/inbox?kind=decision.requested", headers: target.headers });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { items: Array<{ decisionRequest?: unknown }> }).items.find((i) => (i.decisionRequest as { decisionId?: string } | null)?.decisionId === decisionId);
    };
    expect((await card())?.decisionRequest).toEqual({ decisionId, question: "Quale colore?", options: ["Rosso", "Blu"], open: true, automation: null });
    const answered = await post(`/api/decisions/${decisionId}/answer`, { optionIndex: 1 }, target.headers.cookie);
    expect(answered.statusCode, answered.body).toBe(200);
    // La card può essere gestita dalla risposta: si legge anche fra le gestite.
    const all = await app.inject({ method: "GET", url: "/api/inbox?kind=decision.requested&status=handled", headers: target.headers });
    const open = await app.inject({ method: "GET", url: "/api/inbox?kind=decision.requested", headers: target.headers });
    const items = [...(all.json() as { items: Array<{ decisionRequest?: { decisionId: string; open: boolean } | null }> }).items, ...(open.json() as { items: Array<{ decisionRequest?: { decisionId: string; open: boolean } | null }> }).items];
    expect(items.find((i) => i.decisionRequest?.decisionId === decisionId)?.decisionRequest?.open).toBe(false);
  });
});

describe("sviluppo prodotti, fetta 4.2: l'automazione che ha chiesto o registrato, derivata a lettura (D10, D11)", () => {
  async function aRun() {
    const [p] = await testDb.db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
    const seq = 100 + n++;
    const [a] = await testDb.db.insert(automations).values({ code: `${p!.code}-A${seq}`, seq, name: "Fasi", projectId, ownerId: users.memberId }).returning();
    const [run] = await testDb.db.insert(automationRuns).values({ automationId: a!.id, n: 3, version: 1, title: "R", origin: "stubwise" }).returning();
    return { automation: a!, run: run! };
  }

  it("la richiesta, la sua card (anche una card di prima, senza campi nuovi) e l'elenco dicono quale automazione", async () => {
    const ticketId = await task();
    const decision = await ask(ticketId);
    const { automation, run } = await aRun();
    // La card è stata pubblicata PRIMA che la riga dicesse l'esecuzione: l'origine arriva lo stesso, dalla riga.
    await testDb.db.update(decisionRequests).set({ automationRunId: run.id }).where(eq(decisionRequests.id, decision.id));
    const origin = { automationId: automation.id, code: automation.code, runNumber: 3 };
    const res = await app.inject({ method: "GET", url: "/api/inbox?kind=decision.requested", headers: target.headers });
    const card = (res.json() as { items: Array<{ decisionRequest?: { decisionId: string; automation?: unknown } | null }> }).items.find((i) => i.decisionRequest?.decisionId === decision.id);
    expect(card?.decisionRequest?.automation).toEqual(origin);
    const list = await app.inject({ method: "GET", url: `/api/decisions?taskId=${ticketId}`, headers: { cookie: users.memberCookie } });
    expect(decisionRequestViewSchema.array().parse(list.json())[0]!.automation).toEqual(origin);
    // Un'esecuzione che non c'è più: null, la richiesta resta.
    await testDb.db.delete(automationRuns).where(eq(automationRuns.id, run.id));
    const after = await app.inject({ method: "GET", url: `/api/decisions?taskId=${ticketId}`, headers: { cookie: users.memberCookie } });
    expect(decisionRequestViewSchema.array().parse(after.json())[0]!.automation).toBeNull();
  });

  it("una voce `automation` del registro dice l'automazione; una a mano no", async () => {
    const { automation, run } = await aRun();
    await testDb.db.insert(projectDecisions).values({
      projectId,
      source: "automation",
      sourceKey: `automation:${run.id}:0:0`,
      sourceRef: { automationRunId: run.id, automationId: automation.id, path: "0" },
      title: "Fase approvata",
      decision: "Approvato",
      decidedByUserId: target.id,
    });
    const res = await app.inject({ method: "GET", url: `/api/projects/${projectId}/decisions`, headers: { cookie: users.memberCookie } });
    expect(res.statusCode, res.body).toBe(200);
    const entries = projectDecisionSchema.array().parse(res.json());
    const auto = entries.find((e) => e.source === "automation");
    expect(auto).toMatchObject({ decision: "Approvato", decidedBy: { id: target.id }, automation: { automationId: automation.id, code: automation.code, runNumber: 3 } });
    expect(entries.filter((e) => e.source !== "automation").every((e) => e.automation === null)).toBe(true);
  });
});

// Sviluppo prodotti, fetta 7: la resa dei webhook `decision_request.*` e il filtro per progetto.
describe("una richiesta per id, e le richieste di un progetto", () => {
  it("`GET /api/decisions/:id`: chi vede la task la legge; chi non la vede, o un id che non c'è, 404", async () => {
    const decision = await ask(await task());
    const res = await app.inject({ method: "GET", url: `/api/decisions/${decision.id}`, headers: { cookie: users.memberCookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(decisionRequestViewSchema.parse(res.json())).toMatchObject({ id: decision.id, question: "30 o 90 giorni?" });
    expect((await app.inject({ method: "GET", url: `/api/decisions/${decision.id}`, headers: outsider.headers })).statusCode).toBe(404);
    const missing = await app.inject({ method: "GET", url: `/api/decisions/${randomUUID()}`, headers: { cookie: users.memberCookie } });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: "not_found" });
  });

  it("`?projectId=` filtra le richieste delle task di quel progetto", async () => {
    const { projectId: other } = await seedRepository(testDb.db);
    await addMember(app, other, users.memberId, "project_lead");
    await addMember(app, other, target.id, "project_lead");
    const [row] = await testDb.db.insert(tickets).values({ projectId: other, number: 1, title: "Altrove", type: "bug", priority: "medium", source: "manual" }).returning({ id: tickets.id });
    const there = await ask(row!.id);
    const here = await ask(await task());
    const of = async (pid: string) =>
      ((await app.inject({ method: "GET", url: `/api/decisions?projectId=${pid}`, headers: { cookie: users.memberCookie } })).json() as { id: string; projectId?: string }[]);
    const inOther = await of(other);
    expect(inOther.map((d) => d.id)).toEqual([there.id]);
    const inHere = await of(projectId);
    expect(inHere.map((d) => d.id)).toContain(here.id);
    expect(inHere.every((d) => d.projectId === projectId)).toBe(true);
  });

  it("col token di un'app: la richiesta di un progetto dello scope sì, fuori scope 404", async () => {
    const { projectId: other } = await seedRepository(testDb.db);
    await addMember(app, other, users.memberId, "project_lead");
    await addMember(app, other, target.id, "project_lead");
    const [row] = await testDb.db.insert(tickets).values({ projectId: other, number: 1, title: "Fuori", type: "bug", priority: "medium", source: "manual" }).returning({ id: tickets.id });
    const outside = await ask(row!.id);
    const inside = await ask(await task());
    const tok = await createOAuthToken(app, { userId: users.memberId, projectIds: [projectId] });
    expect((await app.inject({ method: "GET", url: `/api/decisions/${inside.id}`, headers: tok.headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/decisions/${outside.id}`, headers: tok.headers })).statusCode).toBe(404);
  });
});
