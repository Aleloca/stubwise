import { projects, projectStatuses, ticketColumns, ticketEvents, ticketFollowers, tickets, users, blockerOfTransition, type Db, type Ticket } from "@stubwise/db";
import { effortFromSize, isoWeekToMonday, mondayToIsoWeek, planRecipientsOf, ticketTypeFor, uiTypeOf, type TaskPatch } from "@stubwise/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "./dispatch.js";
import type { TicketActivityChange } from "./format.js";
import { projectPermissionsOfUser } from "./project-access.js";
import { agentUserId } from "./product-docs-write.js";
import { publishNotification } from "./publish.js";
import { addTaskTypeChange, taskTypeColumns } from "./task-types.js";
import { publishTaskAssigned } from "./ticket-create.js";
import { descriptionUpdate, diffTicketEvents } from "./ticket-patch.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * LA MODIFICA DI UNA TASK dell'app nuova, con storia, follower e avvisi
 * (sviluppo prodotti, fetta 4.2, D7): spostata qui dal server
 * (`services/task-writes.ts`, `task-notify.ts`, `task-blocks.ts`) perché la
 * usa anche il worker, per il passo «aggiorna task» delle automazioni. Il
 * server la ri-esporta: nessuna rotta cambia, uno scrittore solo.
 */

/** `display_name` se c'è, altrimenti la parte locale dell'email. */
export function personName(row: { email: string; displayName: string | null }): string {
  const display = row.displayName?.trim();
  return display ? display : (row.email.split("@")[0] ?? row.email);
}

/** La data di inizio viene dopo la scadenza, con la patch applicata (D9 della fetta 2). */
export class StartAfterDueError extends Error {}

/** Una transizione verso active/closed di una task con un bloccante aperto (D1). */
export class BlockedByOpenError extends Error {
  constructor(
    readonly ticketId: string,
    readonly blockerId: string | null,
  ) {
    super(`blocked_by_open: ${ticketId}`);
  }
}

/** Lancia `BlockedByOpenError` se il cambio di stato è bloccato (la stessa regola del trigger). */
export async function assertNotBlocked(db: Db | Tx, ticketId: string, fromStatusId: string, toStatusId: string): Promise<void> {
  const blockerId = await blockerOfTransition(db, ticketId, fromStatusId, toStatusId);
  if (blockerId) throw new BlockedByOpenError(ticketId, blockerId);
}

/**
 * La regola di `canSeeTicket` per un utente qualsiasi (non chi chiede):
 * `tickets.view_all` nel progetto della task, oppure è lui ad averla chiesta.
 */
export async function canUserSeeTicket(db: Db | Tx, userId: string, ticketId: string): Promise<boolean> {
  // L'utente di sistema «Claude» lavora su ogni task che gli si assegna.
  if (userId === (await agentUserId(db))) return true;
  const [ticket] = await db
    .select({ projectId: tickets.projectId, requestedBy: tickets.requestedByUserId })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  if (!ticket) return false;
  const permissions = await projectPermissionsOfUser(db as Db, userId, ticket.projectId);
  return permissions !== null && (permissions.has("tickets.view_all") || ticket.requestedBy === userId);
}

export async function follow(db: Db | Tx, ticketId: string, userIds: (string | null | undefined)[]): Promise<void> {
  const agent = await agentUserId(db);
  // Claude non segue niente: non riceve notifiche. Né l'utente di servizio di una chiave API (0259).
  const candidates = [...new Set(userIds.filter((id): id is string => !!id && id !== agent))];
  if (candidates.length === 0) return;
  const services = new Set(
    (await db.select({ id: users.id }).from(users).where(and(inArray(users.id, candidates), eq(users.isApiKey, true)))).map((r) => r.id),
  );
  const ids = candidates.filter((id) => !services.has(id));
  if (ids.length === 0) return;
  await db
    .insert(ticketFollowers)
    .values(ids.map((userId) => ({ ticketId, userId })))
    .onConflictDoNothing();
}

/** Le colonne che una patch dell'app nuova scrive, già tradotte nel modello del DB. */
export function updatesFor(current: Ticket, patch: TaskPatch): Partial<Ticket> {
  const updates: Partial<Ticket> = {};
  if (patch.title !== undefined) updates.title = patch.title;
  // I1: con un design attivo la descrizione è l'originale (`originContent`).
  if (patch.description !== undefined) Object.assign(updates, descriptionUpdate(current, patch.description));
  if (patch.statusId !== undefined) updates.statusId = patch.statusId;
  if (patch.departmentId !== undefined) updates.departmentId = patch.departmentId;
  // Uguale a com'è non si scrive (fix della review della fetta 2): un plan o
  // una patch senza cambiamenti non fa l'UPDATE, che sposterebbe `updated_at`
  // (l'inattività delle ferme).
  if (patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId) updates.assigneeId = patch.assigneeId;
  if (patch.size !== undefined) updates.effort = effortFromSize(patch.size);
  if (patch.dueDate !== undefined) updates.dueDate = patch.dueDate;
  if (patch.startDate !== undefined && patch.startDate !== current.startDate) updates.startDate = patch.startDate;
  // Il lunedì nel DB; il consolidamento dello slittamento lo fa il trigger.
  if (patch.plannedWeek !== undefined) {
    const monday = patch.plannedWeek === null ? null : isoWeekToMonday(patch.plannedWeek);
    if (monday !== current.plannedWeek) updates.plannedWeek = monday;
  }
  if (patch.milestoneId !== undefined) updates.milestoneId = patch.milestoneId;
  if (patch.clientId !== undefined && patch.clientId !== current.clientId) updates.clientId = patch.clientId;
  if (patch.labels !== undefined) updates.labels = patch.labels;
  if (patch.priority !== undefined) updates.priority = patch.priority;
  if (patch.type !== undefined && uiTypeOf(current.type) !== patch.type) updates.type = ticketTypeFor(patch.type);
  // Il tipo di task del progetto, già validato (`taskTypeWrite`): porta `type = 'task'` se serve.
  Object.assign(updates, taskTypeColumns(current, patch.taskTypeId));
  return updates;
}

/** La settimana EFFETTIVA di una task (slittamento compreso), `YYYY-Www`. */
export async function effectiveWeekOf(tx: Db | Tx, ticketId: string): Promise<string | null> {
  const [row] = await tx
    .select({
      week: sql<string | null>`to_char(stubwise_effective_week(${tickets.plannedWeek}, ${tickets.closedAt}), 'YYYY-MM-DD')`,
    })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  return row?.week ? mondayToIsoWeek(row.week) : null;
}

/**
 * Applica una patch a una task DENTRO `tx`, con gli eventi della timeline.
 * Il cambio di stato scrive lo `status_changed` di oggi (`from`/`to`
 * dell'enum, che leggono storia del ticket e mobile) più gli id degli stati
 * (`fromStatusId`/`toStatusId`), con cui l'attività mostra il nome dello stato
 * anche fra due stati personalizzati della stessa famiglia.
 *
 * Fetta 2: anche settimana (`planned_week_changed`, dalla settimana EFFETTIVA
 * di prima, `YYYY-Www`), reparto (`department_changed`, id) e taglia
 * (`effort_changed`, effort 1–5): sono scritture UMANE, e solo questa
 * funzione le scrive — la riassegnazione d'ufficio quando si elimina un
 * reparto resta fuori dal feed. `task.assigned` va a chi riceve la task da un
 * altro; `planning.changed` (a chi l'aveva) solo con `notifyPlanning`, cioè
 * dalla rotta di pianificazione, come nel prototipo.
 */
export async function applyTaskPatch(
  tx: Tx,
  actorId: string,
  current: Ticket,
  patch: TaskPatch,
  opts: {
    notifyPlanning?: boolean;
    /** Sviluppo prodotti, fetta 4.2 (D12): la modifica la fa un'automazione; la storia lo dice («via automazione»). */
    automationRunId?: string;
  } = {},
): Promise<Ticket> {
  const updates = updatesFor(current, patch);
  if (Object.keys(updates).length === 0) return current;
  // fetta 2 (D9): l'inizio non viene dopo la scadenza, con la patch applicata (prima del CHECK).
  const start = updates.startDate !== undefined ? updates.startDate : current.startDate;
  const due = updates.dueDate !== undefined ? updates.dueDate : current.dueDate;
  if (start && due && start > due) throw new StartAfterDueError();
  // fetta 2 (D3): la verifica preventiva del blocco; l'autorità resta il trigger.
  if (updates.statusId !== undefined) await assertNotBlocked(tx, current.id, current.statusId, updates.statusId);
  const fromWeek = updates.plannedWeek !== undefined ? await effectiveWeekOf(tx, current.id) : null;
  const [updated] = await tx.update(tickets).set(updates).where(eq(tickets.id, current.id)).returning(ticketColumns);
  const events: { kind: (typeof ticketEvents.$inferInsert)["kind"]; payload: Record<string, unknown> }[] =
    diffTicketEvents(current, updates).map((e) => ({ kind: e.kind, payload: e.payload as Record<string, unknown> }));
  if (updates.statusId !== undefined && updates.statusId !== current.statusId) {
    events.push({
      kind: "status_changed",
      payload: {
        from: current.status,
        to: updated!.status,
        fromStatusId: current.statusId,
        toStatusId: updated!.statusId,
      },
    });
  }
  const toWeek = updated!.plannedWeek ? mondayToIsoWeek(updated!.plannedWeek) : null;
  if (updates.plannedWeek !== undefined && fromWeek !== toWeek) {
    events.push({ kind: "planned_week_changed", payload: { from: fromWeek, to: toWeek } });
  }
  if (updates.departmentId !== undefined && updates.departmentId !== current.departmentId) {
    events.push({ kind: "department_changed", payload: { from: current.departmentId, to: updates.departmentId } });
  }
  if (updates.effort !== undefined && updates.effort !== current.effort) {
    events.push({ kind: "effort_changed", payload: { from: current.effort, to: updates.effort } });
  }
  // Il tipo di task del progetto nella storia (D4): sul `type_changed`, anche quando lo azzera il trigger.
  await addTaskTypeChange(tx, current, updated!, events);
  if (events.length > 0) {
    const via = opts.automationRunId ? { automationRunId: opts.automationRunId } : {};
    await tx.insert(ticketEvents).values(events.map((e) => ({ ...e, payload: { ...e.payload, ...via }, ticketId: current.id, actorId })));
  }
  // Assegnare resta permesso anche a chi non vede la task (lo dice
  // `assigneeWithoutAccess`), ma un follower riceve solo ciò che vede.
  if (updates.assigneeId && (await canUserSeeTicket(tx, updates.assigneeId, current.id))) {
    await follow(tx, current.id, [updates.assigneeId]);
  }

  // Chi riceve gli avvisi personali: la regola del prototipo, una sola.
  const reassigned = updates.assigneeId !== undefined && updates.assigneeId !== current.assigneeId;
  // Senza la settimana nella patch, prima e dopo coincidono: «spostata» no.
  const weekChanged = updates.plannedWeek !== undefined;
  // Claude non riceve `task.assigned` (R-K5): la stessa regola della task
  // nata assegnata (`assignedRecipientOf`, dentro `planRecipientsOf`).
  const agent = reassigned ? await agentUserId(tx) : null;
  const recipients = planRecipientsOf(
    actorId,
    { assigneeId: current.assigneeId, plannedWeek: weekChanged ? fromWeek : null },
    { assigneeId: updated!.assigneeId, week: weekChanged ? toWeek : null },
    (id) => id === agent,
  );
  const planningChanged = opts.notifyPlanning ? recipients.planningChanged : [];
  const [person] = updated!.assigneeId
    ? await tx
        .select({ email: users.email, displayName: users.displayName })
        .from(users)
        .where(eq(users.id, updated!.assigneeId))
    : [];
  if (recipients.assigned) {
    await notifyTaskPeople(tx, {
      kind: "task.assigned",
      ticketId: current.id,
      actorUserId: actorId,
      recipientUserId: recipients.assigned,
    });
  }
  for (const recipientUserId of planningChanged) {
    await notifyTaskPeople(tx, {
      kind: "planning.changed",
      ticketId: current.id,
      actorUserId: actorId,
      recipientUserId,
      fromWeek: weekChanged ? fromWeek : toWeek,
      toWeek,
      fromAssigneeId: current.assigneeId,
      toAssigneeId: updated!.assigneeId,
      toAssigneeName: person ? personName(person) : null,
    });
  }

  // I follower sanno dei cambi UMANI di stato e assegnatario (Task 9). Il
  // `summary` è un dato (nome dello stato, nome della persona), la frase la
  // mette il template della lingua di chi legge.
  if (updates.statusId !== undefined && updates.statusId !== current.statusId) {
    const [status] = await tx
      .select({ name: projectStatuses.name })
      .from(projectStatuses)
      .where(eq(projectStatuses.id, updated!.statusId));
    await notifyTaskActivity(tx, { ticketId: current.id, actorUserId: actorId, change: "status", summary: status?.name ?? "" });
  }
  if (reassigned) {
    // Chi ha già la card precisa (`task.assigned`, `planning.changed`) non
    // riceve anche l'attività.
    const precise = [...(recipients.assigned ? [recipients.assigned] : []), ...planningChanged];
    await notifyTaskActivity(tx, {
      ticketId: current.id,
      actorUserId: actorId,
      change: "assignee",
      summary: person ? personName(person) : "—",
      ...(precise.length > 0 ? { excludeUserIds: precise } : {}),
    });
  }
  return updated!;
}


/**
 * L'attività di una task seguita (integrazione area 2, fetta 1): pubblica
 * `ticket.activity` ai follower della task tranne chi ha fatto il cambio.
 *
 * La chiamano SOLO le scritture UMANE: un cambio di stato o di assegnatario
 * dall'app nuova (`services/task-writes.ts`) e un commento
 * (`POST /api/tickets/:ticketId/comments`). Mai gli scrittori di sistema
 * (pipeline, webhook, triage, intake): hanno già le loro notifiche.
 *
 * Gira nella transazione della scrittura; `publishNotification` non lancia
 * mai, quindi la scrittura non fallisce per una notifica.
 */
export async function notifyTaskActivity(
  tx: DbOrTx,
  input: {
    ticketId: string;
    actorUserId: string | null;
    change: TicketActivityChange;
    summary: string;
    /** Solo per un commento: il riferimento, mai il testo. */
    commentId?: string;
    /** Chi ha già una card più precisa per la stessa azione (decisioni). */
    excludeUserIds?: string[];
  },
): Promise<void> {
  const [row] = await tx
    .select({ number: tickets.number, projectId: tickets.projectId, code: projects.code })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(eq(tickets.id, input.ticketId));
  if (!row) return;
  await publishNotification(
    tx,
    {
      kind: "ticket.activity",
      ticketId: input.ticketId,
      ticketNumber: row.number,
      projectId: row.projectId,
      projectCode: row.code,
      change: input.change,
      summary: input.summary,
      actorUserId: input.actorUserId,
      ...(input.commentId ? { commentId: input.commentId } : {}),
    },
    {
      projectId: row.projectId,
      ticketId: input.ticketId,
      ...(input.excludeUserIds ? { excludeUserIds: input.excludeUserIds } : {}),
    },
  );
}

/** L'inizio di un testo, su una riga: il dato di un `ticket.activity` di commento. */
export function excerpt(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Gli avvisi PERSONALI della pianificazione (fetta 2): `task.assigned` a chi
 * riceve una task da un altro, `planning.changed` a chi la aveva quando un
 * altro la sposta, la toglie dal piano o la dà a qualcun altro. CHI li riceve
 * lo decide la scrittura con `planRecipientsOf` di `@stubwise/shared`;
 * `publishNotification` li riduce a chi vede la task e toglie l'attore.
 */
export async function notifyTaskPeople(
  tx: DbOrTx,
  input:
    | { kind: "task.assigned"; ticketId: string; actorUserId: string; recipientUserId: string }
    | {
        kind: "planning.changed";
        ticketId: string;
        actorUserId: string;
        recipientUserId: string;
        fromWeek: string | null;
        toWeek: string | null;
        fromAssigneeId: string | null;
        toAssigneeId: string | null;
        toAssigneeName: string | null;
      },
): Promise<void> {
  // `task.assigned` ha UNA pubblicazione, condivisa con la task nata
  // assegnata (`createTicket` di `@stubwise/notifications`).
  if (input.kind === "task.assigned") {
    await publishTaskAssigned(tx, input);
    return;
  }
  const [row] = await tx
    .select({ number: tickets.number, projectId: tickets.projectId, code: projects.code })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(eq(tickets.id, input.ticketId));
  if (!row) return;
  const base = {
    ticketId: input.ticketId,
    ticketNumber: row.number,
    projectId: row.projectId,
    projectCode: row.code,
    actorUserId: input.actorUserId,
  };
  await publishNotification(
    tx,
    {
      kind: "planning.changed",
      ...base,
      fromWeek: input.fromWeek,
      toWeek: input.toWeek,
      fromAssigneeId: input.fromAssigneeId,
      toAssigneeId: input.toAssigneeId,
      toAssigneeName: input.toAssigneeName,
    },
    { projectId: row.projectId, ticketId: input.ticketId, recipientUserIds: [input.recipientUserId] },
  );
}
