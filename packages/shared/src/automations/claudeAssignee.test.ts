import { describe, expect, it } from "vitest";
import { planTask, planUpdateTask, type PlanWorld } from "./plans.js";
import type { Automation, Step } from "./types.js";

/**
 * Claude incaricato da un'automazione (sviluppo prodotti, fetta 4b): solo su
 * una task di un tipo «analisi», col `runs.start` del proprietario, e solo
 * dove il mondo lo sa dire. In «aggiorna task» il piano dice di far partire il
 * lavoro (`startClaude`).
 */
const NOW = "2027-01-01T00:00:00Z";
const automation = { id: "a", code: "BRV-A1", name: "Prodotto", projectId: "p1", ownerId: "olga" } as Automation;

const world = (over: Partial<PlanWorld> = {}): PlanWorld => ({
  person: (id) => ({ id, name: id, departmentIds: [], ...(id === "claude" ? { isClaude: true } : {}) }),
  isDeactivated: () => false,
  holdersOfRole: () => ["olga"],
  departmentRecipients: () => [],
  canSeeProject: () => true,
  projectGone: () => false,
  checkNewTask: () => {},
  checkNewMilestone: () => {},
  checkNewRequest: () => {},
  defaultDepartmentOf: () => null,
  taskTypeLive: () => true,
  taskOf: () => ({ projectId: "p1", taskTypeId: "analisi" }),
  ...over,
});
const withClaude = (over: Partial<PlanWorld> = {}) =>
  world({ claudeId: () => "claude", taskTypeIsAnalysis: (_p, typeId) => typeId === "analisi", checkStartRuns: () => {}, ...over });

const createEff = (args: Record<string, unknown>) =>
  ({ kind: "createTask", stepId: "s", path: "0", args: { title: "T", description: "", assignee: { claude: true }, dueInDays: null, milestoneCode: null, ...args }, projectTarget: { mode: "own" } }) as Parameters<typeof planTask>[1];
const updateEff = (args: Record<string, unknown> = {}) =>
  ({ kind: "updateTask", stepId: "s", path: "0", args: { taskId: "t1", statusId: null, assignee: { claude: true }, startDate: null, dueDate: null, fields: [], ...args } }) as Parameters<typeof planUpdateTask>[1];
const codeOf = (r: { ok: boolean; outcome?: unknown }) => (r.ok ? null : ((r as { outcome: { input: { why?: { code: string } } } }).outcome.input.why?.code ?? "?"));

describe("Claude incaricato: «crea task»", () => {
  it("con un tipo «analisi»: l'incaricato è Claude", () => {
    const r = planTask(withClaude(), createEff({ taskTypeId: "analisi" }), automation, "olga", NOW);
    expect(r.ok && r.plan.assignee).toMatchObject({ assigneeId: "claude", by: "claude" });
  });

  it("senza tipo, o con un tipo che non è un'analisi: `claudeNotAnalysis`", () => {
    expect(codeOf(planTask(withClaude(), createEff({}), automation, "olga", NOW))).toBe("claudeNotAnalysis");
    expect(codeOf(planTask(withClaude(), createEff({ taskTypeId: "sviluppo" }), automation, "olga", NOW))).toBe("claudeNotAnalysis");
  });

  it("senza `runs.start` del proprietario: il permesso perso", () => {
    const denied = withClaude({
      checkStartRuns: () => {
        throw new Error("forbidden");
      },
    });
    expect(codeOf(planTask(denied, createEff({ taskTypeId: "analisi" }), automation, "olga", NOW))).toBe("permissionLostHere");
  });

  it("dove il mondo non sa dire il tipo o Claude (il finto senza i fatti nuovi): `claudeNotHere`", () => {
    expect(codeOf(planTask(world(), createEff({ taskTypeId: "analisi" }), automation, "olga", NOW))).toBe("claudeNotHere");
  });
});

describe("Claude incaricato: «aggiorna task»", () => {
  it("una task «analisi»: Claude, e il lavoro parte con l'effetto", () => {
    const r = planUpdateTask(withClaude(), updateEff(), automation, "olga");
    expect(r.ok && r.plan).toMatchObject({ assigneeId: "claude", startClaude: true });
  });

  it("una task di un altro tipo o senza tipo: `claudeNotAnalysis`, niente cambia", () => {
    expect(codeOf(planUpdateTask(withClaude({ taskOf: () => ({ projectId: "p1", taskTypeId: "sviluppo" }) }), updateEff(), automation, "olga"))).toBe("claudeNotAnalysis");
    expect(codeOf(planUpdateTask(withClaude({ taskOf: () => ({ projectId: "p1", taskTypeId: null }) }), updateEff(), automation, "olga"))).toBe("claudeNotAnalysis");
  });

  it("una persona come incaricato non fa partire niente; Claude per id resta rifiutato (`claudeNotHere`)", () => {
    const person = planUpdateTask(withClaude(), updateEff({ assignee: { personId: "olga" } }), automation, "olga");
    expect(person.ok && person.plan).toMatchObject({ assigneeId: "olga" });
    expect(person.ok && "startClaude" in person.plan).toBe(false);
    expect(codeOf(planUpdateTask(withClaude(), updateEff({ assignee: { personId: "claude" } }), automation, "olga"))).toBe("claudeNotHere");
  });
});

describe("la validazione", () => {
  it("«crea task» con Claude senza tipo è incompleto; con il tipo no; «aggiorna task» con Claude è completo", async () => {
    const { validateFlow } = await import("./validate.js");
    const base = { id: "s1", kind: "createTask", title: "Analisi", description: "", dueInDays: null, project: { mode: "own" }, milestoneRef: null, approval: { mode: "auto" } } as const;
    const ctx = { sources: [], canApprove: () => true, projectId: "p1" };
    const issuesOf = (steps: Step[]) => validateFlow({ trigger: { kind: "stubwise", event: "milestone_created" }, steps, titleTemplate: "X" }, ctx).map((i) => i.code);
    expect(issuesOf([{ ...base, assignee: { claude: true } } as Step])).toContain("incomplete");
    expect(issuesOf([{ ...base, assignee: { claude: true }, taskTypeId: "analisi" } as Step])).not.toContain("incomplete");
    const update = { id: "s2", kind: "updateTask", taskKey: "traguardo.id", assignee: { claude: true }, approval: { mode: "auto" } } as Step;
    expect(issuesOf([update])).not.toContain("incomplete");
  });
});
