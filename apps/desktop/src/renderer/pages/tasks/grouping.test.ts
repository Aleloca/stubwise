import { describe, expect, it } from "vitest";
import type { Department, Milestone, Person, ProjectStatus } from "../../data/types";
import { makeTask } from "../../domain/fixtures";
import { groupTasks, sortTasks, type GroupContext } from "./grouping";

const statuses: ProjectStatus[] = [
  { id: "s-todo", projectId: "p1", name: "To do", family: "todo", order: 0 },
  { id: "s-active", projectId: "p1", name: "In progress", family: "active", order: 1 },
  { id: "s-review", projectId: "p1", name: "In review", family: "active", order: 2 },
  { id: "s-closed", projectId: "p1", name: "Done", family: "closed", order: 3 },
];
const people: Person[] = [
  { id: "u2", name: "Bruno Verdi", initials: "BV", departmentIds: [], isClaude: false, presetRole: "x" },
  { id: "u1", name: "Anna Rossi", initials: "AR", departmentIds: [], isClaude: false, presetRole: "x" },
];
const departments: Department[] = [
  { id: "d2", name: "Sales", colorToken: "--dept-2" },
  { id: "d1", name: "Marketing", colorToken: "--dept-1" },
];
const milestones: Milestone[] = [
  { id: "m2", projectId: "p1", name: "Launch", description: "", dueDate: "2026-12-01", closed: false },
  { id: "m1", projectId: "p1", name: "Beta", description: "", dueDate: "2026-11-01", closed: false },
];

const ctx: GroupContext = {
  statuses,
  people,
  departments,
  milestones,
  labels: {
    all: "All tasks",
    noAssignee: "No assignee",
    noMilestone: "No milestone",
    noWeek: "No week",
    other: "Other",
    family: (f) => f,
    week: (w) => `week ${w}`,
  },
};

describe("groupTasks", () => {
  it("per tipo di task (Sviluppo prodotti, fetta 1a, D6): nell'ordine del progetto, «No task type» in fondo; su più progetti «Nome · CODICE»", () => {
    const withTypes: GroupContext = {
      ...ctx,
      projects: [
        { id: "p1", code: "ABC", name: "Alfa" },
        { id: "p2", code: "ZED", name: "Zeta" },
      ],
      taskTypes: [
        { id: "t2", projectId: "p1", name: "Budget", position: 2 },
        { id: "t1", projectId: "p1", name: "Brief", position: 1 },
        { id: "t3", projectId: "p2", name: "Brief", position: 1 },
        { id: "t4", projectId: "p1", name: "Print", position: 3, archivedAt: "2026-12-01T00:00:00Z" },
      ],
      labels: { ...ctx.labels, noTaskType: "No task type", archivedTaskType: (n) => `${n} (archived)` },
    };
    const one = [makeTask({ id: "a", taskTypeId: "t2" }), makeTask({ id: "b" }), makeTask({ id: "c", taskTypeId: "t1" })];
    expect(groupTasks(one, "taskType", withTypes).map((g) => [g.label, g.tasks.map((t) => t.id)])).toEqual([
      ["Brief", ["c"]],
      ["Budget", ["a"]],
      ["No task type", ["b"]],
    ]);
    const many = [...one, makeTask({ id: "d", projectId: "p2", taskTypeId: "t3" })];
    expect(groupTasks(many, "taskType", withTypes).map((g) => g.label)).toEqual(["Brief · ABC", "Budget · ABC", "Brief · ZED", "No task type"]);
    // Un tipo archiviato ha il suo segno anche nel gruppo (review della #215).
    expect(groupTasks([makeTask({ id: "e", taskTypeId: "t4" })], "taskType", withTypes).map((g) => g.label)).toEqual(["Print (archived)"]);
    // Ordinare per tipo segue lo stesso ordine; senza tipo in fondo, nei due versi.
    expect(sortTasks(one, { key: "taskType", dir: "asc" }, withTypes).map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect(sortTasks(one, { key: "taskType", dir: "desc" }, withTypes).map((t) => t.id)).toEqual(["a", "c", "b"]);
  });

  it("per progetto: per codice, con codice e nome; un progetto ignoto va in «Other»", () => {
    const withProjects: GroupContext = {
      ...ctx,
      projects: [
        { id: "p2", code: "ZED", name: "Zeta" },
        { id: "p1", code: "ABC", name: "Alfa" },
      ],
    };
    const tasks = [
      makeTask({ id: "a", projectId: "p2" }),
      makeTask({ id: "b", projectId: "p1" }),
      makeTask({ id: "c", projectId: "p9" }),
      makeTask({ id: "d", projectId: "p2" }),
    ];
    const groups = groupTasks(tasks, "project", withProjects);
    expect(groups.map((g) => g.label)).toEqual(["ABC · Alfa", "ZED · Zeta", "Other"]);
    expect(groups[1]!.tasks.map((t) => t.id)).toEqual(["a", "d"]);
    expect(groups.flatMap((g) => g.tasks)).toHaveLength(4);
  });

  it("per stato: dal più avanzato, non nell'ordine delle task", () => {
    const tasks = [
      makeTask({ id: "a", statusId: "s-closed" }),
      makeTask({ id: "b", statusId: "s-review" }),
      makeTask({ id: "c", statusId: "s-todo" }),
      makeTask({ id: "d", statusId: "s-review" }),
    ];
    const groups = groupTasks(tasks, "status", ctx);
    expect(groups.map((g) => g.label)).toEqual(["In review", "To do", "Done"]);
    expect(groups[0]!.tasks.map((t) => t.id)).toEqual(["b", "d"]);
  });

  it("per stato, dal più avanzato al meno (richiesta del maintainer, 2 dic 2026): attivi in ordine decrescente, poi da fare, poi chiusi in ordine crescente", () => {
    const full: ProjectStatus[] = [
      { id: "s-backlog", projectId: "p1", name: "Backlog", family: "todo", order: 0 },
      ...statuses.map((st) => ({ ...st, order: st.order + 1 })),
      { id: "s-discarded", projectId: "p1", name: "Discarded", family: "closed", order: 5 },
    ];
    const tasks = ["s-discarded", "s-todo", "s-closed", "s-active", "s-backlog", "s-review"].map((statusId, i) =>
      makeTask({ id: `t${i}`, statusId }),
    );
    const groups = groupTasks(tasks, "status", { ...ctx, statuses: full });
    expect(groups.map((g) => g.label)).toEqual(["In review", "In progress", "To do", "Backlog", "Done", "Discarded"]);
  });

  it("per stato con task di più progetti: per famiglia, attivi, da fare, chiusi; «Other» in fondo", () => {
    const other: ProjectStatus = {
      id: "s-x",
      projectId: "p2",
      name: "Draft",
      family: "active",
      order: 1,
    };
    const tasks = [
      makeTask({ id: "a", statusId: "s-x", projectId: "p2" }),
      makeTask({ id: "b", statusId: "s-todo" }),
      makeTask({ id: "c", statusId: "s-active" }),
      makeTask({ id: "d", statusId: "s-closed" }),
      makeTask({ id: "e", statusId: "s-gone" }),
    ];
    const groups = groupTasks(tasks, "status", { ...ctx, statuses: [...statuses, other] });
    expect(groups.map((g) => g.key)).toEqual(["active", "todo", "closed", "other"]);
    expect(groups[0]!.tasks.map((t) => t.id)).toEqual(["a", "c"]);
  });

  it("per settimana in ordine cronologico: 2027-W01 dopo 2026-W53, «No week» ultimo", () => {
    const tasks = [
      makeTask({ id: "a", plannedWeek: "2027-W01" }),
      makeTask({ id: "b", plannedWeek: null }),
      makeTask({ id: "c", plannedWeek: "2026-W53" }),
      makeTask({ id: "d", plannedWeek: "2026-W09" }),
    ];
    const groups = groupTasks(tasks, "week", ctx);
    expect(groups.map((g) => g.key)).toEqual(["2026-W09", "2026-W53", "2027-W01", "none"]);
    expect(groups.at(-1)!.label).toBe("No week");
    expect(groups[0]!.label).toBe("week 2026-W09");
  });

  it("per assegnatario: in ordine di nome, «No assignee» ultimo", () => {
    const tasks = [
      makeTask({ id: "a", assigneeId: null }),
      makeTask({ id: "b", assigneeId: "u2" }),
      makeTask({ id: "c", assigneeId: "u1" }),
    ];
    const groups = groupTasks(tasks, "assignee", ctx);
    expect(groups.map((g) => g.label)).toEqual(["Anna Rossi", "Bruno Verdi", "No assignee"]);
  });

  it("per reparto nell'ordine di configurazione; per traguardo per data, «No milestone» ultimo", () => {
    const tasks = [
      makeTask({ id: "a", departmentId: "d1", milestoneId: null }),
      makeTask({ id: "b", departmentId: "d2", milestoneId: "m2" }),
      makeTask({ id: "c", departmentId: "d1", milestoneId: "m1" }),
    ];
    expect(groupTasks(tasks, "department", ctx).map((g) => g.label)).toEqual([
      "Sales",
      "Marketing",
    ]);
    expect(groupTasks(tasks, "milestone", ctx).map((g) => g.label)).toEqual([
      "Beta",
      "Launch",
      "No milestone",
    ]);
  });

  it("senza raggruppamento: un gruppo solo; nessun gruppo vuoto", () => {
    const tasks = [makeTask({ id: "a" }), makeTask({ id: "b" })];
    expect(groupTasks(tasks, "none", ctx)).toEqual([
      { key: "all", label: "All tasks", tasks },
    ]);
    expect(groupTasks([], "status", ctx)).toEqual([]);
  });
});

describe("groupTasks non perde task", () => {
  it("chiavi che il contesto non conosce finiscono in «Other», ultimo", () => {
    const tasks = [
      makeTask({ id: "a", statusId: "s-todo", departmentId: "d1", assigneeId: "u1", milestoneId: "m1" }),
      makeTask({ id: "b", statusId: "s-gone", departmentId: "d-gone", assigneeId: "u-gone", milestoneId: "m-gone" }),
    ];
    for (const by of ["status", "department", "assignee", "milestone"] as const) {
      const groups = groupTasks(tasks, by, ctx);
      expect(groups.flatMap((g) => g.tasks.map((t) => t.id)).sort(), by).toEqual(["a", "b"]);
      expect(groups.at(-1), by).toEqual({ key: "other", label: "Other", tasks: [tasks[1]] });
    }
  });
});

describe("sortTasks", () => {
  it("per codice in ordine numerico, e al contrario", () => {
    const tasks = [
      makeTask({ id: "a", code: "AUD-10" }),
      makeTask({ id: "b", code: "AUD-9" }),
      makeTask({ id: "c", code: "AUD-100" }),
    ];
    expect(sortTasks(tasks, { key: "code", dir: "asc" }, ctx).map((t) => t.code)).toEqual([
      "AUD-9",
      "AUD-10",
      "AUD-100",
    ]);
    expect(sortTasks(tasks, { key: "code", dir: "desc" }, ctx).map((t) => t.code)).toEqual([
      "AUD-100",
      "AUD-10",
      "AUD-9",
    ]);
  });

  it("per scadenza e per taglia: i vuoti in fondo in entrambi i versi", () => {
    const tasks = [
      makeTask({ id: "a", dueDate: null, size: "S" }),
      makeTask({ id: "b", dueDate: "2026-11-02", size: null }),
      makeTask({ id: "c", dueDate: "2026-10-25", size: "XL" }),
    ];
    expect(sortTasks(tasks, { key: "due", dir: "asc" }, ctx).map((t) => t.id)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(sortTasks(tasks, { key: "due", dir: "desc" }, ctx).map((t) => t.id)).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(sortTasks(tasks, { key: "size", dir: "desc" }, ctx).map((t) => t.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("per stato nell'ordine del progetto", () => {
    const tasks = [
      makeTask({ id: "a", statusId: "s-closed" }),
      makeTask({ id: "b", statusId: "s-todo" }),
    ];
    expect(sortTasks(tasks, { key: "status", dir: "asc" }, ctx).map((t) => t.id)).toEqual([
      "b",
      "a",
    ]);
  });
});
