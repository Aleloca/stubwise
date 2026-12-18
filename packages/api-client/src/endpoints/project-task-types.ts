import { projectTaskTypeListSchema, projectTaskTypeSchema, taskTypeReviewerChoicesSchema } from "@stubwise/shared";
import type { CreateProjectTaskTypeInput, ProjectTaskType, ProjectTaskTypeList, Reader, TaskTypeReviewerChoices, UpdateProjectTaskTypeInput } from "@stubwise/shared";
import type { ApiRequest } from "../client.js";
import { seg, toQuery } from "../query.js";

/**
 * I tipi di task di un progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026): sottotipi
 * dell'«attività». L'elenco lo legge ogni membro; scrivere vuole
 * `project.settings.manage`. Si archiviano, non si eliminano. Errori: 404
 * `not_found` (progetto o tipo che non si vede, o di un altro progetto), 403
 * `forbidden`, 409 `name_taken`, 400 `task_type_archived` / `invalid_order`.
 */
export function createProjectTaskTypesEndpoints(request: ApiRequest) {
  const base = (projectId: string) => `/api/projects/${seg(projectId)}/task-types`;
  return {
    /** I tipi vivi nell'ordine del progetto; con `archived: "include"` anche gli archiviati. */
    list(projectId: string, opts: { archived?: "include" } = {}): Promise<Reader<ProjectTaskTypeList>> {
      return request("GET", `${base(projectId)}${toQuery({ archived: opts.archived })}`, undefined, projectTaskTypeListSchema);
    },
    create(projectId: string, body: CreateProjectTaskTypeInput): Promise<Reader<ProjectTaskType>> {
      return request("POST", base(projectId), body, projectTaskTypeSchema);
    },
    update(projectId: string, taskTypeId: string, body: UpdateProjectTaskTypeInput): Promise<Reader<ProjectTaskType>> {
      return request("PATCH", `${base(projectId)}/${seg(taskTypeId)}`, body, projectTaskTypeSchema);
    },
    /** Archivia: sparisce dalle scelte; le task che lo hanno lo tengono. */
    archive(projectId: string, taskTypeId: string): Promise<Reader<ProjectTaskType>> {
      return request("POST", `${base(projectId)}/${seg(taskTypeId)}/archive`, undefined, projectTaskTypeSchema);
    },
    /** Chi può rivedere un'analisi di Claude (fetta 4b): lo decide il server, coi permessi effettivi. */
    reviewerChoices(projectId: string): Promise<Reader<TaskTypeReviewerChoices>> {
      return request("GET", `${base(projectId)}/reviewer-choices`, undefined, taskTypeReviewerChoicesSchema);
    },
    /** Il nuovo ordine: ESATTAMENTE i tipi vivi del progetto. */
    reorder(projectId: string, ids: string[]): Promise<Reader<ProjectTaskTypeList>> {
      return request("PUT", `${base(projectId)}/order`, { ids }, projectTaskTypeListSchema);
    },
  };
}
