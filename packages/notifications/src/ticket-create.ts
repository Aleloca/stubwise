import { insertTicketRow, projects, tickets, users, type Db, type Ticket, type TicketRowInput } from "@stubwise/db";
import { assignedRecipientOf, type TicketSource } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "./dispatch.js";
import { publishNotification } from "./publish.js";

/**
 * L'avviso di assegnazione nasce con la task (1 dic 2026, decisione del
 * maintainer; regole in `docs/invariants/tasks.md`). Qui stanno:
 *
 * - `createTicket`, la SOLA porta con cui server e worker creano un ticket:
 *   scrive la riga (`insertTicketRow` di `@stubwise/db`) e, nella stessa
 *   transazione, pubblica `task.assigned` a chi riceve da un altro una task
 *   APERTA. `actorId` è obbligatorio nel TIPO, così una porta nuova non può
 *   dimenticarsi di dire chi crea (null = nessuna persona: ingestion, widget,
 *   webhook);
 * - `publishTaskAssigned`, l'UNICA pubblicazione di `task.assigned`, usata
 *   anche dalla riassegnazione (`applyTaskPatch` del server, via
 *   `notifyTaskPeople`): stessa forma dell'evento, stesso pubblico.
 *
 * CHI riceve è la regola del prototipo, una per INSERT e UPDATE:
 * `assignedRecipientOf` di `@stubwise/shared` (mai chi se la dà da sé, mai
 * Claude); chi VEDE la task lo filtra `publishNotification` (audience
 * `task_people`), che toglie anche l'attore e gli agenti.
 */

/** L'input di {@link createTicket}: la riga più CHI la crea, obbligatorio. */
export interface CreateTicketInput extends TicketRowInput {
  /**
   * La persona che crea la task, o `null` per una creazione senza persona
   * (ingestion SDK, webhook in entrata, widget). Obbligatorio apposta: è il
   * dato da cui dipende l'avviso, e un campo opzionale si dimentica.
   */
  actorId: string | null;
}

/**
 * Le sorgenti per cui nascere assegnata avvisa l'assegnatario. Un `Record` su
 * TUTTE le sorgenti, non un elenco di eccezioni: una sorgente nuova non compila
 * finché qualcuno non decide da che parte sta.
 *
 * - `manual` (app, REST/MCP, conversione di una richiesta, rilascio) ed
 *   `email` (una proposta della posta o del calendario confermata da una
 *   persona): sì;
 * - `automation`: no — l'assegnatario riceve già `task.created_by_automation`
 *   come obbligatorio (un fatto, un avviso; come `createTaskAs` del prototipo);
 * - `webhook`, `api`, `sdk_error`, `sdk_feedback`, `slack`, `widget`,
 *   `server`: no — sorgenti esterne, dove l'assegnatario lo decide il
 *   contenuto che arriva da fuori (il webhook in entrata assegna a chi
 *   segnala), non una persona di Stubwise.
 */
export const ASSIGNED_NOTICE_ON_CREATE: Readonly<Record<TicketSource, boolean>> = {
  manual: true,
  email: true,
  automation: false,
  webhook: false,
  api: false,
  sdk_error: false,
  sdk_feedback: false,
  slack: false,
  widget: false,
  server: false,
};

/**
 * Pubblica `task.assigned` a `recipientUserId` per la task `ticketId`. La
 * forma dell'evento e il pubblico (solo lui, se vede la task; mai l'attore né
 * un agente) sono gli stessi per una riassegnazione e per una task nata
 * assegnata. Non lancia mai (`publishNotification`).
 */
export async function publishTaskAssigned(
  tx: DbOrTx,
  input: { ticketId: string; actorUserId: string; recipientUserId: string },
): Promise<void> {
  // La lettura sta in un SAVEPOINT (revisione della #175): un suo errore non
  // deve abortire la transazione del chiamante (una creazione o una
  // riassegnazione), che in Postgres altrimenti non accetta più comandi.
  let row: { number: number; projectId: string; code: string } | undefined;
  try {
    row = await (tx as Db).transaction(async (sp) => {
      const [found] = await sp
        .select({ number: tickets.number, projectId: tickets.projectId, code: projects.code })
        .from(tickets)
        .innerJoin(projects, eq(projects.id, tickets.projectId))
        .where(eq(tickets.id, input.ticketId));
      return found;
    });
  } catch (error) {
    console.warn(`[notify] task.assigned di ${input.ticketId}: lettura della task fallita, nessun avviso:`, error);
    return;
  }
  if (!row) return;
  await publishNotification(
    tx,
    {
      kind: "task.assigned",
      ticketId: input.ticketId,
      ticketNumber: row.number,
      projectId: row.projectId,
      projectCode: row.code,
      actorUserId: input.actorUserId,
    },
    { projectId: row.projectId, ticketId: input.ticketId, recipientUserIds: [input.recipientUserId] },
  );
}

/** Vero se `userId` è un agente (l'utente di sistema «Claude»). */
async function isAgentUser(tx: DbOrTx, userId: string): Promise<boolean> {
  const [row] = await tx.select({ isAgent: users.isAgent }).from(users).where(eq(users.id, userId));
  return row?.isAgent ?? false;
}

/**
 * Chi riceve `task.assigned` per una task APPENA NATA: nessuno senza una
 * persona che la crea, per una sorgente fuori da {@link ASSIGNED_NOTICE_ON_CREATE},
 * per una task nata CHIUSA (uno stato della famiglia `closed` all'INSERT, che
 * `tickets_state` riconosce mettendo `closed_at`: «Già fatta», uno stato
 * chiuso scelto alla creazione); altrimenti la regola della riassegnazione.
 */
export async function assignedOnCreateRecipient(tx: DbOrTx, ticket: Ticket, actorId: string | null): Promise<string | null> {
  if (actorId === null || !ASSIGNED_NOTICE_ON_CREATE[ticket.source]) return null;
  if (ticket.closedAt !== null) return null;
  const candidate = assignedRecipientOf(actorId, ticket.assigneeId);
  if (candidate === null) return null;
  return (await isAgentUser(tx, candidate)) ? null : candidate;
}

/**
 * Crea un ticket: la riga (numero per-progetto, `insertTicketRow`) e
 * l'avviso `task.assigned` a chi la riceve da un altro, nella STESSA
 * transazione. `db` può essere una transazione aperta (drizzle apre un
 * savepoint). L'avviso non fa mai fallire la creazione: le sue letture
 * (agente?, la task) stanno in un savepoint, e `publishNotification` non lancia.
 *
 * ⚠️ Costo noto, accettato (revisione della #175): l'avviso si scrive mentre la
 * transazione tiene ancora il lock della riga del progetto preso da
 * `insertTicketRow` per il numero. Le creazioni concorrenti nello STESSO
 * progetto aspettano anche le poche query dell'avviso. Non c'è niente da fare
 * senza spostare l'avviso fuori dalla transazione, e allora una creazione
 * annullata lascerebbe un avviso per una task che non esiste.
 */
export async function createTicket(db: DbOrTx, input: CreateTicketInput): Promise<Ticket> {
  const { actorId, ...row } = input;
  return (db as Db).transaction(async (tx) => {
    const ticket = await insertTicketRow(tx, row);
    let recipient: string | null = null;
    try {
      recipient = await tx.transaction((sp) => assignedOnCreateRecipient(sp, ticket, actorId));
    } catch (error) {
      console.warn(`[notify] task.assigned di ${ticket.id}: destinatario non calcolabile, nessun avviso:`, error);
    }
    if (recipient !== null && actorId !== null) {
      await publishTaskAssigned(tx, { ticketId: ticket.id, actorUserId: actorId, recipientUserId: recipient });
    }
    return ticket;
  });
}
