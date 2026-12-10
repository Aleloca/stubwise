import { randomUUID } from "node:crypto";
import { emailProposalReproposable } from "./me-mail.js";
import {
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  notifications,
  googleWorkspaces,
  projects,
  roles,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { startTestDb } from "@stubwise/db/testing";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * LE PROPOSTE CONDIVISE IN LETTURA (area 6, F2, task 5). Chi le vede: SOLO i
 * destinatari registrati e con il progetto visibile — i test negativi sono il
 * cuore: un admin non destinatario, un membro non destinatario, un
 * destinatario che ha perso il progetto. E i permessi calcolati dal server.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let adminCookie: string;
let adminId: string;
let projectId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: SESSION_SECRET, encryptionKey: Buffer.alloc(32, 7).toString("base64") });
  ({ adminCookie, adminId } = await seedUsers(app));
}, 120_000);
afterEach(async () => {
  await db.delete(notifications);
  await db.delete(emailProposals);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
});
afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function person(presetKey: string | null, name: string) {
  const user = await createUserWithSession(app, `${name}-${randomUUID()}@acme.com`);
  await db.update(users).set({ displayName: name }).where((await import("drizzle-orm")).eq(users.id, user.id));
  if (presetKey) await addMember(app, projectId, user.id, presetKey);
  return user;
}

async function seed() {
  const [project] = await db.insert(projects).values({ name: "Audin", slug: `audin-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  projectId = project!.id;
  const ada = await person("developer", "Ada");
  const bruno = await person("viewer", "Bruno"); // destinatario, solo in lettura nel progetto
  const carla = await person("developer", "Carla"); // membro, NON destinataria
  const outsider = await person(null, "Dario"); // non membro
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const [message] = await db
    .insert(emailMessages)
    .values({ accountId: box!.id, gmailMessageId: "g1", threadId: "t1", fromAddress: "cliente@x.it", fromName: "Cliente", subject: "Export", receivedAt: new Date(), textExcerpt: "Serve l'export.", rfcMessageId: "<e@x>" })
    .returning();
  const [ticket] = await db.insert(tickets).values({ projectId, number: 12, title: "Vecchia", type: "bug", priority: "medium", source: "manual" }).returning();
  const [proposal] = await db
    .insert(emailProposals)
    .values({
      emailMessageId: message!.id,
      projectId,
      rfcMessageId: "<e@x>",
      audience: "mail_recipients",
      status: "proposed",
      classification: {
        version: 2,
        summary: "Export",
        actions: [
          { type: "create_task", args: { title: "Export CSV", description: "", assigneeId: outsider.id, dueDate: null } },
          { type: "comment_ticket", args: { ticketId: ticket!.id, body: "Visto" } },
        ],
      },
    })
    .returning();
  const card = async (userId: string) =>
    (
      await db
        .insert(notifications)
        .values({
          userId,
          kind: "google.proposal",
          projectId,
          status: "open",
          event: { kind: "google.proposal", proposalId: proposal!.id, source: "email", from: "Cliente", subject: "Export", question: "?", options: [{ label: "a" }, { label: "b" }, { label: "Non fare nulla" }], actions: [{ type: "create_task" }, { type: "comment_ticket" }, { type: "ignore" }], recommendedIndex: 0, allowFreeText: false, messageUrl: "https://mail.google.com/x", signal: "request" },
        })
        .returning()
    )[0]!.id;
  await db.insert(emailProposalRecipients).values([
    { proposalId: proposal!.id, userId: ada.id, notificationId: await card(ada.id) },
    { proposalId: proposal!.id, userId: bruno.id, notificationId: await card(bruno.id) },
  ]);
  return { ada, bruno, carla, outsider, message: message!, proposal: proposal!, ticket: ticket! };
}

function get(headers: { cookie: string }, url: string) {
  return app.inject({ method: "GET", url, headers });
}

describe("GET /api/me/mail/proposals", () => {
  it("un destinatario la vede: azioni con argomenti ed etichette, permessi calcolati, chi la condivide, l'origine", async () => {
    const { ada, outsider, message, proposal } = await seed();
    const res = await get(ada.headers, `/api/me/mail/proposals?message=${message.id}`);
    expect(res.statusCode).toBe(200);
    const [item] = (res.json() as { items: Record<string, unknown>[] }).items;
    expect(item).toMatchObject({
      id: proposal.id,
      messageId: message.id,
      projectId,
      status: "open",
      excerpt: "Serve l'export.",
      canConfirm: true,
      editable: true,
      canHand: false,
      blockedIndices: [],
      outsiders: [{ userId: outsider.id, name: "Dario" }],
      sharedWith: [{ name: "Bruno" }],
      origin: { threadId: "t1", from: "Cliente <cliente@x.it>", subject: "Export" },
    });
    const actions = item!.actions as { type: string; label: string; args: Record<string, unknown> }[];
    expect(actions.map((a) => a.type)).toEqual(["create_task", "comment_ticket"]);
    expect(actions[0]!.args).toMatchObject({ title: "Export CSV" });
    expect(actions[0]!.label).toContain("Export CSV");
  });

  it("un destinatario senza i permessi di un'azione: quell'indice bloccato, non conferma ma può passarla", async () => {
    const { bruno, proposal } = await seed();
    const res = await get(bruno.headers, `/api/me/mail/proposals/${proposal.id}`);
    expect(res.statusCode).toBe(200);
    const item = res.json() as { canConfirm: boolean; canHand: boolean; blockedIndices: number[]; messageId: string; origin: unknown };
    // Viewer: né `tickets.create` né `tickets.comment`.
    expect(item.blockedIndices).toEqual([0, 1]);
    expect(item.canConfirm).toBe(false);
    expect(item.canHand).toBe(true);
    // Bruno non ha la casella: niente riga d'origine (la Posta resta personale).
    expect(item.origin).toBeNull();
  });

  it("NEGATIVO: un admin non destinatario non la vede (404 per id, elenco vuoto)", async () => {
    const { message, proposal } = await seed();
    expect((await get({ cookie: adminCookie }, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
    expect((await get({ cookie: adminCookie }, `/api/me/mail/proposals?message=${message.id}`)).json()).toEqual({ items: [] });
    expect(adminId).toBeTruthy();
  });

  it("NEGATIVO: un membro del progetto che non è destinatario non la vede", async () => {
    const { carla, proposal } = await seed();
    expect((await get(carla.headers, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
  });

  it("NEGATIVO: un destinatario che ha perso il progetto non la vede più (la revoca vale a lettura)", async () => {
    const { bruno, proposal } = await seed();
    const { projectMembers } = await import("@stubwise/db");
    const { and, eq } = await import("drizzle-orm");
    await db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, bruno.id)));
    expect((await get(bruno.headers, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
  });

  it("il filtro per stato e lo stato derivato (passata, confermata)", async () => {
    const { ada, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    expect((await get(ada.headers, "/api/me/mail/proposals?status=confirmed")).json()).toEqual({ items: [] });
    await db.update(emailProposals).set({ status: "actioned", decidedByUserId: ada.id, decidedAt: new Date(), confirmedIndices: [0] }).where(eq(emailProposals.id, proposal.id));
    const [item] = (await get(ada.headers, "/api/me/mail/proposals?status=confirmed")).json().items as { status: string; canConfirm: boolean; decidedBy: { name: string }; confirmedIndices: number[] }[];
    expect(item).toMatchObject({ status: "confirmed", canConfirm: false, decidedBy: { name: "Ada" }, confirmedIndices: [0] });
  });

  it("una proposta «Quale progetto?»: una sola azione choose_project, non si conferma né si passa", async () => {
    const { ada, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, randomUUID()] } } }).where(eq(emailProposals.id, proposal.id));
    const item = (await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { actions: { type: string }[]; canConfirm: boolean; canHand: boolean; canReassign: boolean; summary: string | null };
    expect(item.actions.map((a) => a.type)).toEqual(["choose_project"]);
    expect([item.canConfirm, item.canHand, item.canReassign]).toEqual([false, false, false]);
    // Il riassunto sulla «Quale progetto?»: vedi «il riassunto (10 dic 2026)» più sotto.
    expect(item.summary).toBeNull();
  });

  it("vuole una sessione", async () => {
    expect((await app.inject({ method: "GET", url: "/api/me/mail/proposals" })).statusCode).toBe(401);
  });
});

describe("decidere una proposta condivisa (F2, task 6)", () => {
  function post(headers: { cookie: string }, url: string, payload: unknown = {}) {
    return app.inject({ method: "POST", url, headers, payload: payload as Record<string, unknown> });
  }
  async function openCards() {
    const { eq } = await import("drizzle-orm");
    return db.select({ userId: notifications.userId }).from(notifications).where(eq(notifications.status, "open"));
  }

  it("confermare: esegue le azioni (la task nasce con source email), chiude la proposta e le card di TUTTI i destinatari", async () => {
    const { ada, outsider, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    // Incaricato non membro: senza aggiungerlo, 400 invalid_assignee.
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`)).json()).toMatchObject({ code: "invalid_assignee" });
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { edits: { "0": { assigneeId: ada.id, title: "Export CSV ordini" } } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { status: string; results: { kind: string; id: string; code: string | null }[] };
    expect(body.status).toBe("confirmed");
    expect(body.results.map((r) => r.kind)).toEqual(["task", "comment"]);
    const [task] = await db.select().from(tickets).where(eq(tickets.id, body.results[0]!.id));
    expect(task).toMatchObject({ title: "Export CSV ordini", assigneeId: ada.id, source: "email", type: "task" });
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "actioned", decidedByUserId: ada.id, confirmedIndices: null });
    expect(await openCards()).toEqual([]);
    expect(outsider.id).toBeTruthy();
  });

  it("conferma PARZIALE: solo l'azione scelta, e confirmedIndices lo dice", async () => {
    const { ada, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1] });
    expect((res.json() as { results: { kind: string }[] }).results.map((r) => r.kind)).toEqual(["comment"]);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row!.confirmedIndices).toEqual([1]);
    expect((await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json()).toMatchObject({ status: "confirmed", confirmedIndices: [1], decidedBy: { name: "Ada" } });
  });

  it("confermare o ignorare una proposta non tocca la SORELLA dello stesso messaggio su un altro progetto", async () => {
    const { ada, message, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const [other] = await db.insert(projects).values({ name: "Blog", slug: `blog-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    const [sister] = await db
      .insert(emailProposals)
      .values({ emailMessageId: message.id, projectId: other!.id, rfcMessageId: "<e@x>", audience: "mail_recipients", status: "proposed", classification: { version: 2, summary: "Logo", actions: [] } })
      .returning();
    const before = (await db.select().from(emailProposals).where(eq(emailProposals.id, sister!.id)))[0]!;
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1] })).statusCode).toBe(200);
    expect((await db.select().from(emailProposals).where(eq(emailProposals.id, sister!.id)))[0]).toEqual(before);
    const [parent] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    expect(parent!.status).toBe(message.status);
  });

  it("il secondo che decide: 409 already_handled con chi ha deciso, e niente nasce due volte", async () => {
    const { ada, bruno, proposal } = await seed();
    await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1] });
    const second = await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/ignore`);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ code: "already_handled", decidedBy: { name: "Ada" } });
  });

  it("senza il permesso di un'azione scelta: 403, e niente cambia", async () => {
    const { bruno, proposal } = await seed();
    const res = await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1] });
    expect(res.statusCode).toBe(403);
    expect(await openCards()).toHaveLength(2);
  });

  it("modifiche fuori dal consentito (il bersaglio, il progetto) e selezioni non valide: 400", async () => {
    const { ada, proposal } = await seed();
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1], edits: { "1": { ticketId: randomUUID() } } })).json()).toMatchObject({ code: "invalid_edits" });
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [5] })).json()).toMatchObject({ code: "invalid_selection" });
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1, 1] })).json()).toMatchObject({ code: "invalid_selection" });
  });

  it("tutto o niente: se un'azione fallisce la task non nasce, la proposta è `failed` per tutti", async () => {
    const { ada, proposal, ticket } = await seed();
    const { eq } = await import("drizzle-orm");
    await db.delete(tickets).where(eq(tickets.id, ticket.id));
    const before = (await db.select().from(tickets)).length;
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { edits: { "0": { assigneeId: ada.id } } });
    expect(res.json()).toMatchObject({ status: "failed", error: "target_gone" });
    expect((await db.select().from(tickets)).length).toBe(before);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row!.status).toBe("failed");
    expect(await openCards()).toEqual([]);
  });

  it("NEGATIVO: chi non è destinatario non decide (404), nemmeno un admin", async () => {
    const { carla, proposal } = await seed();
    expect((await post(carla.headers, `/api/me/mail/proposals/${proposal.id}/ignore`)).statusCode).toBe(404);
    expect((await post({ cookie: adminCookie }, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1] })).statusCode).toBe(404);
    expect(await openCards()).toHaveLength(2);
  });

  it("dall'inbox: la card condivisa si decide dal servizio nuovo (l'ultima opzione è «Non fare nulla»)", async () => {
    const { ada, proposal } = await seed();
    const { and, eq } = await import("drizzle-orm");
    const [card] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, ada.id), eq(notifications.status, "open")));
    const res = await app.inject({ method: "POST", url: `/api/inbox/${card!.id}/actions/answer`, headers: ada.headers, payload: { optionIndex: 2 } });
    expect(res.statusCode).toBe(200);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row!.status).toBe("ignored");
    expect(await openCards()).toEqual([]);
  });

  it("A = (a): un destinatario SENZA casella vede l'estratto, ma il dettaglio e l'originale del messaggio gli sono 404", async () => {
    const { bruno, proposal, message } = await seed();
    const view = (await get(bruno.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { excerpt: string; origin: unknown };
    expect(view.excerpt).toBe("Serve l'export.");
    expect(view.origin).toBeNull();
    expect((await get(bruno.headers, `/api/me/mail/email/${proposal.id}`)).statusCode).toBe(404);
    expect((await get(bruno.headers, `/api/me/mail/email/${proposal.id}/original`)).statusCode).toBe(404);
    expect((await get(bruno.headers, `/api/me/mail/threads/${message.threadId}`)).statusCode).toBe(404);
  });
});

describe("passare, spostare, scegliere il progetto, aggiungere Contributor (F2, task 6, seconda parte)", () => {
  const post = (headers: { cookie: string }, url: string, payload: unknown = {}) =>
    app.inject({ method: "POST", url, headers, payload: payload as Record<string, unknown> });
  async function row(id: string) {
    const { eq } = await import("drizzle-orm");
    return (await db.select().from(emailProposals).where(eq(emailProposals.id, id)))[0];
  }
  async function secondProject(memberIds: string[]) {
    const [p] = await db.insert(projects).values({ name: "Beta", slug: `beta-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    for (const id of memberIds) await addMember(app, p!.id, id, "developer");
    return p!.id;
  }
  async function onlyTask(proposalId: string, assigneeId: string | null) {
    const { eq } = await import("drizzle-orm");
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "s", actions: [{ type: "create_task", args: { title: "Export CSV", description: "", assigneeId, dueDate: null } }] } })
      .where(eq(emailProposals.id, proposalId));
  }

  it("passare: chi non può confermarla la passa; la vede e la decide chi nel progetto ha i permessi di ogni azione, non destinatario", async () => {
    const { ada, bruno, carla, proposal } = await seed();
    // Ada può confermarla: non la passa.
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/hand`)).json()).toMatchObject({ code: "invalid_selection" });
    // Carla (membro, non destinataria) prima non la vede.
    expect((await get(carla.headers, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
    const res = await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`);
    expect(res.json()).toMatchObject({ status: "handed" });
    const seen = (await get(carla.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { status: string; canConfirm: boolean; handedBy: { name: string }; excerpt: string; summary: string | null };
    expect(seen).toMatchObject({ status: "handed", canConfirm: true, handedBy: { name: "Bruno" } });
    // NEGATIVO (review della #204, 1): non destinataria, niente estratto né riassunto della mail.
    expect([seen.excerpt, seen.summary]).toEqual(["", null]);
    // NEGATIVO (seconda review della #204, 1): una proposta CON azioni non porta il riassunto
    // nemmeno a un destinatario: potrebbe nominare task di progetti che non vede.
    expect((await get(bruno.headers, `/api/me/mail/proposals/${proposal.id}`)).json()).toMatchObject({ excerpt: "Serve l'export.", summary: null });
    expect((await post(carla.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [1] })).json()).toMatchObject({ status: "confirmed" });
  });

  it("NEGATIVO: una proposta passata resta invisibile a chi nel progetto NON ha i permessi di ogni azione, e a un admin non destinatario senza membership no — vede tutto, ma non è destinatario: la vede solo perché ha i permessi", async () => {
    const { bruno, outsider, proposal } = await seed();
    await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`);
    expect((await get(outsider.headers, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
    // Un membro NON destinatario senza i permessi di ogni azione: né la vede né la decide.
    const gino = await person("viewer", "Gino");
    expect((await get(gino.headers, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
    expect((await post(gino.headers, `/api/me/mail/proposals/${proposal.id}/ignore`)).statusCode).toBe(404);
  });

  it("spostare: una proposta nuova sul progetto scelto (in analisi), questa chiusa per tutti; le azioni non spostabili no", async () => {
    const { ada, proposal } = await seed();
    const beta = await secondProject([ada.id]);
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/reassign`, { projectId: beta })).json()).toMatchObject({ code: "invalid_selection" });
    await onlyTask(proposal.id, null);
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/reassign`, { projectId: beta });
    expect(res.json()).toMatchObject({ status: "moved", projectId: beta });
    expect(await row(proposal.id)).toMatchObject({ status: "ignored", outcome: { type: "reassigned_to", projectId: beta } });
    const { and, eq } = await import("drizzle-orm");
    const [moved] = await db.select().from(emailProposals).where(and(eq(emailProposals.projectId, beta), eq(emailProposals.rfcMessageId, "<e@x>")));
    expect(moved).toMatchObject({ status: "classified", audience: "mail_recipients" });
    expect((await db.select().from(notifications).where(eq(notifications.status, "open")))).toEqual([]);
  });

  it("spostare su un progetto che chi sposta non vede: 400 invalid_target", async () => {
    const { ada, proposal } = await seed();
    await onlyTask(proposal.id, null);
    const hidden = await secondProject([]);
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/reassign`, { projectId: hidden })).json()).toMatchObject({ code: "invalid_target" });
  });

  it("«Quale progetto?»: la domanda se ne va e l'email torna da classificare per il progetto scelto", async () => {
    const { ada, proposal, message } = await seed();
    const beta = await secondProject([ada.id]);
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, proposal.id));
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: randomUUID() })).json()).toMatchObject({ code: "invalid_target" });
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: beta });
    expect(res.json()).toMatchObject({ status: "moved", projectId: beta });
    expect(await row(proposal.id)).toBeUndefined();
    const [m] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    expect(m).toMatchObject({ classificationState: null, status: "new", projectId: beta, scopeProjectIds: [beta] });
  });

  it("il riassunto (10 dic 2026) su una «Quale progetto?»: com'è, anche nell'elenco, a chi vede TUTTI i candidati; null a chi ne vede solo una parte (review della #204, 2)", async () => {
    const { ada, bruno, proposal } = await seed();
    const beta = await secondProject([ada.id, bruno.id]);
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: " Chiedono i dati dei lead già validati. ", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, proposal.id));
    expect((await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json().summary).toBe("Chiedono i dati dei lead già validati.");
    const listed = ((await get(ada.headers, "/api/me/mail/proposals")).json().items as { id: string; summary: string | null }[]).find((p) => p.id === proposal.id);
    expect(listed?.summary).toBe("Chiedono i dati dei lead già validati.");
    // Un candidato che Ada non vede: il riassunto potrebbe parlare di lui, quindi null. La domanda resta.
    const gamma = await secondProject([bruno.id]);
    await db.update(emailProposals).set({ classification: { version: 2, summary: "Chiedono i dati dei lead già validati.", actions: [], choose: { projectIds: [projectId, gamma] } } }).where(eq(emailProposals.id, proposal.id));
    const partial = (await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { summary: string | null; actions: { type: string; args: { projectIds: string[] } }[] };
    expect(partial.summary).toBeNull();
    expect(partial.actions[0]!.args.projectIds).toEqual([projectId]);
    // Bruno li vede tutti e due: lui sì.
    expect((await get(bruno.headers, `/api/me/mail/proposals/${proposal.id}`)).json().summary).toBe("Chiedono i dati dei lead già validati.");
  });

  it("«Quale progetto?» accetta un progetto che chi sceglie VEDE anche fuori dai candidati della domanda (4 dic 2026)", async () => {
    const { ada, proposal, message } = await seed();
    const beta = await secondProject([ada.id]);
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, proposal.id));
    // Un progetto che Ada vede, ma che non era fra quelli incerti.
    const gamma = await secondProject([ada.id]);
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: gamma });
    expect(res.json()).toMatchObject({ status: "moved", projectId: gamma });
    expect(await row(proposal.id)).toBeUndefined();
    const [m] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    expect(m).toMatchObject({ classificationState: null, status: "new", projectId: gamma, scopeProjectIds: [gamma], uncertainProjectIds: [] });
  });

  it("«Quale progetto?»: un full admin con un id di progetto che NON esiste riceve invalid_target, non un 500, e niente cambia (review della #190)", async () => {
    const { ada, proposal, message } = await seed();
    const { and, eq, sql } = await import("drizzle-orm");
    const [adminRole] = await db.select({ id: roles.id }).from(roles).where(and(eq(roles.scope, "instance"), sql`${roles.permissions} @> array['instance.full_admin']::text[]`)).limit(1);
    await db.update(users).set({ instanceRoleId: adminRole!.id }).where(eq(users.id, ada.id));
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId] } } }).where(eq(emailProposals.id, proposal.id));
    const [messageBefore] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: randomUUID() });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_target" });
    expect(await row(proposal.id)).toMatchObject({ status: "proposed" });
    const [messageAfter] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    expect(messageAfter).toEqual(messageBefore);
  });

  it("«Quale progetto?» su un progetto dove la mail ha GIÀ una proposta (viva o decisa): 400 already_in_project, la domanda resta e niente cambia (4 dic 2026)", async () => {
    // `proposal` è la proposta viva della mail su Audin; la domanda è un'altra riga della STESSA mail.
    const { ada, proposal, message } = await seed();
    const beta = await secondProject([ada.id]);
    const { eq } = await import("drizzle-orm");
    const [question] = await db
      .insert(emailProposals)
      .values({ emailMessageId: message.id, projectId: beta, rfcMessageId: "<e@x>", audience: "mail_recipients", status: "proposed", classification: { version: 2, summary: "", actions: [], choose: { projectIds: [beta] } } })
      .returning();
    await db.insert(emailProposalRecipients).values({ proposalId: question!.id, userId: ada.id });
    const [messageBefore] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    for (const status of ["proposed", "actioned", "ignored"] as const) {
      await db.update(emailProposals).set({ status }).where(eq(emailProposals.id, proposal.id));
      const res = await post(ada.headers, `/api/me/mail/proposals/${question!.id}/choose-project`, { projectId });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: "already_in_project" });
      expect(await row(question!.id)).toMatchObject({ status: "proposed" });
      expect(await row(proposal.id)).toMatchObject({ status });
      const [messageAfter] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
      expect(messageAfter).toEqual(messageBefore);
    }
  });

  /**
   * La proposta del seed diventa la domanda (fra Audin e Beta); su Beta la mail
   * ha già una proposta in un'ALTRA copia (un'altra casella): con la stessa
   * chiave rfc, o — riga di prima — con `rfc_message_id` NULL, legata solo per
   * `email_message_id`. Ognuno dei due casi lo prende un ramo solo del controllo.
   */
  async function questionWithTakenBeta(legacy: boolean) {
    const seeded = await seed();
    const beta = await secondProject([seeded.ada.id]);
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, seeded.proposal.id));
    const [ws] = await db.insert(googleWorkspaces).values({ name: "B", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
    const [box] = await db.insert(googleAccounts).values({ userId: seeded.carla.id, workspaceId: ws!.id, email: `carla-box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    const [copy] = await db
      .insert(emailMessages)
      .values({ accountId: box!.id, gmailMessageId: "g2", threadId: "t2", fromAddress: "cliente@x.it", subject: "Export", receivedAt: new Date(), textExcerpt: "Serve l'export.", rfcMessageId: "<e@x>" })
      .returning();
    await db.insert(emailProposals).values({
      emailMessageId: copy!.id,
      projectId: beta,
      rfcMessageId: legacy ? null : "<e@x>",
      audience: legacy ? "mailbox_owner" : "mail_recipients",
      status: "actioned",
      classification: { version: 2, summary: "Export", actions: [] },
    });
    const [messageBefore] = await db.select().from(emailMessages).where(eq(emailMessages.id, seeded.message.id));
    const unchanged = async () => {
      expect(await row(seeded.proposal.id)).toMatchObject({ status: "proposed" });
      const [messageAfter] = await db.select().from(emailMessages).where(eq(emailMessages.id, seeded.message.id));
      expect(messageAfter).toEqual(messageBefore);
    };
    return { ...seeded, beta, unchanged };
  }

  it("already_in_project vede la proposta di un'ALTRA copia della mail (stessa chiave rfc)", async () => {
    const { ada, proposal, beta, unchanged } = await questionWithTakenBeta(false);
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: beta });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "already_in_project" });
    await unchanged();
  });

  it("already_in_project vede anche una riga di PRIMA senza rfc_message_id, su un'altra copia della mail", async () => {
    const { ada, proposal, beta, unchanged } = await questionWithTakenBeta(true);
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: beta });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "already_in_project" });
    await unchanged();
  });

  it("already_in_project arriva leggibile anche dalla card dell'inbox, non come invalid_answer", async () => {
    const { ada, proposal, beta, unchanged } = await questionWithTakenBeta(false);
    const { and, eq } = await import("drizzle-orm");
    const [card] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, ada.id), eq(notifications.status, "open")));
    await db
      .update(notifications)
      .set({
        event: {
          kind: "google.proposal", proposalId: proposal.id, source: "email", from: "Cliente", subject: "Export", question: "Quale progetto?",
          options: [{ label: "Audin" }, { label: "Beta" }, { label: "Non fare nulla" }],
          actions: [{ type: "choose_project", projectId }, { type: "choose_project", projectId: beta }, { type: "ignore" }],
          recommendedIndex: 0, allowFreeText: false, messageUrl: "https://mail.google.com/x", signal: "request",
        },
      })
      .where(eq(notifications.id, card!.id));
    const res = await app.inject({ method: "POST", url: `/api/inbox/${card!.id}/actions/answer`, headers: ada.headers, payload: { optionIndex: 1 } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "already_in_project" });
    await unchanged();
    const [cardAfter] = await db.select({ status: notifications.status }).from(notifications).where(eq(notifications.id, card!.id));
    expect(cardAfter!.status).toBe("open");
  });

  it("«Quale progetto?» rifiuta un progetto che chi sceglie NON vede, o archiviato: invalid_target, e niente cambia", async () => {
    const { ada, proposal, message } = await seed();
    const beta = await secondProject([ada.id]);
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, proposal.id));
    const before = await row(proposal.id);
    const [messageBefore] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    const openCards = async () => (await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.status, "open"))).length;
    const cardsBefore = await openCards();
    const hidden = await secondProject([]);
    const archived = await secondProject([ada.id]);
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, archived));
    // Anche se il worker l'avesse messo fra i candidati, un archiviato non si sceglie.
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta, archived] } } }).where(eq(emailProposals.id, proposal.id));
    for (const target of [hidden, archived, randomUUID()]) {
      expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/choose-project`, { projectId: target })).json()).toMatchObject({ code: "invalid_target" });
    }
    expect(await row(proposal.id)).toMatchObject({ status: before!.status, projectId: before!.projectId });
    const [messageAfter] = await db.select().from(emailMessages).where(eq(emailMessages.id, message.id));
    expect(messageAfter).toEqual(messageBefore);
    expect(await openCards()).toBe(cardsBefore);
  });

  it("review F2, punto 2: «Quale progetto?» dall'inbox — l'opzione i è il progetto i della card, l'ultima è «Non fare nulla»", async () => {
    const { ada, proposal } = await seed();
    const beta = await secondProject([ada.id]);
    const { and, eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, proposal.id));
    const chooseEvent = (n: string) => ({
      kind: "google.proposal", proposalId: proposal.id, source: "email", from: "Cliente", subject: "Export", question: "Quale progetto?",
      options: [{ label: "Audin" }, { label: "Beta" }, { label: "Non fare nulla" }],
      actions: [{ type: "choose_project", projectId }, { type: "choose_project", projectId: beta }, { type: "ignore" }],
      recommendedIndex: 0, allowFreeText: false, messageUrl: `https://mail.google.com/${n}`, signal: "request",
    });
    const [card] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, ada.id), eq(notifications.status, "open")));
    await db.update(notifications).set({ event: chooseEvent("a") }).where(eq(notifications.id, card!.id));
    const answer = (optionIndex: number) => app.inject({ method: "POST", url: `/api/inbox/${card!.id}/actions/answer`, headers: ada.headers, payload: { optionIndex } });
    // Un indice oltre l'ultima opzione.
    expect((await answer(3)).statusCode).toBe(400);
    // L'opzione 1 è Beta: la domanda se ne va, l'email torna da classificare per Beta.
    const res = await answer(1);
    expect(res.statusCode).toBe(200);
    expect(await row(proposal.id)).toBeUndefined();
    const [m] = await db.select().from(emailMessages).where(eq(emailMessages.id, proposal.emailMessageId));
    expect(m).toMatchObject({ projectId: beta });
  });

  it("review F2, punto 2: «Non fare nulla» su una «Quale progetto?» dall'inbox la ignora", async () => {
    const { ada, proposal } = await seed();
    const beta = await secondProject([ada.id]);
    const { and, eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta] } } }).where(eq(emailProposals.id, proposal.id));
    const [card] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, ada.id), eq(notifications.status, "open")));
    await db
      .update(notifications)
      .set({ event: { kind: "google.proposal", proposalId: proposal.id, source: "email", from: "C", subject: "E", question: "?", options: [{ label: "Audin" }, { label: "Beta" }, { label: "Non fare nulla" }], actions: [{ type: "choose_project", projectId }, { type: "choose_project", projectId: beta }, { type: "ignore" }], recommendedIndex: 0, allowFreeText: false, messageUrl: "https://mail.google.com/x", signal: "request" } })
      .where(eq(notifications.id, card!.id));
    const res = await app.inject({ method: "POST", url: `/api/inbox/${card!.id}/actions/answer`, headers: ada.headers, payload: { optionIndex: 2 } });
    expect(res.statusCode).toBe(200);
    expect((await row(proposal.id))!.status).toBe("ignored");
  });

  it("review F2, punto 3: A fallisce mentre B conferma — il `failed` di A non scrive sopra l'`actioned` di B", async () => {
    const { ada, proposal, ticket } = await seed();
    const { eq } = await import("drizzle-orm");
    const { confirmMailProposal } = await import("../services/mail-proposals-decide.js");
    // L'azione 1 di A (comment_ticket) fallirà: il ticket non c'è più.
    await db.delete(tickets).where(eq(tickets.id, ticket.id));
    let first = true;
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "transaction") return Reflect.get(target, prop, receiver);
        return async (fn: Parameters<Db["transaction"]>[0]) => {
          try {
            return await target.transaction(fn);
          } catch (err) {
            // Fra il rollback di A e il suo `failed`: B ha confermato.
            if (first) {
              first = false;
              await target.update(emailProposals).set({ status: "actioned", results: [] }).where(eq(emailProposals.id, proposal.id));
            }
            throw err;
          }
        };
      },
    }) as Db;
    const out = await confirmMailProposal(racing, { id: ada.id }, proposal.id, { indices: [1] }, "it");
    expect(out).toMatchObject({ ok: false, error: "already_handled" });
    expect((await row(proposal.id))!.status).toBe("actioned");
  });

  it("review F2, punto 5: una patch del modello con uno stato inventato fallisce pulita (failed, mai 500), e non tocca la task", async () => {
    const { ada, proposal, ticket } = await seed();
    const { eq } = await import("drizzle-orm");
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "s", actions: [{ type: "update_ticket", args: { ticketId: ticket.id, patch: { status: "inventato", priority: "high" } } }] } })
      .where(eq(emailProposals.id, proposal.id));
    const res = await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [0] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "failed", error: "invalid_action" });
    const [t] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(t!.priority).toBe("medium");
  });

  it("review F2, punto 5: la patch si modifica solo su status/priority/assigneeId validi — title o un enum inventato sono invalid_edits", async () => {
    const { ada, proposal, ticket } = await seed();
    const { eq } = await import("drizzle-orm");
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "s", actions: [{ type: "update_ticket", args: { ticketId: ticket.id, patch: { priority: "high" } } }] } })
      .where(eq(emailProposals.id, proposal.id));
    const confirm = (patch: Record<string, unknown>) => post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm`, { indices: [0], edits: { "0": { patch } } });
    expect((await confirm({ title: "rinominata" })).json()).toMatchObject({ code: "invalid_edits" });
    // Un campo fuori elenco insieme a uno valido: rifiutata lo stesso, non «ripulita».
    expect((await confirm({ priority: "high", title: "rinominata" })).json()).toMatchObject({ code: "invalid_edits" });
    expect((await confirm({ priority: "altissima" })).json()).toMatchObject({ code: "invalid_edits" });
    expect((await confirm({ priority: "urgent" })).json()).toMatchObject({ status: "confirmed" });
    const [t] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
    expect(t!.priority).toBe("urgent");
  });

  it("aggiungere Contributor: senza project.members.manage 403; con, l'incaricato entra e la task nasce assegnata a lui", async () => {
    const { ada, outsider, proposal } = await seed();
    await onlyTask(proposal.id, outsider.id);
    expect((await post(ada.headers, `/api/me/mail/proposals/${proposal.id}/confirm-with-members`, { addOutsiders: [outsider.id] })).statusCode).toBe(403);
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const res = await post(lead.headers, `/api/me/mail/proposals/${proposal.id}/confirm-with-members`, { addOutsiders: [outsider.id] });
    expect(res.json()).toMatchObject({ status: "confirmed" });
    const { and, eq } = await import("drizzle-orm");
    const { projectMembers } = await import("@stubwise/db");
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)))).toHaveLength(1);
  });

  it("aggiungere Contributor: se la conferma non riesce, chi è stato aggiunto se ne va", async () => {
    const { outsider, proposal } = await seed();
    await onlyTask(proposal.id, outsider.id);
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    // Un'altra persona decide prima: la conferma non riesce.
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ status: "ignored" }).where(eq(emailProposals.id, proposal.id));
    const res = await post(lead.headers, `/api/me/mail/proposals/${proposal.id}/confirm-with-members`, { addOutsiders: [outsider.id] });
    expect(res.statusCode).toBe(409);
    const { and } = await import("drizzle-orm");
    const { projectMembers } = await import("@stubwise/db");
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)))).toEqual([]);
  });
});

describe("Contributor: si toglie solo chi questa chiamata ha creato (review della seconda parte)", () => {
  it("un incaricato GIÀ membro non viene tolto dopo un fallimento", async () => {
    const { outsider, proposal } = await seed();
    const { and, eq } = await import("drizzle-orm");
    const { projectMembers } = await import("@stubwise/db");
    // Dario è già membro (Contributor, aggiunto da qualcun altro prima).
    await addMember(app, projectId, outsider.id, "contributor");
    await db
      .update(emailProposals)
      .set({ status: "ignored", classification: { version: 2, summary: "s", actions: [{ type: "create_task", args: { title: "X", description: "", assigneeId: outsider.id, dueDate: null } }] } })
      .where(eq(emailProposals.id, proposal.id));
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const res = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${proposal.id}/confirm-with-members`, headers: lead.headers, payload: { addOutsiders: [outsider.id] } });
    expect(res.statusCode).toBe(409);
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)))).toHaveLength(1);
  });
});

describe("revisione della #164: lo stato `expired`", () => {
  it("una condivisa SUPERATA da una mail successiva si legge `expired`; una ignorata da una persona resta `ignored`", async () => {
    const { ada, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "superseded_by_message", byEmailMessageId: randomUUID() } }).where(eq(emailProposals.id, proposal.id));
    expect(((await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { status: string }).status).toBe("expired");
    await db.update(emailProposals).set({ outcome: { type: "ignored" } }).where(eq(emailProposals.id, proposal.id));
    expect(((await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { status: string }).status).toBe("ignored");
  });
});

describe("chiusure automatiche: una proposta RISOLTA da una mail del thread", () => {
  it("si legge `expired` («Non più da decidere»), non `ignored`", async () => {
    const { ada, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: randomUUID() } }).where(eq(emailProposals.id, proposal.id));
    expect(((await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { status: string }).status).toBe("expired");
  });

  it("resta riproponibile (il «Riproponi» è un'altra cosa da «Riapri»), a differenza di scaduta e superata", () => {
    const row = (type: string) => ({ status: "ignored", audience: "mail_recipients", outcome: { type, byEmailMessageId: randomUUID() } });
    expect(emailProposalReproposable(row("resolved_by_message"))).toBe(true);
    expect(emailProposalReproposable(row("superseded_by_message"))).toBe(false);
    expect(emailProposalReproposable(row("expired"))).toBe(false);
  });
});

describe("le proposte di PRIMA in /proposals (una fonte sola)", () => {
  async function legacy() {
    const { ada, carla, message: shared } = await seed();
    const [message] = await db
      .insert(emailMessages)
      .values({ accountId: shared.accountId, gmailMessageId: `g-old-${randomUUID()}`, threadId: "t-old", fromAddress: "cliente@x.it", subject: "Export", receivedAt: new Date(), textExcerpt: "Vecchia." })
      .returning();
    const [card] = await db
      .insert(notifications)
      .values({
        userId: ada.id,
        kind: "google.proposal",
        projectId,
        status: "open",
        event: {
          kind: "google.proposal",
          proposalId: randomUUID(),
          source: "email",
          from: "Cliente",
          subject: "Export",
          question: "?",
          options: [{ label: "Apri la richiesta «Export»" }, { label: "Sposta" }, { label: "Non fare nulla" }],
          actions: [{ type: "create_backlog_item", projectId, title: "Export", body: "corpo" }, { type: "reassign_project" }, { type: "ignore" }],
          recommendedIndex: 0,
          allowFreeText: false,
          messageUrl: "https://mail.google.com/x",
          signal: "request",
        },
      })
      .returning();
    const [old] = await db
      .insert(emailProposals)
      .values({ emailMessageId: message!.id, projectId, status: "proposed", classification: { summary: "s", proposals: [], recommendedIndex: 0 }, proposalNotificationId: card!.id })
      .returning();
    return { ada, carla, message: message!, old: old!, card: card! };
  }

  it("il proprietario della casella la vede nella stessa forma, con le azioni del modello e le loro etichette, in SOLA LETTURA (29 nov 2026)", async () => {
    const { ada, old } = await legacy();
    const item = (await get(ada.headers, `/api/me/mail/proposals/${old.id}`)).json() as { actions: { type: string; label: string; args: Record<string, unknown> }[]; sharedWith: unknown[]; canReassign: boolean; canConfirm: boolean; canHand: boolean; status: string; editable: boolean };
    expect(item.status).toBe("open");
    expect(item.editable).toBe(false);
    expect(item.actions).toEqual([{ type: "create_backlog_item", label: "Apri la richiesta «Export»", args: expect.objectContaining({ title: "Export", description: "corpo" }) }]);
    expect(item.sharedWith).toEqual([]);
    // La classificazione di prima non c'è più: nessuna azione, nemmeno su una ancora aperta.
    expect({ canConfirm: item.canConfirm, canHand: item.canHand, canReassign: item.canReassign }).toEqual({ canConfirm: false, canHand: false, canReassign: false });
  });

  it("revisione della #164: una di prima SCADUTA (la 0249) si legge `expired`, non «Ignorata»", async () => {
    const { ada, old } = await legacy();
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "expired", reason: "legacy_classification_retired" } }).where(eq(emailProposals.id, old.id));
    const item = (await get(ada.headers, `/api/me/mail/proposals/${old.id}`)).json() as { status: string };
    expect(item.status).toBe("expired");
  });

  it("NEGATIVO: un altro, anche membro del progetto, non la vede", async () => {
    const { carla, old } = await legacy();
    expect((await get(carla.headers, `/api/me/mail/proposals/${old.id}`)).statusCode).toBe(404);
  });

  it("NON si decide più (29 nov 2026): conferma, ignora, passa e sposta rispondono già gestita, e la riga non cambia", async () => {
    const { ada, old } = await legacy();
    const { eq } = await import("drizzle-orm");
    for (const [action, payload] of [["confirm", {}], ["ignore", {}], ["hand", {}], ["reassign", { projectId }]] as const) {
      const res = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${old.id}/${action}`, headers: ada.headers, payload });
      expect(res.statusCode, action).toBe(409);
      expect(res.json(), action).toMatchObject({ code: "already_handled" });
    }
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, old.id));
    expect(row!.status).toBe("proposed");
  });

  /**
   * PRODUZIONE, 27 nov 2026: una proposta di prima ancora `proposed` la cui
   * card è stata segnata gestita dall'inbox (archiviata, `handled_action`
   * nullo come prima della 0186) senza decidere. La lista la dava aperta e
   * la decisione la rifiutava (`already_handled`): la regola è UNA, la card
   * chiusa chiude la proposta, e si deriva a lettura.
   */
  describe("la card gestita senza decisione chiude la proposta (produzione, 27 nov 2026)", () => {
    const handledOn = new Date("2026-09-22T10:00:00Z");
    async function archived(handledAction: "archive" | null = null) {
      const seeded = await legacy();
      const { eq } = await import("drizzle-orm");
      await db
        .update(notifications)
        .set({ status: "handled", handledAt: handledOn, handledByUserId: seeded.ada.id, handledAction })
        .where(eq(notifications.id, seeded.card.id));
      return seeded;
    }
    const ids = async (headers: { cookie: string }, status: string) =>
      ((await get(headers, `/api/me/mail/proposals?status=${status}`)).json() as { items: { id: string }[] }).items.map((i) => i.id);

    it("non compare fra le aperte né fra le passate, e il dettaglio la dà chiusa", async () => {
      const { ada, old } = await archived();
      expect(await ids(ada.headers, "open")).not.toContain(old.id);
      expect(await ids(ada.headers, "handed")).not.toContain(old.id);
      const item = (await get(ada.headers, `/api/me/mail/proposals/${old.id}`)).json() as { status: string; canConfirm: boolean; canHand: boolean; canReassign: boolean; decidedAt: string | null };
      expect(item).toMatchObject({ status: "ignored", canConfirm: false, canHand: false, canReassign: false, decidedAt: handledOn.toISOString() });
    });

    it("decisa, risponde already_handled con chi ha chiuso la card, e la riga resta com'è", async () => {
      const { ada, old } = await archived();
      const { eq } = await import("drizzle-orm");
      const res = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${old.id}/ignore`, headers: ada.headers, payload: {} });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: "already_handled", decidedBy: { userId: ada.id, name: "Ada" } });
      const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, old.id));
      expect(row!.status).toBe("proposed");
    });

    it("una card archiviata e poi ripristinata la riapre: lo stato si deriva, non si scrive", async () => {
      const { ada, old, card } = await archived("archive");
      const { eq } = await import("drizzle-orm");
      expect(await ids(ada.headers, "open")).not.toContain(old.id);
      await db.update(notifications).set({ status: "open", handledAt: null, handledByUserId: null, handledAction: null }).where(eq(notifications.id, card.id));
      expect(await ids(ada.headers, "open")).toContain(old.id);
    });

    it("passata dal proprietario col servizio di prima: per lui è «handed», non aperta né da confermare", async () => {
      const { ada, old, card } = await legacy();
      const { eq } = await import("drizzle-orm");
      await db.update(notifications).set({ status: "handled", handledAt: handledOn, handledByUserId: ada.id, handledAction: "decision" }).where(eq(notifications.id, card.id));
      await db.insert(notifications).values({
        userId: adminId,
        kind: "google.proposal_handed",
        projectId,
        status: "open",
        event: { kind: "google.proposal_handed", proposalId: old.id, source: "email", projectId, projectName: "Audin", projectUrl: "", handedBy: "ada", signal: "request", from: "Cliente", subject: "Export", question: "?", options: [], actions: [], sourceOptionIndices: [], recommendedIndex: 0, allowFreeText: false },
      });
      expect(await ids(ada.headers, "open")).not.toContain(old.id);
      const item = (await get(ada.headers, `/api/me/mail/proposals/${old.id}`)).json() as { status: string; canConfirm: boolean; handedAt: string | null };
      expect(item).toMatchObject({ status: "handed", canConfirm: false, handedAt: handledOn.toISOString() });
    });

    it("NEGATIVO, r.1414: nella lista delle conversazioni una proposta su un progetto che il titolare non vede non ne dà né id né nome, né conta", async () => {
      const { ada, old } = await legacy();
      const { eq } = await import("drizzle-orm");
      const [hidden] = await db.insert(projects).values({ name: "Segreto", slug: `segreto-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
      await db.update(emailProposals).set({ projectId: hidden!.id }).where(eq(emailProposals.id, old.id));
      const res = await get(ada.headers, "/api/me/mail/threads");
      expect(res.statusCode).toBe(200);
      const thread = (res.json() as { items: { threadId: string; openProposals: number; projectIds: string[]; projectNames: string[] }[] }).items.find((t) => t.threadId === "t-old")!;
      expect(thread.projectIds).not.toContain(hidden!.id);
      expect(thread.projectNames).not.toContain("Segreto");
      expect(thread.openProposals).toBe(0);
      expect(JSON.stringify(res.json())).not.toContain(hidden!.id);
    });

    it("il badge della conversazione non la conta più fra le aperte", async () => {
      const { ada } = await archived();
      const res = await get(ada.headers, "/api/me/mail/threads");
      expect(res.statusCode).toBe(200);
      const thread = (res.json() as { items: { threadId: string; openProposals: number }[] }).items.find((t) => t.threadId === "t-old");
      expect(thread?.openProposals).toBe(0);
    });
  });
});

describe("Contributor: la guardia «cambiato nel frattempo» (review della seconda parte, b)", () => {
  it("una riga promossa da un altro fra l'aggiunta e la conferma NON si toglie, anche se la conferma fallisce", async () => {
    const { outsider, proposal, ticket } = await seed();
    const { and, eq } = await import("drizzle-orm");
    const { projectMembers, roles } = await import("@stubwise/db");
    const { confirmMailProposalWithMembers } = await import("../services/mail-proposals-decide.js");
    // Una proposta che FALLIRÀ: la task del commento non c'è più.
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "s", actions: [{ type: "create_task", args: { title: "X", description: "", assigneeId: outsider.id, dueDate: null } }, { type: "comment_ticket", args: { ticketId: ticket.id, body: "b" } }] } })
      .where(eq(emailProposals.id, proposal.id));
    await db.delete(tickets).where(eq(tickets.id, ticket.id));
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const [developer] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "developer"));
    const result = await confirmMailProposalWithMembers(
      db,
      { id: lead.id, email: "lead@example.com", instancePermissions: new Set() },
      proposal.id,
      { addOutsiders: [outsider.id] },
      "it",
      () => {},
      // Un'altra persona promuove Dario a Developer mentre la conferma è in corso.
      async () => {
        await db.update(projectMembers).set({ roleId: developer!.id }).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)));
      },
    );
    expect(result).toMatchObject({ ok: true, status: "failed" });
    const rows = await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.roleId).toBe(developer!.id);
  });
});

describe("review F2, punto 6 e review del renderer F2: outsiders e Contributor", () => {
  const post = (headers: { cookie: string }, url: string, payload: unknown = {}) =>
    app.inject({ method: "POST", url, headers, payload: payload as Record<string, unknown> });
  async function taskFor(proposalId: string, assigneeId: string) {
    const { eq } = await import("drizzle-orm");
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "s", actions: [{ type: "create_task", args: { title: "X", description: "", assigneeId, dueDate: null } }] } })
      .where(eq(emailProposals.id, proposalId));
  }

  it("un full admin incaricato NON è un esterno (membro implicito): niente outsiders, si conferma senza aggiungere nessuno", async () => {
    const { ada, proposal } = await seed();
    await taskFor(proposal.id, adminId);
    const view = (await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { outsiders: unknown[] };
    expect(view.outsiders).toEqual([]);
    // E un client che lo manda lo stesso in addOutsiders non lo fa Contributor.
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const res = await post(lead.headers, `/api/me/mail/proposals/${proposal.id}/confirm-with-members`, { addOutsiders: [adminId] });
    expect(res.json()).toMatchObject({ status: "confirmed" });
    const { and, eq } = await import("drizzle-orm");
    const { projectMembers } = await import("@stubwise/db");
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, adminId)))).toEqual([]);
  });

  it("addOutsiders accetta SOLO gli esterni veri della proposta: un altro id è invalid_selection, e nessuno entra", async () => {
    const { outsider, proposal } = await seed();
    await taskFor(proposal.id, outsider.id);
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const stranger = await person(null, "Zeno");
    const res = await post(lead.headers, `/api/me/mail/proposals/${proposal.id}/confirm-with-members`, { addOutsiders: [outsider.id, stranger.id] });
    expect(res.json()).toMatchObject({ code: "invalid_selection" });
    const { and, eq } = await import("drizzle-orm");
    const { projectMembers } = await import("@stubwise/db");
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, stranger.id)))).toEqual([]);
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)))).toEqual([]);
  });

  it("se la conferma LANCIA, i Contributor appena aggiunti si tolgono (finally)", async () => {
    const { outsider, proposal } = await seed();
    await taskFor(proposal.id, outsider.id);
    const lead = await person("project_lead", "Lea");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const { and, eq } = await import("drizzle-orm");
    const { projectMembers } = await import("@stubwise/db");
    const { confirmMailProposalWithMembers } = await import("../services/mail-proposals-decide.js");
    await expect(
      confirmMailProposalWithMembers(db, { id: lead.id, email: "lead@example.com", instancePermissions: new Set() }, proposal.id, { addOutsiders: [outsider.id] }, "it", () => {}, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, outsider.id)))).toEqual([]);
  });
});

describe("review F2, punto 7, lato server: «Quale progetto?» per chi vede solo un progetto incerto", () => {
  it("Zoe, destinataria e membro SOLO del secondo progetto incerto, la vede (coi soli suoi progetti) e sceglie il suo", async () => {
    const { proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const [beta] = await db.insert(projects).values({ name: "Beta", slug: `beta-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    const zoe = await person(null, "Zoe");
    await addMember(app, beta!.id, zoe.id, "developer");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: zoe.id });
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta!.id] } } }).where(eq(emailProposals.id, proposal.id));
    const res = await get(zoe.headers, `/api/me/mail/proposals/${proposal.id}`);
    expect(res.statusCode).toBe(200);
    const view = res.json() as { projectId: string; actions: { type: string; args: { projectIds: string[] } }[] };
    expect(view.actions[0]!.args.projectIds).toEqual([beta!.id]);
    // Nemmeno l'id del progetto che Zoe non vede.
    expect(view.projectId).toBe(beta!.id);
    expect(JSON.stringify(view)).not.toContain(projectId);
    const chosen = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${proposal.id}/choose-project`, headers: zoe.headers, payload: { projectId: beta!.id } });
    expect(chosen.json()).toMatchObject({ status: "moved", projectId: beta!.id });
  });

  it("NEGATIVO: chi non vede NESSUNO dei progetti incerti non la vede", async () => {
    const { proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const outsiderToAll = await person(null, "Ugo");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: outsiderToAll.id });
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId] } } }).where(eq(emailProposals.id, proposal.id));
    expect((await get(outsiderToAll.headers, `/api/me/mail/proposals/${proposal.id}`)).statusCode).toBe(404);
  });
});

describe("GET /api/me/mail/proposals?thread=&account= (le proposte di una conversazione)", () => {
  it("tutte le proposte dei messaggi di quella conversazione della MIA casella; un'altra conversazione no; la casella di un altro: vuoto", async () => {
    const { ada, bruno, proposal, message } = await seed();
    const { eq } = await import("drizzle-orm");
    const [box] = await db.select({ id: googleAccounts.id }).from(googleAccounts).where(eq(googleAccounts.id, message.accountId));
    const [other] = await db
      .insert(emailMessages)
      .values({ accountId: box!.id, gmailMessageId: "g2", threadId: "t2", fromAddress: "x@x.it", subject: "Altro", receivedAt: new Date(), rfcMessageId: "<altro@x>" })
      .returning();
    await db.insert(emailProposals).values({ emailMessageId: other!.id, projectId, rfcMessageId: "<altro@x>", audience: "mail_recipients", status: "proposed", classification: { version: 2, summary: "", actions: [{ type: "create_task", args: { title: "Altro", description: "", assigneeId: null, dueDate: null } }] } }).returning();
    const { emailProposalRecipients: r } = await import("@stubwise/db");
    const [p2] = await db.select({ id: emailProposals.id }).from(emailProposals).where(eq(emailProposals.emailMessageId, other!.id));
    await db.insert(r).values({ proposalId: p2!.id, userId: ada.id });
    const ids = async (headers: { cookie: string }, q: string) => ((await get(headers, `/api/me/mail/proposals?${q}`)).json() as { items: { id: string }[] }).items.map((i) => i.id);
    expect(await ids(ada.headers, `thread=t1&account=${box!.id}`)).toEqual([proposal.id]);
    expect(await ids(ada.headers, `thread=t2&account=${box!.id}`)).toEqual([p2!.id]);
    // Bruno è destinatario, ma la casella non è sua: il filtro per conversazione non trova niente.
    expect(await ids(bruno.headers, `thread=t1&account=${box!.id}`)).toEqual([]);
  });
});


describe("F3b, task 7: le proposte del CALENDARIO in /proposals", () => {
  async function calendarProposal() {
    const { ada } = await seed();
    const { calendarEvents } = await import("@stubwise/db");
    const { eq } = await import("drizzle-orm");
    const [box] = await db.select().from(googleAccounts).where(eq(googleAccounts.userId, ada.id));
    const startsAt = new Date(Date.now() + 3 * 86_400_000);
    const [ev] = await db.insert(calendarEvents).values({ accountId: box!.id, googleEventId: `g-${randomUUID()}`, title: "Consegna", startsAt, allDay: false, fingerprint: "f", projectId }).returning();
    const [card] = await db
      .insert(notifications)
      .values({
        userId: ada.id,
        kind: "google.proposal",
        projectId,
        status: "open",
        event: { kind: "google.proposal", proposalId: randomUUID(), source: "calendar", calendarEventId: ev!.id, from: "x", subject: "Consegna", question: "?", options: [{ label: "Crea il traguardo" }, { label: "Non fare nulla" }], actions: [{ type: "create_milestone", projectId, name: "Consegna", dueDate: startsAt.toISOString().slice(0, 10) }, { type: "ignore" }], recommendedIndex: 0, allowFreeText: false, messageUrl: "https://calendar.google.com/x", signal: "deadline" },
      })
      .returning();
    await db.update(calendarEvents).set({ proposalNotificationId: card!.id }).where(eq(calendarEvents.id, ev!.id));
    return { ada, ev: ev!, card: card! };
  }

  it("review F3b: il progetto è quello della CARD (per una serie col progetto scelto), e un esito fallito è failed, non confirmed", async () => {
    const { ada, ev, card } = await calendarProposal();
    const { calendarEvents } = await import("@stubwise/db");
    const { eq } = await import("drizzle-orm");
    const [beta] = await db.insert(projects).values({ name: "Beta", slug: `beta-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    await addMember(app, beta!.id, ada.id, "developer");
    // La card dice Beta (il progetto scelto sulla serie), la riga ha ancora quello delle regole.
    await db.update(notifications).set({ event: { ...(card.event as Record<string, unknown>), projectId: beta!.id } }).where(eq(notifications.id, card.id));
    const v2 = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!" });
    try {
      const list = async () => ((await v2.inject({ method: "GET", url: "/api/me/mail/proposals", headers: ada.headers })).json() as { items: Record<string, unknown>[] }).items.find((i) => i.id === ev.id)!;
      expect((await list()).projectId).toBe(beta!.id);
      await db.update(calendarEvents).set({ outcome: { type: "failed", error: "x" } }).where(eq(calendarEvents.id, ev.id));
      expect((await list()).status).toBe("failed");
    } finally {
      await v2.close();
    }
  });

  it("la proposta del calendario c'è, kind calendar, senza messageId, con l'origine dell'evento", async () => {
    const { ada, ev } = await calendarProposal();
    const v2 = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!" });
    try {
      const items = ((await v2.inject({ method: "GET", url: "/api/me/mail/proposals", headers: ada.headers })).json() as { items: Record<string, unknown>[] }).items;
      const cal = items.find((i) => i.kind === "calendar")!;
      expect(cal).toMatchObject({ id: ev.id, messageId: null, origin: null, status: "open", projectId, calendarOrigin: { eventId: ev.id, title: "Consegna", allDay: false } });
      expect((cal.actions as { type: string }[]).map((a) => a.type)).toEqual(["create_milestone"]);
      // L'evento di un altro non c'è.
      const other = await person("developer", "Olga");
      expect(((await v2.inject({ method: "GET", url: "/api/me/mail/proposals", headers: other.headers })).json() as { items: { kind: string }[] }).items.filter((i) => i.kind === "calendar")).toEqual([]);
      // Si decide dalla stessa rotta: «Ignora» chiude la card.
      const res = await v2.inject({ method: "POST", url: `/api/me/mail/proposals/${ev.id}/ignore`, headers: ada.headers, payload: {} });
      expect(res.statusCode).toBe(200);
    } finally {
      await v2.close();
    }
  });

  it("produzione, 27 nov 2026: la card archiviata senza esito chiude la proposta, in lista e in decisione", async () => {
    const { ada, ev, card } = await calendarProposal();
    const { eq } = await import("drizzle-orm");
    await db.update(notifications).set({ status: "handled", handledAt: new Date("2026-09-22T10:00:00Z"), handledByUserId: ada.id, handledAction: null }).where(eq(notifications.id, card.id));
    const v2 = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!" });
    try {
      const open = ((await v2.inject({ method: "GET", url: "/api/me/mail/proposals?status=open", headers: ada.headers })).json() as { items: { id: string }[] }).items;
      expect(open.map((i) => i.id)).not.toContain(ev.id);
      const res = await v2.inject({ method: "POST", url: `/api/me/mail/proposals/${ev.id}/ignore`, headers: ada.headers, payload: {} });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: "already_handled", decidedBy: { userId: ada.id } });
    } finally {
      await v2.close();
    }
  });
});

/**
 * Registro, A11 r.1414, la posta (decisione di 46 del 23 nov 2026): chi
 * compare nell'email ricevuta (mittente, to, cc) e gli invitati di un evento
 * sono conosciuti per QUELLA proposta, quindi `outsiders`, `sharedWith` e gli
 * argomenti delle azioni restano veri. Chi ha deciso o passato la proposta
 * no: uno sconosciuto vero è un segnaposto (`hidden-<n>`, nome vuoto).
 */
describe("la posta senza gli sconosciuti", () => {
  it("chi ha deciso e chi ha passato, sconosciuti: `hidden-<n>` col nome vuoto; l'esterno incaricato resta vero", async () => {
    const { ada, outsider, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const [stranger] = await db.insert(users).values({ email: `stranger-mp-${randomUUID().slice(0, 6)}@x.it`, passwordHash: "x", role: "member", displayName: "Zeta" }).returning({ id: users.id });
    const [other] = await db.insert(users).values({ email: `other-mp-${randomUUID().slice(0, 6)}@x.it`, passwordHash: "x", role: "member", displayName: "Ypsilon" }).returning({ id: users.id });
    await db
      .update(emailProposals)
      .set({ status: "actioned", decidedByUserId: stranger!.id, decidedAt: new Date(), handedAt: new Date(), handedByUserId: other!.id })
      .where(eq(emailProposals.id, proposal.id));
    const res = await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`);
    expect(res.statusCode, res.body).toBe(200);
    const view = res.json() as { decidedBy: unknown; handedBy: unknown; outsiders: { userId: string }[]; actions: { args: { assigneeId?: string } }[] };
    expect(view.decidedBy).toEqual({ userId: "hidden-1", name: "" });
    expect(view.handedBy).toEqual({ userId: "hidden-2", name: "" });
    expect(view.outsiders.map((o) => o.userId)).toEqual([outsider.id]);
    expect(view.actions[0]!.args.assigneeId).toBe(outsider.id);
    expect(res.body).not.toContain(stranger!.id);
    expect(res.body).not.toContain(other!.id);
    expect(res.body).not.toContain("Zeta");
    // Nell'elenco, lo stesso.
    const list = await get(ada.headers, "/api/me/mail/proposals");
    expect(list.body).not.toContain(stranger!.id);
    expect((list.json() as { items: { decidedBy: unknown }[] }).items[0]!.decidedBy).toEqual({ userId: "hidden-1", name: "" });
  });

  it("il 409 di chi arriva secondo: chi ha deciso, sconosciuto, è un segnaposto", async () => {
    const { bruno, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const [stranger] = await db.insert(users).values({ email: `stranger-mq-${randomUUID().slice(0, 6)}@x.it`, passwordHash: "x", role: "member", displayName: "Zeta" }).returning({ id: users.id });
    await db.update(emailProposals).set({ status: "actioned", decidedByUserId: stranger!.id, decidedAt: new Date() }).where(eq(emailProposals.id, proposal.id));
    const res = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${proposal.id}/ignore`, headers: bruno.headers, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "already_handled", decidedBy: { userId: "hidden-1", name: "" } });
    expect(res.body).not.toContain(stranger!.id);
  });

  it("revisione 3bbe2ddc6..444b8b773, M-2: nel 409 chi ha deciso resta vero se la mail lo nomina (un altro destinatario), anche se chi arriva secondo non lo conosce", async () => {
    const { bruno, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    const [inMail] = await db.insert(users).values({ email: `inmail-mq-${randomUUID().slice(0, 6)}@x.it`, passwordHash: "x", role: "member", displayName: "Ugo" }).returning({ id: users.id });
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: inMail!.id });
    await db.update(emailProposals).set({ status: "actioned", decidedByUserId: inMail!.id, decidedAt: new Date() }).where(eq(emailProposals.id, proposal.id));
    // Nella vista lo stesso destinatario resta vero (la regola della posta).
    expect(((await get(bruno.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { decidedBy: unknown }).decidedBy).toEqual({ userId: inMail!.id, name: "Ugo" });
    const res = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${proposal.id}/ignore`, headers: bruno.headers, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "already_handled", decidedBy: { userId: inMail!.id, name: "Ugo" } });
  });
});

describe("la posta senza gli sconosciuti: chi compare nella proposta", () => {
  it("un decisore che è fra gli incaricati della proposta (fuori dal progetto) resta vero: è conosciuto per quella proposta", async () => {
    const { ada, outsider, proposal } = await seed();
    const { eq } = await import("drizzle-orm");
    await db.update(emailProposals).set({ status: "actioned", decidedByUserId: outsider.id, decidedAt: new Date() }).where(eq(emailProposals.id, proposal.id));
    const view = (await get(ada.headers, `/api/me/mail/proposals/${proposal.id}`)).json() as { decidedBy: unknown };
    expect(view.decidedBy).toEqual({ userId: outsider.id, name: "Dario" });
  });
});

describe("rimandi, lotto 4, §2: la card di chi decide una proposta condivisa passata", () => {
  const post = (headers: { cookie: string }, url: string, payload: unknown = {}) => app.inject({ method: "POST", url, headers, payload: payload as never });
  const handedCards = async (userId: string) =>
    (await db.select().from(notifications).where((await import("drizzle-orm")).eq(notifications.userId, userId))).filter((n) => n.kind === "google.proposal_handed");

  it("al passaggio: una card a chi può confermarla (membro, non destinatario), né a chi passa né ai destinatari né a chi non ha i permessi; senza origine né nome", async () => {
    const { ada, bruno, carla, proposal } = await seed();
    const gino = await person("viewer", "Gino");
    expect((await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`)).json()).toMatchObject({ status: "handed" });
    const [card] = await handedCards(carla.id);
    expect(card).toMatchObject({ status: "open", projectId });
    expect(card!.event).toMatchObject({ kind: "google.proposal_handed", proposalId: proposal.id, shared: true, from: "", subject: "", handedBy: "" });
    expect((card!.event as { actions: { type: string }[] }).actions.map((a) => a.type)).toEqual(["create_task", "comment_ticket", "ignore"]);
    for (const who of [ada.id, bruno.id, gino.id]) expect(await handedCards(who)).toEqual([]);
    // L'inbox di Carla: la card porta la sua proposta, e il testo non nomina mittente, oggetto né chi l'ha passata.
    const inbox = (await get(carla.headers, "/api/inbox")).json() as { items: { id: string; text: string; google?: { sourceProposalId: string | null } }[] };
    const item = inbox.items.find((i) => i.id === card!.id)!;
    expect(item.google?.sourceProposalId).toBe(proposal.id);
    for (const leak of ["Cliente", "cliente@x.it", "Bruno"]) expect(item.text).not.toContain(leak);
    // Chi l'ha passata e se è già decisa: a lettura (Bruno lo conosce, è nel progetto).
    expect(item.google).toMatchObject({ handedByUser: { id: bruno.id, name: "Bruno" }, proposalDecided: false });
  });

  it("chi ha il permesso di ALCUNE azioni ma non di tutte non riceve la card (la regola è «ogni azione», non «almeno una»)", async () => {
    const { bruno, carla, proposal, ticket } = await seed();
    const { eq } = await import("drizzle-orm");
    const classification = proposal.classification as { actions: unknown[] };
    await db
      .update(emailProposals)
      .set({ classification: { ...classification, actions: [...classification.actions, { type: "update_ticket", args: { ticketId: ticket.id, patch: { priority: "high" } } }] } as never })
      .where(eq(emailProposals.id, proposal.id));
    const ugo = await person("contributor", "Ugo"); // tickets.create e tickets.comment, non tickets.edit
    expect((await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`)).json()).toMatchObject({ status: "handed" });
    expect(await handedCards(ugo.id)).toEqual([]);
    expect(await handedCards(carla.id)).toHaveLength(1);
  });

  it("chi l'ha passata, se chi decide non lo conosce più, è un segnaposto; una proposta decisa da un altro dice `proposalDecided`", async () => {
    const { bruno, carla, proposal } = await seed();
    await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`);
    const { and, eq } = await import("drizzle-orm");
    // Bruno esce dal progetto senza traccia nel registro: per Carla è uno sconosciuto.
    const { projectMembers } = await import("@stubwise/db");
    await db.delete(projectMembers).where(and(eq(projectMembers.userId, bruno.id), eq(projectMembers.projectId, projectId)));
    const read = async () => ((await get(carla.headers, "/api/inbox")).json() as { items: { kind: string; google?: { handedByUser: unknown; proposalDecided: boolean } }[] }).items.find((i) => i.kind === "google.proposal_handed")!;
    expect((await read()).google).toMatchObject({ handedByUser: { id: "hidden-1", name: null }, proposalDecided: false });
    await db.update(emailProposals).set({ status: "actioned" }).where(eq(emailProposals.id, proposal.id));
    expect((await read()).google?.proposalDecided).toBe(true);
  });

  it("dalla card si decide (conferma con gli indici delle azioni), e la decisione chiude le card di tutti: dei destinatari e dei decisori", async () => {
    const { ada, bruno, carla, proposal } = await seed();
    await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`);
    const [card] = await handedCards(carla.id);
    const res = await app.inject({ method: "POST", url: `/api/inbox/${card!.id}/actions/answer`, headers: carla.headers, payload: { optionIndices: [1] } });
    expect(res.statusCode, res.body).toBe(200);
    const { eq } = await import("drizzle-orm");
    const [after] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(after!.status).toBe("actioned");
    const open = (await db.select().from(notifications).where(eq(notifications.projectId, projectId))).filter((n) => n.status === "open" && (n.event as { proposalId?: string }).proposalId === proposal.id);
    expect(open).toEqual([]);
    // Una seconda decisione da un'altra card è `already_handled`.
    const adaCard = (await db.select().from(notifications).where(eq(notifications.userId, ada.id))).find((n) => n.kind === "google.proposal")!;
    expect((await app.inject({ method: "POST", url: `/api/inbox/${adaCard.id}/actions/answer`, headers: ada.headers, payload: { optionIndices: [0] } })).json()).toMatchObject({ code: "already_handled" });
  });

  it("rollback: l'esecutore di PRIMA (`answerGoogleProposal`, quello di un server vecchio) su questa card risponde un errore e non esegue niente", async () => {
    const { bruno, carla, proposal } = await seed();
    await post(bruno.headers, `/api/me/mail/proposals/${proposal.id}/hand`);
    const [card] = await handedCards(carla.id);
    const { answerGoogleProposal } = await import("../services/google-proposal.js");
    const out = await answerGoogleProposal(db, { notificationId: card!.id, actor: { id: carla.id } as never, optionIndex: 1 });
    expect(out.ok).toBe(false);
    const { eq } = await import("drizzle-orm");
    const [after] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(after!.status).toBe("proposed");
  });
});
