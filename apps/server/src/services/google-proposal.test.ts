import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  backlogItems,
  backlogJobs,
  calendarEvents,
  comments,
  emailMessages,
  emailProposals,
  googleAccounts,
  googleWorkspaces,
  milestones,
  notificationDeliveries,
  notifications,
  projectDecisions,
  projectMembers,
  roles,
  ticketEvents,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, startTestDb } from "@stubwise/db/testing";
import type { GoogleProposalAction, GoogleProposalEvent } from "@stubwise/notifications";
import type { Actor } from "./jobs.js";
import { answerGoogleProposal, handGoogleProposal } from "./google-proposal.js";

/**
 * Test di `answerGoogleProposal` (fase 6, Task 11; fase 6b, Task 6): per
 * ciascuna azione del calendario, claim → mutazione → stato della riga
 * sorgente, più le guardie d'ingresso e i due errori (`target_gone`,
 * `action_failed`). Dal 29 nov 2026 le card della POSTA non si decidono più
 * (gruppo «le card della POSTA non si decidono più»): i casi che le
 * esercitavano sono usciti con la classificazione di prima. Segue lo stesso
 * stile di `pulse.test.ts` — Postgres reale via testcontainers, perché quello
 * che conta è un claim guardato e una transazione, cose che un fake `Db` non
 * saprebbe raccontare.
 *
 * Le fixture di posta restano per quel gruppo: `seedEmailProposalRow` crea un
 * figlio `email_proposals` (fase 6b), e `seedProposal` per `source: "email"`
 * lega la notifica al FIGLIO.
 */

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
}, 120_000);

afterEach(async () => {
  await db.delete(notificationDeliveries);
  await db.delete(notifications);
  await db.delete(ticketEvents);
  await db.delete(comments);
  await db.delete(projectDecisions);
  await db.delete(milestones);
  await db.delete(backlogJobs);
  await db.delete(backlogItems);
  await db.delete(tickets);
  await db.delete(calendarEvents);
  await db.delete(emailProposals);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
});

afterAll(async () => {
  await testDb.stop();
});

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

/** Un proprietario di casella: utente + workspace + account Google, per un progetto dato. */
async function seedOwner(): Promise<{ owner: Actor; projectId: string; accountId: string; mailboxEmail: string }> {
  const [user] = await db
    .insert(users)
    .values({ email: `owner-${randomUUID()}@acme.test`, passwordHash: "x", role: "member" })
    .returning({ id: users.id, role: users.role });
  const [workspace] = await db
    .insert(googleWorkspaces)
    .values({ name: "Acme", domains: ["acme.test"], clientId: "client-id", clientSecretEncrypted: "blob" })
    .returning({ id: googleWorkspaces.id });
  const mailboxEmail = `mailbox-${randomUUID()}@acme.test`;
  const [account] = await db
    .insert(googleAccounts)
    .values({
      userId: user!.id,
      workspaceId: workspace!.id,
      email: mailboxEmail,
      googleSub: `sub-${randomUUID()}`,
      refreshTokenEncrypted: "blob",
    })
    .returning({ id: googleAccounts.id });
  currentOwnerId = user!.id;
  const { projectId } = await seedProject();
  return { owner: { id: user!.id, role: user!.role }, projectId, accountId: account!.id, mailboxEmail };
}

/**
 * Il proprietario dell'ultima casella creata: ogni progetto che il test crea
 * dopo lo ha fra i membri come `Legacy Member`, come dopo la conversione (un
 * `member` di oggi diventa membro di TUTTI i progetti). Fase permessi:
 * confermare chiede il permesso nel progetto, e questi test esercitano il
 * comportamento di chi quel permesso ce l'ha; chi non ce l'ha ha il suo
 * gruppo («proposta verso un progetto in cui non si può decidere»).
 */
let currentOwnerId: string | null = null;

/** Un progetto nuovo; il proprietario corrente ne è `Legacy Member` (vedi sopra). */
async function seedProject(): Promise<{ projectId: string }> {
  const { projectId } = await seedRepository(db);
  if (currentOwnerId) await joinProject(currentOwnerId, projectId, "legacy_member");
  return { projectId };
}

/** Rende `userId` membro di `projectId` col ruolo preset di progetto `presetKey`. */
async function joinProject(userId: string, projectId: string, presetKey: string): Promise<void> {
  const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, presetKey));
  if (!role) throw new Error(`preset ${presetKey} assente`);
  await db.insert(projectMembers).values({ userId, projectId, roleId: role.id });
}

/** Un secondo utente, non proprietario di nessuna casella: per il test 404. */
async function seedOther(): Promise<Actor> {
  const [user] = await db
    .insert(users)
    .values({ email: `other-${randomUUID()}@acme.test`, passwordHash: "x", role: "admin" })
    .returning({ id: users.id, role: users.role });
  return { id: user!.id, role: user!.role };
}

/** Riga `email_messages` `proposed`, per l'account dato. */
async function seedEmailRow(accountId: string, projectId: string): Promise<{ id: string; gmailMessageId: string; threadId: string }> {
  const gmailMessageId = `m-${randomUUID()}`;
  const threadId = `t-${randomUUID()}`;
  const [row] = await db
    .insert(emailMessages)
    .values({
      accountId,
      gmailMessageId,
      threadId,
      fromAddress: "laura@cliente.test",
      fromName: "Laura",
      subject: "Rinviamo il rilascio?",
      receivedAt: new Date("2026-09-07T08:14:00.000Z"),
      projectId,
      status: "proposed",
    })
    .returning({ id: emailMessages.id });
  return { id: row!.id, gmailMessageId, threadId };
}

/**
 * Riga FIGLIA `email_proposals`, fase 6b: la proposta di QUEL messaggio per
 * QUEL progetto — quella che `answerGoogleProposal` chiude ora, mai il
 * padre. `classification` è un placeholder minimo (NOT NULL sulla tabella,
 * ma il suo contenuto non entra nel dispatch: le AZIONI vivono nell'evento
 * della notifica, non qui).
 */
async function seedEmailProposalRow(
  emailMessageId: string,
  projectId: string,
  overrides: Partial<{ status: "classified" | "proposed" | "actioned" | "ignored" | "failed" }> = {},
): Promise<{ id: string }> {
  const [row] = await db
    .insert(emailProposals)
    .values({
      emailMessageId,
      projectId,
      status: overrides.status ?? "classified",
      classification: { summary: "test", proposals: [], recommendedIndex: 0 },
    })
    .returning({ id: emailProposals.id });
  return { id: row!.id };
}

/** Riga `calendar_events` pronta per una proposta di milestone. */
async function seedCalendarRow(accountId: string, projectId: string): Promise<{ id: string; googleEventId: string }> {
  const googleEventId = `e-${randomUUID()}`;
  const [row] = await db
    .insert(calendarEvents)
    .values({
      accountId,
      googleEventId,
      title: "Demo col cliente",
      startsAt: new Date("2026-09-20T10:00:00.000Z"),
      status: "confirmed",
      projectId,
      fingerprint: "2026-09-20 demo col cliente",
    })
    .returning({ id: calendarEvents.id });
  return { id: row!.id, googleEventId };
}

/** Un evento `google.proposal` realistico, con le opzioni/azioni date. */
function proposalEvent(
  proposalId: string,
  source: "email" | "calendar",
  options: { label: string }[],
  actions: GoogleProposalAction[],
): GoogleProposalEvent {
  return {
    kind: "google.proposal",
    proposalId,
    source,
    messageUrl: "https://mail.google.com/mail/u/x/#all/t",
    signal: "request",
    from: "Laura <laura@cliente.test>",
    subject: "Rinviamo il rilascio?",
    question: "Laura scrive a proposito di «Rinviamo il rilascio?». Come diamo seguito?",
    options,
    actions,
    recommendedIndex: 0,
    allowFreeText: false,
  };
}

/**
 * Pubblica una notifica `google.proposal` per il proprietario, GIÀ legata
 * alla riga sorgente data (come fa `publishProposal` nella stessa
 * transazione, Task 10) — qui in due passi separati perché il test compone
 * le azioni a mano, senza passare dal builder del worker.
 *
 * Fase 6b: per `source: "email"`, `sourceId` è ormai l'id del FIGLIO
 * (`email_proposals.id`, da `seedEmailProposalRow`) — è lì che vive
 * `proposal_notification_id`, mai più su `email_messages`.
 *
 * Fase 6c (Task 5): `source: "email_triage"` è un TERZO caso — la proposta di
 * SMISTAMENTO, che lega la notifica DIRETTAMENTE al PADRE
 * (`email_messages.proposal_notification_id`, `sourceId` = `email_messages.id`).
 * `event.source` (il campo DENTRO l'evento, che `buildTriageProposalEvent`
 * scrive sempre `"email"` — nasce comunque da un'email) resta `"email"` anche
 * qui: è un concetto diverso da QUALE tabella il test lega alla notifica.
 */
async function seedProposal(args: {
  ownerId: string;
  sourceId: string;
  source: "email" | "calendar" | "email_triage";
  actions: GoogleProposalAction[];
  options?: { label: string }[];
  status?: "open" | "handled" | "snoozed";
  /** Il `source` scritto DENTRO l'evento, se diverso da quello di default (vedi sopra). */
  eventSource?: string;
}): Promise<{ notificationId: string; proposalId: string }> {
  const proposalId = randomUUID();
  const options = args.options ?? args.actions.map((a) => ({ label: a.type }));
  const status = args.status ?? "open";
  const eventSource = args.eventSource ?? (args.source === "calendar" ? "calendar" : "email");
  const [row] = await db
    .insert(notifications)
    .values({
      userId: args.ownerId,
      kind: "google.proposal",
      status,
      handledAt: status === "handled" ? new Date() : null,
      event: {
        ...(proposalEvent(proposalId, "email", options, args.actions) as unknown as Record<string, unknown>),
        source: eventSource,
      },
    })
    .returning({ id: notifications.id });
  if (args.source === "email") {
    await db
      .update(emailProposals)
      .set({ proposalNotificationId: row!.id })
      .where(eq(emailProposals.id, args.sourceId));
  } else if (args.source === "email_triage") {
    await db
      .update(emailMessages)
      .set({ proposalNotificationId: row!.id })
      .where(eq(emailMessages.id, args.sourceId));
  } else {
    await db
      .update(calendarEvents)
      .set({ proposalNotificationId: row!.id })
      .where(eq(calendarEvents.id, args.sourceId));
  }
  return { notificationId: row!.id, proposalId };
}

/**
 * Una card `google.proposal` del CALENDARIO, aperta, per un proprietario
 * nuovo: le sole card di proposta che si decidono ancora dal 29 nov 2026.
 * `actions` può dipendere dal progetto del proprietario.
 */
async function seedCalendarCard(
  actions: GoogleProposalAction[] | ((projectId: string) => GoogleProposalAction[]),
  options?: { label: string }[],
) {
  const { owner, projectId, accountId } = await seedOwner();
  const event = await seedCalendarRow(accountId, projectId);
  const { notificationId, proposalId } = await seedProposal({
    ownerId: owner.id,
    sourceId: event.id,
    source: "calendar",
    actions: typeof actions === "function" ? actions(projectId) : actions,
    ...(options ? { options } : {}),
  });
  return { owner, projectId, accountId, event, notificationId, proposalId };
}

/**
 * Riga `email_messages` «da smistare» (fase 6c): nessun `projectId`, nessuna
 * riga `email_proposals` figlia — esattamente ciò che `writeClassification`
 * produce quando nessun progetto è attribuibile. `status: "classified"` come
 * lo lascia la classificazione, PRIMA che il poller pubblichi la proposta.
 */
async function seedTriageEmailRow(
  accountId: string,
  overrides: Partial<typeof emailMessages.$inferInsert> = {},
): Promise<{ id: string; gmailMessageId: string; threadId: string }> {
  const gmailMessageId = `m-${randomUUID()}`;
  const threadId = `t-${randomUUID()}`;
  const [row] = await db
    .insert(emailMessages)
    .values({
      accountId,
      gmailMessageId,
      threadId,
      fromAddress: "laura@cliente.test",
      fromName: "Laura",
      subject: "Serve una mano",
      receivedAt: new Date("2026-09-07T08:14:00.000Z"),
      status: "classified",
      signal: "request",
      classification: { triage: true, signal: "request", summary: "s", suggestedProjectIds: [] },
      ...overrides,
    })
    .returning({ id: emailMessages.id, gmailMessageId: emailMessages.gmailMessageId, threadId: emailMessages.threadId });
  return row!;
}

async function readNotification(id: string) {
  const [row] = await db.select().from(notifications).where(eq(notifications.id, id));
  return row;
}

async function readEmailMessage(id: string) {
  const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, id));
  return row;
}

async function readEmailProposal(id: string) {
  const [row] = await db.select().from(emailProposals).where(eq(emailProposals.id, id));
  return row;
}

async function readCalendarEvent(id: string) {
  const [row] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id));
  return row;
}

// ---------------------------------------------------------------------------
// Guardie d'ingresso
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — guardie d'ingresso", () => {
  it("notifica inesistente → not_found", async () => {
    const { owner } = await seedOwner();
    const result = await answerGoogleProposal(db, {
      notificationId: randomUUID(),
      actor: owner,
      optionIndex: 0,
    });
    expect(result).toEqual({ ok: false, error: "not_found" });
  });

  it("notifica di un altro kind → not_found (il servizio è solo di google.proposal)", async () => {
    const { owner } = await seedOwner();
    const [row] = await db
      .insert(notifications)
      .values({ userId: owner.id, kind: "job.failed", status: "open", event: { kind: "job.failed" } })
      .returning({ id: notifications.id });
    const result = await answerGoogleProposal(db, { notificationId: row!.id, actor: owner, optionIndex: 0 });
    expect(result).toEqual({ ok: false, error: "not_found" });
  });

  it("utente diverso dal proprietario (admin incluso) → not_found, mai forbidden", async () => {
    const { owner, event, notificationId } = await seedCalendarCard([{ type: "ignore" }]);
    const other = await seedOther();

    const result = await answerGoogleProposal(db, { notificationId, actor: other, optionIndex: 0 });
    expect(result).toEqual({ ok: false, error: "not_found" });
    // Nessun claim è avvenuto: la riga resta aperta per il vero proprietario.
    expect((await readNotification(notificationId))!.status).toBe("open");
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
    expect(owner.id).not.toBe(other.id);
  });

  it("indice fuori range → invalid_answer, niente claim", async () => {
    const { owner, event, notificationId } = await seedCalendarCard([{ type: "ignore" }]);

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 5 });
    expect(result).toEqual({ ok: false, error: "invalid_answer" });
    expect((await readNotification(notificationId))!.status).toBe("open");
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
  });

  it("indice assente → invalid_answer", async () => {
    const { owner, notificationId } = await seedCalendarCard([{ type: "ignore" }]);

    const result = await answerGoogleProposal(db, { notificationId, actor: owner });
    expect(result).toEqual({ ok: false, error: "invalid_answer" });
  });

  it("riga già gestita → already_handled con chi l'ha gestita", async () => {
    const { owner, notificationId } = await seedCalendarCard([{ type: "ignore" }]);
    await db
      .update(notifications)
      .set({ status: "handled", handledAt: new Date(), handledByUserId: owner.id })
      .where(eq(notifications.id, notificationId));

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result).toEqual({
      ok: false,
      error: "already_handled",
      handledBy: expect.objectContaining({ id: owner.id }),
    });
  });

  it("claim perso fra il pre-check e il claim → already_handled (corsa simulata)", async () => {
    const { owner, event, notificationId } = await seedCalendarCard([{ type: "ignore" }]);
    // La riga passa aperta il pre-check; qualcun altro (un secondo tab) la
    // chiude fra il pre-check e il claim vero e proprio non è simulabile senza
    // un secondo processo — qui si verifica lo stesso ESITO chiudendo la riga
    // subito prima della chiamata: il claim (guardato su `status <> handled`)
    // non trova nulla da chiudere.
    await db
      .update(notifications)
      .set({ status: "handled", handledAt: new Date(), handledByUserId: owner.id })
      .where(eq(notifications.id, notificationId));

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("already_handled");
    // Niente dispatch: l'esito dell'evento resta da scrivere.
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
  });

  it("`projectId` su un'ALTRA azione è RIFIUTATO, non ignorato", async () => {
    const { owner, event, notificationId } = await seedCalendarCard([{ type: "ignore" }]);
    const { projectId: other } = await seedProject();

    const result = await answerGoogleProposal(db, {
      notificationId,
      actor: owner,
      optionIndex: 0,
      projectId: other,
    });
    // Ignorarlo ne farebbe una porta di servizio che il prossimo che passa usa
    // «tanto c'è» (design §3.1bis, condizione 2).
    expect(result).toEqual({ ok: false, error: "invalid_answer" });
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
    expect((await readNotification(notificationId))!.status).toBe("open");
  });

  it("`reassign_project` non è eseguibile su una proposta di CALENDARIO", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    const { projectId: other } = await seedProject();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "reassign_project" }],
    });

    const result = await answerGoogleProposal(db, {
      notificationId,
      actor: owner,
      optionIndex: 0,
      projectId: other,
    });
    expect(result).toEqual({ ok: false, error: "proposal_stale" });
    // Si esce PRIMA del claim: l'evento non è stato toccato e la notifica
    // resta aperta.
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Le card della POSTA non si decidono più (29 nov 2026)
// ---------------------------------------------------------------------------

/**
 * Revisione della #164: la classificazione di prima della posta è uscita il
 * 29 nov 2026 (la 0249 ne ha chiuse scadute le proposte aperte). Una card
 * `google.proposal` con `source` di POSTA (`email`, `email_triage`) rimasta
 * aperta — un client vecchio, una corsa con la migrazione — non si conferma,
 * non si ignora e non si passa: `already_handled`, e nessuna riga cambia.
 * Il calendario per casella risponde come sempre (ultimo caso, per contrasto).
 */
describe("answerGoogleProposal / handGoogleProposal — le card della POSTA non si decidono più", () => {
  /** Una card di posta FIGLIA e una di SMISTAMENTO, aperte, con le loro righe. */
  async function seedMailCards() {
    const { owner, projectId, accountId } = await seedOwner();
    const email = await seedEmailRow(accountId, projectId);
    const child = await seedEmailProposalRow(email.id, projectId, { status: "proposed" });
    const mail = await seedProposal({
      ownerId: owner.id,
      sourceId: child.id,
      source: "email",
      actions: [{ type: "create_backlog_item", projectId, title: "Export CSV" }, { type: "ignore" }],
    });
    const triage = await seedTriageEmailRow(accountId);
    const triageCard = await seedProposal({
      ownerId: owner.id,
      sourceId: triage.id,
      source: "email_triage",
      eventSource: "email_triage",
      actions: [{ type: "choose_project", projectId }, { type: "ignore" }],
    });
    return { owner, projectId, accountId, email, child, mail, triage, triageCard };
  }

  it("conferma, «Non fare nulla» e «Passa al progetto» → already_handled; card, righe e voci INVARIATE", async () => {
    const { owner, projectId, email, child, mail, triage, triageCard } = await seedMailCards();
    const before = {
      mailCard: await readNotification(mail.notificationId),
      triageCard: await readNotification(triageCard.notificationId),
      child: await readEmailProposal(child.id),
      email: await readEmailMessage(email.id),
      triage: await readEmailMessage(triage.id),
    };

    for (const notificationId of [mail.notificationId, triageCard.notificationId]) {
      for (const optionIndex of [0, 1]) {
        expect(await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex })).toEqual({
          ok: false,
          error: "already_handled",
          // Nessuno l'ha gestita: niente `handledBy` (era il proprietario stesso, «gestita da te»).
          retired: true,
        });
      }
      expect(await handGoogleProposal(db, { notificationId, actor: owner })).toEqual({
        ok: false,
        error: "already_handled",
        retired: true,
      });
    }

    // Niente è cambiato: né le card (ancora aperte), né le righe di posta.
    expect(await readNotification(mail.notificationId)).toEqual(before.mailCard);
    expect(await readNotification(triageCard.notificationId)).toEqual(before.triageCard);
    expect(before.mailCard!.status).toBe("open");
    expect(await readEmailProposal(child.id)).toEqual(before.child);
    expect(before.child!.status).toBe("proposed");
    expect(before.child!.outcome).toBeNull();
    expect(await readEmailMessage(email.id)).toEqual(before.email);
    expect(await readEmailMessage(triage.id)).toEqual(before.triage);
    expect(before.triage!.status).toBe("classified");
    // Nessuna voce, nessuna card passata.
    expect(await db.select().from(backlogJobs).where(eq(backlogJobs.projectId, projectId))).toHaveLength(0);
    expect(
      await db.select().from(notifications).where(eq(notifications.kind, "google.proposal_handed")),
    ).toHaveLength(0);
  });

  it("anche una card PASSATA di posta (`google.proposal_handed`) aperta risponde already_handled", async () => {
    const { owner, projectId, child } = await seedMailCards();
    const [handed] = await db
      .insert(notifications)
      .values({
        userId: owner.id,
        kind: "google.proposal_handed",
        status: "open",
        projectId,
        event: {
          ...(proposalEvent(child.id, "email", [{ label: "Apri una voce" }, { label: "Non fare nulla" }], [
            { type: "create_backlog_item", projectId, title: "Export CSV" },
            { type: "ignore" },
          ]) as unknown as Record<string, unknown>),
          kind: "google.proposal_handed",
          sourceOptionIndices: [0, 1],
        },
      })
      .returning({ id: notifications.id });

    const result = await answerGoogleProposal(db, { notificationId: handed!.id, actor: owner, optionIndex: 0 });
    expect(result).toEqual({ ok: false, error: "already_handled", retired: true });
    expect((await readNotification(handed!.id))!.status).toBe("open");
    expect((await readEmailProposal(child.id))!.status).toBe("proposed");
    expect(await db.select().from(backlogJobs).where(eq(backlogJobs.projectId, projectId))).toHaveLength(0);
  });

  it("per contrasto: la card del CALENDARIO della stessa persona si decide come sempre", async () => {
    const { owner, projectId, accountId, mail } = await seedMailCards();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "acknowledge_reminder" }, { type: "ignore" }],
    });

    expect(await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 1 })).toEqual({
      ok: true,
      changedNotificationIds: [notificationId],
    });
    expect((await readCalendarEvent(event.id))!.outcome).toEqual({ type: "ignored", chosenIndices: [1] });
    expect((await readNotification(notificationId))!.status).toBe("handled");
    // La card di posta accanto resta com'era.
    expect((await readNotification(mail.notificationId))!.status).toBe("open");
  });
});

// ---------------------------------------------------------------------------
// create_backlog_item
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — create_backlog_item", () => {
  it("accoda il job intake e chiude l'esito dell'evento (fonte calendario)", async () => {
    const { owner, projectId, event, notificationId } = await seedCalendarCard(
      (projectId) => [
        { type: "create_backlog_item", projectId, title: "Export CSV", body: "Dalla serie «Demo col cliente»." },
        { type: "ignore" },
      ],
      [{ label: "Apri una voce di backlog: Export CSV" }, { label: "Non fare nulla" }],
    );

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result).toEqual({ ok: true, changedNotificationIds: [notificationId] });

    const jobs = await db.select().from(backlogJobs).where(eq(backlogJobs.projectId, projectId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.kind).toBe("intake");
    // Contenuto esterno (review della F3): la richiesta lo ricorderà.
    expect(jobs[0]!.payload).toMatchObject({ externalOrigin: "email" });

    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toEqual({ type: "backlog_item", jobId: jobs[0]!.id, chosenIndices: [0] });
    // `calendar_events.status` è quello di GOOGLE: mai toccato.
    expect(row!.status).toBe("confirmed");

    expect((await readNotification(notificationId))!.status).toBe("handled");
  });

  it("progetto sparito → target_gone, esito failed e riproponibile", async () => {
    const ghostProjectId = randomUUID();
    const { owner, event, notificationId } = await seedCalendarCard([
      { type: "create_backlog_item", projectId: ghostProjectId, title: "X" },
    ]);

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result).toEqual({ ok: false, error: "target_gone" });

    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toMatchObject({ type: "failed", chosenIndices: [0] });
    expect((row!.outcome as { error?: string }).error).toContain("target_gone");
    // La notifica resta chiusa (il claim è avvenuto): non si ripropone da sola.
    expect((await readNotification(notificationId))!.status).toBe("handled");
  });
});

// ---------------------------------------------------------------------------
// create_milestone
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — create_milestone", () => {
  it("crea la milestone (fonte calendario) e chiude l'outcome, mai lo `status`", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [
        { type: "create_milestone", projectId, name: "Demo col cliente", dueDate: "2026-09-20" },
        { type: "ignore" },
      ],
    });

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result.ok).toBe(true);

    const [ms] = await db.select().from(milestones).where(eq(milestones.projectId, projectId));
    expect(ms!.name).toBe("Demo col cliente");

    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toMatchObject({ type: "milestone" });
    // `calendar_events.status` è quello di GOOGLE: non viene mai toccato da
    // un'azione confermata (il CHECK lo rifiuterebbe comunque).
    expect(row!.status).toBe("confirmed");
  });

  it("milestone già esistente → outcome «exists», NESSUN errore", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    await db.insert(milestones).values({ projectId, name: "Demo col cliente" });
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "create_milestone", projectId, name: "Demo col cliente" }, { type: "ignore" }],
    });

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result.ok).toBe(true);

    const rows = await db.select().from(milestones).where(eq(milestones.projectId, projectId));
    expect(rows).toHaveLength(1); // nessuna seconda milestone creata

    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toEqual({ type: "exists", chosenIndices: [0] });
  });
});

// ---------------------------------------------------------------------------
// acknowledge_reminder (fase 7b, Task 5)
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — acknowledge_reminder", () => {
  it("chiude l'outcome con {type: 'reminder'} — nessun oggetto creato, nessun servizio chiamato", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "acknowledge_reminder" }, { type: "ignore" }],
    });

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result.ok).toBe(true);

    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toEqual({ type: "reminder", chosenIndices: [0] });
    // Distinguibile da un `ignore` generico: l'utente ha detto "sì,
    // ricordamelo", non "questo non mi interessa".
    expect(row!.outcome).not.toMatchObject({ type: "ignored" });
    expect(await db.select().from(milestones).where(eq(milestones.projectId, projectId))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// ignore
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — ignore", () => {
  it("calendario: outcome → ignored, status di Google intatto", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "create_milestone", projectId, name: "X" }, { type: "ignore" }],
    });

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 1 });
    expect(result.ok).toBe(true);
    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toEqual({ type: "ignored", chosenIndices: [1] });
    expect(row!.status).toBe("confirmed");
  });
});

// ---------------------------------------------------------------------------
// action_failed — imprevisto DOPO il claim
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — action_failed", () => {
  it("un imprevisto durante l'azione marca l'esito failed e riproponibile (mai un crash)", async () => {
    const { owner, projectId, event, notificationId } = await seedCalendarCard((projectId) => [
      // Una data non valida fa esplodere `new Date(...).toISOString()`
      // DENTRO `createMilestone`, dopo il claim: l'imprevisto che
      // `action_failed` esiste per coprire.
      { type: "create_milestone", projectId, name: "X", dueDate: "non-una-data" },
    ]);

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result).toEqual({ ok: false, error: "action_failed" });

    const row = await readCalendarEvent(event.id);
    expect(row!.outcome).toMatchObject({ type: "failed", chosenIndices: [0] });
    expect((row!.outcome as { error?: string }).error).toBeTruthy();
    expect(row!.status).toBe("confirmed");
    // Nessuna milestone è stata creata: la transazione dell'azione è rientrata.
    expect(await db.select().from(milestones).where(eq(milestones.projectId, projectId))).toHaveLength(0);
    // La notifica resta comunque CHIUSA (claim avvenuto): non riparte da sola.
    expect((await readNotification(notificationId))!.status).toBe("handled");
  });
});

// ---------------------------------------------------------------------------
// Più azioni insieme (optionIndices) — solo la posta le sommava
// ---------------------------------------------------------------------------

/**
 * «Una mail, più azioni e più progetti» (26 set 2026, design §3): le caselle
 * le aveva solo la POSTA (`multiSelectableIndices` di `@stubwise/shared`), che
 * dal 29 nov 2026 non si decide più. Sul calendario `optionIndices` è sempre
 * fuori contratto, anche con un indice solo.
 */
describe("answerGoogleProposal — più azioni insieme (optionIndices)", () => {
  it.each([
    ["un indice solo", [0]],
    ["due indici", [0, 1]],
    ["una lista vuota", []],
  ])("`optionIndices` su una card di calendario (%s) → invalid_answer, e NIENTE scritto né chiuso", async (_label, optionIndices) => {
    const { owner, projectId, event, notificationId } = await seedCalendarCard((projectId) => [
      { type: "create_backlog_item", projectId, title: "Export CSV" },
      { type: "ignore" },
    ]);

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndices });
    expect(result).toEqual({ ok: false, error: "invalid_answer" });

    expect(await db.select().from(backlogJobs).where(eq(backlogJobs.projectId, projectId))).toHaveLength(0);
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
    // Nessun claim: la card è ancora aperta.
    expect((await readNotification(notificationId))!.status).toBe("open");
  });
});

// ---------------------------------------------------------------------------
// «Una proposta decisa mostra la decisione» (27 set 2026, design §2): QUALI
// opzioni sono state scelte resta dentro l'esito che la chiusura già scrive,
// anche quando l'azione fallisce.
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — gli indici scelti restano nell'esito (chosenIndices)", () => {
  it("calendario: l'indice sta su `calendar_events.outcome`", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "ignore" }, { type: "acknowledge_reminder" }],
    });

    expect((await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 1 })).ok).toBe(true);

    expect((await readCalendarEvent(event.id))!.outcome).toEqual({ type: "reminder", chosenIndices: [1] });
  });

  it("calendario che FALLISCE: l'esito `failed` porta anche gli indici", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "create_milestone", projectId: randomUUID(), name: "Demo", dueDate: "2026-12-20" }],
    });

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });
    expect(result).toMatchObject({ ok: false, error: "target_gone" });

    expect((await readCalendarEvent(event.id))!.outcome).toMatchObject({ type: "failed", chosenIndices: [0] });
  });
});

// ---------------------------------------------------------------------------
// Fase permessi (22 ott 2026): proposte verso un progetto in cui il
// proprietario della casella non può decidere
// ---------------------------------------------------------------------------

describe("answerGoogleProposal — proprietario senza il permesso nel progetto (fase permessi)", () => {
  /** Il proprietario NON è più `Legacy Member`: ha il ruolo dato, o nessuno. */
  async function demoteOwner(ownerId: string, projectId: string, presetKey: string | null): Promise<void> {
    await db
      .delete(projectMembers)
      .where(and(eq(projectMembers.userId, ownerId), eq(projectMembers.projectId, projectId)));
    if (presetKey) await joinProject(ownerId, projectId, presetKey);
  }

  async function intakeJobs(projectId: string) {
    return db.select().from(backlogJobs).where(eq(backlogJobs.projectId, projectId));
  }

  async function handedCards() {
    return db.select().from(notifications).where(eq(notifications.kind, "google.proposal_handed"));
  }

  it.each([
    ["senza ruolo nel progetto", null],
    ["Contributor (niente backlog.edit)", "contributor"],
  ])("%s: confermare → forbidden, nessuna voce, card ed evento INVARIATI", async (_label, preset) => {
    const { owner, projectId, event, notificationId } = await seedCalendarCard((projectId) => [
      { type: "create_backlog_item", projectId, title: "Export CSV" },
      { type: "ignore" },
    ]);
    await demoteOwner(owner.id, projectId, preset);

    const result = await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 0 });

    expect(result).toEqual({ ok: false, error: "forbidden" });
    expect(await intakeJobs(projectId)).toHaveLength(0);
    // Il rifiuto arriva PRIMA del claim: la card resta aperta, l'evento
    // ancora da decidere.
    expect((await readNotification(notificationId))!.status).toBe("open");
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
  });

  it("R36: un'opzione «Passa al progetto» SCRITTA nell'evento non si esegue, nemmeno senza permesso", async () => {
    const { owner, projectId, event, notificationId } = await seedCalendarCard((projectId) => [
      { type: "create_backlog_item", projectId, title: "X" },
      { type: "hand_to_project" },
      { type: "ignore" },
    ]);
    await demoteOwner(owner.id, projectId, null);

    expect(await answerGoogleProposal(db, { notificationId, actor: owner, optionIndex: 1 })).toEqual({
      ok: false,
      error: "invalid_answer",
    });
    expect(await handedCards()).toHaveLength(0);
    expect((await readNotification(notificationId))!.status).toBe("open");
    expect((await readCalendarEvent(event.id))!.outcome).toBeNull();
  });

  it("«Passa al progetto» non si esegue su una proposta di calendario", async () => {
    const { owner, projectId, accountId } = await seedOwner();
    await demoteOwner(owner.id, projectId, null);
    const event = await seedCalendarRow(accountId, projectId);
    const { notificationId } = await seedProposal({
      ownerId: owner.id,
      sourceId: event.id,
      source: "calendar",
      actions: [{ type: "create_milestone", projectId, name: "Demo" }, { type: "ignore" }],
    });

    expect(await handGoogleProposal(db, { notificationId, actor: owner })).toEqual({
      ok: false,
      error: "invalid_action",
    });
    expect(await handedCards()).toHaveLength(0);
    expect((await readNotification(notificationId))!.status).toBe("open");
  });
});
