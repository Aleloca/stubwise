import {
  backlogItemRequesters,
  backlogItemTickets,
  backlogItems,
  departmentMembers,
  departments,
  milestones,
  projectClients,
  projectStatuses,
  projects,
  ticketEvents,
  ticketFollowers,
  tickets,
  users,
  type Db, ticketColumns } from "@stubwise/db";
import {
  effortFromSize,
  compareWeeks,
  currentIsoWeek,
  isoWeekToMonday,
  mondayToIsoWeek,
  planBlock,
  planRecipientsOf,
  ticketTypeFor,
  uiTypeOf,
  type NewTaskBody,
  type TaskPatch,
  type TaskViewData,
} from "@stubwise/shared";
import { and, asc, eq, inArray, notInArray, sql, isNull } from "drizzle-orm";
import { applyTaskPatch, canUserSeeTicket, effectiveWeekOf, follow, projectViewerIds, StartAfterDueError, TaskTypeGoneError, taskTypeWrite } from "@stubwise/notifications";
// La modifica di una task sta in `@stubwise/notifications` (fetta 4.2 dello sviluppo prodotti, D7): la usa anche il worker.
export { applyTaskPatch };
import { projectIdsWithPermission, projectPermissionsFor, projectPermissionsOfUser } from "../auth/access.js";
import { backlogVisibleSql } from "./backlog-visibility.js";
import { closeRefineSessionForItem } from "./backlog-refine.js";
import { createTicket, type Ticket } from "../db/tickets.js";
import { assigneeState, descriptionUpdate, diffTicketEvents } from "./tickets.js";
import { loadTaskViews, visibleTasksCondition, type TaskViewer } from "./task-view.js";
import { asBlocked, assertNotBlocked, blockedMessage, visibleBlockerCode } from "./task-blocks.js";
import { personName } from "./people.js";
import { notifyTaskActivity, notifyTaskPeople } from "./task-notify.js";
import { agentUserId, claudeAssignGuard, startClaudeRuns, type ClaudeStartOptions } from "./claude-assign.js";
import { linkMessage, messageLinkable } from "../chat/links.js";
import { inheritedClientOfRequest } from "./project-client-refs.js";

/**
 * Le scritture delle task dall'app nuova (integrazione area 2, fetta 1).
 *
 * - Una task creata qui NON passa dall'intake del backlog
 *   (`maybeEnqueueBacklogIntake`): è una task per definizione; le richieste si
 *   mandano da Requests (fetta 4). Web vecchio, MCP e SDK restano come oggi.
 * - Lo stato vero è `status_id`: l'enum lo deriva il trigger
 *   (`docs/invariants/tasks.md`), qui non si scrive mai a mano.
 * - Il tipo si riscrive solo se il tipo MOSTRATO cambia (`feedback` resta
 *   `feedback` finché resta una funzionalità).
 * - Chi crea e chi è assegnato seguono la task (da ora in avanti).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type TaskWriteError =
  | "status_not_in_project"
  | "department_not_found"
  | "assignee_not_found"
  /** Review di F1 (m9): l'assegnatario è disattivato (422). */
  | "user_deactivated"
  | "milestone_cross_project"
  | "request_not_found"
  | "request_not_convertible"
  | "past_week"
  /** Il messaggio della Chat da cui nasce non si legge, o è eliminato (area 4, fetta 2). */
  | "chat_message_not_found"
  /** Assegnare Claude avvia il lavoro: chiede `runs.start` nel progetto (fetta 3e). */
  | "claude_assign_forbidden"
  /** Il cliente di progetto non è un cliente VIVO dello stesso progetto (4 dic 2026). */
  | "invalid_client"
  /** Il tipo di task non è un tipo VIVO dello stesso progetto, o la task non è un'attività (Sviluppo prodotti, fetta 1a). */
  | "invalid_task_type"
  /** La data di inizio viene dopo la scadenza (Sviluppo prodotti, fetta 2, D9). */
  | "start_after_due"
  /** La task ha un bloccante aperto e non entra in active o closed (Sviluppo prodotti, fetta 2, D1–D3): 409. */
  | "blocked_by_open";

export type TaskWriteResult = { ok: true; task: TaskViewData } | { ok: false; error: TaskWriteError; message?: string };

/** Il nome del CHECK violato (23514), risalendo la catena dei `cause` (Drizzle incapsula il driver). */
function checkViolationConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  while (current instanceof Error) {
    const err = current as Error & { code?: unknown; constraint_name?: unknown };
    if (err.code === "23514" && typeof err.constraint_name === "string") return err.constraint_name;
    current = current.cause;
  }
  return undefined;
}

/**
 * Un errore della transazione di una patch come risultato (Sviluppo prodotti, fetta 2): inizio
 * dopo la scadenza, o un bloccante aperto (col codice del bloccante solo se
 * chi agisce lo vede, D8). Altrimenti null.
 */
async function patchRefusal(db: Db, viewer: TaskViewer, error: unknown): Promise<{ ok: false; error: TaskWriteError; message?: string } | null> {
  // Il CHECK del DB per nome (review della #220, B8): una corsa dopo la verifica di `applyTaskPatch`.
  if (error instanceof StartAfterDueError || checkViolationConstraint(error) === "tickets_start_before_due_chk") return { ok: false, error: "start_after_due" };
  const blocked = asBlocked(error);
  if (blocked) return { ok: false, error: "blocked_by_open", message: blockedMessage(await visibleBlockerCode(db, viewer, blocked.blockerId)) };
  return null;
}

async function viewOf(db: Db, viewer: TaskViewer, ticketId: string): Promise<TaskViewData> {
  const [loaded] = await loadTaskViews(db, viewer, [eq(tickets.id, ticketId)], 1);
  if (!loaded) throw new Error(`task ${ticketId} non visibile dopo la scrittura`);
  return loaded.view;
}

async function statusInProject(db: Db | Tx, statusId: string, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: projectStatuses.id })
    .from(projectStatuses)
    .where(and(eq(projectStatuses.id, statusId), eq(projectStatuses.projectId, projectId)));
  return row !== undefined;
}

async function departmentExists(db: Db | Tx, id: string): Promise<boolean> {
  const [row] = await db.select({ id: departments.id }).from(departments).where(eq(departments.id, id));
  return row !== undefined;
}

async function milestoneInProject(db: Db | Tx, id: string, projectId: string): Promise<boolean> {
  const [row] = await db.select({ projectId: milestones.projectId }).from(milestones).where(eq(milestones.id, id));
  return row?.projectId === projectId;
}

/** Il primo reparto della persona (posizione minima), se ne ha. */
async function firstDepartmentOf(db: Db | Tx, userId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ id: departmentMembers.departmentId })
    .from(departmentMembers)
    .where(eq(departmentMembers.userId, userId))
    .orderBy(asc(departmentMembers.position), asc(departmentMembers.departmentId))
    .limit(1);
  return row?.id;
}

/** Le validazioni dei campi che puntano ad altro (stato, reparto, persona, traguardo). */
async function validateRefs(
  db: Db | Tx,
  projectId: string,
  refs: { statusId?: string; departmentId?: string; assigneeId?: string | null; milestoneId?: string | null; clientId?: string | null },
): Promise<TaskWriteError | null> {
  if (refs.statusId && !(await statusInProject(db, refs.statusId, projectId))) return "status_not_in_project";
  if (refs.departmentId && !(await departmentExists(db, refs.departmentId))) return "department_not_found";
  if (typeof refs.assigneeId === "string") {
    const state = await assigneeState(db, refs.assigneeId);
    if (state === "missing") return "assignee_not_found";
    if (state === "deactivated") return "user_deactivated";
  }
  if (typeof refs.milestoneId === "string" && !(await milestoneInProject(db, refs.milestoneId, projectId))) {
    return "milestone_cross_project";
  }
  // Il cliente di progetto: solo uno VIVO dello STESSO progetto (la FK composta fa da rete).
  if (typeof refs.clientId === "string" && !(await liveClientInProject(db, refs.clientId, projectId))) return "invalid_client";
  return null;
}

async function liveClientInProject(db: Db | Tx, clientId: string, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: projectClients.id })
    .from(projectClients)
    .where(and(eq(projectClients.id, clientId), eq(projectClients.projectId, projectId), isNull(projectClients.archivedAt)));
  return Boolean(row);
}

export async function createTask(
  db: Db,
  viewer: TaskViewer,
  body: NewTaskBody,
  start: ClaudeStartOptions = {},
): Promise<TaskWriteResult> {
  const invalid = (await validateRefs(db, body.projectId, body)) ?? (await claudeAssignGuard(db, viewer, body.projectId, body.assigneeId));
  if (invalid) return { ok: false, error: invalid };
  // Il tipo di task del progetto (Sviluppo prodotti, fetta 1a): solo su un'attività.
  const taskType = await taskTypeWrite(db, body.projectId, null, { taskTypeId: body.taskTypeId, type: ticketTypeFor(body.type) });
  if (!taskType.ok) return { ok: false, error: taskType.error };
  if (await isPastWeek(db, null, body.plannedWeek)) return { ok: false, error: "past_week" };
  if (body.chatMessageId && !(await messageLinkable(db, viewer, body.chatMessageId))) {
    return { ok: false, error: "chat_message_not_found" };
  }
  if (body.requestId) {
    // Solo una voce che chi chiede VEDE (la regola di `backlog.view_all`,
    // quella di to-convert): una invisibile risponde come un'inesistente
    // (fix della review della fetta 3), così 400/409/201 non dicono se esiste.
    const visible = backlogVisibleSql(await projectIdsWithPermission(db, viewer, "backlog.view_all"), viewer.id);
    const [item] = await db
      .select({ projectId: backlogItems.projectId, status: backlogItems.status })
      .from(backlogItems)
      .where(and(eq(backlogItems.id, body.requestId), ...(visible ? [visible] : [])));
    if (item?.projectId !== body.projectId) return { ok: false, error: "request_not_found" };
    // Come nel prototipo: una voce già convertita o archiviata non si converte.
    if (item.status === "converted" || item.status === "archived") return { ok: false, error: "request_not_convertible" };
    // Trasformare una richiesta chiede `tickets.create` (lo verifica la
    // rotta): «crea una task da zero o da una richiesta», design dell'area 2.
  }
  const seesAll = body.requestId
    ? ((await projectPermissionsFor(db, viewer, body.projectId))?.has("tickets.view_all") ?? false)
    : false;
  const created = db.transaction(async (tx) => {
    // Il tipo di task di nuovo DENTRO la transazione, con la riga bloccata in
    // condivisione (review della #215): un tipo archiviato nel frattempo non entra.
    if (body.taskTypeId && !(await taskTypeWrite(tx, body.projectId, null, { taskTypeId: body.taskTypeId, type: ticketTypeFor(body.type) })).ok) {
      throw new TaskTypeGoneError();
    }
    if (body.requestId) {
      // La richiesta diventa `converted` per PRIMA cosa (fix della fetta 3,
      // la claim di `convertBacklogItem`): due conversioni concorrenti si
      // serializzano sulla riga della voce, e la seconda esce senza aver
      // creato niente. La sua sessione di refinement si chiude.
      const claimed = await tx
        .update(backlogItems)
        .set({ status: "converted" })
        .where(and(eq(backlogItems.id, body.requestId), notInArray(backlogItems.status, ["converted", "archived"])))
        .returning({ id: backlogItems.id });
      if (claimed.length === 0) return null;
      await closeRefineSessionForItem(tx, body.requestId);
    }
    // La task nata da una richiesta eredita il richiedente PIÙ VECCHIO della
    // voce, come `convertBacklogItem` (fix della review della fetta 3); effort
    // e piano no, come nel prototipo. Eccezione: chi converte senza
    // `tickets.view_all` resta richiedente se il più vecchio è un altro,
    // altrimenti non vedrebbe la task che ha appena creato.
    let requestedBy = viewer.id;
    if (body.requestId) {
      const [oldest] = await tx
        .select({ userId: backlogItemRequesters.userId })
        .from(backlogItemRequesters)
        .where(eq(backlogItemRequesters.itemId, body.requestId))
        .orderBy(asc(backlogItemRequesters.requestedAt), asc(backlogItemRequesters.userId))
        .limit(1);
      if (oldest && (oldest.userId === viewer.id || seesAll)) requestedBy = oldest.userId;
    }
    const departmentId = body.departmentId ?? (await firstDepartmentOf(tx, viewer.id));
    const [firstTodo] = await tx
      .select({ id: projectStatuses.id })
      .from(projectStatuses)
      .where(and(eq(projectStatuses.projectId, body.projectId), eq(projectStatuses.family, "todo")))
      .orderBy(asc(projectStatuses.position))
      .limit(1);
    // Il cliente di progetto (4 dic 2026), già validato. Senza clientId nel
    // body, una task nata da una richiesta eredita il cliente della richiesta
    // se è ancora vivo (decisione del 5 dic 2026); un clientId esplicito, anche
    // `null`, vince. Nell'INSERT (Sviluppo prodotti, fetta 3, D12): `task.created` lo porta già.
    const clientId =
      body.clientId !== undefined ? body.clientId : body.requestId ? await inheritedClientOfRequest(tx, body.requestId) : null;
    // `createTicket` apre una transazione sua: dentro `tx` diventa un savepoint.
    // Pubblica anche `task.assigned` a chi la riceve da `viewer` (aperta).
    const ticket = await createTicket(tx as unknown as Db, {
      actorId: viewer.id,
      projectId: body.projectId,
      title: body.title,
      body: body.description ?? "",
      type: ticketTypeFor(body.type),
      priority: body.priority ?? "medium",
      source: "manual",
      ...(body.assigneeId ? { assigneeId: body.assigneeId } : {}),
      requestedByUserId: requestedBy,
      // Senza reparto il trigger mette il ripiego.
      ...(departmentId ? { departmentId } : {}),
      statusId: body.statusId ?? firstTodo?.id,
      effort: effortFromSize(body.size ?? null),
      milestoneId: body.milestoneId ?? null,
      ...(body.plannedWeek ? { plannedWeek: isoWeekToMonday(body.plannedWeek) } : {}),
      // Nell'INSERT (review della #215): `task.created` porta già il tipo.
      ...(taskType.set.taskTypeId ? { taskTypeId: taskType.set.taskTypeId } : {}),
      ...(clientId ? { clientId } : {}),
    });
    // Chi crea vede la task (l'ha chiesta lui); l'assegnatario segue solo se la vede.
    await follow(tx, ticket.id, [
      viewer.id,
      body.assigneeId && (await canUserSeeTicket(tx, body.assigneeId, ticket.id)) ? body.assigneeId : null,
    ]);
    if (body.requestId) {
      await tx
        .insert(backlogItemTickets)
        .values({ itemId: body.requestId, ticketId: ticket.id, role: "converted_to" })
        .onConflictDoNothing();
    }
    // «→ AUD-14» sul messaggio da cui è nata, nella stessa transazione.
    if (body.chatMessageId) {
      await linkMessage(tx, { messageId: body.chatMessageId, ticketId: ticket.id, createdBy: viewer.id });
    }
    return ticket.id;
  });
  const ticketId = await created.catch((error: unknown) => {
    if (error instanceof TaskTypeGoneError) return "invalid_task_type" as const;
    throw error;
  });
  if (ticketId === "invalid_task_type") return { ok: false, error: "invalid_task_type" };
  if (ticketId === null) return { ok: false, error: "request_not_convertible" };
  const claudeRun =
    body.assigneeId && body.assigneeId === (await agentUserId(db))
      ? (await startClaudeRuns(db, viewer, [{ ticketId, projectId: body.projectId }], start)).get(ticketId)
      : undefined;
  return { ok: true, task: { ...(await viewOf(db, viewer, ticketId)), claudeRun: claudeRun ?? null } };
}

/**
 * Una settimana PASSATA non si scrive (fix della review della fetta 2):
 * gonfierebbe `slipCount`, che è un dato mostrato. Eccezione: la settimana
 * EFFETTIVA attuale della task (la corrente di una slittata, quella di
 * chiusura di una chiusa), che per chi guarda è un no-op. Il «passato» è
 * rispetto alla settimana corrente di Europe/Rome (`currentIsoWeek`).
 */
async function isPastWeek(db: Db | Tx, ticketId: string | null, week: string | null | undefined): Promise<boolean> {
  if (!week || compareWeeks(week, currentIsoWeek(new Date())) >= 0) return false;
  return ticketId === null || (await effectiveWeekOf(db, ticketId)) !== week;
}

export async function updateTask(
  db: Db,
  viewer: TaskViewer,
  ticketId: string,
  patch: TaskPatch,
  start: ClaudeStartOptions = {},
): Promise<TaskWriteResult> {
  const [current] = await db.select(ticketColumns).from(tickets).where(eq(tickets.id, ticketId));
  if (!current) throw new Error(`task ${ticketId} assente dopo il controllo d'accesso`);
  // Lo stesso cliente che ha già (anche se nel frattempo archiviato) non è un cambio: non si rivalida.
  const refs = patch.clientId === current.clientId ? { ...patch, clientId: undefined } : patch;
  const invalid = (await validateRefs(db, current.projectId, refs)) ?? (await claudeAssignGuard(db, viewer, current.projectId, patch.assigneeId));
  if (invalid) return { ok: false, error: invalid };
  const taskType = await taskTypeWrite(db, current.projectId, current, { taskTypeId: patch.taskTypeId, type: patch.type && ticketTypeFor(patch.type) });
  if (!taskType.ok) return { ok: false, error: taskType.error };
  if (await isPastWeek(db, current.id, patch.plannedWeek)) return { ok: false, error: "past_week" };
  try {
    await db.transaction(async (tx) => {
      // Il tipo di task di nuovo DENTRO la transazione, con la riga bloccata (review della #215).
      if (patch.taskTypeId && !(await taskTypeWrite(tx, current.projectId, current, { taskTypeId: patch.taskTypeId, type: patch.type && ticketTypeFor(patch.type) })).ok) {
        throw new TaskTypeGoneError();
      }
      await applyTaskPatch(tx, viewer.id, current, patch);
    });
  } catch (error) {
    if (error instanceof TaskTypeGoneError) return { ok: false, error: "invalid_task_type" };
    const refusal = await patchRefusal(db, viewer, error);
    if (refusal) return refusal;
    throw error;
  }
  const agent = await agentUserId(db);
  const claudeRun =
    agent && patch.assigneeId === agent && current.assigneeId !== agent
      ? (await startClaudeRuns(db, viewer, [{ ticketId, projectId: current.projectId }], start)).get(ticketId)
      : undefined;
  return { ok: true, task: { ...(await viewOf(db, viewer, ticketId)), claudeRun: claudeRun ?? null } };
}

export type BulkPatch = Pick<
  TaskPatch,
  "statusId" | "assigneeId" | "milestoneId" | "size" | "departmentId" | "plannedWeek" | "clientId" | "taskTypeId"
>;

export type BulkResult =
  | { ok: true; tasks: TaskViewData[] }
  | { ok: false; error: "not_found" }
  | { ok: false; error: "forbidden"; codes: string[] }
  | { ok: false; error: "status_cross_project" }
  | { ok: false; error: TaskWriteError; message?: string };

/**
 * Azioni in blocco: `tickets.edit` verificato PER TASK, tutto o niente. Una
 * task che chi agisce non vede rende la richiesta un 404 (come per una sola),
 * così il codice di una task invisibile non esce in un 403.
 */
export async function bulkUpdateTasks(
  db: Db,
  viewer: TaskViewer,
  ids: string[],
  patch: BulkPatch,
  start: ClaudeStartOptions = {},
): Promise<BulkResult> {
  const unique = [...new Set(ids)];
  const visible = await visibleTasksCondition(db, viewer);
  const rows = await db
    .select({ t: ticketColumns, code: projects.code })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(and(inArray(tickets.id, unique), ...(visible ? [visible] : [])));
  if (rows.length !== unique.length) return { ok: false, error: "not_found" };

  const projectIds = [...new Set(rows.map((r) => r.t.projectId))];
  const canEdit = new Map<string, boolean>();
  for (const pid of projectIds) {
    canEdit.set(pid, (await projectPermissionsFor(db, viewer, pid))?.has("tickets.edit") ?? false);
  }
  const refused = rows.filter((r) => !canEdit.get(r.t.projectId)).map((r) => `${r.code}-${r.t.number}`);
  if (refused.length > 0) return { ok: false, error: "forbidden", codes: refused };

  if (patch.statusId !== undefined && projectIds.length > 1) return { ok: false, error: "status_cross_project" };
  // Lo stesso cliente che TUTTE le task hanno già (anche archiviato) non è un
  // cambio: non si rivalida, come nella patch singola (review della #193).
  const sameClient = typeof patch.clientId === "string" && rows.every(({ t }) => t.clientId === patch.clientId);
  const refs = sameClient ? { ...patch, clientId: undefined } : patch;
  for (const pid of projectIds) {
    const invalid = (await validateRefs(db, pid, refs)) ?? (await claudeAssignGuard(db, viewer, pid, patch.assigneeId));
    if (invalid) return { ok: false, error: invalid };
  }
  // Il tipo di task: valido per il progetto di OGNI task (tutto o niente); lo stesso che una task ha già non si rivalida.
  for (const { t } of rows) {
    const taskType = await taskTypeWrite(db, t.projectId, t, { taskTypeId: patch.taskTypeId });
    if (!taskType.ok) return { ok: false, error: taskType.error };
  }
  for (const { t } of rows) {
    if (await isPastWeek(db, t.id, patch.plannedWeek)) return { ok: false, error: "past_week" };
  }
  try {
    await db.transaction(async (tx) => {
      // Il tipo di task di nuovo DENTRO la transazione, per ogni task (review della #215).
      if (patch.taskTypeId) {
        for (const { t } of rows) {
          if (!(await taskTypeWrite(tx, t.projectId, t, { taskTypeId: patch.taskTypeId })).ok) throw new TaskTypeGoneError();
        }
      }
      // Review della #220, B2 (decisione di 46): le righe in ordine TOPOLOGICO sui legami
      // `blocks`/`parent` interni all'insieme (bloccanti e padri prima), poi per id. Ogni task si
      // valuta sullo stato già aggiornato delle precedenti: «Done» su bloccante e bloccata passa.
      for (const { t } of await blockOrder(tx, rows)) await applyTaskPatch(tx, viewer.id, t, patch);
    });
  } catch (error) {
    if (error instanceof TaskTypeGoneError) return { ok: false, error: "invalid_task_type" };
    // Tutto o niente: una task bloccata ferma la patch di massa intera (D3).
    const refusal = await patchRefusal(db, viewer, error);
    if (refusal) return refusal;
    throw error;
  }
  const agent = await agentUserId(db);
  const runs =
    agent && patch.assigneeId === agent
      ? await startClaudeRuns(
          db,
          viewer,
          rows.filter(({ t }) => t.assigneeId !== agent).map(({ t }) => ({ ticketId: t.id, projectId: t.projectId })),
          start,
        )
      : new Map<string, string>();
  const views = await loadTaskViews(db, viewer, [inArray(tickets.id, unique)]);
  const byId = new Map(views.map((v) => [v.view.id, v.view]));
  return { ok: true, tasks: unique.map((id) => ({ ...byId.get(id)!, claudeRun: runs.get(id) ?? null })) };
}

/**
 * L'ordine di applicazione di una massa (review della #220, B2): Kahn sugli
 * archi X→Y fra le task dell'insieme, dove X è il padre di Y oppure X blocca Y
 * o un suo ANTENATO (risalendo i padri anche fuori dalla selezione: il blocco
 * si eredita); a parità, per id. Un ciclo (non dovrebbe esistere, la rotta
 * dei legami lo rifiuta) lascia le restanti in fondo, per id.
 */
async function blockOrder<R extends { t: Ticket }>(tx: Tx, rows: readonly R[]): Promise<R[]> {
  const ids = rows.map((r) => r.t.id);
  // Gli archi X→Y fra task della selezione: X è il padre di Y, oppure X blocca Y o un suo
  // ANTENATO (verifica della #220, 1), risalendo i padri anche fuori dalla selezione: il blocco
  // si eredita, quindi chi blocca il padre va chiuso prima della figlia.
  const set = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const edges =
    ids.length > 1
      ? await tx.execute<{ from: string; to: string }>(sql`
          WITH RECURSIVE chain(member, anc, depth) AS (
            SELECT id, id, 0 FROM unnest(ARRAY[${set}]) AS id
            UNION ALL
            SELECT c.member, l.source_ticket_id, c.depth + 1
            FROM chain c JOIN ticket_links l ON l.kind = 'parent' AND l.target_ticket_id = c.anc
            WHERE c.depth < 50
          )
          SELECT DISTINCT l.source_ticket_id AS "from", c.member AS "to"
          FROM chain c JOIN ticket_links l ON l.kind = 'blocks' AND l.target_ticket_id = c.anc
          WHERE l.source_ticket_id IN (${set}) AND l.source_ticket_id <> c.member
          UNION
          SELECT source_ticket_id, target_ticket_id FROM ticket_links
          WHERE kind = 'parent' AND source_ticket_id IN (${set}) AND target_ticket_id IN (${set})
        `)
      : [];
  const incoming = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  const byId = new Map(rows.map((r) => [r.t.id, r]));
  const out: R[] = [];
  const ready = () => [...incoming].filter(([, n]) => n === 0).map(([id]) => id).sort();
  for (let next = ready(); next.length > 0; next = ready()) {
    const id = next[0]!;
    incoming.delete(id);
    out.push(byId.get(id)!);
    for (const e of edges) if (e.from === id && incoming.has(e.to)) incoming.set(e.to, incoming.get(e.to)! - 1);
  }
  for (const id of [...incoming.keys()].sort()) out.push(byId.get(id)!);
  return out;
}

export async function setManualStall(
  db: Db,
  viewer: TaskViewer,
  ticketId: string,
  stall: { reason: string; note?: string } | null,
): Promise<TaskViewData> {
  await db
    .update(tickets)
    .set(
      stall
        ? {
            manualStallReason: stall.reason,
            manualStallNote: stall.note ?? null,
            manualStallSince: new Date(),
            manualStallByUserId: viewer.id,
          }
        : { manualStallReason: null, manualStallNote: null, manualStallSince: null, manualStallByUserId: null },
    )
    .where(eq(tickets.id, ticketId));
  return viewOf(db, viewer, ticketId);
}

export async function setFollowing(db: Db, userId: string, ticketId: string, following: boolean): Promise<void> {
  if (following) await follow(db, ticketId, [userId]);
  else
    await db
      .delete(ticketFollowers)
      .where(and(eq(ticketFollowers.ticketId, ticketId), eq(ticketFollowers.userId, userId)));
}

export type PlanResult =
  | { ok: true; task: TaskViewData }
  | { ok: false; error: PlanError };

type PlanError = "forbidden" | "invalid_assignee" | "past_week" | "claude_assign_forbidden";

/**
 * Pianificare dal Planning (fetta 2): persona e settimana insieme. Decide
 * `planBlock` di `@stubwise/shared` (la regola del prototipo), coi diritti
 * calcolati QUI: con `planning.others` per chiunque sia membro del progetto
 * (full admin compresi, membri impliciti); senza, solo il proprio — una task
 * già mia, o una non assegnata che prendo per me con `tickets.edit`. PATCH e
 * bulk restano su `tickets.edit`, come `prepareTaskPatch` nel prototipo.
 */
export async function planTask(
  db: Db,
  viewer: TaskViewer,
  ticketId: string,
  plan: { assigneeId: string | null; week: string | null },
  start: ClaudeStartOptions = {},
): Promise<PlanResult> {
  // La decisione si prende sulla riga BLOCCATA, nella transazione che scrive
  // (fix della review della fetta 2): letta prima, una riassegnazione
  // concorrente passerebbe sotto la regola e verrebbe sovrascritta.
  let claudeRun: { ticketId: string; projectId: string } | null = null;
  const outcome = await db.transaction(async (tx): Promise<PlanError | null> => {
    const [current] = await tx.select(ticketColumns).from(tickets).where(eq(tickets.id, ticketId)).for("update");
    if (!current) throw new Error(`task ${ticketId} assente dopo il controllo d'accesso`);
    const permissions = (await projectPermissionsFor(tx, viewer, current.projectId)) ?? new Set();
    // Claude (fetta 3e): pianificarlo vuol dire avviare il lavoro, quindi la
    // regola è `runs.start`, non `planning.others` (che riguarda le PERSONE).
    const agent = await agentUserId(tx);
    if (agent && plan.assigneeId === agent) {
      if (!permissions.has("runs.start")) return "claude_assign_forbidden";
      // Come la PATCH (review dell'area 3, punto 4): assegnare è modificare la
      // task, e un lavoro non parte su una task chiusa.
      if (!permissions.has("tickets.edit") || current.closedAt !== null) return "forbidden";
      if (await isPastWeek(tx, current.id, plan.week)) return "past_week";
      await applyTaskPatch(tx, viewer.id, current, { assigneeId: agent, plannedWeek: plan.week }, { notifyPlanning: true });
      if (current.assigneeId !== agent) claudeRun = { ticketId, projectId: current.projectId };
      return null;
    }
    const members = await projectViewerIds(tx, current.projectId);
    // `assigneeId: null` sulla rotta TOGLIE l'assegnatario (per `planBlock`
    // `null` è la vasca, che tiene la persona): con `planning.others` sempre,
    // anche se chi l'aveva non è più membro; senza, solo dalla propria task.
    const others = permissions.has("planning.others");
    if (plan.assigneeId === null) {
      if (!others && current.assigneeId !== viewer.id) return "forbidden";
      if (await isPastWeek(tx, current.id, plan.week)) return "past_week";
      await applyTaskPatch(tx, viewer.id, current, { assigneeId: null, plannedWeek: plan.week }, { notifyPlanning: true });
      return null;
    }
    const block = planBlock(
      {
        id: current.id,
        projectId: current.projectId,
        assigneeId: current.assigneeId,
        size: null,
        plannedWeek: null,
        slipCount: 0,
        closedAt: current.closedAt?.toISOString() ?? null,
      },
      plan.assigneeId,
      {
        me: viewer.id,
        others,
        edit: permissions.has("tickets.edit"),
        members,
      },
    );
    if (block === "others") return "forbidden";
    if (block === "member") return "invalid_assignee";
    if (await isPastWeek(tx, current.id, plan.week)) return "past_week";
    await applyTaskPatch(
      tx,
      viewer.id,
      current,
      { assigneeId: plan.assigneeId, plannedWeek: plan.week },
      { notifyPlanning: true },
    );
    return null;
  });
  if (outcome) return { ok: false, error: outcome };
  const run = claudeRun as { ticketId: string; projectId: string } | null;
  const runOutcome = run ? (await startClaudeRuns(db, viewer, [run], start)).get(ticketId) : undefined;
  return { ok: true, task: { ...(await viewOf(db, viewer, ticketId)), claudeRun: runOutcome ?? null } };
}
