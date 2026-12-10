import { randomUUID } from "node:crypto";
import {
  closures,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projectMembers,
  projects,
  releases,
  roles,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepositoryInProject, startTestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * CHIUSURE PER AZIONE E FRA THREAD, la vista della proposta (Task 10,
 * `docs/plans/2026-12-09-chiusure-fra-thread-design.md` B3 e A §4):
 * - `autoDone` si DERIVA a lettura da `email_proposals.auto_done`, mai dal
 *   jsonb della notifica: una card vecchia lo vede senza riscrivere niente;
 * - gli indici chiusi stanno in `blockedIndices`, «Conferma» e «Già fatta» si
 *   calcolano sul resto, e `canReassign` è falso appena c'è un'azione chiusa;
 * - `seemsDoneBy` viene anche da una MAIL incerta (`kind: "mail"`, l'oggetto e
 *   mai il corpo) e può riguardare alcune azioni (`actionIndices`).
 * Le righe di `auto_done` e di `closures` si scrivono a mano: la vista le legge.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let relSeq = 0;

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

const BODY_SECRET = "TESTO RISERVATO DELLA MAIL";

/** Una proposta aperta di tre azioni (task, richiesta, task), Ada destinataria Developer, con la card VECCHIA (notifica senza campi nuovi). */
async function seed(o: { status?: "proposed" | "actioned"; preset?: string; permissions?: string[] } = {}) {
  const [project] = await db
    .insert(projects)
    .values({ name: "Meeting Hub", slug: `mee-${randomUUID().slice(0, 6)}`, code: `M${randomUUID().slice(0, 5).toUpperCase()}`, ingestionKey: randomUUID() })
    .returning();
  const projectId = project!.id;
  const repositoryId = await seedRepositoryInProject(db, projectId);
  const ada = await createUserWithSession(app, `ada-${randomUUID()}@acme.com`);
  await db.update(users).set({ displayName: "Ada" }).where(eq(users.id, ada.id));
  if (o.permissions) {
    // Un ruolo su misura: i preset hanno tutti `tickets.create` insieme a `backlog.create`.
    const [role] = await db.insert(roles).values({ name: `Su misura ${randomUUID().slice(0, 6)}`, scope: "project", permissions: o.permissions }).returning({ id: roles.id });
    await db.insert(projectMembers).values({ projectId, userId: ada.id, roleId: role!.id });
  } else {
    await addMember(app, projectId, ada.id, o.preset ?? "developer");
  }
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const rfc = `<${randomUUID()}@x>`;
  const [message] = await db
    .insert(emailMessages)
    .values({ accountId: box!.id, gmailMessageId: randomUUID(), threadId: "t1", fromAddress: "elena@x.it", subject: "Pubblicazione", receivedAt: new Date(Date.now() - 86_400_000), textExcerpt: "Tre punti.", rfcMessageId: rfc })
    .returning();
  // La risposta del titolare in un ALTRO thread, che dice fatta un'azione (la fonte di un «Sembra fatta · mail»).
  const [sent] = await db
    .insert(emailMessages)
    .values({ accountId: box!.id, gmailMessageId: randomUUID(), threadId: "t2", fromAddress: "ada@acme.com", subject: "Re: mail al publisher", labels: ["SENT"], receivedAt: new Date(), textExcerpt: BODY_SECRET, rfcMessageId: `<${randomUUID()}@x>` })
    .returning();
  const [proposal] = await db
    .insert(emailProposals)
    .values({
      emailMessageId: message!.id,
      projectId,
      rfcMessageId: rfc,
      audience: "mail_recipients",
      status: o.status ?? "proposed",
      classification: {
        version: 2,
        summary: "Tre punti sulla pubblicazione",
        actions: [
          { type: "create_task", args: { title: "Verificare invio mail automatica al publisher", description: "", assigneeId: null, dueDate: null } },
          { type: "create_backlog_item", args: { title: "Mail col link anche in pubblicazione manuale", description: "" } },
          { type: "create_task", args: { title: "Data inizio pacchetto = data di promozione", description: "", assigneeId: null, dueDate: null } },
        ],
      },
    })
    .returning();
  // La card VECCHIA: il jsonb della notifica non ha nessun campo nuovo.
  const [card] = await db.insert(notifications).values({ userId: ada.id, kind: "google.proposal", projectId, status: "open", event: { kind: "google.proposal", proposalId: proposal!.id } }).returning();
  await db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: ada.id, notificationId: card!.id });
  return { ada, projectId, repositoryId, code: project!.code!, message: message!, sent: sent!, proposal: proposal! };
}

const view = async (headers: { cookie: string }, id: string) => (await app.inject({ method: "GET", url: `/api/me/mail/proposals/${id}`, headers })).json() as Record<string, unknown>;

/** L'azione 0 chiusa da sola: la task nata chiusa. */
async function closeFirst(s: Awaited<ReturnType<typeof seed>>) {
  const resultId = randomUUID();
  const at = new Date().toISOString();
  await db
    .update(emailProposals)
    .set({ autoDone: [{ index: 0, byEmailMessageId: s.sent.id, at, closureId: null, result: { kind: "task", id: resultId, code: `${s.code}-41` } }] })
    .where(eq(emailProposals.id, s.proposal.id));
  return { resultId, at };
}

describe("`autoDone`, derivato da `email_proposals.auto_done`", () => {
  it("una card VECCHIA vede l'azione chiusa da sola, con ciò che è nato e quando; senza chiusure è []", async () => {
    const s = await seed();
    expect((await view(s.ada.headers, s.proposal.id)).autoDone).toEqual([]);
    const { resultId, at } = await closeFirst(s);
    expect((await view(s.ada.headers, s.proposal.id)).autoDone).toEqual([{ index: 0, result: { kind: "task", id: resultId, code: `${s.code}-41` }, at }]);
  });

  it("un'azione che non fa nascere una voce ha `result` null", async () => {
    const s = await seed();
    const at = new Date().toISOString();
    await db.update(emailProposals).set({ autoDone: [{ index: 2, byEmailMessageId: s.sent.id, at, closureId: null, result: null }] }).where(eq(emailProposals.id, s.proposal.id));
    expect((await view(s.ada.headers, s.proposal.id)).autoDone).toEqual([{ index: 2, result: null, at }]);
  });
});

describe("dopo una chiusura parziale: i bottoni sul resto", () => {
  it("gli indici chiusi stanno in `blockedIndices`; «Conferma» e «Già fatta» restano possibili sul resto; «Sposta» no", async () => {
    const s = await seed();
    const before = await view(s.ada.headers, s.proposal.id);
    expect(before).toMatchObject({ blockedIndices: [], canConfirm: true, canReassign: true });
    await closeFirst(s);
    const after = await view(s.ada.headers, s.proposal.id);
    expect(after.blockedIndices).toEqual([0]);
    expect(after).toMatchObject({ canConfirm: true, canAlreadyDone: true, editable: true, canReassign: false });
  });

  it("un indice senza permesso sul RESTO blocca ancora la conferma; uno senza permesso ma già chiuso no", async () => {
    // `backlog.create` sì, `tickets.create` no: le due task (0 e 2) sono bloccate per permesso.
    const s = await seed({ permissions: ["docs.view", "backlog.create"] });
    const before = await view(s.ada.headers, s.proposal.id);
    expect(before).toMatchObject({ blockedIndices: [0, 2], canConfirm: false });
    const close = (indices: number[]) =>
      db
        .update(emailProposals)
        .set({ autoDone: indices.map((index) => ({ index, byEmailMessageId: s.sent.id, at: new Date().toISOString(), closureId: null, result: null })) })
        .where(eq(emailProposals.id, s.proposal.id));
    // Chiusa da sola solo la task 0: resta la task 2, che il Contributor non può confermare.
    await close([0]);
    expect(await view(s.ada.headers, s.proposal.id)).toMatchObject({ blockedIndices: [0, 2], canConfirm: false });
    // Chiuse da sole le due task: resta la richiesta, che può confermare.
    await close([0, 2]);
    expect(await view(s.ada.headers, s.proposal.id)).toMatchObject({ blockedIndices: [0, 2], canConfirm: true });
  });

  it("tutte le azioni chiuse da sole: niente da confermare", async () => {
    const s = await seed();
    const at = new Date().toISOString();
    await db
      .update(emailProposals)
      .set({ autoDone: [0, 1, 2].map((index) => ({ index, byEmailMessageId: s.sent.id, at, closureId: null, result: null })) })
      .where(eq(emailProposals.id, s.proposal.id));
    // Niente da passare al progetto, se non resta niente (review, punto 7).
    expect(await view(s.ada.headers, s.proposal.id)).toMatchObject({ blockedIndices: [0, 1, 2], canConfirm: false, canAlreadyDone: false, canReassign: false, canHand: false });
  });

  it("gli incaricati fuori dal progetto si contano solo sulle azioni APERTE", async () => {
    const s = await seed();
    const outsider = await createUserWithSession(app, `fuori-${randomUUID()}@acme.com`);
    const stored = s.proposal.classification as { actions: { type: string; args: Record<string, unknown> }[] };
    stored.actions[0]!.args.assigneeId = outsider.id;
    await db.update(emailProposals).set({ classification: stored }).where(eq(emailProposals.id, s.proposal.id));
    expect(((await view(s.ada.headers, s.proposal.id)).outsiders as { userId: string }[]).map((o) => o.userId)).toEqual([outsider.id]);
    await closeFirst(s);
    expect((await view(s.ada.headers, s.proposal.id)).outsiders).toEqual([]);
  });
});

describe("`seemsDoneBy` da una mail e per azione", () => {
  it("una riga `suggested` con fonte `email` → `kind: mail`, l'oggetto della mail (mai il corpo) e gli indici", async () => {
    const s = await seed();
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: s.proposal.id, source: "email", sourceRef: s.sent.id, state: "suggested", actionIndices: [1] });
    const v = await view(s.ada.headers, s.proposal.id);
    expect(v.seemsDoneBy).toEqual({ kind: "mail", releaseId: null, code: null, emailMessageId: s.sent.id, subject: "Re: mail al publisher", actionIndices: [1] });
    expect(JSON.stringify(v)).not.toContain(BODY_SECRET);
  });

  it("FRA THREAD: un destinatario della proposta che NON è sulla mail M non ne vede l'oggetto né l'id: «Sembra fatta · mail» e basta", async () => {
    const s = await seed();
    const bruno = await createUserWithSession(app, `bruno-${randomUUID()}@acme.com`);
    await addMember(app, s.projectId, bruno.id, "developer");
    await db.insert(emailProposalRecipients).values({ proposalId: s.proposal.id, userId: bruno.id, notificationId: null });
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: s.proposal.id, source: "email", sourceRef: s.sent.id, state: "suggested", actionIndices: [1], crossThread: true });
    const v = await view(bruno.headers, s.proposal.id);
    expect(v.seemsDoneBy).toEqual({ kind: "mail", releaseId: null, code: null, emailMessageId: null, subject: null, actionIndices: [1] });
    expect(JSON.stringify(v)).not.toContain("Re: mail al publisher");
    // Ada è la casella di M: lei l'oggetto lo vede.
    expect(((await view(s.ada.headers, s.proposal.id)).seemsDoneBy as { subject: string }).subject).toBe("Re: mail al publisher");
  });

  it("STESSO THREAD (Scelta 7): anche il destinatario che non è sulla mail M ne vede l'oggetto, mai il corpo", async () => {
    const s = await seed();
    const bruno = await createUserWithSession(app, `bruno-${randomUUID()}@acme.com`);
    await addMember(app, s.projectId, bruno.id, "developer");
    await db.insert(emailProposalRecipients).values({ proposalId: s.proposal.id, userId: bruno.id, notificationId: null });
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: s.proposal.id, source: "email", sourceRef: s.sent.id, state: "suggested", actionIndices: [1], crossThread: false });
    const v = await view(bruno.headers, s.proposal.id);
    expect(v.seemsDoneBy).toEqual({ kind: "mail", releaseId: null, code: null, emailMessageId: s.sent.id, subject: "Re: mail al publisher", actionIndices: [1] });
    expect(JSON.stringify(v)).not.toContain(BODY_SECRET);
  });

  it("una riga di rilascio per azione porta i suoi indici; senza indici vale la proposta intera ([])", async () => {
    const s = await seed();
    relSeq++;
    const [release] = await db
      .insert(releases)
      .values({ code: `${s.code}-V${relSeq}`, seq: relSeq, projectId: s.projectId, repositoryId: s.repositoryId, prUrl: "https://x/pr/1", title: "R", mergeSha: `m${relSeq}${randomUUID().slice(0, 8)}`, mergedAt: new Date(), viaStubwise: false })
      .returning();
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: s.proposal.id, source: "release", sourceRef: release!.id, sourceCode: release!.code, state: "suggested", actionIndices: [0, 2] });
    expect((await view(s.ada.headers, s.proposal.id)).seemsDoneBy).toEqual({ kind: "release", releaseId: release!.id, code: release!.code, emailMessageId: null, subject: null, actionIndices: [0, 2] });
  });

  it("su una proposta decisa nessun `seemsDoneBy`, nemmeno da una mail", async () => {
    const s = await seed({ status: "actioned" });
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: s.proposal.id, source: "email", sourceRef: s.sent.id, state: "suggested", actionIndices: [1] });
    expect((await view(s.ada.headers, s.proposal.id)).seemsDoneBy).toBeNull();
  });

  it("una riga `suggested` della mail su una mail SPARITA non porta niente", async () => {
    const s = await seed();
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: s.proposal.id, source: "email", sourceRef: randomUUID(), state: "suggested", actionIndices: [1] });
    expect((await view(s.ada.headers, s.proposal.id)).seemsDoneBy).toBeNull();
  });
});

describe("una chiusura PER AZIONE di una proposta non si riapre dalla proposta (review della PR #201, punto 1)", () => {
  /** Una riga `applied` sulla proposta, chiusa da sola dalla mail `sent`; `actionIndices` null = la proposta intera. */
  async function applied(s: Awaited<ReturnType<typeof seed>>, actionIndices: number[] | null) {
    const [row] = await db
      .insert(closures)
      .values({
        projectId: s.projectId,
        targetKind: "email_proposal",
        targetId: s.proposal.id,
        source: "email",
        sourceRef: s.sent.id,
        state: "applied",
        auto: true,
        previous: { status: "proposed", outcome: null, notificationIds: [] },
        decidedAt: new Date(),
        actionIndices,
      })
      .returning({ id: closures.id });
    return row!.id;
  }
  const listApplied = async (headers: { cookie: string }) =>
    ((await app.inject({ method: "GET", url: "/api/closures?state=applied", headers })).json() as { closures: { id: string; canReopen: boolean }[] }).closures;

  it("«Chiuse da sole» non elenca la riga per azione di una proposta ancora aperta; la riga della proposta intera sì, con «Riapri»", async () => {
    const s = await seed();
    await closeFirst(s);
    const partial = await applied(s, [0]);
    expect((await listApplied(s.ada.headers)).map((c) => c.id)).not.toContain(partial);
    // Controllo: la stessa riga senza indici (la proposta intera, chiusa `ignored`) c'è, e si riapre.
    await db.delete(closures);
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: s.sent.id } }).where(eq(emailProposals.id, s.proposal.id));
    const whole = await applied(s, null);
    expect(await listApplied(s.ada.headers)).toEqual([expect.objectContaining({ id: whole, canReopen: true })]);
  });

  it("il ripiego `ignored` dopo un parziale: la riga ha `action_indices`, quindi la vista della proposta la mostra senza «Riapri» (e «Riapri» dà 409)", async () => {
    const s = await seed();
    await closeFirst(s);
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: s.sent.id } }).where(eq(emailProposals.id, s.proposal.id));
    const id = await applied(s, [1, 2]);
    expect((await view(s.ada.headers, s.proposal.id)).closure).toEqual(expect.objectContaining({ id, canReopen: false }));
    expect(await listApplied(s.ada.headers)).toEqual([]);
    const reopen = await app.inject({ method: "POST", url: `/api/closures/${id}/reopen`, headers: s.ada.headers });
    expect(reopen.statusCode).toBe(409);
    // Controllo: senza indici la stessa vista ha «Riapri».
    await db.update(closures).set({ actionIndices: null }).where(eq(closures.id, id));
    expect((await view(s.ada.headers, s.proposal.id)).closure).toEqual(expect.objectContaining({ id, canReopen: true }));
  });
});
