import { emailMessages, emailProposals, googleAccounts, notifications, users, type Db } from "@stubwise/db";
import { permissionForProposalAction, projectPermissionsOfUser } from "@stubwise/notifications";
import type { MailProposal, MailProposalAction, MailProposalStatus } from "@stubwise/shared";
import { and, eq, sql } from "drizzle-orm";
import type { DecideResult } from "./mail-proposals-decide.js";
import { decideCalendar } from "./mail-proposals-calendar.js";

/**
 * LE PROPOSTE DI PRIMA nella stessa forma delle condivise (area 6, F2, scelta
 * *(O)* per UNA fonte sola nel renderer): le `email_proposals` per casella
 * (`audience = mailbox_owner`), viste SOLO dal proprietario della casella,
 * come oggi. La vista si costruisce dalla loro CARD (le azioni del modello, in
 * ordine, con l'indice dell'opzione).
 *
 * Dal 29 nov 2026 SOLA LETTURA (scelta (b) del maintainer): la classificazione
 * di prima non c'è più e la migrazione 0249 ha chiuso scadute quelle ancora
 * aperte. Restano visibili nella storia della posta come decise, passate o
 * scadute; decidere risponde `already_handled`. Il modulo si toglie in un
 * rilascio futuro, quando la storia non serve più.
 */

/** I tipi del modello sulla card (le opzioni «Sposta» e «Non fare nulla» no). */
const MODEL_TYPES = new Set(["create_backlog_item", "create_milestone", "update_ticket", "comment_ticket", "record_decision", "acknowledge_reminder"]);

export interface CardEvent {
  options?: { label?: string }[];
  actions?: ({ type?: string } & Record<string, unknown>)[];
}

interface LegacyRow {
  proposal: typeof emailProposals.$inferSelect;
  message: typeof emailMessages.$inferSelect;
  card: CardEvent | null;
  notificationId: string | null;
  /** Lo stato della card del proprietario: chi l'ha chiusa e quando. */
  cardStatus: string | null;
  cardHandledAt: Date | null;
  cardHandledBy: string | null;
  /** La card è stata chiusa PASSANDO la proposta (esiste la `google.proposal_handed` della riga). */
  handed: boolean;
}

/** Le proposte di prima delle caselle di chi guarda, filtrate. */
export async function legacyRows(
  db: Db,
  viewerId: string,
  filter: { id?: string | undefined; messageId?: string | undefined; thread?: { threadId: string; accountId: string } | undefined },
): Promise<LegacyRow[]> {
  const conditions = [eq(emailProposals.audience, "mailbox_owner"), eq(googleAccounts.userId, viewerId)];
  if (filter.id) conditions.push(eq(emailProposals.id, filter.id));
  if (filter.messageId) conditions.push(eq(emailProposals.emailMessageId, filter.messageId));
  if (filter.thread) conditions.push(eq(emailMessages.threadId, filter.thread.threadId), eq(emailMessages.accountId, filter.thread.accountId));
  const rows = await db
    .select({
      proposal: emailProposals,
      message: emailMessages,
      card: notifications.event,
      notificationId: notifications.id,
      cardStatus: notifications.status,
      cardHandledAt: notifications.handledAt,
      cardHandledBy: notifications.handledByUserId,
      handed: sql<boolean>`exists (select 1 from ${notifications} h where h.kind = 'google.proposal_handed' and h.event->>'proposalId' = ${emailProposals.id}::text)`,
    })
    .from(emailProposals)
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .leftJoin(notifications, eq(notifications.id, emailProposals.proposalNotificationId))
    .where(and(...conditions))
    .orderBy(emailProposals.createdAt);
  return rows.map((r) => ({ ...r, card: (r.card as CardEvent | null) ?? null }));
}

/** Le azioni del modello della card, con l'indice dell'opzione corrispondente. */
export function modelActions(card: CardEvent | null): { action: MailProposalAction; optionIndex: number }[] {
  const out: { action: MailProposalAction; optionIndex: number }[] = [];
  for (const [optionIndex, raw] of (card?.actions ?? []).entries()) {
    if (!raw.type || !MODEL_TYPES.has(raw.type)) continue;
    const { type, ...rest } = raw;
    const args: Record<string, unknown> = { ...rest };
    if (type === "create_backlog_item") args.description = rest.body ?? "";
    if (type === "update_ticket") args.patch = { ...(rest.status ? { status: rest.status } : {}), ...(rest.priority ? { priority: rest.priority } : {}) };
    out.push({ action: { type: type as MailProposalAction["type"], args, label: card?.options?.[optionIndex]?.label ?? "" }, optionIndex });
  }
  return out;
}

/**
 * Chiusa SENZA che nessuno decidesse: scaduta (`expired`, la 0249), superata
 * da una mail successiva del thread (`superseded_by_message`) o risolta da una
 * mail del thread (`resolved_by_message`, chiusure automatiche §4). Si legge
 * `expired` («Non più da decidere»), non «Ignorata»: nessuno l'ha ignorata
 * (revisione della #164).
 */
export function closedUndecided(outcome: unknown): boolean {
  const type = typeof outcome === "object" && outcome !== null ? (outcome as Record<string, unknown>).type : undefined;
  return type === "expired" || type === "superseded_by_message" || type === "resolved_by_message";
}

export function legacyStatus(status: string, outcome?: unknown): MailProposalStatus {
  if (status === "actioned") return "confirmed";
  if (status === "ignored") return closedUndecided(outcome) ? "expired" : "ignored";
  if (status === "failed") return "failed";
  return "open";
}

/**
 * LA REGOLA, in un posto (produzione, 27 nov 2026): una proposta di prima si
 * decide dalla SUA card (`answerGoogleProposal` la reclama), quindi una card
 * già gestita la chiude, qualunque cosa dica ancora la riga. Succede quando
 * la card si archivia («segnata gestita», o `handled_action` nullo prima
 * della 0186) senza decidere: la riga resta `proposed` per sempre. Si DERIVA
 * a lettura, non si scrive sulla riga: un'archiviazione ripristinata riapre
 * la card, e con lei la proposta. Chiusa passandola: `handed`; altrimenti
 * nessuno ha fatto niente, cioè `ignored` («Non fare nulla»), con chi ha
 * chiuso la card e quando. La usano la vista, la decisione e il badge della
 * conversazione (`legacyOpenSql`), e le proposte del calendario per casella
 * (`mail-proposals-calendar.ts`), che si decidono dalla card allo stesso modo.
 */
export interface CardState {
  notificationId: string | null;
  cardStatus: string | null;
  cardHandledAt: Date | null;
  cardHandledBy: string | null;
  /** Chiusa PASSANDOLA (solo la posta si passa). */
  handed: boolean;
}

export function cardRule(stored: MailProposalStatus, card: CardState): {
  status: MailProposalStatus;
  /** Si decide adesso dalla card. */
  open: boolean;
  closedAt: Date | null;
  closedBy: string | null;
} {
  if (stored !== "open") return { status: stored, open: false, closedAt: null, closedBy: null };
  if (card.notificationId !== null && card.cardStatus === "handled") {
    return { status: card.handed ? "handed" : "ignored", open: false, closedAt: card.cardHandledAt, closedBy: card.cardHandledBy };
  }
  return { status: stored, open: card.notificationId !== null, closedAt: null, closedBy: null };
}

export function legacyState(row: Pick<LegacyRow, "proposal"> & CardState): ReturnType<typeof cardRule> {
  return cardRule(legacyStatus(row.proposal.status, row.proposal.outcome), row);
}

/** La stessa regola in SQL, per contare: aperta e con la card (se c'è) non gestita. */
export const legacyOpenSql = sql`(${emailProposals.status} in ('classified', 'proposed') and not exists (
  select 1 from ${notifications} c where c.id = ${emailProposals.proposalNotificationId} and c.status = 'handled'
))`;

/**
 * La vista di una proposta di prima, in SOLA LETTURA (29 nov 2026, scelta (b)
 * del maintainer): resta nella storia della posta come decisa o scaduta, ma
 * nessuna azione è possibile (la 0249 le ha chiuse; la classificazione di
 * prima non c'è più). La lettura si toglie in un rilascio futuro.
 */
export async function legacyView(db: Db, viewerId: string, row: LegacyRow): Promise<MailProposal | null> {
  const permissions = await projectPermissionsOfUser(db, viewerId, row.proposal.projectId);
  if (!permissions) return null;
  const actions = modelActions(row.card);
  const { status, closedAt, closedBy } = legacyState(row);
  const blockedIndices = actions.flatMap((a, i) => {
    const needed = permissionForProposalAction(a.action.type);
    return needed && !permissions.has(needed) ? [i] : [];
  });
  return {
    id: row.proposal.id,
    kind: "email",
    calendarOrigin: null,
    // Un rilascio propone solo le proposte condivise della posta (parte C).
    seemsDoneBy: null,
    autoDone: [],
    chainCreatedAt: null,
    summary: null,
    updatedAt: null,
    sources: [],
    meetingOrigin: null,
    messageId: row.message.id,
    projectId: row.proposal.projectId,
    status,
    createdAt: row.proposal.createdAt.toISOString(),
    excerpt: (row.message.textExcerpt ?? "").slice(0, 500),
    actions: actions.map((a) => a.action),
    canConfirm: false,
    canAlreadyDone: false,
    canHand: false,
    canReassign: false,
    // Il servizio di prima non conosce le modifiche ai campi.
    editable: false,
    blockedIndices,
    outsiders: [],
    // Una card chiusa senza decidere: chi l'ha chiusa e quando (una passata lo dice in `handed*`).
    decidedBy: closedBy && status === "ignored" ? ((await personOf(db, closedBy)) ?? null) : null,
    decidedAt: closedAt && status === "ignored" ? closedAt.toISOString() : null,
    confirmedIndices: [],
    results: [],
    alreadyDone: false,
    closedByMessage: false,
    error: row.proposal.error,
    handedAt: closedAt && status === "handed" ? closedAt.toISOString() : null,
    handedBy: closedBy && status === "handed" ? ((await personOf(db, closedBy)) ?? null) : null,
    sharedWith: [],
    origin: {
      threadId: row.message.threadId,
      accountId: row.message.accountId,
      from: row.message.fromName ? `${row.message.fromName} <${row.message.fromAddress}>` : row.message.fromAddress,
      subject: row.message.subject,
    },
  };
}

/**
 * Decidere da `/api/me/mail/proposals/:id/*` un id che non è una proposta
 * condivisa. Una proposta DI PRIMA non si decide più (29 nov 2026: la 0249 le
 * ha chiuse scadute, e la classificazione di prima non c'è più): risponde
 * `already_handled`, con chi l'aveva chiusa se si sa. Un id che non è di prima
 * può essere una proposta del calendario (F3b).
 */
export async function decideLegacy(
  db: Db,
  viewerId: string,
  id: string,
  decision:
    | { kind: "confirm"; indices?: number[] | undefined; edits?: unknown; alreadyDone?: true }
    | { kind: "ignore" }
    | { kind: "hand" }
    | { kind: "reassign"; projectId: string },
): Promise<DecideResult | null> {
  const [row] = await legacyRows(db, viewerId, { id });
  if (!row) return decideCalendar(db, viewerId, id, decision);
  const state = legacyState(row);
  return { ok: false, error: "already_handled", decidedBy: state.closedBy ? ((await personOf(db, state.closedBy)) ?? null) : null };
}

/** Il nome di una persona, mai la sua email intera (come `peopleByIds`). */
export async function personOf(db: Db, userId: string): Promise<{ userId: string; name: string } | undefined> {
  const [row] = await db.select({ userId: users.id, displayName: users.displayName, email: users.email }).from(users).where(eq(users.id, userId));
  return row ? { userId: row.userId, name: row.displayName ?? row.email.split("@")[0]! } : undefined;
}

export function mapError(error: string): DecideResult {
  if (error === "already_handled") return { ok: false, error: "already_handled", decidedBy: null };
  if (error === "forbidden") return { ok: false, error: "forbidden" };
  if (error === "not_found") return { ok: false, error: "not_found" };
  if (error === "invalid_project" || error === "target_gone") return { ok: false, error: "invalid_target" };
  return { ok: false, error: "invalid_selection" };
}
