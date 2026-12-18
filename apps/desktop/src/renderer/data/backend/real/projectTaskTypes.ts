import { ApiError } from "@stubwise/api-client";
import type * as Fake from "../../api";
import type { ProjectTaskType } from "../../model";
import type { ProjectRefusal } from "../../projectSettings/types";
import { appClient } from "./client";

// I tipi di task del progetto contro il server (Sviluppo prodotti, fetta 1a, 14 dic 2026): il
// gruppo `projectTaskTypes` dell'api-client, nella forma delle impostazioni di
// progetto (`ProjectResult`). I rifiuti del server diventano `invalid` col
// codice come motivo (`name_taken`, `task_type_archived`, `invalid_order`),
// come li dice il prototipo.

type Settings = typeof Fake.projectSettings;

function refusalOf(error: unknown): ProjectRefusal {
  if (!(error instanceof ApiError)) throw error;
  if (error.code === "reauth_required") return { ok: false, error: "reauth_required" };
  if (error.status === 404) return { ok: false, error: "not_found" };
  if (error.status === 403) return { ok: false, error: "forbidden" };
  if (error.status === 400 || error.status === 409)
    return { ok: false, error: "invalid", reason: error.code || "invalid" } as ProjectRefusal;
  throw error;
}

type ServerTaskType = Awaited<ReturnType<ReturnType<typeof appClient>["projectTaskTypes"]["create"]>>;

/** Il tipo del server nella forma del prototipo; un conteggio assente (un server di prima) è 0. */
function taskTypeOf(t: ServerTaskType): ProjectTaskType {
  return {
    id: t.id,
    projectId: t.projectId,
    name: t.name,
    position: t.position,
    archivedAt: t.archivedAt ?? null,
    taskCount: t.taskCount ?? 0,
    createdAt: t.createdAt,
    // Fetta 4b; un server di prima non li ha: codice, nessuna istruzione, nessuno.
    claudeWork: t.claudeWork === "analysis" ? "analysis" : "code",
    claudeInstructions: t.claudeInstructions ?? null,
    reviewer: t.reviewer && ("personId" in t.reviewer || "role" in t.reviewer) ? t.reviewer : null,
  };
}

async function result<T extends object>(run: () => Promise<T>) {
  try {
    return { ok: true as const, ...(await run()) };
  } catch (error) {
    return refusalOf(error);
  }
}

export const liveProjectTaskTypes = {
  listProjectTaskTypes: ((projectId, opts = {}) =>
    result(async () => ({
      items: ((await appClient().projectTaskTypes.list(projectId, opts.includeArchived ? { archived: "include" } : {})).items ?? []).map(taskTypeOf),
    }))) as Settings["listProjectTaskTypes"],
  createProjectTaskType: ((projectId, input) =>
    result(async () => ({ taskType: taskTypeOf(await appClient().projectTaskTypes.create(projectId, input)) }))) as Settings["createProjectTaskType"],
  updateProjectTaskType: ((projectId, taskTypeId, patch) =>
    result(async () => ({ taskType: taskTypeOf(await appClient().projectTaskTypes.update(projectId, taskTypeId, patch)) }))) as Settings["updateProjectTaskType"],
  archiveProjectTaskType: ((projectId, taskTypeId) =>
    result(async () => ({ taskType: taskTypeOf(await appClient().projectTaskTypes.archive(projectId, taskTypeId)) }))) as Settings["archiveProjectTaskType"],
  // Fetta 4b (C2): le scelte di «chi rivede» le decide il server.
  listTaskTypeReviewerChoices: ((projectId) =>
    result(async () => {
      const c = await appClient().projectTaskTypes.reviewerChoices(projectId);
      return { people: (c.people ?? []).map((p) => ({ id: p.id, name: p.name })), roles: (c.roles ?? []).map((r) => ({ role: r.role, presetKey: r.presetKey ?? null, name: r.name })) };
    })) as Settings["listTaskTypeReviewerChoices"],
  reorderProjectTaskTypes: ((projectId, ids) =>
    result(async () => ({ items: ((await appClient().projectTaskTypes.reorder(projectId, ids)).items ?? []).map(taskTypeOf) }))) as Settings["reorderProjectTaskTypes"],
};
