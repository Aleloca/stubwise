import { randomUUID } from "node:crypto";
import {
  closures,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projects,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { roleInsert, startTestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { alreadyDoneMailProposal, confirmMailProposal, ignoreMailProposal, reassignMailProposal } from "../services/mail-proposals-decide.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * CHIUSURE PER AZIONE E FRA THREAD, le decisioni (Task 11,
 * `docs/plans/2026-12-09-chiusure-fra-thread-design.md` B2, B3, A §4):
 * - dopo una chiusura parziale «Conferma» e «Già fatta» agiscono sul RESTO;
 *   un indice chiuso è `invalid_selection`; `confirmed_indices` = chiusi da
 *   soli ∪ scelti, e i `results` si accumulano;
 * - «Ignora» porta la proposta a `ignored`, le voci nate restano;
 * - «Sposta» rifiuta una proposta eseguita in parte;
 * - una card `suggested` fra thread su una task (fonte una mail INVIATA di un
 *   altro thread) compare in Decide per il titolare e per l'assegnatario.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let ticketSeq = 500;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: SESSION_SECRET, encryptionKey: Buffer.alloc(32, 7).toString("base64") });
  await seedUsers(app);
}, 120_000);
afterEach(async () => {
  await db.delete(closures);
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

async function person(projectId: string, name: string, preset = "developer") {
  const user = await createUserWithSession(app, `${name}-${randomUUID()}@acme.com`);
  await db.update(users).set({ displayName: name }).where(eq(users.id, user.id));
  await addMember(app, projectId, user.id, preset);
  return user;
}

/** Una proposta aperta di tre azioni (task, richiesta, task), con l'azione 0 chiusa da sola (la task nata chiusa). */
async function seed(o: { closeFirst?: boolean } = {}) {
  const [project] = await db
    .insert(projects)
    .values({ name: "Meeting Hub", slug: `mee-${randomUUID().slice(0, 6)}`, code: `M${randomUUID().slice(0, 3).toUpperCase()}`, ingestionKey: randomUUID() })
    .returning();
  const projectId = project!.id;
  const [other] = await db
    .insert(projects)
    .values({ name: "Altro", slug: `alt-${randomUUID().slice(0, 6)}`, code: `X${randomUUID().slice(0, 3).toUpperCase()}`, ingestionKey: randomUUID() })
    .returning();
  // Project Lead: può confermare e segnare già fatta ogni azione, e vede anche l'altro progetto (per «Sposta»).
  const ada = await person(projectId, "Ada", "project_lead");
  await addMember(app, other!.id, ada.id, "project_lead");
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const rfc = `<${randomUUID()}@x>`;
  const [message] = await db
    .insert(emailMessages)
    .values({ accountId: box!.id, gmailMessageId: randomUUID(), threadId: "t1", fromAddress: "elena@x.it", subject: "Pubblicazione", receivedAt: new Date(Date.now() - 86_400_000), textExcerpt: "Tre punti.", rfcMessageId: rfc })
    .returning();
  const autoResult = { kind: "task", id: randomUUID(), code: `${project!.code}-41` };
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
        summary: "Tre punti sulla pubblicazione",
        actions: [
          { type: "create_task", args: { title: "Verificare invio mail automatica al publisher", description: "", assigneeId: null, dueDate: null } },
          { type: "create_backlog_item", args: { title: "Mail col link anche in pubblicazione manuale", description: "" } },
          { type: "create_task", args: { title: "Data inizio pacchetto = data di promozione", description: "", assigneeId: null, dueDate: null } },
        ],
      },
      ...(o.closeFirst !== false
        ? { autoDone: [{ index: 0, byEmailMessageId: message!.id, at: new Date().toISOString(), closureId: null, result: autoResult }], results: [autoResult] }
        : {}),
    })
    .returning();
  const [card] = await db.insert(notifications).values({ userId: ada.id, kind: "google.proposal", projectId, status: "open", event: { kind: "google.proposal", proposalId: proposal!.id } }).returning();
  await db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: ada.id, notificationId: card!.id });
  return { ada, projectId, otherProjectId: other!.id, code: project!.code!, box: box!, proposal: proposal!, autoResult };
}

async function row(id: string) {
  return (await db.select().from(emailProposals).where(eq(emailProposals.id, id)))[0]!;
}

describe("le decisioni dopo una chiusura parziale", () => {
  it("«Conferma» senza indici agisce sul RESTO: la task chiusa non rinasce, i risultati si accumulano, confirmed_indices è tutto (null)", async () => {
    const s = await seed();
    const res = await confirmMailProposal(db, s.ada, s.proposal.id, {}, "it");
    expect(res).toMatchObject({ ok: true, status: "confirmed" });
    const after = await row(s.proposal.id);
    expect(after.status).toBe("actioned");
    expect(after.confirmedIndices).toBeNull();
    expect(after.results!.map((r) => r.kind)).toEqual(["task", "request", "task"]);
    expect(after.results![0]).toEqual(s.autoResult);
    // Una sola task nuova (l'azione 2): l'azione 0 non è stata rifatta.
    const created = await db.select({ title: tickets.title }).from(tickets).where(eq(tickets.projectId, s.projectId));
    expect(created.map((t) => t.title)).toEqual(["Data inizio pacchetto = data di promozione"]);
  });

  it("«Conferma» di una parte del resto: confirmed_indices = i chiusi da soli più gli scelti", async () => {
    const s = await seed();
    expect(await confirmMailProposal(db, s.ada, s.proposal.id, { indices: [2] }, "it")).toMatchObject({ ok: true, status: "confirmed" });
    expect((await row(s.proposal.id)).confirmedIndices).toEqual([0, 2]);
  });

  it("un indice chiuso da solo è `invalid_selection` (servizio e rotta 400), e niente cambia", async () => {
    const s = await seed();
    expect(await confirmMailProposal(db, s.ada, s.proposal.id, { indices: [0, 1] }, "it")).toEqual({ ok: false, error: "invalid_selection" });
    expect(await alreadyDoneMailProposal(db, s.ada, s.proposal.id, { indices: [0] }, "it")).toEqual({ ok: false, error: "invalid_selection" });
    const res = await app.inject({ method: "POST", url: `/api/me/mail/proposals/${s.proposal.id}/confirm`, headers: s.ada.headers, payload: { indices: [0] } });
    expect(res.statusCode).toBe(400);
    expect(await row(s.proposal.id)).toMatchObject({ status: "proposed", confirmedIndices: null });
  });

  it("«Già fatta» sul resto: esito «già fatta», le voci del resto nascono chiuse", async () => {
    const s = await seed();
    expect(await alreadyDoneMailProposal(db, s.ada, s.proposal.id, {}, "it")).toMatchObject({ ok: true, status: "confirmed", alreadyDone: true });
    const after = await row(s.proposal.id);
    expect(after.outcome).toEqual({ type: "already_done" });
    expect(after.results!.map((r) => r.kind)).toEqual(["task", "request", "task"]);
    // Il primo è quello della chiusura da sola; delle task, nasce solo quella dell'azione 2.
    expect(after.results![0]).toEqual(s.autoResult);
    const created = await db.select({ title: tickets.title }).from(tickets).where(eq(tickets.projectId, s.projectId));
    expect(created.map((t) => t.title)).toEqual(["Data inizio pacchetto = data di promozione"]);
  });

  it("tutto chiuso da solo: niente da confermare (`invalid_selection`)", async () => {
    const s = await seed();
    const at = new Date().toISOString();
    await db
      .update(emailProposals)
      .set({ autoDone: [0, 1, 2].map((index) => ({ index, byEmailMessageId: s.proposal.emailMessageId, at, closureId: null, result: null })) })
      .where(eq(emailProposals.id, s.proposal.id));
    expect(await confirmMailProposal(db, s.ada, s.proposal.id, {}, "it")).toEqual({ ok: false, error: "invalid_selection" });
  });

  it("«Ignora» dopo una chiusura parziale: `ignored`, la voce nata e auto_done restano", async () => {
    const s = await seed();
    expect(await ignoreMailProposal(db, s.ada, s.proposal.id)).toMatchObject({ ok: true, status: "ignored" });
    const after = await row(s.proposal.id);
    expect(after.status).toBe("ignored");
    expect(after.results).toEqual([s.autoResult]);
    expect(after.autoDone!.map((r) => r.index)).toEqual([0]);
  });

  it("un'azione chiusa fra la lettura e il lock: chi l'ha SCELTA riceve `invalid_selection`, e niente nasce", async () => {
    const s = await seed();
    const closeSecond = () =>
      db
        .update(emailProposals)
        .set({ autoDone: [...(s.proposal.autoDone ?? []), { index: 1, byEmailMessageId: s.proposal.emailMessageId, at: new Date().toISOString(), closureId: null, result: null }] })
        .where(eq(emailProposals.id, s.proposal.id))
        .then(() => undefined);
    expect(await confirmMailProposal(db, s.ada, s.proposal.id, { indices: [1, 2] }, "it", { beforeLock: closeSecond })).toEqual({ ok: false, error: "invalid_selection" });
    expect(await row(s.proposal.id)).toMatchObject({ status: "proposed" });
    expect(await db.select().from(tickets).where(eq(tickets.projectId, s.projectId))).toEqual([]);
  });

  it("un'azione chiusa fra la lettura e il lock, SENZA indici scelti: si conferma il resto di adesso", async () => {
    const s = await seed();
    const closeSecond = () =>
      db
        .update(emailProposals)
        .set({ autoDone: [...(s.proposal.autoDone ?? []), { index: 1, byEmailMessageId: s.proposal.emailMessageId, at: new Date().toISOString(), closureId: null, result: null }] })
        .where(eq(emailProposals.id, s.proposal.id))
        .then(() => undefined);
    expect(await confirmMailProposal(db, s.ada, s.proposal.id, {}, "it", { beforeLock: closeSecond })).toMatchObject({ ok: true, status: "confirmed" });
    const after = await row(s.proposal.id);
    expect(after.confirmedIndices).toBeNull();
    // Nasce solo l'azione 2: la richiesta (azione 1) era appena stata chiusa da sola.
    expect(after.results!.map((r) => r.kind)).toEqual(["task", "task"]);
  });

  it("«Sposta»: un'azione chiusa fra il controllo e il lock è `invalid_selection` (il controllo sta anche sotto il lock)", async () => {
    const s = await seed({ closeFirst: false });
    const closeFirstNow = () =>
      db
        .update(emailProposals)
        .set({ autoDone: [{ index: 0, byEmailMessageId: s.proposal.emailMessageId, at: new Date().toISOString(), closureId: null, result: null }] })
        .where(eq(emailProposals.id, s.proposal.id))
        .then(() => undefined);
    expect(await reassignMailProposal(db, s.ada, s.proposal.id, s.otherProjectId, { beforeLock: closeFirstNow })).toEqual({ ok: false, error: "invalid_selection" });
    expect(await row(s.proposal.id)).toMatchObject({ status: "proposed" });
  });

  it("«Sposta» rifiuta una proposta eseguita in parte; senza chiusure resta possibile", async () => {
    const s = await seed();
    expect(await reassignMailProposal(db, s.ada, s.proposal.id, s.otherProjectId)).toEqual({ ok: false, error: "invalid_selection" });
    const fresh = await seed({ closeFirst: false });
    expect(await reassignMailProposal(db, fresh.ada, fresh.proposal.id, fresh.otherProjectId)).toMatchObject({ ok: true });
  });
});

describe("le card fra thread di una task in Decide", () => {
  it("una card `suggested` su una task con fonte una mail INVIATA di un altro thread compare al titolare e all'assegnatario", async () => {
    const s = await seed({ closeFirst: false });
    const edo = await person(s.projectId, "Edo");
    const [ticket] = await db
      .insert(tickets)
      .values({ projectId: s.projectId, number: ++ticketSeq, title: "Organizzare il follow-up Trustpilot", type: "task", priority: "medium", source: "manual", assigneeId: edo.id, ...roleInsert(s.projectId, "open") })
      .returning();
    // La mail inviata dal titolare in un ALTRO thread, che nessuna proposta lega alla task.
    const [sent] = await db
      .insert(emailMessages)
      .values({ accountId: s.box.id, gmailMessageId: randomUUID(), threadId: "altro-thread", fromAddress: s.box.email, toAddresses: ["sandretti@cliente.it"], subject: "Re: incontro", labels: ["SENT"], receivedAt: new Date(), textExcerpt: "Organizzato per mercoledì alle 10.", rfcMessageId: `<${randomUUID()}@x>` })
      .returning();
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "task", targetId: ticket!.id, source: "email", sourceRef: sent!.id, state: "suggested" });
    const sees = async (who: { headers: { cookie: string } }) => {
      const res = await app.inject({ method: "GET", url: "/api/closures?state=suggested", headers: who.headers });
      expect(res.statusCode).toBe(200);
      const cards = (res.json() as { closures: { target: { kind: string; id: string } }[] }).closures;
      return cards.some((c) => c.target.kind === "task" && c.target.id === ticket!.id);
    };
    expect(await sees(s.ada)).toBe(true);
    expect(await sees(edo)).toBe(true);
    // Un estraneo alla card (Developer del progetto, non sulla mail né assegnatario) non la vede.
    const gino = await person(s.projectId, "Gino");
    expect(await sees(gino)).toBe(false);
  });
});
