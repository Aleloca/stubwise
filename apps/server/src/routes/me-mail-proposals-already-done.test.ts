import { randomUUID } from "node:crypto";
import {
  automationEvents,
  backlogItems,
  backlogJobs,
  calendarEvents,
  chatChannels,
  chatMessages,
  calendarProposalRecipients,
  calendarProposals,
  comments,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  milestones,
  notifications,
  projectDecisions,
  productDocJobs,
  productPages,
  projects,
  ticketEvents,
  ticketStatusSql,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { startTestDb } from "@stubwise/db/testing";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { answerGoogleProposal } from "../services/google-proposal.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * «GIÀ FATTA» (1 dic 2026, `docs/plans/2026-12-01-gia-fatta.md`): la conferma
 * di una proposta della posta o del calendario con i risultati nati GIÀ
 * chiusi. Le stesse regole della conferma — permessi per azione, indici,
 * sorelle intatte, il primo che decide chiude per tutti — più lo stato finale
 * di ciò che nasce, l'esito distinto e la riga del registro da template.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let projectId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: SESSION_SECRET, encryptionKey: Buffer.alloc(32, 7).toString("base64") });
  await seedUsers(app);
}, 120_000);
afterEach(async () => {
  await db.delete(notifications);
  await db.delete(emailProposals);
  await db.delete(emailMessages);
  await db.delete(calendarProposals);
  await db.delete(calendarEvents);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
});
afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function person(presetKey: string | null, name: string) {
  const user = await createUserWithSession(app, `${name.toLowerCase()}-${randomUUID()}@acme.com`);
  await db.update(users).set({ displayName: name }).where(eq(users.id, user.id));
  if (presetKey) await addMember(app, projectId, user.id, presetKey);
  return user;
}

async function newProject(name: string) {
  const [project] = await db
    .insert(projects)
    .values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() })
    .returning();
  return project!;
}

const MODEL_TEXT = "Testo del modello che non deve mai finire nel registro";

/**
 * Una proposta condivisa della posta su Audin: Ada (Project Lead) e Bruno
 * (Viewer) sono i destinatari. Cinque azioni: task, richiesta, traguardo,
 * commento su una task esistente, decisione. Più una SORELLA: la stessa email
 * su un altro progetto, che «Già fatta» non deve toccare.
 */
async function seedMail() {
  const project = await newProject("Audin");
  projectId = project.id;
  const ada = await person("project_lead", "Ada");
  const bruno = await person("viewer", "Bruno");
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const rfc = `<${randomUUID()}@x>`;
  const [message] = await db
    .insert(emailMessages)
    .values({ accountId: box!.id, gmailMessageId: `g-${randomUUID()}`, threadId: "t1", fromAddress: "cliente@x.it", fromName: "Cliente", subject: "Export", receivedAt: new Date(), textExcerpt: "L'export è già fatto.", rfcMessageId: rfc })
    .returning();
  const [ticket] = await db.insert(tickets).values({ projectId, number: 12, title: "Vecchia", type: "bug", priority: "medium", source: "manual" }).returning();
  const [proposal] = await db
    .insert(emailProposals)
    .values({
      emailMessageId: message!.id,
      projectId,
      rfcMessageId: rfc,
      audience: "mail_recipients",
      status: "proposed",
      classification: {
        version: 2,
        summary: "Export",
        actions: [
          { type: "create_task", args: { title: "Export CSV", description: "", assigneeId: null, dueDate: null } },
          { type: "create_backlog_item", args: { title: "Export PDF", description: "Anche il PDF" } },
          { type: "create_milestone", args: { name: `Consegna ${randomUUID().slice(0, 4)}`, dueDate: null } },
          { type: "comment_ticket", args: { ticketId: ticket!.id, body: "Fatto" } },
          { type: "record_decision", args: { ticketId: ticket!.id, title: "Rinviare", decision: MODEL_TEXT } },
        ],
      },
    })
    .returning();
  const other = await newProject("Borea");
  const [sister] = await db
    .insert(emailProposals)
    .values({
      emailMessageId: message!.id,
      projectId: other.id,
      rfcMessageId: rfc,
      audience: "mail_recipients",
      status: "proposed",
      classification: { version: 2, summary: "Export", actions: [{ type: "create_task", args: { title: "Sorella", description: "", assigneeId: null, dueDate: null } }] },
    })
    .returning();
  const card = async (userId: string) =>
    (await db.insert(notifications).values({ userId, kind: "google.proposal", projectId, status: "open", event: { kind: "google.proposal", proposalId: proposal!.id, source: "email" } }).returning())[0]!.id;
  await db.insert(emailProposalRecipients).values([
    { proposalId: proposal!.id, userId: ada.id, notificationId: await card(ada.id) },
    { proposalId: proposal!.id, userId: bruno.id, notificationId: await card(bruno.id) },
  ]);
  return { ada, bruno, ticket: ticket!, proposal: proposal!, sister: sister! };
}

const post = (headers: { cookie: string }, id: string, verb: "already-done" | "confirm", payload: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url: `/api/me/mail/proposals/${id}/${verb}`, headers, payload });
const view = async (headers: { cookie: string }, id: string) => (await app.inject({ method: "GET", url: `/api/me/mail/proposals/${id}`, headers })).json() as Record<string, unknown>;

const tasksOf = (title: string) => db.select({ id: tickets.id, status: ticketStatusSql }).from(tickets).where(and(eq(tickets.projectId, projectId), eq(tickets.title, title)));
const decisionsOfProject = (id = projectId) => db.select().from(projectDecisions).where(eq(projectDecisions.projectId, id));
const jobsOfProject = () => db.select().from(backlogJobs).where(eq(backlogJobs.projectId, projectId));

/** Il progetto ha una doc di prodotto e il «general» pubblica gli eventi di task, richieste e traguardi. */
async function watchProject(id: string) {
  await db.insert(productPages).values({ projectId: id, title: "Doc" });
  await db.update(chatChannels).set({ publishedEvents: ["task_closed", "request_new", "milestone_reached"] }).where(eq(chatChannels.projectId, id));
}

/** Le righe nate durante `run`, per il progetto: eventi delle automazioni, messaggi di sistema della Chat, lavori della doc. */
async function bornDuring(id: string, run: () => Promise<void>) {
  const channelIds = (await db.select({ id: chatChannels.id }).from(chatChannels).where(eq(chatChannels.projectId, id))).map((r) => r.id);
  const read = async () => ({
    automation: await db.select({ id: automationEvents.id, kind: automationEvents.kind, objectId: automationEvents.objectId }).from(automationEvents).where(eq(automationEvents.projectId, id)),
    chat: await db
      .select({ id: chatMessages.id, kind: chatMessages.eventKind, refId: chatMessages.eventRefId })
      .from(chatMessages)
      .where(and(inArray(chatMessages.channelId, channelIds), isNotNull(chatMessages.eventKind))),
    jobs: await db.select({ id: productDocJobs.id, kind: productDocJobs.sourceKind, sourceId: productDocJobs.sourceId }).from(productDocJobs).where(eq(productDocJobs.projectId, id)),
  });
  const before = await read();
  await run();
  const after = await read();
  const fresh = <T extends { id: string; kind: string | null }>(rows: T[], old: { id: string }[]) =>
    rows
      .filter((r) => !old.some((o) => o.id === r.id))
      .map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "id")))
      .sort((x, y) => String(x.kind).localeCompare(String(y.kind)));
  return { automation: fresh(after.automation, before.automation), chat: fresh(after.chat, before.chat), jobs: fresh(after.jobs, before.jobs) };
}

describe("POST /api/me/mail/proposals/:id/already-done — la posta", () => {
  it("esegue tutte le azioni: task chiusa con l'evento, richiesta archiviata senza stima, traguardo completato, commento e decisione come la conferma", async () => {
    const { ada, ticket, proposal } = await seedMail();
    expect((await view(ada.headers, proposal.id)).canAlreadyDone).toBe(true);

    const res = await post(ada.headers, proposal.id, "already-done");
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { status: string; alreadyDone: boolean; results: { kind: string; id: string; code: string | null }[] };
    expect(body).toMatchObject({ status: "confirmed", alreadyDone: true });
    expect(body.results.map((r) => r.kind)).toEqual(["task", "request", "milestone", "comment", "decision"]);

    // La task: nella famiglia «done» del progetto, con il suo `status_changed`.
    const [task] = await tasksOf("Export CSV");
    expect(task!.status).toBe("done");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, task!.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "status_changed", actorId: ada.id, payload: { to: "done", alreadyDone: true, proposalId: proposal.id } });

    // La richiesta: archiviata, col suo codice, NESSUN job (né intake né stima).
    const request = body.results.find((r) => r.kind === "request")!;
    const [item] = await db.select().from(backlogItems).where(eq(backlogItems.id, request.id));
    expect(item).toMatchObject({ status: "archived", title: "Export PDF", externalOrigin: "email" });
    expect(request.code).toMatch(/^[A-Z0-9]+-R\d+$/);
    expect(await jobsOfProject()).toEqual([]);

    // Il traguardo: completato.
    const [milestone] = await db.select().from(milestones).where(eq(milestones.id, body.results.find((r) => r.kind === "milestone")!.id));
    expect(milestone!.status).toBe("closed");
    expect(milestone!.closedAt).not.toBeNull();

    // Il commento c'è (un fatto già passato).
    expect(await db.select().from(comments).where(eq(comments.ticketId, ticket.id))).toHaveLength(1);

    // La proposta: confermata, con l'esito distinto, letto dalla vista; le card chiuse.
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "actioned", outcome: { type: "already_done" }, decidedByUserId: ada.id });
    expect(await view(ada.headers, proposal.id)).toMatchObject({ status: "confirmed", alreadyDone: true, canConfirm: false, canAlreadyDone: false });
    const open = await db.select().from(notifications).where(and(eq(notifications.kind, "google.proposal"), eq(notifications.status, "open")));
    expect(open).toEqual([]);
  });

  it("il registro decisioni: la decisione dell'azione e la riga di «Già fatta», da template, senza il testo del modello", async () => {
    const { ada, proposal } = await seedMail();
    // Il registro si scrive nella lingua di chi decide, come la decisione della conferma.
    await db.update(users).set({ language: "it" }).where(eq(users.id, ada.id));
    expect((await post(ada.headers, proposal.id, "already-done")).statusCode).toBe(200);
    const rows = await decisionsOfProject();
    expect(rows).toHaveLength(2);
    const done = rows.find((r) => r.sourceKey === `email:already_done:${proposal.id}`)!;
    expect(done).toMatchObject({ source: "email", decidedByUserId: ada.id, sourceRef: { proposalId: proposal.id, alreadyDone: true } });
    expect(done.title).toBe("Già fatta: Export");
    expect(done.decision).toContain("Segnata come già fatta dall'email di Cliente <cliente@x.it>");
    expect(done.decision).toMatch(/task [A-Z0-9]+-\d+ chiusa/);
    expect(done.decision).toContain("traguardo completato");
    expect(JSON.stringify(rows)).not.toContain(MODEL_TEXT);
  });

  it("con gli indici: solo le azioni scelte, e la conferma parziale si ricorda", async () => {
    const { ada, proposal } = await seedMail();
    const res = await post(ada.headers, proposal.id, "already-done", { indices: [0] });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { results: unknown[] }).results).toHaveLength(1);
    expect((await tasksOf("Export CSV"))[0]!.status).toBe("done");
    expect(await db.select().from(backlogItems).where(eq(backlogItems.projectId, projectId))).toEqual([]);
    expect(await view(ada.headers, proposal.id)).toMatchObject({ status: "confirmed", alreadyDone: true, confirmedIndices: [0] });
  });

  it("le modifiche ai campi valgono come nella conferma", async () => {
    const { ada, proposal } = await seedMail();
    const res = await post(ada.headers, proposal.id, "already-done", { indices: [0], edits: { "0": { title: "Export CSV v2" } } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await tasksOf("Export CSV v2"))[0]!.status).toBe("done");
  });

  it("la sorella (stessa email, altro progetto) resta aperta", async () => {
    const { ada, proposal, sister } = await seedMail();
    expect((await post(ada.headers, proposal.id, "already-done")).statusCode).toBe(200);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, sister.id));
    expect(row).toMatchObject({ status: "proposed", outcome: null, decidedByUserId: null });
  });

  it("NEGATIVO: chi non ha il permesso di un'azione ha 403, il bottone non c'è e niente nasce né cambia", async () => {
    const { bruno, proposal } = await seedMail();
    const before = await view(bruno.headers, proposal.id);
    expect(before).toMatchObject({ canConfirm: false, canAlreadyDone: false });

    const res = await post(bruno.headers, proposal.id, "already-done");
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "forbidden" });
    expect(await tasksOf("Export CSV")).toEqual([]);
    expect(await db.select().from(backlogItems).where(eq(backlogItems.projectId, projectId))).toEqual([]);
    expect(await jobsOfProject()).toEqual([]);
    expect(await decisionsOfProject()).toEqual([]);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "proposed", outcome: null, decidedByUserId: null });
  });

  it("il primo che decide chiude per tutti: dopo «Già fatta» una conferma è `already_handled`", async () => {
    const { ada, proposal } = await seedMail();
    expect((await post(ada.headers, proposal.id, "already-done", { indices: [0] })).statusCode).toBe(200);
    expect((await post(ada.headers, proposal.id, "confirm")).statusCode).toBe(409);
    expect((await post(ada.headers, proposal.id, "already-done")).statusCode).toBe(409);
  });

  it("la conferma resta la conferma: richiesta all'intake, task aperta, nessun «già fatta»", async () => {
    const { ada, proposal } = await seedMail();
    const res = await post(ada.headers, proposal.id, "confirm", { indices: [0, 1] });
    expect(res.json()).toMatchObject({ status: "confirmed", alreadyDone: false });
    expect((await tasksOf("Export CSV"))[0]!.status).not.toBe("done");
    expect((await jobsOfProject()).map((j) => j.kind)).toEqual(["intake"]);
    expect(await view(ada.headers, proposal.id)).toMatchObject({ alreadyDone: false });
    expect(await decisionsOfProject()).toEqual([]);
  });

  it("NEGATIVO: chi non è destinatario (anche Project Lead del progetto) ha 404, e niente nasce né cambia", async () => {
    const { proposal } = await seedMail();
    const carla = await person("project_lead", "Carla");
    const res = await post(carla.headers, proposal.id, "already-done");
    expect(res.statusCode).toBe(404);
    expect(await tasksOf("Export CSV")).toEqual([]);
    expect(await decisionsOfProject()).toEqual([]);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "proposed", outcome: null, decidedByUserId: null });
  });

  it("una proposta PASSATA la segna già fatta chi, senza esserne destinatario, ha il permesso di OGNI sua azione", async () => {
    const { bruno, proposal } = await seedMail();
    await db.update(emailProposals).set({ handedAt: new Date(), handedByUserId: bruno.id }).where(eq(emailProposals.id, proposal.id));
    const carla = await person("project_lead", "Carla");
    expect((await view(carla.headers, proposal.id)).canAlreadyDone).toBe(true);
    const res = await post(carla.headers, proposal.id, "already-done");
    expect(res.statusCode, res.body).toBe(200);
    expect((await tasksOf("Export CSV"))[0]!.status).toBe("done");
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "actioned", outcome: { type: "already_done" }, decidedByUserId: carla.id });
  });

  it("NEGATIVO: una proposta PASSATA, a chi non ha il permesso di tutte le azioni, è 404 e niente nasce", async () => {
    const { bruno, proposal } = await seedMail();
    await db.update(emailProposals).set({ handedAt: new Date(), handedByUserId: bruno.id }).where(eq(emailProposals.id, proposal.id));
    // Contributor: crea task e commenta, ma non tocca traguardi né il registro.
    const dario = await person("contributor", "Dario");
    const res = await post(dario.headers, proposal.id, "already-done");
    expect(res.statusCode).toBe(404);
    expect(await tasksOf("Export CSV")).toEqual([]);
    expect(await decisionsOfProject()).toEqual([]);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "proposed", outcome: null, decidedByUserId: null });
  });

  it("NEGATIVO: un'azione che fallisce (commento su una task cancellata) annulla tutto — task chiusa, richiesta, traguardo, registro — e la proposta va in `failed`, come la conferma", async () => {
    const { ada, ticket, proposal } = await seedMail();
    await db.delete(tickets).where(eq(tickets.id, ticket.id));
    await watchProject(projectId);
    const born = await bornDuring(projectId, async () => {
      const res = await post(ada.headers, proposal.id, "already-done", { indices: [0, 1, 2, 3] });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ status: "failed", error: "target_gone" });
    });
    expect(await tasksOf("Export CSV")).toEqual([]);
    expect(await db.select().from(backlogItems).where(eq(backlogItems.projectId, projectId))).toEqual([]);
    expect(await db.select().from(milestones).where(eq(milestones.projectId, projectId))).toEqual([]);
    expect(await decisionsOfProject()).toEqual([]);
    expect(born).toEqual({ automation: [], chat: [], jobs: [] });
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "failed", error: "target_gone", outcome: null, decidedByUserId: ada.id });
    expect(await view(ada.headers, proposal.id)).toMatchObject({ status: "failed", alreadyDone: false });
  });

  it("NEGATIVO: una «Quale progetto?» non si segna già fatta (`invalid_selection`), e resta aperta", async () => {
    const { ada, proposal } = await seedMail();
    await db.update(emailProposals).set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, randomUUID()] } } }).where(eq(emailProposals.id, proposal.id));
    const res = await post(ada.headers, proposal.id, "already-done");
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_selection" });
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "proposed", decidedByUserId: null });
  });

  it("NEGATIVO: un incaricato fuori dal progetto è `invalid_assignee` (nessun ramo «aggiungi»), e niente nasce", async () => {
    const { ada, proposal } = await seedMail();
    const outsider = await createUserWithSession(app, `fuori-${randomUUID()}@acme.com`);
    const res = await post(ada.headers, proposal.id, "already-done", { indices: [0], edits: { "0": { assigneeId: outsider.id } } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_assignee" });
    expect(await tasksOf("Export CSV")).toEqual([]);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "proposed", decidedByUserId: null });
  });

  it("Conferma e «Già fatta» insieme: vince una sola, l'altra ha 409, e nasce una task sola", async () => {
    const { ada, bruno, proposal } = await seedMail();
    // Bruno può confermare la sola task se diventa Developer: due persone, due verbi, nello stesso istante.
    await addMember(app, projectId, bruno.id, "developer");
    const [a, b] = await Promise.all([post(ada.headers, proposal.id, "already-done", { indices: [0] }), post(bruno.headers, proposal.id, "confirm", { indices: [0] })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(await tasksOf("Export CSV")).toHaveLength(1);
    const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, proposal.id));
    expect(row!.status).toBe("actioned");
    const winner = a.statusCode === 200 ? "already-done" : "confirm";
    expect(row!.outcome).toEqual(winner === "already-done" ? { type: "already_done" } : null);
    expect((await tasksOf("Export CSV"))[0]!.status === "done").toBe(winner === "already-done");
  });

  it("NEGATIVO: la richiesta «già fatta» nasce archiviata e chiede `backlog.edit` — chi ha solo `backlog.create` conferma ma non segna (403, niente nasce)", async () => {
    const { bruno, proposal } = await seedMail();
    // Contributor: `tickets.create` e `backlog.create`, non `backlog.edit`.
    await addMember(app, projectId, bruno.id, "contributor");
    await db
      .update(emailProposals)
      .set({
        classification: {
          version: 2,
          summary: "Export",
          actions: [
            { type: "create_task", args: { title: "Export CSV", description: "", assigneeId: null, dueDate: null } },
            { type: "create_backlog_item", args: { title: "Export PDF", description: "Anche il PDF" } },
          ],
        },
      })
      .where(eq(emailProposals.id, proposal.id));
    expect(await view(bruno.headers, proposal.id)).toMatchObject({ canConfirm: true, canAlreadyDone: false });

    const res = await post(bruno.headers, proposal.id, "already-done");
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "forbidden" });
    expect(await tasksOf("Export CSV")).toEqual([]);
    expect(await db.select().from(backlogItems).where(eq(backlogItems.projectId, projectId))).toEqual([]);
    expect(await decisionsOfProject()).toEqual([]);
    // Solo la task, che non chiede `backlog.edit`: si segna.
    expect((await post(bruno.headers, proposal.id, "already-done", { indices: [0] })).statusCode).toBe(200);
    expect((await tasksOf("Export CSV"))[0]!.status).toBe("done");
  });

  it("con `backlog.edit` la richiesta si segna già fatta, e il bottone c'è", async () => {
    const { bruno, proposal } = await seedMail();
    await addMember(app, projectId, bruno.id, "developer");
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "Export", actions: [{ type: "create_backlog_item", args: { title: "Export PDF", description: "Anche il PDF" } }] } })
      .where(eq(emailProposals.id, proposal.id));
    expect(await view(bruno.headers, proposal.id)).toMatchObject({ canConfirm: true, canAlreadyDone: true });
    expect((await post(bruno.headers, proposal.id, "already-done")).statusCode).toBe(200);
  });

  it("vuole una sessione", async () => {
    expect((await app.inject({ method: "POST", url: `/api/me/mail/proposals/${randomUUID()}/already-done`, payload: {} })).statusCode).toBe(401);
  });
});

/**
 * Il calendario. La proposta CONDIVISA su un appuntamento PASSATO (ieri):
 * resta in «Da decidere» (nessuna scadenza automatica, scelta del
 * maintainer), e «Già fatta» è il modo di toglierla.
 */
async function seedCalendarShared() {
  const project = await newProject("Mekkano");
  projectId = project.id;
  const matteo = await person("project_lead", "Matteo");
  const bruno = await person("viewer", "Bruno");
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: matteo.id, workspaceId: ws!.id, email: `m-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const startsAt = new Date(Date.now() - 86_400_000);
  const uid = `uid-${randomUUID()}@google.com`;
  const [ev] = await db
    .insert(calendarEvents)
    .values({ accountId: box!.id, googleEventId: `g-${randomUUID()}`, icalUid: uid, title: "Consegna grafiche", startsAt, allDay: false, fingerprint: "f", projectId })
    .returning();
  const [proposal] = await db
    .insert(calendarProposals)
    .values({ icalUid: uid, projectId, calendarEventId: ev!.id, googleEventId: ev!.googleEventId, title: "Consegna grafiche", startsAt, allDay: false })
    .returning();
  await db.update(calendarEvents).set({ calendarProposalId: proposal!.id }).where(eq(calendarEvents.id, ev!.id));
  const name = `Consegna ${randomUUID().slice(0, 4)}`;
  const card = async (userId: string) =>
    (
      await db
        .insert(notifications)
        .values({
          userId,
          kind: "google.proposal",
          projectId,
          status: "open",
          event: {
            kind: "google.proposal",
            proposalId: proposal!.id,
            source: "calendar",
            projectId,
            from: "matteo@acme.com",
            subject: "Consegna grafiche",
            question: "?",
            options: [{ label: "Crea il traguardo" }, { label: "Non fare nulla" }],
            actions: [{ type: "create_milestone", projectId, name, dueDate: startsAt.toISOString().slice(0, 10) }, { type: "ignore" }],
            recommendedIndex: 0,
            allowFreeText: false,
            signal: "deadline",
          },
        })
        .returning()
    )[0]!.id;
  await db.insert(calendarProposalRecipients).values([
    { proposalId: proposal!.id, userId: matteo.id, notificationId: await card(matteo.id) },
    { proposalId: proposal!.id, userId: bruno.id, notificationId: await card(bruno.id) },
  ]);
  return { matteo, bruno, proposal: proposal!, name, day: startsAt.toISOString().slice(0, 10) };
}

const calendarItems = async (headers: { cookie: string }) =>
  ((await app.inject({ method: "GET", url: "/api/me/mail/proposals?status=open", headers })).json() as { items: Record<string, unknown>[] }).items.filter((i) => i.kind === "calendar");

describe("POST /api/me/mail/proposals/:id/already-done — il calendario", () => {
  it("un appuntamento PASSATO resta da decidere, e «Già fatta» lo toglie: traguardo completato, esito distinto, registro da template", async () => {
    const { matteo, proposal, name, day } = await seedCalendarShared();
    const [listed] = await calendarItems(matteo.headers);
    expect(listed).toMatchObject({ id: proposal.id, status: "open", canConfirm: true, canAlreadyDone: true });

    const res = await post(matteo.headers, proposal.id, "already-done");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: "confirmed", alreadyDone: true });

    const [milestone] = await db.select().from(milestones).where(and(eq(milestones.projectId, projectId), eq(milestones.name, name)));
    expect(milestone!.status).toBe("closed");
    const [row] = await db.select().from(calendarProposals).where(eq(calendarProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "actioned", decidedByUserId: matteo.id, outcome: { type: "milestone", alreadyDone: true, chosenIndices: [0] } });
    // Fuori da «Da decidere» per tutti; letta come «già fatta».
    expect(await calendarItems(matteo.headers)).toEqual([]);
    expect(await view(matteo.headers, proposal.id)).toMatchObject({ status: "confirmed", alreadyDone: true, confirmedIndices: [0] });

    const [decision] = await decisionsOfProject();
    expect(decision).toMatchObject({ source: "email", sourceKey: `calendar:already_done:${proposal.id}`, decidedByUserId: matteo.id });
    // Lingua dei contenuti (default): la data, mai il titolo dell'evento.
    expect(`${decision!.title} ${decision!.decision}`).toContain(day);
    expect(`${decision!.title} ${decision!.decision}`).not.toContain("Consegna grafiche");
  });

  it("NEGATIVO: un destinatario senza il permesso ha 403, nessun bottone, nessun traguardo e la proposta resta aperta", async () => {
    const { bruno, proposal, name } = await seedCalendarShared();
    const [listed] = await calendarItems(bruno.headers);
    expect(listed).toMatchObject({ canConfirm: false, canAlreadyDone: false });
    const res = await post(bruno.headers, proposal.id, "already-done");
    expect(res.statusCode).toBe(403);
    expect(await db.select().from(milestones).where(and(eq(milestones.projectId, projectId), eq(milestones.name, name)))).toEqual([]);
    const [row] = await db.select().from(calendarProposals).where(eq(calendarProposals.id, proposal.id));
    expect(row!.status).toBe("proposed");
    expect(await decisionsOfProject()).toEqual([]);
  });

  it("NEGATIVO: «Non fare nulla» non si segna già fatta — dalla rotta non è un'azione sceglibile (`invalid_selection`), dal servizio è `invalid_answer` — e niente si chiude", async () => {
    const { matteo, proposal } = await seedCalendarShared();
    // La rotta indicizza le sole azioni del modello: l'indice 1 sarebbe «Non fare nulla».
    const res = await post(matteo.headers, proposal.id, "already-done", { indices: [1] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_selection" });
    // Il servizio, sull'opzione «Non fare nulla» della card: fuori contratto, prima del claim.
    const [recipient] = await db
      .select({ notificationId: calendarProposalRecipients.notificationId })
      .from(calendarProposalRecipients)
      .where(and(eq(calendarProposalRecipients.proposalId, proposal.id), eq(calendarProposalRecipients.userId, matteo.id)));
    expect(await answerGoogleProposal(db, { notificationId: recipient!.notificationId!, actor: { id: matteo.id, role: "member" }, optionIndex: 1, alreadyDone: true })).toEqual({
      ok: false,
      error: "invalid_answer",
    });
    const [row] = await db.select().from(calendarProposals).where(eq(calendarProposals.id, proposal.id));
    expect(row).toMatchObject({ status: "proposed", decidedByUserId: null });
    const open = await db.select().from(notifications).where(and(eq(notifications.kind, "google.proposal"), eq(notifications.status, "open")));
    expect(open).toHaveLength(2);
    expect(await decisionsOfProject()).toEqual([]);
  });

  /** Una card di promemoria per casella (una serie con `action: "reminder"`): la card non dice il progetto. */
  async function seedReminder(eventProjectId: string | null) {
    const project = await newProject("Faro");
    projectId = project.id;
    const ada = await person("project_lead", "Ada");
    const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
    const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `r-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    const [ev] = await db
      .insert(calendarEvents)
      .values({
        accountId: box!.id,
        googleEventId: `g-${randomUUID()}`,
        icalUid: `u-${randomUUID()}`,
        title: "Stand-up",
        startsAt: new Date(Date.now() - 86_400_000),
        allDay: false,
        fingerprint: "f",
        projectId: eventProjectId === "project" ? project.id : null,
      })
      .returning();
    const [card] = await db
      .insert(notifications)
      .values({
        userId: ada.id,
        kind: "google.proposal",
        projectId: null,
        status: "open",
        event: { kind: "google.proposal", proposalId: ev!.id, source: "calendar", subject: "Stand-up", options: [{ label: "Ricordamelo" }, { label: "Non fare nulla" }], actions: [{ type: "acknowledge_reminder" }, { type: "ignore" }] },
      })
      .returning();
    await db.update(calendarEvents).set({ proposalNotificationId: card!.id }).where(eq(calendarEvents.id, ev!.id));
    return { ada, ev: ev! };
  }

  it("un promemoria senza progetto sulla card scrive il registro nel progetto della riga del calendario", async () => {
    const { ada, ev } = await seedReminder("project");
    const res = await post(ada.headers, ev.id, "already-done");
    expect(res.statusCode, res.body).toBe(200);
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, ev.id));
    expect(row!.outcome).toMatchObject({ type: "reminder", alreadyDone: true });
    const [decision] = await decisionsOfProject();
    expect(decision).toMatchObject({ sourceKey: `calendar:already_done:${ev.id}`, decidedByUserId: ada.id });
  });

  it("un promemoria su un appuntamento senza progetto (né card né riga): l'esito c'è, il registro no — l'unica eccezione, documentata", async () => {
    const { ada, ev } = await seedReminder(null);
    const res = await post(ada.headers, ev.id, "already-done");
    expect(res.statusCode, res.body).toBe(200);
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, ev.id));
    expect(row!.outcome).toMatchObject({ type: "reminder", alreadyDone: true });
    expect(await db.select().from(projectDecisions).where(eq(projectDecisions.sourceKey, `calendar:already_done:${ev.id}`))).toEqual([]);
  });

  it("una card del calendario per casella: la richiesta nasce archiviata senza job, l'esito lo dice", async () => {
    const project = await newProject("Olivo");
    projectId = project.id;
    const ada = await person("project_lead", "Ada");
    const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
    const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `a-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
    const [ev] = await db
      .insert(calendarEvents)
      .values({ accountId: box!.id, googleEventId: `g-${randomUUID()}`, icalUid: `u-${randomUUID()}`, title: "Revisione", startsAt: new Date(Date.now() - 3 * 86_400_000), allDay: false, fingerprint: "f", projectId })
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
          proposalId: ev!.id,
          source: "calendar",
          projectId,
          subject: "Revisione",
          options: [{ label: "Apri la richiesta" }, { label: "Non fare nulla" }],
          actions: [{ type: "create_backlog_item", projectId, title: "Rivedere il listino", body: "Dalla revisione" }, { type: "ignore" }],
        },
      })
      .returning();
    await db.update(calendarEvents).set({ proposalNotificationId: card!.id }).where(eq(calendarEvents.id, ev!.id));

    const res = await post(ada.headers, ev!.id, "already-done");
    expect(res.statusCode, res.body).toBe(200);
    const [item] = await db.select().from(backlogItems).where(eq(backlogItems.projectId, projectId));
    expect(item).toMatchObject({ status: "archived", title: "Rivedere il listino" });
    expect(await jobsOfProject()).toEqual([]);
    const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, ev!.id));
    expect(row!.outcome).toMatchObject({ type: "backlog_item", itemId: item!.id, alreadyDone: true });
    expect(await view(ada.headers, ev!.id)).toMatchObject({ status: "confirmed", alreadyDone: true });
    expect(await decisionsOfProject()).toHaveLength(1);
  });
});

/**
 * CIÒ CHE NASCE INTORNO (revisione della PR #172, punto I1; decisione del
 * maintainer): ciò che nasce già fatto — task, richiesta, traguardo — non
 * accende automazioni né messaggi della Chat; la doc di prodotto SÌ si
 * aggiorna, perché la funzionalità esiste davvero. Il segnale è lo stato
 * della riga all'INSERT (migrazione 0256). Qui si fissano ESATTAMENTE le
 * righe nate in `automation_events`, nei messaggi di sistema della Chat e in
 * `product_doc_jobs` — e che la conferma normale le produce come prima.
 */
describe("«Già fatta» — automazioni, Chat e doc di prodotto", () => {
  it("la posta: task, richiesta e traguardo nati già fatti non pubblicano niente; la doc prende la task e le decisioni", async () => {
    const { ada, proposal } = await seedMail();
    await watchProject(projectId);
    let results: { kind: string; id: string }[] = [];
    const born = await bornDuring(projectId, async () => {
      const res = await post(ada.headers, proposal.id, "already-done");
      expect(res.statusCode, res.body).toBe(200);
      results = (res.json() as { results: { kind: string; id: string }[] }).results;
    });
    expect(born.automation).toEqual([]);
    expect(born.chat).toEqual([]);
    const task = results.find((r) => r.kind === "task")!;
    const decisions = await decisionsOfProject();
    expect(decisions).toHaveLength(2);
    // La task (accodata da `already-done.ts`) e le due decisioni (la `record_decision` e la riga di «Già fatta», dal trigger del registro).
    expect(born.jobs).toEqual(
      expect.arrayContaining([
        { kind: "task", sourceId: task.id },
        ...decisions.map((d) => ({ kind: "decision", sourceId: d.id })),
      ]),
    );
    expect(born.jobs).toHaveLength(3);
  });

  it("la conferma normale resta com'era: `task_created` per la task, `milestone_created` per il traguardo aperto (Sviluppo prodotti, fetta 4.1, 0272), la richiesta all'intake, nessun lavoro della doc", async () => {
    const { ada, proposal } = await seedMail();
    await watchProject(projectId);
    let results: { kind: string; id: string }[] = [];
    const born = await bornDuring(projectId, async () => {
      const res = await post(ada.headers, proposal.id, "confirm", { indices: [0, 1, 2] });
      expect(res.statusCode, res.body).toBe(200);
      results = (res.json() as { results: { kind: string; id: string }[] }).results;
    });
    const byKind = (a: Record<string, string | null>, b: Record<string, string | null>) => String(a.kind).localeCompare(String(b.kind));
    expect([...born.automation].sort(byKind)).toEqual(
      [
        { kind: "milestone_created", objectId: results.find((r) => r.kind === "milestone")!.id },
        { kind: "task_created", objectId: results.find((r) => r.kind === "task")!.id },
      ].sort(byKind),
    );
    expect(born.chat).toEqual([]);
    expect(born.jobs).toEqual([]);
    expect((await jobsOfProject()).map((j) => j.kind)).toEqual(["intake"]);
  });

  it("il calendario condiviso: il traguardo nato completato non pubblica `milestone_reached`; la doc prende solo la decisione", async () => {
    const { matteo, proposal } = await seedCalendarShared();
    await watchProject(projectId);
    const born = await bornDuring(projectId, async () => {
      expect((await post(matteo.headers, proposal.id, "already-done")).statusCode).toBe(200);
    });
    expect(born.automation).toEqual([]);
    expect(born.chat).toEqual([]);
    const [decision] = await decisionsOfProject();
    expect(born.jobs).toEqual([{ kind: "decision", sourceId: decision!.id }]);
  });
});

describe("task.assigned alla nascita (1 dic 2026, `docs/invariants/tasks.md`)", () => {
  const assignedTo = (userId: string, ticketId: string) =>
    db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.ticketId, ticketId), eq(notifications.kind, "task.assigned")));

  it("la conferma che crea una task assegnata a un altro → un task.assigned a lui, nessuno a chi conferma", async () => {
    const { ada, bruno, proposal } = await seedMail();
    const res = await post(ada.headers, proposal.id, "confirm", { indices: [0], edits: { "0": { assigneeId: bruno.id } } });
    expect(res.statusCode, res.body).toBe(200);
    const [task] = await tasksOf("Export CSV");
    const cards = await assignedTo(bruno.id, task!.id);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.event).toMatchObject({ kind: "task.assigned", ticketId: task!.id, actorUserId: ada.id });
    expect(await assignedTo(ada.id, task!.id)).toHaveLength(0);
  });

  it("NEGATIVO: «Già fatta» con la task assegnata a un altro → nessun task.assigned (nasce chiusa)", async () => {
    const { ada, bruno, proposal } = await seedMail();
    const res = await post(ada.headers, proposal.id, "already-done", { indices: [0], edits: { "0": { assigneeId: bruno.id } } });
    expect(res.statusCode, res.body).toBe(200);
    const [task] = await tasksOf("Export CSV");
    expect(task!.status).toBe("done");
    expect(await db.select({ a: tickets.assigneeId }).from(tickets).where(eq(tickets.id, task!.id))).toEqual([{ a: bruno.id }]);
    expect(await assignedTo(bruno.id, task!.id)).toHaveLength(0);
  });
});
