import { randomUUID } from "node:crypto";
import {
  calendarEvents as calendarEventsTable,
  googleAccounts,
  googleWorkspaces,
  notifications,
  projects,
  users,
  type Db,
} from "@stubwise/db";
import { deleteAllProjects, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCalendarProposalEvent,
  calendarDayUrl,
  googleProposalEventSchema,
  publishProposal,
} from "./proposal.js";

/**
 * FASE D (fase 6, Task 10): da una riga trattata alla proposta in inbox. Dal
 * 29 nov 2026 (via la classificazione di prima) le card per casella sono solo
 * quelle del calendario: i test della posta per casella e dello smistamento
 * sono usciti con il loro codice.
 *
 * Due metà con due rischi diversi, e i test li seguono separati:
 *
 *  1. **La costruzione** è pura, e il suo rischio è il DISALLINEAMENTO fra
 *     `options` e `actions` — che non dà nessun errore, fa eseguire l'azione
 *     sbagliata su una conferma data in buona fede. Ogni test che costruisce un
 *     evento riconta le due liste.
 *  2. **La pubblicazione** tocca due tabelle e deve farlo INSIEME. Il suo
 *     rischio sono i due mezzi stati: una notifica senza la riga marcata (una
 *     card nuova a ogni tick sulla stessa email) e una riga marcata senza
 *     notifica (una proposta che non esiste e che nessuno ripescherà). Si
 *     verificano su un Postgres vero, perché è la transazione a garantirli.
 */

vi.setConfig({ testTimeout: 60_000 });

let testDb: TestDb;
let db: Db;

const MAILBOX = "operatore@acme.com";

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
}, 120_000);

afterEach(async () => {
  await db.delete(calendarEventsTable);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
  await db.delete(notifications);
  await deleteAllProjects(db);
  await db.delete(users);
  vi.restoreAllMocks();
});

afterAll(async () => {
  await testDb.stop();
});

// ---------------------------------------------------------------------------
// Fixture pure
// ---------------------------------------------------------------------------

const PROJECT_A = "aa11bb22-1111-4222-8333-444455556666";
const PROJECT_B = "bb22cc33-2222-4333-8444-555566667777";

const NAMES = new Map([
  [PROJECT_A, "negozio-web"],
  [PROJECT_B, "portale-clienti"],
]);

// ---------------------------------------------------------------------------
// Costruzione — calendario
// ---------------------------------------------------------------------------

/** Una riga `calendar_events` pronta per una proposta. */
function calendarRow(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    title: "Consegna al cliente",
    startsAt: new Date("2026-09-30T09:00:00.000Z"),
    organizer: "pm@acme.com",
    status: "confirmed" as string | null,
    projectId: PROJECT_A as string | null,
    proposalNotificationId: null as string | null,
    outcome: null as Record<string, unknown> | null,
    recurringEventId: null as string | null,
    // Nessun rifiuto di default (15 set 2026, §1): i test che lo vogliono
    // passano `attendees` negli override.
    attendees: [] as { email: string; responseStatus: string | null }[],
    ...overrides,
  };
}

/**
 * L'orologio dei test del calendario, FERMO due giorni prima
 * dell'appuntamento di `calendarRow`. `isReadyForProposal` scarta un
 * appuntamento passato confrontandolo con l'ora VERA (fase 9, fix di review):
 * con l'orologio reale questi test sono scaduti da soli il 30 set 2026, il
 * giorno dell'appuntamento della fixture, e il cancello «vale anche qui»
 * passava da quel giorno per il motivo sbagliato. Si ferma solo `Date`, non i
 * timer.
 */
const CALENDAR_NOW = new Date("2026-09-28T00:00:00.000Z");

function freezeCalendarClock(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(CALENDAR_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

function buildCalendar(overrides: Record<string, unknown> = {}) {
  return buildCalendarProposalEvent({
    lang: "it",
    event: calendarRow(overrides),
    mailboxEmail: MAILBOX,
    projectNames: NAMES,
  });
}

describe("buildCalendarProposalEvent", () => {
  freezeCalendarClock();

  it("una sola opzione (la milestone) più «Non fare nulla», consigliata la prima", () => {
    const event = buildCalendar();
    expect(event?.source).toBe("calendar");
    // Il segnale è sempre `deadline`: è esattamente ciò che un appuntamento è,
    // e qui non gira nessun modello che possa dire altro.
    expect(event?.signal).toBe("deadline");
    expect(event?.options).toHaveLength(2);
    expect(event?.actions).toHaveLength(2);
    expect(event?.actions[0]).toEqual({
      type: "create_milestone",
      projectId: PROJECT_A,
      name: "Consegna al cliente entro il 2026-09-30",
      dueDate: "2026-09-30",
    });
    expect(event?.actions[1]).toEqual({ type: "ignore" });
    expect(event?.recommendedIndex).toBe(0);
    expect(event?.from).toBe("pm@acme.com");
    expect(event?.projectId).toBe(PROJECT_A);
    expect(event?.projectName).toBe("negozio-web");
  });

  it("il link porta alla GIORNATA dell'appuntamento nel calendario della casella", () => {
    // Non è il permalink dell'evento, e non può esserlo: `htmlLink` non ha una
    // colonna in `calendar_events`, e la proposta si pubblica leggendo la riga.
    expect(buildCalendar()?.messageUrl).toBe(
      `https://calendar.google.com/calendar/u/${encodeURIComponent(MAILBOX)}/r/day/2026/9/30`,
    );
    expect(calendarDayUrl("a@b.test", new Date("2026-01-05T23:30:00.000Z"))).toContain(
      "/r/day/2026/1/5",
    );
  });

  it("il cancello di `isReadyForProposal` vale anche qui, non solo nella query", () => {
    // È il contratto fra la fase 3 e questa: un chiamante nuovo non deve poterlo
    // aggirare scrivendosi una `where` sua.
    expect(buildCalendar({ status: "cancelled" })).toBeNull();
    expect(buildCalendar({ projectId: null })).toBeNull();
    expect(buildCalendar({ proposalNotificationId: randomUUID() })).toBeNull();
    expect(buildCalendar({ outcome: { type: "duplicate" } })).toBeNull();
    // Senza titolo non c'è una milestone che qualcuno confermerebbe con un tap.
    expect(buildCalendar({ title: "  " })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Fase 7b, Task 5: l'azione di una serie — backlog_item, milestone, reminder
// — e il percorso `auto`.
// ---------------------------------------------------------------------------

function buildSeriesCalendar(
  seriesOverrides: Partial<{
    enabled: boolean;
    leadDays: number;
    action: "backlog_item" | "milestone" | "reminder";
    auto: boolean;
    projectId: string | null;
  }>,
  rowOverrides: Record<string, unknown> = {},
) {
  const now = CALENDAR_NOW;
  return buildCalendarProposalEvent({
    lang: "it",
    event: calendarRow({ recurringEventId: "serie-1", ...rowOverrides }),
    mailboxEmail: MAILBOX,
    projectNames: NAMES,
    seriesContext: {
      now,
      series: { enabled: true, leadDays: 5, action: "milestone", auto: false, projectId: PROJECT_A, ...seriesOverrides },
    },
  });
}

describe("buildCalendarProposalEvent — l'ancora del deep link (App M3, Fase D)", () => {
  freezeCalendarClock();

  it("`calendarEventId` è l'id della RIGA, e `proposalId` resta un id diverso e casuale", () => {
    // I due campi rispondono a due domande diverse e NON vanno unificati:
    // `calendarEventId` apre l'appuntamento, `proposalId` è la chiave di
    // claim di `propagateHandled` e dev'essere unica PER PUBBLICAZIONE —
    // `publishProposal` ritrova la notifica appena scritta con
    // `event->>'proposalId' = … limit 1`, e «Riproponi» su un evento di
    // calendario ripubblica per la stessa riga.
    const row = calendarRow();
    const event = buildCalendarProposalEvent({
      lang: "it",
      event: row,
      mailboxEmail: MAILBOX,
      projectNames: NAMES,
    });

    expect(event?.calendarEventId).toBe(row.id);
    expect(event?.proposalId).not.toBe(row.id);
  });

  it("due pubblicazioni della STESSA riga: stesso `calendarEventId`, `proposalId` diversi", () => {
    // È il caso di «Riproponi»: la riga è la stessa, la proposta no.
    const row = calendarRow();
    const args = { lang: "it" as const, event: row, mailboxEmail: MAILBOX, projectNames: NAMES };
    const first = buildCalendarProposalEvent(args);
    const second = buildCalendarProposalEvent(args);

    expect(first?.calendarEventId).toBe(second?.calendarEventId);
    expect(first?.proposalId).not.toBe(second?.proposalId);
  });

  it("`receivedAt` è l'inizio dell'appuntamento: è da lì che il client ricava il giorno", () => {
    // Il deep link del calendario si costruisce su `receivedAt` +
    // `calendarEventId` (`deepLinkFor`, `@stubwise/notifications`): questa è
    // la proprietà da cui dipende, e funziona anche sulle card storiche.
    const event = buildCalendar();
    expect(event?.receivedAt).toBe("2026-09-30T09:00:00.000Z");
  });
});

describe("buildCalendarProposalEvent — azione di serie (fase 7b, Task 5)", () => {
  freezeCalendarClock();

  it("action: milestone — stessa opzione di un evento singolo", () => {
    const event = buildSeriesCalendar({ action: "milestone" });
    expect(event?.actions[0]).toEqual({
      type: "create_milestone",
      projectId: PROJECT_A,
      name: "Consegna al cliente entro il 2026-09-30",
      dueDate: "2026-09-30",
    });
    expect(event?.actions[1]).toEqual({ type: "ignore" });
  });

  it("action: backlog_item — un'unica opzione che apre una voce di backlog", () => {
    const event = buildSeriesCalendar({ action: "backlog_item" });
    expect(event?.actions[0]).toEqual({
      type: "create_backlog_item",
      projectId: PROJECT_A,
      title: "Consegna al cliente entro il 2026-09-30",
    });
    expect(event?.actions[1]).toEqual({ type: "ignore" });
    expect(event?.options).toHaveLength(2);
  });

  it("action: reminder — nessun oggetto creato, solo l'acknowledge", () => {
    const event = buildSeriesCalendar({ action: "reminder" });
    expect(event?.actions[0]).toEqual({ type: "acknowledge_reminder" });
    expect(event?.actions[1]).toEqual({ type: "ignore" });
  });

  it("auto: true — la card AFFERMA (non chiede) e porta auto: true", () => {
    const event = buildSeriesCalendar({ action: "milestone", auto: true });
    expect(event?.auto).toBe(true);
    expect(event?.question).not.toMatch(/\?/);
  });

  it("auto: false (default) — nessun campo `auto` sull'evento (compat con gli eventi storici)", () => {
    const event = buildSeriesCalendar({ action: "milestone", auto: false });
    expect(event?.auto).toBeUndefined();
  });

  it("un evento SINGOLO (nessuna serie) resta sempre su milestone, invariato", () => {
    // Nessun seriesContext: è esattamente `buildCalendar()` della describe sopra.
    expect(buildCalendar()?.actions[0]?.type).toBe("create_milestone");
  });

  // Fix di review: il finding che conta. La card — non solo il cancello di
  // `isReadyForProposal` — deve usare il progetto FISSATO sulla serie, mai
  // quello che il routing ha ri-dedotto su QUESTA occorrenza: prima di
  // questo fix l'azione (e con `auto: true`, l'oggetto creato) nasceva sul
  // progetto sbagliato senza che nessuno se ne accorgesse.
  it("il progetto della card è quello fissato sulla serie, anche quando il routing su questa riga ha risolto un progetto diverso", () => {
    const event = buildSeriesCalendar(
      { action: "milestone", projectId: PROJECT_A },
      { projectId: PROJECT_B }, // la RIGA è "risolta" su PROJECT_B dal routing
    );
    expect(event?.projectId).toBe(PROJECT_A);
    expect(event?.actions[0]).toMatchObject({ type: "create_milestone", projectId: PROJECT_A });
  });

  it("il progetto della card è quello fissato sulla serie anche quando il routing su questa riga non ha risolto nulla", () => {
    const event = buildSeriesCalendar({ action: "milestone", projectId: PROJECT_A }, { projectId: null });
    expect(event?.projectId).toBe(PROJECT_A);
  });
});

// ---------------------------------------------------------------------------
// Il cancello prima della publish
// ---------------------------------------------------------------------------

/**
 * 17 set 2026 — DOVE «Sposta su un altro progetto» NON si offre.
 *
 * Sul CALENDARIO non ha senso: un evento produce sempre e solo una proposta
 * (uno-a-uno, mai il fan-out della 6b), quindi «di chi è» ha già una risposta
 * sola.
 *
 * Il verso negativo di questa coppia sta lato server
 * (`google-proposal.test.ts`): se un jsonb la portasse comunque, l'esecuzione
 * la RIFIUTA invece di eseguirla.
 */
describe("`reassign_project` non è offerta dove non deve (17 set 2026)", () => {
  freezeCalendarClock();

  it("il calendario non la genera", () => {
    const event = buildCalendar();
    expect(event).not.toBeNull();
    expect(event?.actions.some((a) => a.type === "reassign_project")).toBe(false);
  });
});

describe("googleProposalEventSchema", () => {
  freezeCalendarClock();

  it("rifiuta un evento con azioni e opzioni di lunghezza diversa", () => {
    const event = buildCalendar();
    if (!event) throw new Error("evento non costruito");
    expect(
      googleProposalEventSchema.safeParse({ ...event, actions: event.actions.slice(0, 1) }).success,
    ).toBe(false);
  });

  it("rifiuta un `recommendedIndex` fuori dalle opzioni", () => {
    const event = buildCalendar();
    if (!event) throw new Error("evento non costruito");
    expect(googleProposalEventSchema.safeParse({ ...event, recommendedIndex: 9 }).success).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// Pubblicazione (Postgres vero)
// ---------------------------------------------------------------------------

async function seedOwner(): Promise<{ userId: string; accountId: string; projectId: string }> {
  const [user] = await db
    .insert(users)
    .values({ email: `u-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" })
    .returning({ id: users.id });
  const [workspace] = await db
    .insert(googleWorkspaces)
    .values({
      name: "Acme",
      domains: ["acme.com"],
      clientId: "client-id",
      clientSecretEncrypted: "blob",
    })
    .returning({ id: googleWorkspaces.id });
  const [account] = await db
    .insert(googleAccounts)
    .values({
      userId: user!.id,
      workspaceId: workspace!.id,
      email: MAILBOX,
      googleSub: `sub-${randomUUID()}`,
      refreshTokenEncrypted: "blob",
    })
    .returning({ id: googleAccounts.id });
  const [project] = await db
    .insert(projects)
    .values({
      name: "negozio-web",
      slug: `negozio-${randomUUID().slice(0, 8)}`,
      ingestionKey: randomUUID(),
    })
    .returning({ id: projects.id });
  return { userId: user!.id, accountId: account!.id, projectId: project!.id };
}

/** Una riga `calendar_events` del proprietario, pronta per una proposta. */
async function seedCalendarRow(accountId: string, projectId: string): Promise<string> {
  const [row] = await db
    .insert(calendarEventsTable)
    .values({
      accountId,
      googleEventId: `e-${randomUUID()}`,
      title: "Consegna al cliente",
      startsAt: new Date("2026-09-30T09:00:00.000Z"),
      organizer: "pm@acme.com",
      status: "confirmed",
      projectId,
      fingerprint: "2026-09-30 consegna al cliente",
    })
    .returning({ id: calendarEventsTable.id });
  return row!.id;
}

/**
 * L'evento da pubblicare per la riga data. Vedi `CALENDAR_NOW`: l'orologio si
 * ferma solo per costruire l'evento (è lì che il cancello guarda l'ora), non
 * per le scritture sul database. `proposalId` iniettabile per il test della
 * ripubblicazione, che ha bisogno di due notifiche con lo STESSO id.
 */
function eventFor(rowId: string, projectId: string, proposalId?: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CALENDAR_NOW);
  try {
    const event = buildCalendarProposalEvent({
      lang: "it",
      event: calendarRow({ id: rowId, projectId }),
      mailboxEmail: MAILBOX,
      projectNames: new Map([[projectId, "negozio-web"]]),
      ...(proposalId !== undefined ? { proposalId } : {}),
    });
    if (!event) throw new Error("evento di calendario non costruito");
    return event;
  } finally {
    vi.useRealTimers();
  }
}

describe("publishProposal", () => {
  it("sul calendario marca `proposal_notification_id` nella stessa transazione", async () => {
    const { userId, accountId, projectId } = await seedOwner();
    const rowId = await seedCalendarRow(accountId, projectId);

    const result = await publishProposal(db, {
      event: eventFor(rowId, projectId),
      source: "calendar",
      rowId,
      mailboxOwnerUserId: userId,
      projectId,
    });

    expect(result.ok).toBe(true);
    const [after] = await db
      .select()
      .from(calendarEventsTable)
      .where(eq(calendarEventsTable.id, rowId));
    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(userId);
    expect(rows[0]?.kind).toBe("google.proposal");
    expect(after?.proposalNotificationId).toBe(rows[0]?.id);
    // L'appuntamento non ha un esito: quello lo scrive chi ESEGUE la proposta.
    expect(after?.outcome).toBeNull();
  });

  it("⚠️ RIPUBBLICATA: la riga punta alla notifica NUOVA, non alla prima", async () => {
    // Difetto trovato in produzione il 18 set 2026 (sulla posta di allora):
    // `publishProposal` ritrovava la notifica appena scritta cercandola per
    // CONTENUTO del jsonb (`event->>'proposalId' = … limit 1`) e **senza
    // `order by`**. Con due notifiche con lo stesso `proposalId` il `limit 1`
    // poteva restituire la PIÙ VECCHIA, e la card visibile restava ORFANA.
    // Oggi l'id viene da chi scrive la notifica: il test lo fissa sulla sola
    // sorgente rimasta, il calendario.
    const { userId, accountId, projectId } = await seedOwner();
    const rowId = await seedCalendarRow(accountId, projectId);
    // ⚠️ Lo STESSO `proposalId` su entrambe le publish: con un id casuale le
    // due notifiche non sarebbero ambigue e questo test non proverebbe niente.
    const proposalId = randomUUID();

    const first = await publishProposal(db, {
      event: eventFor(rowId, projectId, proposalId),
      source: "calendar",
      rowId,
      mailboxOwnerUserId: userId,
      projectId,
    });
    expect(first.ok).toBe(true);

    // La riga torna proponibile, senza toccare la notifica già pubblicata.
    await db
      .update(calendarEventsTable)
      .set({ proposalNotificationId: null })
      .where(eq(calendarEventsTable.id, rowId));

    const second = await publishProposal(db, {
      event: eventFor(rowId, projectId, proposalId),
      source: "calendar",
      rowId,
      mailboxOwnerUserId: userId,
      projectId,
    });
    expect(second.ok).toBe(true);

    expect(await db.select().from(notifications)).toHaveLength(2);
    expect(first.ok && second.ok && first.notificationId !== second.notificationId).toBe(true);
    const [after] = await db
      .select()
      .from(calendarEventsTable)
      .where(eq(calendarEventsTable.id, rowId));
    // La riga deve puntare alla SECONDA, quella che l'utente ha in inbox...
    expect(after?.proposalNotificationId).toBe(second.ok ? second.notificationId : null);
    // ...e NON alla prima: senza questa metà passerebbe anche un `limit 1`
    // fortunato.
    expect(after?.proposalNotificationId).not.toBe(first.ok ? first.notificationId : null);
  });

  it("una seconda pubblicazione sulla STESSA riga non passa, e NON lascia una notifica orfana", async () => {
    // È la corsa vera: due tick (o due worker) sulla stessa riga. Il claim è
    // l'ultima scrittura della transazione proprio perché il perdente si porti
    // via anche la propria notifica invece di lasciarne una in inbox.
    const { userId, accountId, projectId } = await seedOwner();
    const rowId = await seedCalendarRow(accountId, projectId);
    const args = { source: "calendar" as const, rowId, mailboxOwnerUserId: userId, projectId };

    expect((await publishProposal(db, { ...args, event: eventFor(rowId, projectId) })).ok).toBe(true);
    const second = await publishProposal(db, { ...args, event: eventFor(rowId, projectId) });

    expect(second).toEqual({ ok: false, reason: "not_claimable" });
    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it("nessun destinatario → nessuna scrittura, e la riga resta riproponibile", async () => {
    const { accountId, projectId } = await seedOwner();
    const rowId = await seedCalendarRow(accountId, projectId);

    const result = await publishProposal(db, {
      event: eventFor(rowId, projectId),
      source: "calendar",
      rowId,
      mailboxOwnerUserId: randomUUID(),
      projectId,
      // `publishNotification` è best-effort: su un proprietario inesistente
      // inghiotte e torna 0. Marcare comunque la riga la renderebbe una
      // proposta che non esiste, e nessuno la ripescherebbe.
      publish: async () => ({ published: 0, notificationIds: [] }),
    });

    expect(result).toEqual({ ok: false, reason: "no_recipients" });
    expect(await db.select().from(notifications)).toHaveLength(0);
    const [after] = await db
      .select()
      .from(calendarEventsTable)
      .where(eq(calendarEventsTable.id, rowId));
    expect(after?.proposalNotificationId).toBeNull();
  });

  it("un evento disallineato non viene pubblicato affatto", async () => {
    const { userId, accountId, projectId } = await seedOwner();
    const rowId = await seedCalendarRow(accountId, projectId);
    const event = eventFor(rowId, projectId);

    const result = await publishProposal(db, {
      event: { ...event, actions: event.actions.slice(0, 1) },
      source: "calendar",
      rowId,
      mailboxOwnerUserId: userId,
      projectId,
    });

    expect(result).toEqual({ ok: false, reason: "invalid_event" });
    expect(await db.select().from(notifications)).toHaveLength(0);
  });
});
