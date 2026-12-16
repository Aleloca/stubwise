import { openBlockerOf } from "../../domain/blocks";
import { familyOf, gate, newId, now, state, visibleProjectIds } from "../store";
import type { ActivityEntry, ProjectRequest, Task } from "../types";
import { can, viewerFor } from "../viewer";
import { projectRoleOf } from "../access/effective";
import type { ClosureDef, ClosureView, ClosureWriteResult } from "./types";

// Le chiusure automatiche nel prototipo (design §2.4, §3, §6). Come sul
// server: le vede chi ha il permesso della voce nel progetto (`tickets.edit`
// per una task, `backlog.edit` per una richiesta) ed è una persona della card
// (l'assegnataria, un richiedente, un destinatario della mail fonte). Se
// nessuna persona della card ha il permesso, la vedono i Project Lead del
// progetto (anche senza permesso: decidere resta a chi ce l'ha), come il
// server e il worker (`closureAudience`). «Chiudi» rivalida (una voce cambiata è
// `changed`), «Riapri» rimette lo stato di prima se nessuno l'ha toccata dopo.

export type { ClosureReason, ClosureView, ClosureWriteResult } from "./types";

/** I giorni del blocco «Chiuse da sole» (design §5). */
const APPLIED_WINDOW_MS = 7 * 24 * 3_600_000;

const PERMISSION = { task: "tickets.edit", request: "backlog.edit" } as const;

const taskOf = (c: ClosureDef): Task | undefined =>
  c.target.kind === "task" ? state.tasksById.get(c.target.id) : undefined;
const requestOf = (c: ClosureDef): ProjectRequest | undefined =>
  c.target.kind === "request" ? state.requests.find((r) => r.id === c.target.id) : undefined;

const canAct = (me: string, c: ClosureDef) =>
  visibleProjectIds(me).has(c.projectId) && can(viewerFor(me), PERMISSION[c.target.kind], c.projectId);

/** Le persone della card: assegnataria della task, richiedenti della richiesta, destinatari della mail. */
function holders(c: ClosureDef): string[] {
  const task = taskOf(c);
  const request = requestOf(c);
  return [...(task?.assigneeId ? [task.assigneeId] : []), ...(request?.requesterIds ?? []), ...c.mailPersonIds];
}

const seen = (me: string, c: ClosureDef) => {
  // Un progetto archiviato non ha pubblico, nemmeno nel ripiego (come server e worker).
  if (state.projectsById.get(c.projectId)?.archived) return false;
  const people = holders(c);
  if (canAct(me, c) && people.includes(me)) return true;
  // Il ripiego (design §2.4): nessuna persona della card può chiuderla.
  return !people.some((p) => canAct(p, c)) && projectRoleOf(me, c.projectId)?.key === "project_lead";
};

function present(me: string, c: ClosureDef): ClosureView {
  const task = taskOf(c);
  const request = requestOf(c);
  const allowed = canAct(me, c);
  return {
    id: c.id,
    projectId: c.projectId,
    projectCode: state.projectsById.get(c.projectId)?.code ?? null,
    target: { kind: c.target.kind, id: c.target.id, code: task?.code ?? request?.code ?? null, title: task?.title ?? request?.title ?? "" },
    reason: { ...c.reason },
    state: c.state,
    auto: c.auto,
    createdAt: c.createdAt,
    decidedAt: c.decidedAt,
    canDecide: c.state === "suggested" && allowed,
    canReopen: c.state === "applied" && allowed,
  };
}

/**
 * Una card ancora da decidere: la voce c'è ed è aperta. Come la WHERE del
 * server (`liveSuggestionSql`): una voce chiusa o cancellata per un'altra
 * strada fa sparire la card da Decide, senza marcarla.
 */
function stillOpen(c: ClosureDef): boolean {
  const task = taskOf(c);
  if (c.target.kind === "task") return task !== undefined && familyOf(task) !== "closed";
  const request = requestOf(c);
  return request !== undefined && (request.status === "new" || request.status === "refining" || request.status === "ready");
}

/** Decide della Home: le card «Sembra fatta: chiudere?» che riguardano chi guarda, dalla più recente. */
export async function listClosureSuggestions(): Promise<ClosureView[]> {
  const me = await gate("closures.listClosureSuggestions");
  return state.closures
    .filter((c) => c.state === "suggested" && stillOpen(c) && seen(me, c))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((c) => present(me, c));
}

/** «Chiuse da sole»: le chiusure AUTOMATICHE degli ultimi 7 giorni, dalla più recente. */
export async function listAutoClosures(): Promise<ClosureView[]> {
  const me = await gate("closures.listAutoClosures");
  const since = Date.parse(now()) - APPLIED_WINDOW_MS;
  return state.closures
    .filter((c) => c.state === "applied" && c.auto && c.decidedAt !== null && Date.parse(c.decidedAt) >= since && seen(me, c))
    .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""))
    .map((c) => present(me, c));
}

/** Il primo stato `closed` del progetto: dove va una task chiusa perché fatta. */
function doneStatusId(projectId: string): string | undefined {
  return state.statuses.find((s) => s.projectId === projectId && s.family === "closed")?.id;
}

function statusEntry(task: Task, authorId: string | null, from: string, to: string, closure: ActivityEntry["closure"]): void {
  state.activity.push({
    id: newId("act"),
    taskId: task.id,
    kind: "field_change",
    authorId,
    at: now(),
    field: "status",
    from: state.statusById.get(from)?.name ?? from,
    to: state.statusById.get(to)?.name ?? to,
    closure,
  });
}

function find(me: string, id: string): { ok: true; c: ClosureDef } | { ok: false; reason: "not_found" | "forbidden" } {
  const c = state.closures.find((x) => x.id === id);
  if (!c || !visibleProjectIds(me).has(c.projectId)) return { ok: false, reason: "not_found" };
  if (!canAct(me, c)) return { ok: false, reason: "forbidden" };
  return { ok: true, c };
}

/** «Chiudi»: rivalida (§3), chiude la voce e segna chi l'ha decisa. */
export async function confirmClosure(id: string): Promise<ClosureWriteResult> {
  const me = await gate("closures.confirmClosure");
  const found = find(me, id);
  if (!found.ok) return found;
  const c = found.c;
  if (c.state !== "suggested") return { ok: false, reason: "changed" };
  const at = now();
  const task = taskOf(c);
  const request = requestOf(c);
  if (task) {
    const to = doneStatusId(task.projectId);
    if (!to || familyOf(task) === "closed") return { ok: false, reason: "changed" };
    // Sviluppo prodotti, fetta 2 (review della #220, D3): una task bloccata non si chiude, come `revalidateTarget` del server.
    if (openBlockerOf(task.id, state.tasks, familyOf)) return { ok: false, reason: "changed" };
    const from = task.statusId;
    c.previous = { statusId: from };
    task.statusId = to;
    task.closedAt = at;
    task.lastActivityAt = at;
    c.applied = { statusId: to };
    statusEntry(task, me, from, to, { closureId: c.id, action: "closed", source: c.reason.source, auto: false, releaseCode: c.reason.releaseCode, evidence: c.reason.evidence ?? null });
  } else if (request) {
    if (request.status !== "new" && request.status !== "refining" && request.status !== "ready")
      return { ok: false, reason: "changed" };
    c.previous = { requestStatus: request.status };
    request.status = "archived";
    c.applied = {};
  } else {
    return { ok: false, reason: "changed" };
  }
  c.state = "applied";
  c.decidedAt = at;
  c.decidedById = me;
  return { ok: true };
}

/** «Lascia aperta»: la voce resta com'è, la card non torna. */
export async function dismissClosure(id: string): Promise<ClosureWriteResult> {
  const me = await gate("closures.dismissClosure");
  const found = find(me, id);
  if (!found.ok) return found;
  if (found.c.state !== "suggested") return { ok: false, reason: "changed" };
  found.c.state = "dismissed";
  found.c.decidedAt = now();
  found.c.decidedById = me;
  return { ok: true };
}

/** «Riapri»: lo stato di prima, solo se nessuno ha toccato la voce dopo la chiusura (§6). */
export async function reopenClosure(id: string): Promise<ClosureWriteResult> {
  const me = await gate("closures.reopenClosure");
  const found = find(me, id);
  if (!found.ok) return found;
  const c = found.c;
  if (c.state !== "applied") return { ok: false, reason: "changed" };
  const task = taskOf(c);
  const request = requestOf(c);
  if (task) {
    const touched =
      task.statusId !== c.applied?.statusId ||
      state.activity.some(
        (e) => e.taskId === task.id && c.decidedAt !== null && e.at > c.decidedAt && e.closure?.closureId !== c.id,
      );
    const back = c.previous?.statusId;
    if (touched || !back) return { ok: false, reason: "changed_after" };
    const from = task.statusId;
    task.statusId = back;
    task.closedAt = null;
    task.lastActivityAt = now();
    statusEntry(task, me, from, back, { closureId: c.id, action: "reopened", source: c.reason.source, auto: c.auto, releaseCode: c.reason.releaseCode, evidence: c.reason.evidence ?? null });
  } else if (request) {
    const back = c.previous?.requestStatus;
    if (request.status !== "archived" || !back) return { ok: false, reason: "changed_after" };
    request.status = back;
  }
  c.state = "reopened";
  c.reopenedAt = now();
  c.reopenedById = me;
  return { ok: true };
}
