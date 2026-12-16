import { recordChange } from "../changelog/index";
import type { ProjectTaskType, ProjectTaskTypeRecord } from "../model";
import { copy, gate, newId, now, state, visibleTasks } from "../store";
import { writer } from "../writer";
import { canI, managedProject, projectObject, refuse } from "./common";
import { openProject } from "./reads";
import type { ProjectRefusal, ProjectResult } from "./types";

// I tipi di task del progetto nel finto (Sviluppo prodotti, fetta 1a, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`). Le regole del server
// (`apps/server/src/services/project-task-types.ts`):
// - leggere l'elenco: ogni membro; scrivere: `project.settings.manage`;
// - nome 1–80 caratteri, unico fra i tipi VIVI senza maiuscole (`name_taken`);
// - un tipo nuovo va in fondo; il riordino vuole ESATTAMENTE i vivi
//   (`invalid_order`), che prendono le posizioni 1..n;
// - archiviare: sparisce dalle scelte, le task lo tengono; due volte, o
//   rinominare un archiviato, è `task_type_archived`. Niente «riattiva» e
//   niente elimina (decisioni di 46, D2 e D3).

const NAME_MAX = 80;

const typeObject = (t: { id: string; name: string }) => ({ type: "project_task_type", id: t.id, label: t.name });

/** Il conteggio conta solo le task che chi guarda vede, come il server (review della #215). */
function viewOf(me: string, t: ProjectTaskTypeRecord): ProjectTaskType {
  const { createdById: _by, ...rest } = copy(t);
  void _by;
  const sees = (x: { projectId: string; createdById: string | null }) =>
    canI(me, "tickets.view_all", x.projectId) || x.createdById === me;
  return { ...rest, taskCount: visibleTasks(me).filter((x) => x.taskTypeId === t.id && sees(x)).length };
}

function cleanName(raw: string): string | null {
  const name = raw.trim();
  return name.length === 0 || name.length > NAME_MAX ? null : name;
}

const nameInUse = (projectId: string, name: string, except?: string) =>
  state.projectTaskTypes.some(
    (t) => t.projectId === projectId && t.archivedAt === null && t.id !== except && t.name.toLowerCase() === name.toLowerCase(),
  );

const byPosition = (a: ProjectTaskTypeRecord, b: ProjectTaskTypeRecord) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** Il tipo su cui scrivere: il progetto gestito e il tipo suo (vivo o archiviato), o il rifiuto. */
function managedType(
  me: string,
  projectId: string,
  taskTypeId: string,
): { taskType: ProjectTaskTypeRecord } | { refusal: ProjectRefusal } {
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed;
  const taskType = state.projectTaskTypes.find((t) => t.id === taskTypeId && t.projectId === projectId);
  return taskType ? { taskType } : { refusal: refuse.notFound() };
}

// --- leggere -------------------------------------------------------------------

/** I tipi del progetto nell'ordine (i vivi; gli archiviati con `includeArchived`). */
export async function listProjectTaskTypes(
  projectId: string,
  { includeArchived = false }: { includeArchived?: boolean } = {},
): Promise<ProjectResult<{ items: ProjectTaskType[] }>> {
  const me = await gate("projectSettings.listProjectTaskTypes");
  if (!openProject(me, projectId)) return refuse.notFound();
  const items = state.projectTaskTypes
    .filter((t) => t.projectId === projectId && (includeArchived || t.archivedAt === null))
    .sort(byPosition)
    .map((t) => viewOf(me, t));
  return { ok: true, items };
}

// --- scrivere ------------------------------------------------------------------

/** Aggiunge un tipo, in fondo. */
export async function createProjectTaskType(
  projectId: string,
  input: { name: string },
): Promise<ProjectResult<{ taskType: ProjectTaskType }>> {
  const me = await writer("projectSettings.createProjectTaskType");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const name = cleanName(input.name);
  if (!name) return refuse.invalid("name");
  if (nameInUse(projectId, name)) return refuse.invalid("name_taken");
  const last = Math.max(0, ...state.projectTaskTypes.filter((t) => t.projectId === projectId).map((t) => t.position));
  const taskType: ProjectTaskTypeRecord = { id: newId("ptt"), projectId, name, position: last + 1, archivedAt: null, createdAt: now(), createdById: me };
  state.projectTaskTypes.push(taskType);
  recordChange({ kind: "project.task_type_created", actorId: me, projectId, object: typeObject(taskType) });
  return { ok: true, taskType: viewOf(me, taskType) };
}

/** Rinomina (oggi l'unico campo). Lo stesso nome non è un cambio. */
export async function updateProjectTaskType(
  projectId: string,
  taskTypeId: string,
  patch: { name?: string },
): Promise<ProjectResult<{ taskType: ProjectTaskType }>> {
  const me = await writer("projectSettings.updateProjectTaskType");
  const got = managedType(me, projectId, taskTypeId);
  if ("refusal" in got) return got.refusal;
  const { taskType } = got;
  if (taskType.archivedAt !== null) return refuse.invalid("task_type_archived");
  const name = patch.name === undefined ? undefined : cleanName(patch.name);
  if (name === null) return refuse.invalid("name");
  if (name === undefined || name === taskType.name) return { ok: true, taskType: viewOf(me, taskType) };
  if (nameInUse(projectId, name, taskType.id)) return refuse.invalid("name_taken");
  const before = taskType.name;
  taskType.name = name;
  recordChange({ kind: "project.task_type_updated", actorId: me, projectId, object: typeObject(taskType), before, after: name });
  return { ok: true, taskType: viewOf(me, taskType) };
}

/** Archivia: sparisce dalle scelte; le task che lo hanno lo tengono. */
export async function archiveProjectTaskType(
  projectId: string,
  taskTypeId: string,
): Promise<ProjectResult<{ taskType: ProjectTaskType }>> {
  const me = await writer("projectSettings.archiveProjectTaskType");
  const got = managedType(me, projectId, taskTypeId);
  if ("refusal" in got) return got.refusal;
  const { taskType } = got;
  if (taskType.archivedAt !== null) return refuse.invalid("task_type_archived");
  taskType.archivedAt = now();
  recordChange({ kind: "project.task_type_archived", actorId: me, projectId, object: typeObject(taskType) });
  return { ok: true, taskType: viewOf(me, taskType) };
}

/** Il nuovo ordine dei vivi: esattamente quell'insieme, una volta ciascuno. */
export async function reorderProjectTaskTypes(
  projectId: string,
  ids: string[],
): Promise<ProjectResult<{ items: ProjectTaskType[] }>> {
  const me = await writer("projectSettings.reorderProjectTaskTypes");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const live = state.projectTaskTypes.filter((t) => t.projectId === projectId && t.archivedAt === null).sort(byPosition);
  const same = new Set(ids).size === ids.length && ids.length === live.length && live.every((t) => ids.includes(t.id));
  if (!same) return refuse.invalid("invalid_order");
  if (!live.every((t, i) => t.id === ids[i])) {
    ids.forEach((id, i) => {
      state.projectTaskTypes.find((t) => t.id === id)!.position = i + 1;
    });
    recordChange({ kind: "project.task_types_reordered", actorId: me, projectId, object: projectObject(managed.project) });
  }
  return {
    ok: true,
    items: state.projectTaskTypes.filter((t) => t.projectId === projectId && t.archivedAt === null).sort(byPosition).map((t) => viewOf(me, t)),
  };
}
