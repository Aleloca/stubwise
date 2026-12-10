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
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepositoryInProject, startTestDb } from "@stubwise/db/testing";
import { mailProposalSchema } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { CHAIN_MAX_DEPTH } from "../services/mail-proposal-sources.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * DATE E FONTI delle proposte della posta (10 dic 2026,
 * `services/mail-proposal-sources.ts`):
 * - `createdAt` è la nascita della CATENA delle superate (stesso progetto),
 *   `updatedAt` l'ultima modifica vera (riproposta, azione chiusa da sola,
 *   chiusura `applied`), null se non è mai cambiata;
 * - `sources` in ordine cronologico, con le regole di privacy delle chiusure:
 *   fra thread mittente e oggetto solo a chi è sulla mail, il link solo a chi
 *   ne ha una copia;
 * - tutto derivato a lettura: una card VECCHIA (notifica senza campi nuovi)
 *   li ha lo stesso.
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let adminCookie: string;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: SESSION_SECRET, encryptionKey: Buffer.alloc(32, 7).toString("base64") });
  ({ adminCookie } = await seedUsers(app));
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
const ACTIONS = [
  { type: "create_task", args: { title: "Verificare invio mail", description: "", assigneeId: null, dueDate: null } },
  { type: "create_backlog_item", args: { title: "Mail col link", description: "" } },
];
const at = (iso: string) => new Date(iso);

/** Un progetto, Ada (la casella) e Bruno, destinatari Developer; la mail d'origine nel thread t1 di Ada. */
async function seed() {
  const [project] = await db
    .insert(projects)
    .values({ name: "Meeting Hub", slug: `mee-${randomUUID().slice(0, 6)}`, code: `M${randomUUID().slice(0, 5).toUpperCase()}`, ingestionKey: randomUUID() })
    .returning();
  const projectId = project!.id;
  const repositoryId = await seedRepositoryInProject(db, projectId);
  const ada = await createUserWithSession(app, `ada-${randomUUID()}@acme.com`);
  const bruno = await createUserWithSession(app, `bruno-${randomUUID()}@acme.com`);
  await db.update(users).set({ displayName: "Ada" }).where(eq(users.id, ada.id));
  await addMember(app, projectId, ada.id, "developer");
  await addMember(app, projectId, bruno.id, "developer");
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [box] = await db.insert(googleAccounts).values({ userId: ada.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const mail = async (o: { threadId: string; subject: string; receivedAt: Date; fromName?: string; labels?: string[]; cc?: string[] }) => {
    const [m] = await db
      .insert(emailMessages)
      .values({
        accountId: box!.id,
        gmailMessageId: randomUUID(),
        threadId: o.threadId,
        fromAddress: "elena@x.it",
        fromName: o.fromName ?? "Elena Pagani",
        subject: o.subject,
        receivedAt: o.receivedAt,
        textExcerpt: BODY_SECRET,
        rfcMessageId: `<${randomUUID()}@x>`,
        ...(o.labels ? { labels: o.labels } : {}),
        ...(o.cc ? { ccAddresses: o.cc } : {}),
      })
      .returning();
    return m!;
  };
  const proposal = async (o: { message: typeof emailMessages.$inferSelect; createdAt: Date; supersedes?: string[]; projectId?: string; status?: "proposed" | "ignored" }) => {
    const [p] = await db
      .insert(emailProposals)
      .values({
        emailMessageId: o.message.id,
        projectId: o.projectId ?? projectId,
        rfcMessageId: o.message.rfcMessageId,
        audience: "mail_recipients",
        status: o.status ?? "proposed",
        createdAt: o.createdAt,
        classification: { version: 2, summary: "Richiesta modifiche", actions: ACTIONS, ...(o.supersedes ? { supersedesProposalIds: o.supersedes } : {}) },
      })
      .returning();
    // La card VECCHIA: il jsonb della notifica non ha nessun campo nuovo.
    for (const user of [ada, bruno]) {
      const [card] = await db.insert(notifications).values({ userId: user.id, kind: "google.proposal", projectId: o.projectId ?? projectId, status: "open", event: { kind: "google.proposal", proposalId: p!.id } }).returning();
      await db.insert(emailProposalRecipients).values({ proposalId: p!.id, userId: user.id, notificationId: card!.id });
    }
    return p!;
  };
  const origin = await mail({ threadId: "t1", subject: "Meeting Hub | Richiesta Modifiche", receivedAt: at("2026-12-01T09:00:00Z") });
  return { ada, bruno, box: box!, ws: ws!, projectId, repositoryId, code: project!.code!, mail, proposal, origin };
}

const view = async (headers: { cookie: string }, id: string) => {
  const res = await app.inject({ method: "GET", url: `/api/me/mail/proposals/${id}`, headers });
  expect(res.statusCode, res.body).toBe(200);
  return mailProposalSchema.parse(res.json());
};

describe("date e fonti, derivate a lettura", () => {
  it("una risposta SENZA i campi nuovi (server di prima) si legge: updatedAt null, sources []", () => {
    const parsed = mailProposalSchema.parse({ id: randomUUID(), projectId: randomUUID(), status: "open", createdAt: "2026-12-01T09:00:00.000Z" });
    expect(parsed.updatedAt).toBeNull();
    expect(parsed.chainCreatedAt).toBeNull();
    expect(parsed.sources).toEqual([]);
  });

  it("una card VECCHIA mai cambiata: «Creata» e basta, e la mail d'origine apribile da chi ne ha la copia", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    const v = await view(s.ada.headers, p.id);
    expect(v.createdAt).toBe("2026-12-01T09:05:00.000Z");
    expect(v.chainCreatedAt).toBeNull();
    expect(v.updatedAt).toBeNull();
    expect(v.sources).toEqual([
      expect.objectContaining({
        kind: "email",
        role: "origin",
        at: "2026-12-01T09:00:00.000Z",
        from: "Elena Pagani <elena@x.it>",
        subject: "Meeting Hub | Richiesta Modifiche",
        thread: { accountId: s.box.id, threadId: "t1" },
        messageId: s.origin.id,
        actionIndices: [],
      }),
    ]);
    expect(JSON.stringify(v.sources)).not.toContain(BODY_SECRET);
    // Bruno non ha una copia: la vede (stesso thread), ma senza link.
    const b = await view(s.bruno.headers, p.id);
    expect(b.sources).toEqual([expect.objectContaining({ role: "origin", subject: "Meeting Hub | Richiesta Modifiche", thread: null, messageId: null })]);
  });

  it("azioni chiuse da sole: una fonte per mail, con le azioni; «aggiornata» = l'ultima. Fra thread solo chi è sulla mail ne vede mittente e oggetto", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    const sameThread = await s.mail({ threadId: "t1", subject: "Re: Richiesta Modifiche", receivedAt: at("2026-12-02T10:00:00Z") });
    const other = await s.mail({ threadId: "t9", subject: "Pubblicazione fatta", receivedAt: at("2026-12-03T11:00:00Z"), labels: ["SENT"] });
    const crossClosure = randomUUID();
    await db.insert(closures).values({
      id: crossClosure,
      projectId: s.projectId,
      targetKind: "email_proposal",
      targetId: p.id,
      source: "email",
      sourceRef: other.id,
      state: "applied",
      auto: true,
      previous: { status: "proposed", outcome: null, notificationIds: [] },
      decidedAt: at("2026-12-03T11:05:00Z"),
      actionIndices: [1],
      crossThread: true,
    });
    await db
      .update(emailProposals)
      .set({
        autoDone: [
          { index: 0, byEmailMessageId: sameThread.id, at: "2026-12-02T10:01:00.000Z", closureId: null, result: { kind: "task", id: randomUUID(), code: `${s.code}-35` } },
          { index: 1, byEmailMessageId: other.id, at: "2026-12-03T11:05:00.000Z", closureId: crossClosure, result: { kind: "request", id: randomUUID(), code: `${s.code}-R7` } },
        ],
      })
      .where(eq(emailProposals.id, p.id));

    const a = await view(s.ada.headers, p.id);
    expect(a.updatedAt).toBe("2026-12-03T11:05:00.000Z");
    expect(a.sources.map((x) => [x.role, x.at, x.actionIndices])).toEqual([
      ["origin", "2026-12-01T09:00:00.000Z", []],
      ["auto_done", "2026-12-02T10:00:00.000Z", [0]],
      ["auto_done", "2026-12-03T11:00:00.000Z", [1]],
    ]);
    // Ada è la casella della mail fra thread: mittente, oggetto e link.
    expect(a.sources[2]).toMatchObject({ subject: "Pubblicazione fatta", messageId: other.id, thread: { accountId: s.box.id, threadId: "t9" } });

    const b = await view(s.bruno.headers, p.id);
    // Stesso thread (Scelta 7): Bruno vede l'oggetto, senza link (non ha la copia).
    expect(b.sources[1]).toMatchObject({ role: "auto_done", subject: "Re: Richiesta Modifiche", messageId: null, thread: null });
    // Fra thread, Bruno non è sulla mail: solo la data, niente mittente, oggetto né link.
    expect(b.sources[2]).toMatchObject({ role: "auto_done", at: "2026-12-03T11:00:00.000Z", from: null, subject: null, messageId: null, thread: null, actionIndices: [1] });
    expect(JSON.stringify(b)).not.toContain("Pubblicazione fatta");
  });

  it("la catena delle superate (due passaggi): «Creata» è la più vecchia, «aggiornata» la nascita di questa; una superata di un ALTRO progetto non entra", async () => {
    const s = await seed();
    const p0 = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z"), status: "ignored" });
    const m1 = await s.mail({ threadId: "t1", subject: "Re: aggiunta", receivedAt: at("2026-12-02T09:00:00Z") });
    const p1 = await s.proposal({ message: m1, createdAt: at("2026-12-02T09:05:00Z"), supersedes: [p0.id], status: "ignored" });
    // Una proposta di un altro progetto, nominata per errore: non fa parte della catena.
    const [other] = await db.insert(projects).values({ name: "Altro", slug: `alt-${randomUUID().slice(0, 6)}`, code: `A${randomUUID().slice(0, 5).toUpperCase()}`, ingestionKey: randomUUID() }).returning();
    const mx = await s.mail({ threadId: "t1", subject: "Altro progetto", receivedAt: at("2026-11-20T09:00:00Z") });
    const px = await s.proposal({ message: mx, createdAt: at("2026-11-20T09:05:00Z"), projectId: other!.id, status: "ignored" });
    const m2 = await s.mail({ threadId: "t1", subject: "Re: Re: aggiunta", receivedAt: at("2026-12-04T09:00:00Z") });
    const p2 = await s.proposal({ message: m2, createdAt: at("2026-12-04T09:05:00Z"), supersedes: [p1.id, px.id] });

    const v = await view(s.ada.headers, p2.id);
    // «Creata» è la catena; `createdAt` resta la riga (l'ordine di «Da decidere»).
    expect(v.chainCreatedAt).toBe("2026-12-01T09:05:00.000Z");
    expect(v.createdAt).toBe("2026-12-04T09:05:00.000Z");
    expect(v.updatedAt).toBe("2026-12-04T09:05:00.000Z");
    expect(v.sources.map((x) => [x.role, x.subject])).toEqual([
      ["superseded", "Meeting Hub | Richiesta Modifiche"],
      ["superseded", "Re: aggiunta"],
      ["origin", "Re: Re: aggiunta"],
    ]);
    expect(JSON.stringify(v.sources)).not.toContain("Altro progetto");
  });

  it("l'ordine di «Da decidere» segue la riga, non la catena: una riproposta più nuova di un'altra proposta resta dopo di lei (in alto fra le recenti)", async () => {
    const s = await seed();
    const p0 = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z"), status: "ignored" });
    // Un'altra proposta, nata DOPO la prima della catena e PRIMA della riproposta.
    const mb = await s.mail({ threadId: "t5", subject: "Un'altra richiesta", receivedAt: at("2026-12-02T09:00:00Z") });
    const other = await s.proposal({ message: mb, createdAt: at("2026-12-02T09:05:00Z") });
    const m2 = await s.mail({ threadId: "t1", subject: "Re: Richiesta Modifiche", receivedAt: at("2026-12-04T09:00:00Z") });
    const p2 = await s.proposal({ message: m2, createdAt: at("2026-12-04T09:05:00Z"), supersedes: [p0.id] });
    const res = await app.inject({ method: "GET", url: "/api/me/mail/proposals?status=open", headers: s.ada.headers });
    expect(res.statusCode, res.body).toBe(200);
    const ids = (res.json() as { items: { id: string }[] }).items.map((x) => x.id);
    expect(ids).toEqual([other.id, p2.id]);
  });

  it("i rilasci: una riga `suggested` è «Sembra fatta» e non aggiorna; una `applied` è una chiusura e aggiorna", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    const [release] = await db
      .insert(releases)
      .values({ code: `${s.code}-V1`, seq: 1, projectId: s.projectId, repositoryId: s.repositoryId, prUrl: "https://example.com/pr/1", title: "Rilascio", mergeSha: "abc", mergedAt: at("2026-12-05T08:00:00Z"), viaStubwise: false })
      .returning();
    const [row] = await db
      .insert(closures)
      .values({ projectId: s.projectId, targetKind: "email_proposal", targetId: p.id, source: "release", sourceRef: release!.id, sourceCode: release!.code, state: "suggested", actionIndices: [0] })
      .returning();
    let v = await view(s.ada.headers, p.id);
    expect(v.updatedAt).toBeNull();
    expect(v.sources[1]).toMatchObject({ kind: "release", role: "seems_done", at: "2026-12-05T08:00:00.000Z", releaseId: release!.id, releaseCode: release!.code, actionIndices: [0] });

    await db
      .update(closures)
      .set({ state: "applied", auto: true, actionIndices: null, previous: { status: "proposed", outcome: null, notificationIds: [] }, decidedAt: at("2026-12-05T08:10:00Z") })
      .where(eq(closures.id, row!.id));
    await db.update(emailProposals).set({ status: "ignored", outcome: { type: "resolved_by_release" } }).where(eq(emailProposals.id, p.id));
    v = await view(s.ada.headers, p.id);
    expect(v.updatedAt).toBe("2026-12-05T08:10:00.000Z");
    expect(v.sources[1]).toMatchObject({ kind: "release", role: "closure" });
  });
});

describe("date e fonti: privacy e fonti che non si perdono (review della #203)", () => {
  const applied = (o: { projectId: string; proposalId: string; messageId: string; decidedAt: Date; actionIndices: number[] | null; crossThread: boolean; id?: string }) =>
    db.insert(closures).values({
      ...(o.id ? { id: o.id } : {}),
      projectId: o.projectId,
      targetKind: "email_proposal",
      targetId: o.proposalId,
      source: "email",
      sourceRef: o.messageId,
      state: "applied",
      auto: true,
      previous: { status: "proposed", outcome: null, notificationIds: [] },
      decidedAt: o.decidedAt,
      actionIndices: o.actionIndices,
      crossThread: o.crossThread,
    });

  it("una proposta PASSATA vista da chi non è destinatario (un Project Lead, un full admin): nessun mittente né oggetto, solo «Una mail» con la data", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    await db.update(emailProposals).set({ handedAt: new Date(), handedByUserId: s.ada.id }).where(eq(emailProposals.id, p.id));
    const lead = await createUserWithSession(app, `lead-${randomUUID()}@acme.com`);
    await addMember(app, s.projectId, lead.id, "project_lead");
    for (const headers of [lead.headers, { cookie: adminCookie }]) {
      const v = await view(headers, p.id);
      expect(v.sources).toEqual([expect.objectContaining({ role: "origin", at: "2026-12-01T09:00:00.000Z", from: null, subject: null, thread: null, messageId: null })]);
      const json = JSON.stringify(v);
      expect(json).not.toContain("Richiesta Modifiche");
      expect(json).not.toContain("elena@x.it");
      expect(json).not.toContain("Elena Pagani");
    }
  });

  it("«Sembra fatta» da una mail dello STESSO thread su una proposta passata: a un non destinatario (Project Lead, full admin) né oggetto né id; il destinatario sì", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    await db.update(emailProposals).set({ handedAt: new Date(), handedByUserId: s.ada.id }).where(eq(emailProposals.id, p.id));
    const maybe = await s.mail({ threadId: "t1", subject: "Re: forse già fatta", receivedAt: at("2026-12-02T10:00:00Z") });
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: p.id, source: "email", sourceRef: maybe.id, state: "suggested", crossThread: false });
    const lead = await createUserWithSession(app, `lead-${randomUUID()}@acme.com`);
    await addMember(app, s.projectId, lead.id, "project_lead");
    for (const headers of [lead.headers, { cookie: adminCookie }]) {
      const v = await view(headers, p.id);
      expect(v.seemsDoneBy).toMatchObject({ kind: "mail", emailMessageId: null, subject: null });
      const json = JSON.stringify(v);
      expect(json).not.toContain("forse già fatta");
      expect(json).not.toContain(maybe.id);
    }
    // Bruno è destinatario: nello stesso thread la Scelta 7 vale ancora.
    expect((await view(s.bruno.headers, p.id)).seemsDoneBy).toMatchObject({ subject: "Re: forse già fatta", emailMessageId: maybe.id });
  });

  it("la chiusura FINALE dopo una parziale (con `action_indices`, fuori da `auto_done`): entrambe le mail sono fonti", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    const first = await s.mail({ threadId: "t1", subject: "Re: fatta la prima", receivedAt: at("2026-12-02T10:00:00Z") });
    const last = await s.mail({ threadId: "t1", subject: "Re: fatta anche la seconda", receivedAt: at("2026-12-03T10:00:00Z") });
    const partialId = randomUUID();
    await applied({ id: partialId, projectId: s.projectId, proposalId: p.id, messageId: first.id, decidedAt: at("2026-12-02T10:05:00Z"), actionIndices: [0], crossThread: false });
    await db
      .update(emailProposals)
      .set({ autoDone: [{ index: 0, byEmailMessageId: first.id, at: "2026-12-02T10:05:00.000Z", closureId: partialId, result: null }] })
      .where(eq(emailProposals.id, p.id));
    await applied({ projectId: s.projectId, proposalId: p.id, messageId: last.id, decidedAt: at("2026-12-03T10:05:00Z"), actionIndices: [1], crossThread: false });
    await db.update(emailProposals).set({ status: "actioned" }).where(eq(emailProposals.id, p.id));
    const v = await view(s.ada.headers, p.id);
    expect(v.sources.map((x) => [x.role, x.subject, x.actionIndices])).toEqual([
      ["origin", "Meeting Hub | Richiesta Modifiche", []],
      ["auto_done", "Re: fatta la prima", [0]],
      ["closure", "Re: fatta anche la seconda", [1]],
    ]);
    expect(v.updatedAt).toBe("2026-12-03T10:05:00.000Z");
  });

  it("fra thread, un destinatario che è sulla mail per INDIRIZZO (cc) ma non ne ha una copia: l'oggetto sì, il link no", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    const [brunoRow] = await db.select({ email: users.email }).from(users).where(eq(users.id, s.bruno.id));
    const other = await s.mail({ threadId: "t9", subject: "Fatto, in copia Bruno", receivedAt: at("2026-12-03T11:00:00Z"), cc: [brunoRow!.email] });
    await applied({ projectId: s.projectId, proposalId: p.id, messageId: other.id, decidedAt: at("2026-12-03T11:05:00Z"), actionIndices: null, crossThread: true });
    const b = await view(s.bruno.headers, p.id);
    expect(b.sources[1]).toMatchObject({ role: "closure", subject: "Fatto, in copia Bruno", thread: null, messageId: null });
  });

  it("una chiusura della proposta intera da una mail è una fonte `closure` col mittente e il link", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z") });
    const done = await s.mail({ threadId: "t1", subject: "Re: tutto fatto", receivedAt: at("2026-12-02T10:00:00Z") });
    await applied({ projectId: s.projectId, proposalId: p.id, messageId: done.id, decidedAt: at("2026-12-02T10:05:00Z"), actionIndices: null, crossThread: false });
    const v = await view(s.ada.headers, p.id);
    expect(v.sources[1]).toMatchObject({ kind: "email", role: "closure", from: "Elena Pagani <elena@x.it>", subject: "Re: tutto fatto", messageId: done.id, thread: { accountId: s.box.id, threadId: "t1" } });
  });

  it("un «Sembra fatta» su una proposta già decisa non è una fonte", async () => {
    const s = await seed();
    const p = await s.proposal({ message: s.origin, createdAt: at("2026-12-01T09:05:00Z"), status: "ignored" });
    const maybe = await s.mail({ threadId: "t1", subject: "Re: forse fatta", receivedAt: at("2026-12-02T10:00:00Z") });
    await db.insert(closures).values({ projectId: s.projectId, targetKind: "email_proposal", targetId: p.id, source: "email", sourceRef: maybe.id, state: "suggested" });
    const v = await view(s.ada.headers, p.id);
    expect(v.sources.map((x) => x.role)).toEqual(["origin"]);
  });

  it(`la catena si ferma a CHAIN_MAX_DEPTH (${CHAIN_MAX_DEPTH}) passaggi`, async () => {
    const s = await seed();
    let previous: string | null = null;
    const ids: string[] = [];
    const base = Date.parse("2026-11-01T00:00:00Z");
    for (let i = 0; i <= CHAIN_MAX_DEPTH + 1; i++) {
      const m = await s.mail({ threadId: "t1", subject: `Passo ${i}`, receivedAt: new Date(base + i * 3_600_000) });
      const p = await s.proposal({ message: m, createdAt: new Date(base + i * 3_600_000 + 60_000), status: i <= CHAIN_MAX_DEPTH ? "ignored" : "proposed", ...(previous ? { supersedes: [previous] } : {}) });
      ids.push(p.id);
      previous = p.id;
    }
    const v = await view(s.ada.headers, ids.at(-1)!);
    // Dall'ultima (passo 21) si risale di 20: fino al passo 1, non al passo 0.
    expect(v.chainCreatedAt).toBe(new Date(base + 1 * 3_600_000 + 60_000).toISOString());
    expect(v.sources.filter((x) => x.role === "superseded")).toHaveLength(CHAIN_MAX_DEPTH);
    expect(JSON.stringify(v.sources)).not.toContain("Passo 0\"");
  });
});

