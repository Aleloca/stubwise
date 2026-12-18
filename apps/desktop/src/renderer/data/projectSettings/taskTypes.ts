import { accessState } from "../access/state";
import { assigneeStatusOf } from "../admin/people";
import { recordChange } from "../changelog/index";
import { PEOPLE } from "../seed/people";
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
  const { createdById: _by, claudeWork, claudeInstructions, reviewer, ...rest } = copy(t);
  void _by;
  const sees = (x: { projectId: string; createdById: string | null }) =>
    canI(me, "tickets.view_all", x.projectId) || x.createdById === me;
  return {
    ...rest,
    taskCount: visibleTasks(me).filter((x) => x.taskTypeId === t.id && sees(x)).length,
    claudeWork: claudeWork ?? "code",
    claudeInstructions: claudeInstructions ?? null,
    reviewer: reviewer ?? null,
  };
}

// --- le impostazioni di Claude (sviluppo prodotti, fetta 4b) ---------------------

const INSTRUCTIONS_MAX = 4000;
/** Le scelte di «chi rivede» (la forma di `taskTypeReviewerChoicesSchema` del server). */
export type ReviewerChoices = { people: { id: string; name: string }[]; roles: { role: string; presetKey: string | null; name: string }[] };

/**
 * Chi può rivedere un'analisi nel progetto (verifica della review della 4b, C2),
 * la regola di `reviewerChoices` del server: le persone vere e attive che vedono
 * il progetto e hanno `tickets.edit` nei permessi effettivi (`canI`: ruolo,
 * permessi in più, full admin), per nome; i ruoli di PROGETTO con
 * `tickets.edit`, preset e fatti a mano, per nome. La stessa funzione valida
 * la scrittura, così l'elenco e il rifiuto non divergono.
 */
export function reviewerChoicesFor(projectId: string): ReviewerChoices {
  const people = PEOPLE.filter(
    (p) => !p.isClaude && !p.isApiKey && assigneeStatusOf(p.id) === "active" && openProject(p.id, projectId) !== null && canI(p.id, "tickets.edit", projectId),
  )
    .map((p) => ({ id: p.id, name: p.name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const roles = accessState()
    .roles.filter((r) => r.scope === "project" && r.permissions.includes("tickets.edit"))
    .map((r) => ({ role: r.key, presetKey: r.preset ? r.key : null, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.role.localeCompare(b.role));
  return { people, roles };
}

type ClaudePatch = { claudeWork?: "code" | "analysis"; claudeInstructions?: string | null; reviewer?: ProjectTaskType["reviewer"] };

/** Le regole del server (`checkReviewer`): una delle scelte di `reviewerChoicesFor`. */
function reviewerOk(projectId: string, reviewer: NonNullable<ProjectTaskType["reviewer"]>): boolean {
  const choices = reviewerChoicesFor(projectId);
  if ("role" in reviewer) return choices.roles.some((r) => r.role === reviewer.role);
  return choices.people.some((p) => p.id === reviewer.personId);
}

/** Le impostazioni di Claude della richiesta, o il rifiuto; gli assenti restano. */
function claudePatchOf(projectId: string, patch: ClaudePatch): { set: Partial<ProjectTaskTypeRecord> } | { refusal: ProjectRefusal } {
  const set: Partial<ProjectTaskTypeRecord> = {};
  if (patch.claudeWork !== undefined) {
    if (patch.claudeWork !== "code" && patch.claudeWork !== "analysis") return { refusal: refuse.invalid("claude_work") };
    set.claudeWork = patch.claudeWork;
  }
  if (patch.claudeInstructions !== undefined) {
    const text = patch.claudeInstructions?.trim() ?? "";
    if (text.length > INSTRUCTIONS_MAX) return { refusal: refuse.invalid("claude_instructions") };
    set.claudeInstructions = text === "" ? null : text;
  }
  if (patch.reviewer !== undefined) {
    if (patch.reviewer !== null && !reviewerOk(projectId, patch.reviewer)) return { refusal: refuse.invalid("invalid_reviewer") };
    set.reviewer = patch.reviewer;
  }
  return { set };
}

const reviewerText = (r: ProjectTaskType["reviewer"] | undefined) => (!r ? null : "personId" in r ? `person:${r.personId}` : `role:${r.role}`);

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

/** Chi può rivedere un'analisi (fetta 4b, C2): lo legge chi gestisce il progetto. */
export async function listTaskTypeReviewerChoices(projectId: string): Promise<ProjectResult<ReviewerChoices>> {
  const me = await gate("projectSettings.listTaskTypeReviewerChoices");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  return { ok: true, ...reviewerChoicesFor(projectId) };
}

// --- scrivere ------------------------------------------------------------------

/** Aggiunge un tipo, in fondo. */
export async function createProjectTaskType(
  projectId: string,
  input: { name: string } & ClaudePatch,
): Promise<ProjectResult<{ taskType: ProjectTaskType }>> {
  const me = await writer("projectSettings.createProjectTaskType");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const name = cleanName(input.name);
  if (!name) return refuse.invalid("name");
  if (nameInUse(projectId, name)) return refuse.invalid("name_taken");
  const claude = claudePatchOf(projectId, input);
  if ("refusal" in claude) return claude.refusal;
  const last = Math.max(0, ...state.projectTaskTypes.filter((t) => t.projectId === projectId).map((t) => t.position));
  const taskType: ProjectTaskTypeRecord = { id: newId("ptt"), projectId, name, position: last + 1, archivedAt: null, createdAt: now(), createdById: me, ...claude.set };
  state.projectTaskTypes.push(taskType);
  recordChange({ kind: "project.task_type_created", actorId: me, projectId, object: typeObject(taskType) });
  return { ok: true, taskType: viewOf(me, taskType) };
}

/** Rinomina e, dalla fetta 4b, le impostazioni di Claude. Lo stesso valore non è un cambio; ogni cambio ha la sua voce. */
export async function updateProjectTaskType(
  projectId: string,
  taskTypeId: string,
  patch: { name?: string } & ClaudePatch,
): Promise<ProjectResult<{ taskType: ProjectTaskType }>> {
  const me = await writer("projectSettings.updateProjectTaskType");
  const got = managedType(me, projectId, taskTypeId);
  if ("refusal" in got) return got.refusal;
  const { taskType } = got;
  if (taskType.archivedAt !== null) return refuse.invalid("task_type_archived");
  const name = patch.name === undefined ? undefined : cleanName(patch.name);
  if (name === null) return refuse.invalid("name");
  const renamed = name !== undefined && name !== taskType.name;
  if (renamed && nameInUse(projectId, name, taskType.id)) return refuse.invalid("name_taken");
  const claude = claudePatchOf(projectId, patch);
  if ("refusal" in claude) return claude.refusal;
  const before = { name: taskType.name, work: taskType.claudeWork ?? "code", instructions: taskType.claudeInstructions ?? null, reviewer: reviewerText(taskType.reviewer) };
  if (renamed) taskType.name = name;
  Object.assign(taskType, claude.set);
  if (renamed) recordChange({ kind: "project.task_type_updated", actorId: me, projectId, object: typeObject(taskType), before: before.name, after: name });
  // Review B2: una voce per impostazione, coi soli valori leggibili; le istruzioni mai stampate.
  const changes: Record<string, string>[] = [];
  if (before.work !== (taskType.claudeWork ?? "code")) changes.push({ setting: "claudeWork", work: taskType.claudeWork ?? "code" });
  if (before.instructions !== (taskType.claudeInstructions ?? null)) changes.push({ setting: "claudeInstructions" });
  if (before.reviewer !== reviewerText(taskType.reviewer)) {
    const r = taskType.reviewer;
    // Verifica della review, B2: un ruolo fatto a mano col suo nome, mai con la chiave o l'id.
    const role = r && "role" in r ? accessState().roles.find((x) => x.key === r.role) : undefined;
    changes.push(
      !r
        ? { setting: "reviewer" }
        : "role" in r
          ? role && !role.preset
            ? { setting: "reviewer", reviewerName: role.name }
            : { setting: "reviewer", reviewerRole: r.role }
          : { setting: "reviewer", reviewerName: PEOPLE.find((p) => p.id === r.personId)?.name ?? "" },
    );
  }
  for (const params of changes) recordChange({ kind: "project.task_type_updated", actorId: me, projectId, object: typeObject(taskType), params });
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
