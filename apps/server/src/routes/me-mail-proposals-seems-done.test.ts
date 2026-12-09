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
  releases,
  suggestClosure,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepositoryInProject, startTestDb } from "@stubwise/db/testing";
import { mailProposalSchema, readerSchema } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import {
  alreadyDoneMailProposal,
  chooseMailProposalProject,
  confirmMailProposal,
  confirmMailProposalWithMembers,
  ignoreMailProposal,
  reassignMailProposal,
} from "../services/mail-proposals-decide.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * PROPOSTE SUPERATE, PARTE C (`docs/plans/2026-12-09-proposte-superate-design.md`
 * §C.3, «Scelte dopo la revisione» 6): un rilascio che sembra risolvere una
 * proposta aperta NON fa una card a sé in Decide. La card della proposta dice
 * «Sembra fatta · rilascio <codice>» (`seemsDoneBy`, DERIVATO a lettura dalla
 * riga `closures` `suggested` con fonte `release`), e OGNI uscita della
 * proposta dallo stato aperto chiude quella riga: Confirm e Already done →
 * `applied`, tutte le altre → `dismissed`.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let projectId: string;
let repositoryId: string;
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

async function person(presetKey: string | null, name: string, pid = projectId) {
  const user = await createUserWithSession(app, `${name}-${randomUUID()}@acme.com`);
  await db.update(users).set({ displayName: name }).where(eq(users.id, user.id));
  if (presetKey) await addMember(app, pid, user.id, presetKey);
  return user;
}

/** Una proposta condivisa aperta con un'azione «crea task», Ada destinataria, e un rilascio del progetto che la propone. */
async function seed(o: { suggest?: boolean } = {}) {
  const [project] = await db
    .insert(projects)
    .values({ name: "Audin", slug: `audin-${randomUUID().slice(0, 6)}`, code: `A${randomUUID().slice(0, 3).toUpperCase()}`, ingestionKey: randomUUID() })
    .returning();
  projectId = project!.id;
  repositoryId = await seedRepositoryInProject(db, projectId);
  const ada = await person("developer", "Ada");
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const rfc = `<${randomUUID()}@x>`;
  const [message] = await db
    .insert(emailMessages)
    .values({ accountId: box!.id, gmailMessageId: randomUUID(), threadId: "t1", fromAddress: "cliente@x.it", subject: "Export", receivedAt: new Date(), textExcerpt: "Serve l'export.", rfcMessageId: rfc })
    .returning();
  const [proposal] = await db
    .insert(emailProposals)
    .values({
      emailMessageId: message!.id,
      projectId,
      rfcMessageId: rfc,
      audience: "mail_recipients",
      status: "proposed",
      classification: { version: 2, summary: "Export", actions: [{ type: "create_task", args: { title: "Export CSV", description: "", assigneeId: null, dueDate: null } }] },
    })
    .returning();
  const [card] = await db
    .insert(notifications)
    .values({ userId: ada.id, kind: "google.proposal", projectId, status: "open", event: { kind: "google.proposal", proposalId: proposal!.id } })
    .returning();
  await db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: ada.id, notificationId: card!.id });
  relSeq++;
  const [release] = await db
    .insert(releases)
    .values({ code: `${project!.code}-V${relSeq}`, seq: relSeq, projectId, repositoryId, prUrl: "https://x/pr/1", title: "R", mergeSha: `m${relSeq}${randomUUID().slice(0, 8)}`, mergedAt: new Date(), viaStubwise: false })
    .returning();
  let closureId: string | null = null;
  if (o.suggest !== false) {
    const s = await db.transaction((tx) => suggestClosure(tx, { target: { kind: "email_proposal", id: proposal!.id, projectId }, source: { kind: "release", releaseId: release!.id, code: release!.code } }));
    expect(s).toMatchObject({ ok: true, created: true });
    closureId = (s as { closureId: string }).closureId;
  }
  return { ada, message: message!, proposal: proposal!, release: release!, closureId };
}

const get = (headers: { cookie: string }, url: string) => app.inject({ method: "GET", url, headers });
const view = async (headers: { cookie: string }, id: string) => (await get(headers, `/api/me/mail/proposals/${id}`)).json() as Record<string, unknown>;
async function closureRow(id: string) {
  return (await db.select().from(closures).where(eq(closures.id, id)))[0]!;
}

describe("`seemsDoneBy` sulla card della proposta", () => {
  it("una proposta aperta con una riga di rilascio porta codice e id del rilascio; dopo «Ignora» è null", async () => {
    const { ada, proposal, release } = await seed();
    expect((await view(ada.headers, proposal.id)).seemsDoneBy).toEqual({ kind: "release", releaseId: release.id, code: release.code, emailMessageId: null, subject: null, actionIndices: [] });
    const list = (await get(ada.headers, "/api/me/mail/proposals")).json() as { items: { id: string; seemsDoneBy: unknown }[] };
    expect(list.items.find((i) => i.id === proposal.id)!.seemsDoneBy).toEqual({ kind: "release", releaseId: release.id, code: release.code, emailMessageId: null, subject: null, actionIndices: [] });
    expect(await ignoreMailProposal(db, ada, proposal.id)).toMatchObject({ ok: true, status: "ignored" });
    expect((await view(ada.headers, proposal.id)).seemsDoneBy).toBeNull();
  });

  it("senza riga di rilascio: null", async () => {
    const { ada, proposal } = await seed({ suggest: false });
    expect((await view(ada.headers, proposal.id)).seemsDoneBy).toBeNull();
  });

  it("su una proposta non più aperta è null anche se la riga fosse rimasta `suggested`", async () => {
    const { ada, proposal } = await seed();
    await db.update(emailProposals).set({ status: "failed", error: "x" }).where(eq(emailProposals.id, proposal.id));
    expect((await view(ada.headers, proposal.id)).seemsDoneBy).toBeNull();
  });

  it("additivo: una risposta SENZA `seemsDoneBy` (un server di prima) si legge, col campo null", () => {
    const old = { id: randomUUID(), projectId: randomUUID(), status: "open", createdAt: new Date().toISOString() };
    expect(readerSchema(mailProposalSchema).parse(old).seemsDoneBy).toBeNull();
  });
});

describe("la riga di rilascio su una proposta NON è una card «Sembra fatta» a sé", () => {
  it("GET /api/closures?state=suggested non la elenca, nemmeno al destinatario", async () => {
    const { ada } = await seed();
    const res = await get(ada.headers, "/api/closures?state=suggested");
    expect(res.statusCode).toBe(200);
    expect((res.json() as { closures: { target: { kind: string } }[] }).closures.filter((c) => c.target.kind === "email_proposal")).toEqual([]);
  });
});

describe("ogni uscita dallo stato aperto chiude la riga `suggested`", () => {
  it("Confirm → `applied`, con chi ha deciso", async () => {
    const { ada, proposal, closureId } = await seed();
    expect(await confirmMailProposal(db, ada, proposal.id, {}, "it")).toMatchObject({ ok: true, status: "confirmed" });
    expect(await closureRow(closureId!)).toMatchObject({ state: "applied", decidedByUserId: ada.id });
  });

  it("Already done → `applied`", async () => {
    const { ada, proposal, closureId } = await seed();
    expect(await alreadyDoneMailProposal(db, ada, proposal.id, {}, "it")).toMatchObject({ ok: true, status: "confirmed", alreadyDone: true });
    expect(await closureRow(closureId!)).toMatchObject({ state: "applied", decidedByUserId: ada.id });
  });

  it("Ignore → `dismissed`", async () => {
    const { ada, proposal, closureId } = await seed();
    await ignoreMailProposal(db, ada, proposal.id);
    expect(await closureRow(closureId!)).toMatchObject({ state: "dismissed", decidedByUserId: ada.id });
  });

  it("conferma FALLITA → la riga si CANCELLA (nessuna persona ha detto «non è fatta»); «Riproponi», poi un rilascio nuovo: la riga rinasce", async () => {
    const { ada, proposal, closureId } = await seed();
    const [ticket] = await db.insert(tickets).values({ projectId, number: 900, title: "Sparita", type: "bug", priority: "medium", source: "manual" }).returning();
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "Export", actions: [{ type: "comment_ticket", args: { ticketId: ticket!.id, body: "Visto" } }] } })
      .where(eq(emailProposals.id, proposal.id));
    await db.delete(tickets).where(eq(tickets.id, ticket!.id));
    expect(await confirmMailProposal(db, ada, proposal.id, {}, "it")).toMatchObject({ ok: true, status: "failed" });
    expect(await db.select().from(closures).where(eq(closures.id, closureId!))).toEqual([]);
    const res = await app.inject({ method: "POST", url: `/api/me/mail/email/${proposal.id}/repropose`, headers: ada.headers });
    expect(res.statusCode).toBe(200);
    // Il giro della pubblicazione la riporterebbe `proposed`: qui basta che sia di nuovo aperta.
    await db.update(emailProposals).set({ status: "proposed" }).where(eq(emailProposals.id, proposal.id));
    relSeq++;
    const [again] = await db
      .insert(releases)
      .values({ code: `REL-V${relSeq}`, seq: relSeq, projectId, repositoryId, prUrl: "https://x/pr/2", title: "R2", mergeSha: `m${relSeq}${randomUUID().slice(0, 8)}`, mergedAt: new Date(), viaStubwise: false })
      .returning();
    const s = await db.transaction((tx) => suggestClosure(tx, { target: { kind: "email_proposal", id: proposal.id, projectId }, source: { kind: "release", releaseId: again!.id, code: again!.code } }));
    expect(s).toMatchObject({ ok: true, created: true });
    expect((await view(ada.headers, proposal.id)).seemsDoneBy).toEqual({ kind: "release", releaseId: again!.id, code: again!.code, emailMessageId: null, subject: null, actionIndices: [] });
  });

  it("«Sposta su un altro progetto» → `dismissed`, e l'indicazione NON passa alla proposta nuova", async () => {
    const { ada, proposal, closureId } = await seed();
    const [beta] = await db.insert(projects).values({ name: "Beta", slug: `beta-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    await addMember(app, beta!.id, ada.id, "developer");
    expect(await reassignMailProposal(db, ada, proposal.id, beta!.id)).toMatchObject({ ok: true, status: "moved" });
    expect(await closureRow(closureId!)).toMatchObject({ state: "dismissed" });
    expect(await db.select().from(closures).where(eq(closures.state, "suggested"))).toEqual([]);
  });

  it("scelta del progetto («Quale progetto?») → `dismissed` prima del DELETE della domanda", async () => {
    const { ada, proposal, closureId } = await seed();
    const [beta] = await db.insert(projects).values({ name: "Beta", slug: `beta-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    await addMember(app, beta!.id, ada.id, "developer");
    await db
      .update(emailProposals)
      .set({ classification: { version: 2, summary: "", actions: [], choose: { projectIds: [projectId, beta!.id] } } })
      .where(eq(emailProposals.id, proposal.id));
    expect(await chooseMailProposalProject(db, ada, proposal.id, beta!.id)).toMatchObject({ ok: true, status: "moved" });
    expect(await closureRow(closureId!)).toMatchObject({ state: "dismissed" });
  });

  it("conferma con membri → `applied` (passa dalla conferma)", async () => {
    const { proposal, closureId } = await seed();
    const lead = await person("project_lead", "Lia");
    await db.insert(emailProposalRecipients).values({ proposalId: proposal.id, userId: lead.id });
    const [who] = await db.select({ email: users.email }).from(users).where(eq(users.id, lead.id));
    const result = await confirmMailProposalWithMembers(db, { id: lead.id, email: who!.email, instancePermissions: [] } as never, proposal.id, { addOutsiders: [] }, "it");
    expect(result).toMatchObject({ ok: true, status: "confirmed" });
    expect(await closureRow(closureId!)).toMatchObject({ state: "applied", decidedByUserId: lead.id });
  });
});
