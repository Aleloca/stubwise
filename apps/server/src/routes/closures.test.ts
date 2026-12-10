import { randomBytes, randomUUID } from "node:crypto";
import {
  applyClosure,
  backlogItemRequesters,
  backlogItemTickets,
  backlogItems,
  closures,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  projectDecisions,
  projectStatuses,
  projects,
  releases,
  ticketEvents,
  tickets,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { roleInsert, seedEmailMessage, seedRepository, startTestDb } from "@stubwise/db/testing";
import { closureListResponseSchema, closureSchema, mailProposalSchema, projectRequestViewSchema, taskActivityEntryViewSchema, taskViewSchema, type Closure } from "@stubwise/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "../app.js";
import { catalogEntries, createRouteCollector } from "../mcp/catalog.js";
import { mailProposalCloseExecutor } from "@stubwise/notifications";
import { addMember, createUserWithSession, fullSessionCookie } from "../test/fixtures.js";

/**
 * Le rotte delle chiusure (`docs/plans/2026-11-30-chiusure-automatiche-design.md`
 * §2.4, §5, §6): il pubblico dell'elenco filtrato nella WHERE, la conferma che
 * scrive UNA decisione da template, le automatiche mai nel registro, «Lascia
 * aperta», «Riapri» e il suo 409 `changed_after`, e la richiesta «Fatta».
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";

type Person = { id: string; headers: { cookie: string } };

let testDb: TestDb;
let app: FastifyInstance;
let projectId: string;
let repositoryId: string;
let projectCode: string;
let releaseId: string;
let lead: Person;
let assignee: Person;
let developer: Person;
let contributor: Person;
let outsider: Person;
let seq = 0;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({ db: testDb.db, sessionSecret: SESSION_SECRET, encryptionKey: randomBytes(32).toString("base64") });
  ({ projectId, repositoryId } = await seedRepository(testDb.db));
  const [p] = await testDb.db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
  projectCode = p!.code;
  lead = await createUserWithSession(app, "lead@example.com");
  assignee = await createUserWithSession(app, "assegnataria@example.com");
  developer = await createUserWithSession(app, "sviluppatore@example.com");
  contributor = await createUserWithSession(app, "contributor@example.com");
  outsider = await createUserWithSession(app, "fuori@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, assignee.id, "developer");
  await addMember(app, projectId, developer.id, "developer");
  await addMember(app, projectId, contributor.id, "contributor");
  const [release] = await testDb.db
    .insert(releases)
    .values({ code: `${projectCode}-V1`, seq: 1, projectId, repositoryId, prUrl: "https://example.com/pr/1", title: "Rilascio", mergeSha: "abc", mergedAt: new Date(), viaStubwise: false })
    .returning({ id: releases.id });
  releaseId = release!.id;
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

async function task(opts: { assigneeId?: string | null; role?: "in_progress" | "done" } = {}) {
  seq += 1;
  const [row] = await testDb.db
    .insert(tickets)
    .values({ projectId, number: seq, title: `Task ${seq}`, type: "task", priority: "medium", source: "manual", assigneeId: opts.assigneeId ?? null, ...roleInsert(projectId, opts.role ?? "in_progress") })
    .returning({ id: tickets.id, number: tickets.number, statusId: tickets.statusId });
  return row!;
}

/** Una card «Sembra fatta» da un rilascio (il worker la scrive con `suggestClosure`; qui direttamente). */
async function suggested(
  targetKind: "task" | "request",
  targetId: string,
  source: { kind: "release" } | { kind: "email"; messageId: string } = { kind: "release" },
  crossThread = false,
) {
  const [row] = await testDb.db
    .insert(closures)
    .values({
      projectId,
      targetKind,
      targetId,
      source: source.kind,
      sourceRef: source.kind === "release" ? releaseId : source.messageId,
      sourceCode: source.kind === "release" ? `${projectCode}-V1` : null,
      state: "suggested",
      crossThread,
    })
    .returning({ id: closures.id });
  return row!.id;
}

/** Una chiusura AUTOMATICA vera, dallo scrittore unico (fonte rilascio: il percorso è lo stesso). */
async function autoClosed(ticketId: string) {
  const result = await testDb.db.transaction((tx) =>
    applyClosure(tx, { target: { kind: "task", id: ticketId, projectId }, source: { kind: "release", releaseId, code: `${projectCode}-V1` }, auto: true, actorId: null }),
  );
  if (!result.ok) throw new Error(`chiusura automatica rifiutata: ${result.reason}`);
  return result.closureId;
}

const list = async (who: Person, state: "suggested" | "applied" = "suggested"): Promise<Closure[]> => {
  const res = await app.inject({ method: "GET", url: `/api/closures?state=${state}&project=${projectId}`, headers: who.headers });
  expect(res.statusCode, res.body).toBe(200);
  return closureListResponseSchema.parse(res.json()).closures;
};
const post = (who: Person, id: string, verb: "confirm" | "dismiss" | "reopen") =>
  app.inject({ method: "POST", url: `/api/closures/${id}/${verb}`, headers: who.headers });

const familyOf = async (ticketId: string) => {
  const [row] = await testDb.db
    .select({ family: projectStatuses.family, statusId: tickets.statusId })
    .from(tickets)
    .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
    .where(eq(tickets.id, ticketId));
  return row!;
};
const closureDecisions = () =>
  testDb.db.select().from(projectDecisions).where(and(eq(projectDecisions.projectId, projectId), eq(projectDecisions.source, "closure")));

describe("GET /api/closures — il pubblico", () => {
  it("senza sessione → 401", async () => {
    expect((await app.inject({ method: "GET", url: "/api/closures" })).statusCode).toBe(401);
  });

  it("la card di una task assegnata la vede l'assegnataria col permesso; NON un Developer col permesso che non è nessuno per la voce, né il Project Lead", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id);
    const mine = (await list(assignee)).find((c) => c.id === id);
    expect(mine).toMatchObject({
      target: { kind: "task", id: t.id, code: `${projectCode}-${t.number}`, title: `Task ${t.number}` },
      reason: { source: "release", releaseId, releaseCode: `${projectCode}-V1`, excerpt: null },
      state: "suggested",
      auto: false,
      canDecide: true,
      canReopen: false,
    });
    // Il test NEGATIVO: ha `tickets.edit`, ma non è l'assegnatario né un Project Lead.
    expect((await list(developer)).map((c) => c.id)).not.toContain(id);
    // Una persona della card ha il permesso: il Project Lead non la riceve.
    expect((await list(lead)).map((c) => c.id)).not.toContain(id);
    expect((await list(outsider)).map((c) => c.id)).not.toContain(id);
  });

  it("se nessuna persona della card ha il permesso, la vedono i Project Lead (e il Developer no)", async () => {
    const unassigned = await task();
    const toContributor = await task({ assigneeId: contributor.id });
    const a = await suggested("task", unassigned.id);
    const b = await suggested("task", toContributor.id);
    const leadSees = (await list(lead)).map((c) => c.id);
    expect(leadSees).toEqual(expect.arrayContaining([a, b]));
    const developerSees = (await list(developer)).map((c) => c.id);
    expect(developerSees).not.toContain(a);
    expect(developerSees).not.toContain(b);
    // Il contributor è l'assegnatario ma non ha il permesso della voce.
    expect((await list(contributor)).map((c) => c.id)).not.toContain(b);
  });

  it("una richiesta: la vede il suo richiedente col permesso", async () => {
    const [item] = await testDb.db.insert(backlogItems).values({ projectId, title: "Export CSV", source: "manual", status: "ready" }).returning();
    await testDb.db.insert(backlogItemRequesters).values({ itemId: item!.id, userId: developer.id });
    const id = await suggested("request", item!.id);
    const seen = (await list(developer)).find((c) => c.id === id);
    expect(seen?.target).toMatchObject({ kind: "request", code: `${projectCode}-R${item!.number}`, title: "Export CSV" });
    expect((await list(assignee)).map((c) => c.id)).not.toContain(id);
  });

  it("dalla posta: chi ha la mail nella sua casella è una persona della card, e vede mittente ed estratto", async () => {
    const mail = await seedEmailMessage(testDb.db, { subject: "Fatto" });
    await addMember(app, projectId, mail.userId, "developer");
    await testDb.db.update(emailMessages).set({ fromName: "Elena", textExcerpt: "Risolto da Edo, è online." }).where(eq(emailMessages.id, mail.messageId));
    const t = await task();
    const id = await suggested("task", t.id, { kind: "email", messageId: mail.messageId });
    const res = await app.inject({ method: "GET", url: `/api/closures?project=${projectId}`, headers: { cookie: await fullSessionCookie(app, mail.userId) } });
    const seen = closureListResponseSchema.parse(res.json()).closures.find((c) => c.id === id);
    expect(seen?.reason).toMatchObject({ source: "email", fromName: "Elena", fromAddress: "cliente@acme.test", excerpt: "Risolto da Edo, è online.", releaseId: null });
    // La destinataria ha il permesso: il Project Lead non la riceve.
    expect((await list(lead)).map((c) => c.id)).not.toContain(id);
  });
});

describe("GET /api/closures — il testo di una mail di un ALTRO thread (review della PR #201, punto 2)", () => {
  /** Una mail che dice fatta la task dell'assegnataria, che NON è fra i suoi indirizzi; la casella è di un'altra persona col permesso. */
  async function mailCard(crossThread: boolean) {
    const mail = await seedEmailMessage(testDb.db, { subject: "Fatto" });
    await addMember(app, projectId, mail.userId, "developer");
    await testDb.db.update(emailMessages).set({ fromName: "Elena", textExcerpt: "Risolto da Edo, è online." }).where(eq(emailMessages.id, mail.messageId));
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id, { kind: "email", messageId: mail.messageId }, crossThread);
    return { id, owner: { id: mail.userId, headers: { cookie: await fullSessionCookie(app, mail.userId) } } };
  }

  it("fra thread: l'assegnataria vede la card ma non mittente né estratto («chiusa da una mail»); la casella sì", async () => {
    const { id, owner } = await mailCard(true);
    const seen = (await list(assignee)).find((c) => c.id === id);
    expect(seen?.reason).toMatchObject({ source: "email", fromName: null, fromAddress: null, excerpt: null });
    const own = (await list(owner)).find((c) => c.id === id);
    expect(own?.reason).toMatchObject({ fromName: "Elena", fromAddress: "cliente@acme.test", excerpt: "Risolto da Edo, è online." });
  });

  it("fra thread: anche la risposta di «Lascia aperta» (closureView) non porta il testo a chi non è sulla mail", async () => {
    const { id } = await mailCard(true);
    const res = await post(assignee, id, "dismiss");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain("Risolto da Edo");
    expect(res.body).not.toContain("cliente@acme.test");
  });

  it("stesso thread (Scelta 7): l'assegnataria che non è sulla mail vede mittente ed estratto", async () => {
    const { id } = await mailCard(false);
    const seen = (await list(assignee)).find((c) => c.id === id);
    expect(seen?.reason).toMatchObject({ fromName: "Elena", fromAddress: "cliente@acme.test", excerpt: "Risolto da Edo, è online." });
  });
});

describe("GET /api/closures — un progetto archiviato non ha pubblico", () => {
  it("nemmeno nel ripiego sui Project Lead", async () => {
    const { projectId: archivedId } = await seedRepository(testDb.db);
    await addMember(app, archivedId, lead.id, "project_lead");
    seq += 1;
    const [orphan] = await testDb.db
      .insert(tickets)
      .values({ projectId: archivedId, number: seq, title: "Senza nessuno", type: "task", priority: "medium", source: "manual", ...roleInsert(archivedId, "open") })
      .returning({ id: tickets.id });
    const [card] = await testDb.db
      .insert(closures)
      .values({ projectId: archivedId, targetKind: "task", targetId: orphan!.id, source: "release", sourceRef: releaseId, state: "suggested" })
      .returning({ id: closures.id });
    const seenBy = async () => {
      const res = await app.inject({ method: "GET", url: "/api/closures?state=suggested", headers: lead.headers });
      expect(res.statusCode, res.body).toBe(200);
      return closureListResponseSchema.parse(res.json()).closures.map((c) => c.id);
    };
    // Aperto: nessuna persona della card, la vede il Project Lead.
    expect(await seenBy()).toContain(card!.id);
    await testDb.db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, archivedId));
    expect(await seenBy()).not.toContain(card!.id);
  });
});

describe("GET /api/closures — le card di voci non più aperte spariscono da Decide", () => {
  it("una task chiusa a mano, una richiesta archiviata, una voce cancellata, una mail potata: fuori; una card viva resta", async () => {
    const live = await task({ assigneeId: assignee.id });
    const closedByHand = await task({ assigneeId: assignee.id });
    const deleted = await task({ assigneeId: assignee.id });
    const pruned = await task({ assigneeId: assignee.id });
    const [item] = await testDb.db.insert(backlogItems).values({ projectId, title: "Voce", source: "manual", status: "ready" }).returning();
    await testDb.db.insert(backlogItemRequesters).values({ itemId: item!.id, userId: assignee.id });
    const mail = await seedEmailMessage(testDb.db);
    const ids = {
      live: await suggested("task", live.id),
      closedByHand: await suggested("task", closedByHand.id),
      deleted: await suggested("task", deleted.id),
      pruned: await suggested("task", pruned.id, { kind: "email", messageId: mail.messageId }),
      request: await suggested("request", item!.id),
    };
    const before = (await list(assignee)).map((c) => c.id);
    expect(before).toEqual(expect.arrayContaining(Object.values(ids)));

    const [closedStatus] = await testDb.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, "closed"))).limit(1);
    await testDb.db.update(tickets).set({ statusId: closedStatus!.id }).where(eq(tickets.id, closedByHand.id));
    await testDb.db.delete(tickets).where(eq(tickets.id, deleted.id));
    await testDb.db.delete(emailMessages).where(eq(emailMessages.id, mail.messageId));
    await testDb.db.update(backlogItems).set({ status: "archived" }).where(eq(backlogItems.id, item!.id));

    const after = (await list(assignee)).map((c) => c.id);
    expect(after).toContain(ids.live);
    for (const gone of [ids.closedByHand, ids.deleted, ids.pruned, ids.request]) expect(after).not.toContain(gone);
  });
});

describe("GET /api/closures — il gemello del worker (closureAudience)", () => {
  it("il MITTENTE della mail fonte (anche come «Nome <indirizzo>») e chi è in copia sono persone della card", async () => {
    const mail = await seedEmailMessage(testDb.db);
    await testDb.db
      .update(emailMessages)
      .set({ fromAddress: "Sviluppatore <Sviluppatore@Example.com>", toAddresses: [], ccAddresses: ["contributor@example.com"] })
      .where(eq(emailMessages.id, mail.messageId));
    const t = await task();
    const id = await suggested("task", t.id, { kind: "email", messageId: mail.messageId });
    expect((await list(developer)).map((c) => c.id)).toContain(id);
    // In copia ma senza permesso: non la vede, e non conta per il ripiego sui Project Lead.
    expect((await list(contributor)).map((c) => c.id)).not.toContain(id);
    expect((await list(lead)).map((c) => c.id)).not.toContain(id);
  });

  it("una proposta della posta risolta da sola: in «Chiuse da sole» per i suoi destinatari (che la possono riaprire), non per gli altri, mai fra le card", async () => {
    const mail = await seedEmailMessage(testDb.db);
    const [proposal] = await testDb.db
      .insert(emailProposals)
      .values({ emailMessageId: mail.messageId, projectId, audience: "mail_recipients", status: "ignored", classification: { version: 2, summary: "s", actions: [] } })
      .returning({ id: emailProposals.id });
    await testDb.db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: lead.id });
    const [row] = await testDb.db
      .insert(closures)
      .values({ projectId, targetKind: "email_proposal", targetId: proposal!.id, source: "email", sourceRef: mail.messageId, state: "applied", auto: true, decidedAt: new Date() })
      .returning({ id: closures.id });
    const mine = (await list(lead, "applied")).find((c) => c.id === row!.id);
    expect(mine).toMatchObject({ target: { kind: "email_proposal", id: proposal!.id, code: null }, state: "applied", auto: true, canReopen: true });
    expect((await list(lead)).map((c) => c.id)).not.toContain(row!.id);
    // Il Developer ha i permessi del progetto ma non è un destinatario.
    expect((await list(developer, "applied")).map((c) => c.id)).not.toContain(row!.id);
  });
});

describe("POST /api/closures/:id/confirm", () => {
  it("chi non vede il progetto → 404, chi lo vede senza permesso → 403, e la task resta aperta", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id);
    expect((await post(outsider, id, "confirm")).statusCode).toBe(404);
    expect((await post(contributor, id, "confirm")).statusCode).toBe(403);
    expect((await post(assignee, randomUUID(), "confirm")).statusCode).toBe(404);
    expect((await familyOf(t.id)).family).not.toBe("closed");
  });

  it("chiude la task e scrive UNA decisione da template; la seconda conferma è 409 changed e non ne aggiunge", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id);
    const before = (await closureDecisions()).length;
    const res = await post(assignee, id, "confirm");
    expect(res.statusCode, res.body).toBe(200);
    expect(closureSchema.parse(res.json())).toMatchObject({ id, state: "applied", auto: false, decidedBy: assignee.id, canDecide: false, canReopen: true });
    expect((await familyOf(t.id)).family).toBe("closed");
    const rows = await closureDecisions();
    expect(rows).toHaveLength(before + 1);
    const code = `${projectCode}-${t.number}`;
    const mine = rows.find((r) => r.sourceKey === `closure:${id}`)!;
    // Il testo del template (lingua dei contenuti di default: inglese), solo codice e fonte.
    expect(mine).toMatchObject({
      ticketId: t.id,
      decidedByUserId: assignee.id,
      title: `Closed as done: ${code}`,
      decision: `Closed as done: ${code}, from release ${projectCode}-V1`,
    });
    const again = await post(assignee, id, "confirm");
    expect(again.statusCode).toBe(409);
    // La rivalidazione viene prima della card: la voce è già chiusa.
    expect(again.json()).toMatchObject({ code: "changed", reason: "task_closed" });
    expect(await closureDecisions()).toHaveLength(before + 1);
  });

  it("una voce cambiata nel frattempo (già chiusa a mano) → 409 changed col motivo, niente registro", async () => {
    const t = await task({ assigneeId: assignee.id, role: "done" });
    const id = await suggested("task", t.id);
    const before = (await closureDecisions()).length;
    const res = await post(assignee, id, "confirm");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "changed", reason: "task_closed" });
    expect(await closureDecisions()).toHaveLength(before);
    const [row] = await testDb.db.select({ state: closures.state }).from(closures).where(eq(closures.id, id));
    expect(row!.state).toBe("suggested");
  });
});

describe("le chiusure AUTOMATICHE", () => {
  it("stanno nel blocco «Chiuse da sole» e mai nel registro decisioni", async () => {
    const before = (await closureDecisions()).length;
    const t = await task({ assigneeId: assignee.id });
    const id = await autoClosed(t.id);
    const applied = (await list(assignee, "applied")).find((c) => c.id === id);
    expect(applied).toMatchObject({ state: "applied", auto: true, decidedBy: null, canReopen: true, canDecide: false });
    expect((await list(developer, "applied")).map((c) => c.id)).not.toContain(id);
    // Non è una card da decidere.
    expect((await list(assignee)).map((c) => c.id)).not.toContain(id);
    expect(await closureDecisions()).toHaveLength(before);
  });
});

describe("POST /api/closures/:id/dismiss", () => {
  it("«Lascia aperta»: la card è dismissed, la task resta aperta; una seconda volta → 409; senza permesso → 403", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id);
    expect((await post(contributor, id, "dismiss")).statusCode).toBe(403);
    const res = await post(assignee, id, "dismiss");
    expect(res.statusCode, res.body).toBe(200);
    expect(closureSchema.parse(res.json())).toMatchObject({ state: "dismissed", decidedBy: assignee.id, canDecide: false });
    expect((await familyOf(t.id)).family).not.toBe("closed");
    expect((await post(assignee, id, "dismiss")).json()).toMatchObject({ code: "not_suggested" });
    expect((await list(assignee)).map((c) => c.id)).not.toContain(id);
  });
});

describe("POST /api/closures/:id/reopen", () => {
  it("rimette lo stato di prima, anche da chi non l'avrebbe chiusa ma ha il permesso; senza registro", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await autoClosed(t.id);
    const before = (await closureDecisions()).length;
    expect((await post(contributor, id, "reopen")).statusCode).toBe(403);
    const res = await post(lead, id, "reopen");
    expect(res.statusCode, res.body).toBe(200);
    expect(closureSchema.parse(res.json())).toMatchObject({ state: "reopened", reopenedBy: lead.id, canReopen: false });
    expect((await familyOf(t.id)).statusId).toBe(t.statusId);
    expect(await closureDecisions()).toHaveLength(before);
    expect((await post(lead, id, "reopen")).json()).toMatchObject({ code: "not_applied" });
  });

  it("una voce toccata dopo la chiusura → 409 changed_after, e resta chiusa", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await autoClosed(t.id);
    await testDb.db.insert(ticketEvents).values({ ticketId: t.id, actorId: assignee.id, kind: "title_changed", payload: { from: "a", to: "b" } });
    const res = await post(assignee, id, "reopen");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "changed_after" });
    expect((await familyOf(t.id)).family).toBe("closed");
  });

  it("una card ancora da decidere → 409 not_applied; un id che non c'è → 404", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id);
    expect((await post(assignee, id, "reopen")).json()).toMatchObject({ code: "not_applied" });
    expect((await post(assignee, randomUUID(), "reopen")).statusCode).toBe(404);
  });
});

describe("«Riapri» sulla VOCE: la chiusura nella vista di task, richiesta e proposta (revisione, punto 2)", () => {
  const taskView = async (who: Person, number: number) => {
    const res = await app.inject({ method: "GET", url: `/api/tasks/by-code/${projectCode}-${number}`, headers: who.headers });
    expect(res.statusCode, res.body).toBe(200);
    return taskViewSchema.parse(res.json());
  };

  it("task chiusa da sola: la vista porta la chiusura, `canReopen` dal permesso; dopo «Riapri» non c'è più", async () => {
    const t = await task({ assigneeId: assignee.id });
    expect((await taskView(assignee, t.number)).closure).toBeUndefined();
    const id = await autoClosed(t.id);
    expect((await taskView(assignee, t.number)).closure).toMatchObject({ id, canReopen: true, source: "release", auto: true });
    // Un Viewer la vede ma non ha `tickets.edit`: niente «Riapri».
    const viewer = await createUserWithSession(app, `viewer-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, projectId, viewer.id, "viewer");
    expect((await taskView(viewer, t.number)).closure).toMatchObject({ id, canReopen: false });
    expect((await post(assignee, id, "reopen")).statusCode).toBe(200);
    expect((await taskView(assignee, t.number)).closure).toBeUndefined();
  });

  it("task chiusa da una persona e più vecchia di 7 giorni: fuori da «Chiuse da sole», ma «Riapri» resta sulla task", async () => {
    const t = await task({ assigneeId: assignee.id });
    const card = await suggested("task", t.id);
    expect((await post(assignee, card, "confirm")).statusCode).toBe(200);
    await testDb.db.update(closures).set({ decidedAt: new Date(Date.now() - 10 * 86_400_000) }).where(eq(closures.id, card));
    expect((await list(assignee, "applied")).map((c) => c.id)).not.toContain(card);
    expect((await taskView(assignee, t.number)).closure).toMatchObject({ id: card, canReopen: true, auto: false });
  });

  it("una task chiusa a mano dopo una riapertura non porta la vecchia chiusura", async () => {
    const t = await task({ assigneeId: assignee.id, role: "done" });
    expect((await taskView(assignee, t.number)).closure).toBeUndefined();
  });

  it("richiesta archiviata da una chiusura: la vista la porta (`backlog.edit`); riaperta, no", async () => {
    const [item] = await testDb.db.insert(backlogItems).values({ projectId, title: "Da chiudere", source: "manual", status: "ready" }).returning({ id: backlogItems.id });
    const applied = await testDb.db.transaction((tx) =>
      applyClosure(tx, { target: { kind: "request", id: item!.id, projectId }, source: { kind: "release", releaseId }, auto: false, actorId: lead.id }),
    );
    const closureId = (applied as { closureId: string }).closureId;
    const read = async (who: Person) => {
      const res = await app.inject({ method: "GET", url: `/api/requests/${item!.id}`, headers: who.headers });
      expect(res.statusCode, res.body).toBe(200);
      return projectRequestViewSchema.parse(res.json());
    };
    expect((await read(lead)).closure).toMatchObject({ id: closureId, canReopen: true, auto: false, source: "release" });
    expect((await post(lead, closureId, "reopen")).statusCode).toBe(200);
    expect((await read(lead)).closure).toBeUndefined();
  });

  it("proposta risolta da una mail: il destinatario la vede con «Riapri», e riaprirla la rimette da decidere", async () => {
    const mail = await seedEmailMessage(testDb.db);
    await addMember(app, projectId, mail.userId, "developer");
    const who = { id: mail.userId, headers: { cookie: await fullSessionCookie(app, mail.userId) } };
    const [proposal] = await testDb.db
      .insert(emailProposals)
      .values({
        emailMessageId: mail.messageId,
        projectId,
        audience: "mail_recipients",
        status: "ignored",
        outcome: { type: "resolved_by_message", byEmailMessageId: mail.messageId },
        classification: { version: 2, summary: "s", actions: [] },
      })
      .returning({ id: emailProposals.id });
    await testDb.db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: mail.userId });
    const [row] = await testDb.db
      .insert(closures)
      .values({
        projectId,
        targetKind: "email_proposal",
        targetId: proposal!.id,
        source: "email",
        sourceRef: mail.messageId,
        state: "applied",
        auto: true,
        decidedAt: new Date(),
        previous: { status: "proposed", outcome: null, notificationIds: [] },
      })
      .returning({ id: closures.id });
    const read = async () => {
      const res = await app.inject({ method: "GET", url: `/api/me/mail/proposals/${proposal!.id}`, headers: who.headers });
      expect(res.statusCode, res.body).toBe(200);
      return mailProposalSchema.parse(res.json());
    };
    expect((await read()).closure).toMatchObject({ id: row!.id, canReopen: true, source: "email", auto: true });
    expect((await post(who, row!.id, "reopen")).statusCode).toBe(200);
    const after = await read();
    expect(after.closure).toBeUndefined();
    expect(after.status).toBe("open");
  });
});

describe("una proposta che una mail dice fatta ESEGUE le sue azioni (3 dic 2026)", () => {
  it("la card dice «chiusa da sola» coi risultati; «Chiuse da sole» porta la task nata chiusa (con «Riapri»), non la proposta; la vista della task porta la chiusura", async () => {
    // Gli altri test inseriscono task con numeri scritti a mano: il contatore va oltre.
    await testDb.db.update(projects).set({ nextTicketNumber: 5000 }).where(eq(projects.id, projectId));
    const mail = await seedEmailMessage(testDb.db, { subject: "Hotel" });
    await addMember(app, projectId, mail.userId, "developer");
    const who = { id: mail.userId, headers: { cookie: await fullSessionCookie(app, mail.userId) } };
    const [first] = await testDb.db.select().from(emailMessages).where(eq(emailMessages.id, mail.messageId));
    const [reply] = await testDb.db
      .insert(emailMessages)
      .values({ accountId: mail.accountId, gmailMessageId: randomUUID(), threadId: first!.threadId, fromAddress: "cliente@acme.test", subject: "Re: Hotel", receivedAt: new Date() })
      .returning({ id: emailMessages.id });
    const [proposal] = await testDb.db
      .insert(emailProposals)
      .values({
        emailMessageId: mail.messageId,
        projectId,
        audience: "mail_recipients",
        status: "proposed",
        classification: { version: 2, summary: "s", actions: [{ type: "create_task", args: { title: "Spostare l'hotel" } }] },
      })
      .returning({ id: emailProposals.id });
    await testDb.db.insert(emailProposalRecipients).values({ proposalId: proposal!.id, userId: mail.userId });

    const applied = await testDb.db.transaction((tx) =>
      applyClosure(tx, {
        target: { kind: "email_proposal", id: proposal!.id, projectId },
        source: { kind: "email", emailMessageId: reply!.id },
        auto: true,
        actorId: null,
        executeProposal: mailProposalCloseExecutor("it"),
      }),
    );
    expect(applied).toMatchObject({ ok: true, execution: { executed: true, bornClosed: 1 } });

    const res = await app.inject({ method: "GET", url: `/api/me/mail/proposals/${proposal!.id}`, headers: who.headers });
    expect(res.statusCode, res.body).toBe(200);
    const card = mailProposalSchema.parse(res.json());
    expect(card).toMatchObject({ status: "confirmed", alreadyDone: true, closedByMessage: true, decidedBy: null });
    expect(card.closure).toBeUndefined();
    const taskId = card.results[0]!.id;
    const number = Number(card.results[0]!.code!.split("-").pop());

    const home = await list(who, "applied");
    expect(home.map((c) => c.target.kind)).not.toContain("email_proposal");
    const born = home.find((c) => c.target.id === taskId);
    expect(born).toMatchObject({ target: { kind: "task" }, auto: true, canReopen: true });

    const view = await app.inject({ method: "GET", url: `/api/tasks/by-code/${projectCode}-${number}`, headers: who.headers });
    expect(view.statusCode, view.body).toBe(200);
    expect(taskViewSchema.parse(view.json()).closure).toMatchObject({ id: born!.id, canReopen: true, auto: true, source: "email" });
    expect((await post(who, born!.id, "reopen")).statusCode).toBe(200);
    expect((await familyOf(taskId)).family).toBe("todo");
  });
});

describe("la storia della task (GET /api/tasks/:id/activity) dice il motivo", () => {
  const statusEntries = async (who: Person, ticketId: string) => {
    const res = await app.inject({ method: "GET", url: `/api/tasks/${ticketId}/activity`, headers: who.headers });
    expect(res.statusCode, res.body).toBe(200);
    return z
      .array(taskActivityEntryViewSchema)
      .parse(res.json())
      .filter((e) => e.field === "status");
  };

  it("una chiusura automatica da un rilascio porta fonte, auto e codice; «Riapri» è un reopened con chi ha riaperto", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await autoClosed(t.id);
    const [closed] = await statusEntries(assignee, t.id);
    expect(closed).toMatchObject({ authorId: null, closure: { closureId: id, action: "closed", source: "release", auto: true, releaseCode: `${projectCode}-V1` } });
    expect((await post(assignee, id, "reopen")).statusCode).toBe(200);
    const entries = await statusEntries(assignee, t.id);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ authorId: assignee.id, closure: { closureId: id, action: "reopened", source: "release", auto: true } });
  });

  it("una chiusura confermata da una persona: auto falso, con chi l'ha decisa; un cambio di stato a mano non ha il campo", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await suggested("task", t.id);
    const res = await post(assignee, id, "confirm");
    expect(res.statusCode, res.body).toBe(200);
    const [closed] = await statusEntries(assignee, t.id);
    expect(closed).toMatchObject({ authorId: assignee.id, closure: { closureId: id, action: "closed", source: "release", auto: false, releaseCode: `${projectCode}-V1` } });
    await testDb.db.insert(ticketEvents).values({ ticketId: t.id, actorId: assignee.id, kind: "status_changed", payload: { from: "done", to: "in_progress" } });
    const manual = (await statusEntries(assignee, t.id)).at(-1)!;
    expect(manual.closure).toBeUndefined();
  });
});

describe("la fonte `backfill` (il controllo delle voci aperte, 30 nov 2026)", () => {
  /** Una card del backfill: nessuna riga a cui puntare, la prova come CODICE in `source_code`. */
  async function backfillCard(targetKind: "task" | "request", targetId: string, evidence: string | null = "commit:abc1234") {
    const [row] = await testDb.db
      .insert(closures)
      .values({ projectId, targetKind, targetId, source: "backfill", sourceRef: null, sourceCode: evidence, state: "suggested" })
      .returning({ id: closures.id });
    return row!.id;
  }

  it("la card sta in Decide con la prova come codice, il suo tipo e lo sha (e niente mail o rilascio), finché la voce è aperta", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await backfillCard("task", t.id);
    const card = (await list(assignee)).find((c) => c.id === id);
    expect(card).toMatchObject({
      reason: { source: "backfill", evidence: "commit:abc1234", evidenceKind: "commit", evidenceSha: "abc1234", releaseId: null, releaseCode: null, fromAddress: null, excerpt: null },
      canDecide: true,
    });
    // Un codice ignoto (una riga di prima, un valore nuovo): il grezzo resta, il tipo no.
    const odd = await task({ assigneeId: assignee.id });
    const oddId = await backfillCard("task", odd.id, "qualcosa di nuovo");
    expect((await list(assignee)).find((c) => c.id === oddId)).toMatchObject({ reason: { evidence: "qualcosa di nuovo", evidenceKind: null, evidenceSha: null } });
    await testDb.db.update(tickets).set(roleInsert(projectId, "done")).where(eq(tickets.id, t.id));
    expect((await list(assignee)).some((c) => c.id === id)).toBe(false);
  });

  it("«Chiudi»: la task si chiude e la decisione dice la fonte dal template; la storia porta fonte ed evidenza", async () => {
    const t = await task({ assigneeId: assignee.id });
    const id = await backfillCard("task", t.id, "other_thread");
    const res = await post(assignee, id, "confirm");
    expect(res.statusCode, res.body).toBe(200);
    expect(closureSchema.parse(res.json())).toMatchObject({ state: "applied", auto: false, reason: { source: "backfill", evidence: "other_thread", evidenceKind: "other_thread", evidenceSha: null } });
    expect((await familyOf(t.id)).family).toBe("closed");
    const mine = (await closureDecisions()).find((r) => r.sourceKey === `closure:${id}`)!;
    expect(mine.decision).toBe(`Closed as done: ${projectCode}-${t.number}, from the open items check (an email from another thread)`);
    const activity = await app.inject({ method: "GET", url: `/api/tasks/${t.id}/activity`, headers: assignee.headers });
    const closed = z.array(taskActivityEntryViewSchema).parse(activity.json()).find((e) => e.field === "status");
    expect(closed).toMatchObject({ closure: { closureId: id, action: "closed", source: "backfill", auto: false, releaseCode: null, evidence: "other_thread", evidenceKind: "other_thread", evidenceSha: null } });
    // «Riapri» sulla voce stessa porta la fonte nuova.
    const view = await app.inject({ method: "GET", url: `/api/tasks/by-code/${projectCode}-${t.number}`, headers: assignee.headers });
    expect(view.statusCode, view.body).toBe(200);
    expect(taskViewSchema.parse(view.json()).closure).toMatchObject({ id, source: "backfill", canReopen: true });
  });

  it("un client vecchio senza `evidence` nella risposta parsa comunque (il campo nasce col default)", () => {
    const parsed = closureSchema.parse({
      id: randomUUID(),
      projectId: randomUUID(),
      target: { kind: "task", id: randomUUID(), title: "x" },
      reason: { source: "release" },
      state: "suggested",
      createdAt: new Date().toISOString(),
    });
    expect(parsed.reason.evidence).toBeNull();
    expect(parsed.reason.evidenceKind).toBeNull();
    expect(parsed.reason.evidenceSha).toBeNull();
  });
});

describe("la richiesta «Fatta» (done, derivato a lettura)", () => {
  async function requests(): Promise<{ id: string; done: boolean }[]> {
    const res = await app.inject({ method: "GET", url: `/api/requests?projectId=${projectId}`, headers: lead.headers });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as unknown;
    const rows = (Array.isArray(body) ? body : (body as { requests: unknown[] }).requests) as Record<string, unknown>[];
    return rows.map((r) => ({ id: r.id as string, done: projectRequestViewSchema.shape.done.parse(r.done) }));
  }

  it("convertita con tutte le task chiuse → sì; con una task aperta → no; archiviata da una chiusura → sì, finché non si riapre", async () => {
    const make = async (status: "converted" | "ready") =>
      (await testDb.db.insert(backlogItems).values({ projectId, title: "Voce", source: "manual", status }).returning({ id: backlogItems.id }))[0]!.id;
    const allClosed = await make("converted");
    const oneOpen = await make("converted");
    const closedTask = await task({ role: "done" });
    const openTask = await task();
    await testDb.db.insert(backlogItemTickets).values([
      { itemId: allClosed, ticketId: closedTask.id, role: "converted_to" },
      { itemId: oneOpen, ticketId: closedTask.id, role: "converted_to" },
      { itemId: oneOpen, ticketId: openTask.id, role: "converted_to" },
    ]);
    const archived = await make("ready");
    const applied = await testDb.db.transaction((tx) =>
      applyClosure(tx, { target: { kind: "request", id: archived, projectId }, source: { kind: "release", releaseId }, auto: true, actorId: null }),
    );
    expect(applied.ok).toBe(true);

    let done = new Map((await requests()).map((r) => [r.id, r.done]));
    expect(done.get(allClosed)).toBe(true);
    expect(done.get(oneOpen)).toBe(false);
    expect(done.get(archived)).toBe(true);

    const res = await post(lead, (applied as { closureId: string }).closureId, "reopen");
    expect(res.statusCode, res.body).toBe(200);
    done = new Map((await requests()).map((r) => [r.id, r.done]));
    expect(done.get(archived)).toBe(false);
  });
});

describe("parità MCP", () => {
  it("le quattro rotte sono azioni del catalogo, con access e mcp dichiarati", async () => {
    const collector = createRouteCollector();
    const probe = buildApp({ onRoute: collector.hook });
    await probe.ready();
    await probe.close();
    const entries = catalogEntries(collector.routes()).filter((e) => e.action.startsWith("closures."));
    expect(entries.map((e) => [e.action, e.effect]).sort()).toEqual([
      ["closures.confirm", "write"],
      ["closures.dismiss", "write"],
      ["closures.list", "read"],
      ["closures.reopen", "write"],
    ]);
  });
});
