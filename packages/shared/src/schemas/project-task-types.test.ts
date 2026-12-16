import { describe, expect, it } from "vitest";
import {
  createProjectTaskTypeBodySchema,
  projectTaskTypeListSchema,
  projectTaskTypeSchema,
  reorderProjectTaskTypesBodySchema,
  updateProjectTaskTypeBodySchema,
} from "./project-task-types.js";
import { filterCriteriaSchema, parseCriteria, savedFilterViewSchema, taskGroupBySchema } from "./task-filter.js";
import { taskTypeRefSchema } from "./task-type-ref.js";
import { newTaskBodySchema, taskListQuerySchema, taskPatchSchema, taskViewSchema } from "./task-view.js";

// I tipi di task del progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026): gli schemi nuovi e i
// campi additivi su task, criteri e filtri salvati.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const ID = "7f1c2a1e-0000-4000-8000-0000000000e1";
const ID2 = "7f1c2a1e-0000-4000-8000-0000000000e2";
const NOW = "2026-12-14T10:00:00.000Z";

// Una vista di task di un server di prima: SENZA `taskType`, apposta.
const task = {
  id: ID,
  ticketId: ID,
  number: 1,
  code: "BRV-1",
  projectId: P,
  title: "T",
  description: "",
  statusId: ID,
  departmentId: ID,
  assigneeId: null,
  createdById: null,
  size: null,
  milestoneId: null,
  type: "activity",
  priority: "medium",
  createdAt: NOW,
  closedAt: null,
  lastActivityAt: NOW,
};

describe("schemi dei tipi di task", () => {
  it("una vista di task SENZA `taskType` (un server di prima) si legge con null", () => {
    expect(taskViewSchema.parse(task).taskType).toBeNull();
    expect(taskViewSchema.parse({ ...task, taskType: { id: ID2, name: "Fase · Budget", archived: true } }).taskType).toEqual({
      id: ID2,
      name: "Fase · Budget",
      archived: true,
    });
  });

  it("`taskTypeRefSchema` senza `archived` dice false", () => {
    expect(taskTypeRefSchema.parse({ id: ID, name: "Fase" }).archived).toBe(false);
  });

  it("un tipo senza `taskCount` né `archivedAt` (un server di prima) li ha 0 e null; un elenco senza `items` è vuoto", () => {
    expect(projectTaskTypeSchema.parse({ id: ID, projectId: P, name: "Fase", position: 1, createdAt: NOW })).toMatchObject({
      taskCount: 0,
      archivedAt: null,
    });
    expect(projectTaskTypeListSchema.parse({}).items).toEqual([]);
  });

  it("i corpi: nome 1–80 (spazi tolti); la PATCH senza campi è vuota; il riordino vuole uuid", () => {
    expect(createProjectTaskTypeBodySchema.parse({ name: "  Fase  " }).name).toBe("Fase");
    expect(createProjectTaskTypeBodySchema.safeParse({ name: "   " }).success).toBe(false);
    expect(createProjectTaskTypeBodySchema.safeParse({ name: "x".repeat(81) }).success).toBe(false);
    expect(updateProjectTaskTypeBodySchema.parse({})).toEqual({});
    expect(reorderProjectTaskTypesBodySchema.safeParse({ ids: ["a"] }).success).toBe(false);
  });

  it("task: `taskTypeId` nella patch (anche null), nella nuova task, e `taskTypeIds` nella query (con `none`)", () => {
    expect(taskPatchSchema.parse({ taskTypeId: null })).toEqual({ taskTypeId: null });
    expect(taskPatchSchema.parse({ taskTypeId: ID })).toEqual({ taskTypeId: ID });
    expect(newTaskBodySchema.parse({ projectId: P, title: "T", type: "activity", taskTypeId: ID }).taskTypeId).toBe(ID);
    expect(taskListQuerySchema.parse({ taskTypeIds: `${ID},none` }).taskTypeIds).toEqual([ID, "none"]);
    expect(taskListQuerySchema.safeParse({ taskTypeIds: "fase" }).success).toBe(false);
  });

  it("il criterio salvato `taskTypeIds` si tiene, anche `none`; il raggruppamento `taskType` esiste", () => {
    expect(filterCriteriaSchema.parse({ taskTypeIds: [ID, "none"] }).taskTypeIds).toEqual([ID, "none"]);
    expect(parseCriteria({ taskTypeIds: [ID, 3, "none"] })).toEqual({ taskTypeIds: [ID, "none"] });
    expect(taskGroupBySchema.parse("taskType")).toBe("taskType");
    expect(
      savedFilterViewSchema.parse({
        id: ID,
        name: "Fasi",
        ownerId: null,
        visibility: "public",
        criteria: {},
        view: "list",
        groupBy: "taskType",
        createdAt: NOW,
        updatedAt: NOW,
      }).groupBy,
    ).toBe("taskType");
  });
});
