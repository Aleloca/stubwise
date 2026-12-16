import { and, eq, inArray, isNull } from "drizzle-orm";
import { projectTaskTypes, type Db, type ticketEvents } from "@stubwise/db";

/**
 * Il tipo di task del progetto su una task (Sviluppo prodotti, fetta 1a, 14 dic 2026;
 * invariante `docs/invariants/task-types.md`). La regola delle SCRITTURE, in
 * UN posto per tutte le porte (`/api/tasks` singola e di massa,
 * `/api/tickets`), e il nome del tipo nella storia della task.
 *
 * Il DB tiene la parte che non si può aggirare: il trigger `tickets_task_type`
 * azzera il tipo quando `type` non è `task`, e la FK composta rifiuta un tipo
 * di un altro progetto. Qui la parte che dà errori puliti a chi scrive i due
 * campi insieme, e la decisione di 46 (D1): un tipo scritto senza `type`
 * porta la task ad «attività» nello stesso UPDATE.
 */

type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];
type TicketKind = "bug" | "feature" | "task" | "feedback" | "review";
type PendingEvent = Pick<typeof ticketEvents.$inferInsert, "kind" | "payload">;

/**
 * Il tipo è VIVO e dello stesso progetto? Dentro una transazione blocca la riga
 * del tipo in condivisione (`FOR SHARE`, review della #215): un'archiviazione
 * concorrente (un UPDATE della riga) aspetta il commit di chi scrive la task, e
 * chi scrive dopo l'archiviazione lo vede archiviato. Per questo le porte lo
 * richiamano DENTRO la transazione che scrive la task.
 */
export async function liveTaskTypeInProject(db: DbOrTx, taskTypeId: string, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: projectTaskTypes.id })
    .from(projectTaskTypes)
    .where(and(eq(projectTaskTypes.id, taskTypeId), eq(projectTaskTypes.projectId, projectId), isNull(projectTaskTypes.archivedAt)))
    .for("share");
  return Boolean(row);
}

/** Il tipo è diventato invalido dentro la transazione (archiviato nel frattempo): chi lo lancia annulla la scrittura. */
export class TaskTypeGoneError extends Error {
  constructor() {
    super("invalid_task_type");
  }
}

export type TaskTypeWrite = { ok: false; error: "invalid_task_type" } | { ok: true; set: { taskTypeId?: string | null; type?: "task" } };

/**
 * Le colonne da scrivere per un `taskTypeId` chiesto (assente = niente).
 * - Un tipo insieme a un `type` che non è `task` (bug, feature…): 400.
 * - Lo stesso tipo che la task ha già, anche se nel frattempo archiviato, non
 *   è un cambio e non si rivalida (come il cliente).
 * - Un tipo diverso: VIVO dello STESSO progetto, altrimenti 400; la task
 *   diventa `task` se non lo è (anche una `review`, che si mostra già come
 *   attività ma non porta un tipo di progetto).
 * - `null` lo toglie.
 */
export async function taskTypeWrite(
  db: DbOrTx,
  projectId: string,
  current: { type: TicketKind; taskTypeId: string | null } | null,
  want: { taskTypeId?: string | null; type?: TicketKind },
): Promise<TaskTypeWrite> {
  if (want.taskTypeId === undefined) return { ok: true, set: {} };
  if (want.taskTypeId !== null && want.type !== undefined && want.type !== "task") return { ok: false, error: "invalid_task_type" };
  if (want.taskTypeId === null || (current && current.taskTypeId === want.taskTypeId && current.type === "task")) {
    return { ok: true, set: taskTypeColumns(current, want.taskTypeId) };
  }
  if (!(await liveTaskTypeInProject(db, want.taskTypeId, projectId))) return { ok: false, error: "invalid_task_type" };
  return { ok: true, set: taskTypeColumns(current, want.taskTypeId) };
}

/**
 * Le colonne di un `taskTypeId` GIÀ VALIDATO (`taskTypeWrite`), per chi
 * compone l'UPDATE da sé (`applyTaskPatch`): niente se è lo stesso; un tipo
 * porta `type = 'task'` se la task non lo è.
 */
export function taskTypeColumns(
  current: { type: TicketKind; taskTypeId: string | null } | null,
  taskTypeId: string | null | undefined,
): { taskTypeId?: string | null; type?: "task" } {
  if (taskTypeId === undefined) return {};
  if (taskTypeId === null) return current?.taskTypeId === null ? {} : { taskTypeId: null };
  if (current && current.taskTypeId === taskTypeId && current.type === "task") return {};
  return { taskTypeId, ...(current?.type === "task" ? {} : { type: "task" as const }) };
}

/**
 * Il cambio di tipo di progetto nella storia della task (decisione di 46, D4):
 * è un `type_changed`, come bug/funzionalità/attività, con in più
 * `fromTaskType`/`toTaskType` (il NOME del tipo, o null). Se l'UPDATE ha già
 * il suo `type_changed` (il tipo neutro è cambiato insieme, o il trigger ha
 * azzerato il tipo perché `type` è cambiato), i nomi vanno su quello. Si
 * confronta la riga PRIMA con quella DOPO l'UPDATE: l'azzeramento del trigger
 * è visibile solo lì.
 */
export async function addTaskTypeChange(
  db: DbOrTx,
  before: { type: string; taskTypeId: string | null },
  after: { type: string; taskTypeId: string | null },
  events: PendingEvent[],
): Promise<void> {
  if (before.taskTypeId === after.taskTypeId) return;
  const ids = [before.taskTypeId, after.taskTypeId].filter((x): x is string => x !== null);
  const rows = ids.length > 0 ? await db.select({ id: projectTaskTypes.id, name: projectTaskTypes.name }).from(projectTaskTypes).where(inArray(projectTaskTypes.id, ids)) : [];
  const nameOf = (id: string | null) => (id === null ? null : (rows.find((r) => r.id === id)?.name ?? null));
  const names = { fromTaskType: nameOf(before.taskTypeId), toTaskType: nameOf(after.taskTypeId) };
  const existing = events.find((e) => e.kind === "type_changed");
  if (existing) existing.payload = { ...(existing.payload as Record<string, unknown>), ...names };
  else events.push({ kind: "type_changed", payload: { from: before.type, to: after.type, ...names } });
}
