import { describe, expect, it } from "vitest";
import { WEEK_TIME_ZONE } from "../tasks/weeks.js";
import { AUTOMATION_DAY_TIME_ZONE, dayOf, ruleDate } from "./dateRules.js";
import { advance, initialState, type EffectRequest, type EngineState } from "./engine.js";
import { availableFields } from "./fields.js";
import { fieldInitValue, planTask, type PlanWorld } from "./plans.js";
import type { Automation, AutomationFlow, Step } from "./types.js";
import { validateFlow, type ValidateContext } from "./validate.js";

/**
 * Sviluppo prodotti, fetta 4.1 (piano `docs/plans/2026-12-16-sviluppo-prodotti-4-automazioni-plan.md`): le
 * date relative (D5), i dati in uscita di «crea task» (D2), i dati nuovi
 * dell'inizio (D3) e il «crea task» ricco (D6, D8) nel motore condiviso.
 */

type CreateTask = Extract<Step, { kind: "createTask" }>;
const task = (id: string, over: Partial<CreateTask> = {}): CreateTask => ({
  id,
  kind: "createTask",
  title: `Fase ${id}`,
  description: "",
  assignee: null,
  dueInDays: null,
  project: { mode: "own" },
  milestoneRef: null,
  approval: { mode: "auto" },
  ...over,
});
const flow = (steps: Step[], event: "milestone_created" | "task_closed" = "milestone_created"): AutomationFlow => ({
  trigger: { kind: "stubwise", event },
  steps,
  titleTemplate: "Prodotto",
});

describe("date relative (D5, giorni di calendario)", () => {
  it("il fuso è quello della settimana pianificata", () => {
    expect(AUTOMATION_DAY_TIME_ZONE).toBe(WEEK_TIME_ZONE);
  });

  it("un giorno resta quel giorno; un istante vale il suo giorno a Roma", () => {
    expect(dayOf("2027-01-15")).toBe("2027-01-15");
    // 23:30 UTC del 31 marzo 2027 sono le 01:30 del 1° aprile a Roma (ora legale).
    expect(dayOf("2027-03-31T23:30:00Z")).toBe("2027-04-01");
    // D'inverno +1: le 22:30 UTC del 15 gennaio sono ancora il 15.
    expect(dayOf("2027-01-15T22:30:00Z")).toBe("2027-01-15");
    expect(dayOf("domani")).toBeNull();
    expect(dayOf("")).toBeNull();
    expect(dayOf(null)).toBeNull();
  });

  it("la catena delle durate dello sviluppo prodotti: 7, 21, 14 giorni di calendario", () => {
    const fase1 = ruleDate("2027-01-01", 7);
    const fase2 = ruleDate(fase1, 21);
    const fase3 = ruleDate(fase2, 14);
    expect([fase1, fase2, fase3]).toEqual(["2027-01-08", "2027-01-29", "2027-02-12"]);
    expect(ruleDate("2027-02-28", 1)).toBe("2027-03-01");
    expect(ruleDate("niente", 3)).toBeNull();
  });
});

describe("i dati in uscita di «crea task» (D2)", () => {
  const steps: Step[] = [
    task("a", { as: "fase1", dueDate: { from: "traguardo.data", days: 7 } }),
    task("b", { as: "fase2", parentKey: "fase1.id", blockedByKeys: ["fase1.id"], startDate: { from: "fase1.scadenza", days: 0 }, dueDate: { from: "fase1.scadenza", days: 21 } }),
  ];
  const start = (): { state: EngineState; effects: EffectRequest[] } => {
    const s0 = initialState(flow(steps), "2027-01-01T08:00:00Z");
    return advance(s0, { kind: "start", event: { traguardo: { id: "m1", data: "2027-01-01T08:00:00Z", nome: "PRD14" } } });
  };

  it("il passo dopo vede i dati del primo, e il motore li scrive col nome", () => {
    const first = start();
    expect(first.effects).toHaveLength(1);
    expect(first.effects[0]!.kind).toBe("createTask");
    expect((first.effects[0] as unknown as { args: { dueDate: unknown } }).args.dueDate).toEqual({ anchor: "2027-01-01T08:00:00Z", days: 7 });
    const second = advance(first.state, { kind: "effect_result", ok: true, codes: ["BRV-1"], fields: { id: "t1", codice: "BRV-1", scadenza: "2027-01-08" } });
    expect(second.state.vars).toMatchObject({ "fase1.id": "t1", "fase1.codice": "BRV-1", "fase1.scadenza": "2027-01-08" });
    const args = (second.effects[0] as { args: Record<string, unknown> }).args;
    expect(args).toMatchObject({
      parentId: "t1",
      blockedByIds: ["t1"],
      startDate: { anchor: "2027-01-08", days: 0 },
      dueDate: { anchor: "2027-01-08", days: 21 },
    });
    // La riga del registro dice cosa ha scritto.
    expect(second.log.find((r) => r.stepId === "a")?.output).toMatchObject({ "fase1.id": "t1" });
  });

  it("review B2: chi approva vede tipo, padre, bloccanti, azienda, date e valori", () => {
    const s0 = initialState(
      flow([
        task("a", { as: "fase1" }),
        task("b", {
          taskTypeId: "tt",
          clientId: "c1",
          parentKey: "fase1.id",
          blockedByKeys: ["fase1.id"],
          startDate: { from: "fase1.scadenza", days: 1 },
          dueDate: { from: "fase1.scadenza", days: 3 },
          fields: [{ key: "importo", value: "12" }],
          approval: { mode: "ask", who: { owner: true } },
        }),
      ]),
      "2027-01-01T08:00:00Z",
    );
    const first = advance(s0, { kind: "start", event: {} });
    const second = advance(first.state, { kind: "effect_result", ok: true, codes: ["W-1"], fields: { id: "t1", scadenza: "2027-01-08" } });
    expect(second.state.awaiting).toMatchObject({
      kind: "approval",
      preview: { tipo: "tt", azienda: "c1", padre: "t1", bloccanti: ["t1"], inizio: "2027-01-09", scadenza: "2027-01-11", valori: { importo: "12" } },
    });
  });

  it("review: con «giorni dopo» e una regola sull'inizio, l'anteprima mostra anche la scadenza", () => {
    const s0 = initialState(flow([task("a", { dueInDays: 2, startDate: { from: "now", days: 0 }, approval: { mode: "ask", who: { owner: true } } })]), "2027-03-31T23:30:00Z");
    const first = advance(s0, { kind: "start", event: {} });
    expect(first.state.awaiting).toMatchObject({ preview: { inizio: "2027-04-01", scadenza: "2027-04-03" } });
  });

  it("un passo senza nome non scrive niente", () => {
    const s0 = initialState(flow([task("a")]), "2027-01-01T08:00:00Z");
    const first = advance(s0, { kind: "start", event: {} });
    const done = advance(first.state, { kind: "effect_result", ok: true, codes: ["BRV-1"], fields: { id: "t1" } });
    expect(done.state.vars).toEqual({});
  });

  it("i dati compaiono nei campi disponibili dopo il passo, non prima", () => {
    const f = flow(steps);
    expect(availableFields(f, "0").map((x) => x.key)).not.toContain("fase1.id");
    expect(availableFields(f, "1").map((x) => x.key)).toEqual(expect.arrayContaining(["fase1.id", "fase1.scadenza", "fase1.traguardo.id"]));
  });
});

describe("i dati nuovi dell'inizio (D3)", () => {
  it("una task porta tipo, traguardo, azienda e date; i campi personalizzati se chi chiama li conosce", () => {
    const keys = availableFields(flow([task("a")], "task_closed"), "0", [], {
      task: [
        { key: "importo", label: "Importo", type: "number" },
        { key: "fornitori", label: "Fornitori", type: "table", columns: [{ key: "nome", label: "Nome", type: "company" }] },
      ],
      milestone: [{ key: "owner", label: "Owner", type: "person" }],
    });
    const byKey = new Map(keys.map((k) => [k.key, k]));
    for (const k of ["task.id", "task.tipo.id", "task.traguardo.id", "task.azienda.ruoli", "task.inizio", "task.scadenza"]) expect(byKey.has(k)).toBe(true);
    expect(byKey.get("task.campi.importo")?.type).toBe("number");
    expect(byKey.get("task.campi.fornitori")).toMatchObject({ type: "list", of: [{ key: "nome", type: "text" }] });
    // Quelli del traguardo non stanno su un inizio di task.
    expect(byKey.has("traguardo.campi.owner")).toBe(false);
  });

  it("«traguardo creato» porta id, data e i campi del traguardo", () => {
    const keys = availableFields(flow([task("a")]), "0", [], { task: [], milestone: [{ key: "owner", label: "Owner", type: "person" }] }).map((k) => k.key);
    expect(keys).toEqual(expect.arrayContaining(["traguardo.id", "traguardo.nome", "traguardo.data", "traguardo.campi.owner"]));
  });
});

describe("validazione del «crea task» ricco (D2, D6, D8)", () => {
  const ctx = (projectId: string | null = "p1"): ValidateContext => ({ sources: [], canApprove: () => true, projectId });
  const codes = (steps: Step[], c = ctx()) => validateFlow(flow(steps), c).map((i) => i.code);

  it("un riferimento a un dato che non c'è, o un'ancora che non è una data", () => {
    expect(codes([task("a", { parentKey: "fase1.id" })])).toContain("unknown_ref");
    expect(codes([task("a", { dueDate: { from: "traguardo.nome", days: 3 } })])).toContain("type_mismatch");
    expect(codes([task("a", { as: "fase1" }), task("b", { parentKey: "fase1.id", dueDate: { from: "fase1.scadenza", days: 3 } })])).toEqual([]);
  });

  it("review B7: il nome dei dati ha un codice suo; niente doppioni, radici dell'inizio, «per ogni» o campi di Claude", () => {
    // Il problema sta su tutti e due i passi.
    expect(codes([task("a", { as: "fase" }), task("b", { as: "fase" })])).toEqual(["bad_name", "bad_name"]);
    expect(codes([task("a", { as: "fa.se" })])).toEqual(["bad_name"]);
    for (const root of ["task", "traguardo", "richiesta", "email", "risposta", "avvio"]) expect(codes([task("a", { as: root })]), root).toEqual(["bad_name"]);
    const loop: Step = { id: "l", kind: "forEach", list: "x", as: "riga", steps: [] };
    expect(validateFlow(flow([loop, task("a", { as: "riga" })]), ctx()).map((i) => i.code)).toContain("bad_name");
    const claude: Step = { id: "c", kind: "claude", instruction: "x", inputs: [], outcomes: [], fields: [{ key: "esito.nota", label: "Nota", type: "text" }], branches: {} };
    expect(validateFlow(flow([claude, task("a", { as: "esito" })]), ctx()).map((i) => i.code)).toContain("bad_name");
  });

  it("review B7: lo stesso nome nei due rami di una condizione va bene, in fila no", () => {
    const when = { left: { ref: "traguardo.nome" }, op: "is" as const, right: { value: "x" } };
    const branches: Step = { id: "k", kind: "condition", when, then: [task("a", { as: "fase" })], else: [task("b", { as: "fase" })] };
    expect(codes([branches])).toEqual([]);
    const inside: Step = { id: "k", kind: "condition", when, then: [task("a", { as: "fase" })], else: [] };
    expect(codes([task("z", { as: "fase" }), inside])).toEqual(["bad_name", "bad_name"]);
  });

  it("review D4: un tipo archiviato o un campo che il tipo non ha più si dicono", () => {
    const c = { ...ctx(), taskTypeFields: (id: string) => (id === "tt" ? ["importo"] : null) };
    expect(codes([task("a", { taskTypeId: "vecchio" })], c)).toEqual(["unknown_ref"]);
    expect(codes([task("a", { taskTypeId: "tt", fields: [{ key: "sparito", value: "1" }] })], c)).toEqual(["unknown_ref"]);
    expect(codes([task("a", { taskTypeId: "tt", fields: [{ key: "importo", value: "1" }] })], c)).toEqual([]);
  });

  it("review B2: un dato tinto come padre, bloccante, traguardo, azienda o persona di un valore chiede l'approvazione", () => {
    const mail = (step: Step): AutomationFlow => ({ trigger: { kind: "stubwise", event: "mail_received" }, steps: [step], titleTemplate: "x" });
    const claude: Step = { id: "c", kind: "claude", instruction: "x", inputs: ["email.testo"], outcomes: [], fields: [{ key: "scelta", label: "Scelta", type: "text" }, { key: "chi", label: "Chi", type: "person" }], branches: {} };
    for (const over of [{ parentKey: "scelta" }, { blockedByKeys: ["scelta"] }, { milestoneKey: "scelta" }, { clientKey: "scelta" }]) {
      const f = mail(claude);
      f.steps.push(task("a", over));
      expect(validateFlow(f, ctx()).map((i) => i.code), JSON.stringify(over)).toContain("untrusted_target");
    }
    const f = mail(claude);
    f.steps.push(task("a", { taskTypeId: "tt", fields: [{ key: "owner", person: { personRef: "chi" } }] }));
    expect(validateFlow(f, ctx()).map((i) => i.code)).toContain("untrusted_target");
  });

  it("tipo, azienda fissa e valori: solo nel progetto dell'automazione", () => {
    expect(codes([task("a", { taskTypeId: "tt" })])).toEqual([]);
    expect(codes([task("a", { taskTypeId: "tt" })], ctx(null))).toContain("project_only");
    expect(codes([task("a", { clientId: "c1", project: { mode: "fixed", projectId: "p2" } })])).toContain("project_only");
    expect(codes([task("a", { fields: [{ key: "importo", value: "3" }] })])).toContain("incomplete");
  });
});

describe("il piano del «crea task» ricco (D5, D6)", () => {
  const world = (over: Partial<PlanWorld> = {}): PlanWorld => ({
    person: (id) => ({ id, name: id, departmentIds: [] }),
    isDeactivated: () => false,
    holdersOfRole: () => ["olga"],
    departmentRecipients: () => [],
    canSeeProject: () => true,
    projectGone: () => false,
    checkNewTask: () => {},
    checkNewMilestone: () => {},
    checkNewRequest: () => {},
    defaultDepartmentOf: () => null,
    ...over,
  });
  const automation = { id: "a", code: "BRV-A1", name: "Prodotto", projectId: "p1", ownerId: "olga" } as Automation;
  const eff = (args: Record<string, unknown>) =>
    ({ kind: "createTask", stepId: "s", path: "0", args: { title: "T", description: "", assignee: null, dueInDays: null, milestoneCode: null, ...args }, projectTarget: { mode: "own" } }) as Parameters<typeof planTask>[1];
  const errorOf = (r: ReturnType<typeof planTask>) => (r.ok ? null : (r.outcome.input as { error?: string }).error);

  it("le date dalla regola; `dueDate` vince su `dueInDays`", () => {
    const r = planTask(world(), eff({ dueInDays: 1, startDate: { anchor: "2027-01-08", days: 0 }, dueDate: { anchor: "2027-01-08", days: 21 } }), automation, "olga", "2027-01-01T00:00:00Z");
    expect(r.ok && [r.plan.startDate, r.plan.dueDate]).toEqual(["2027-01-08", "2027-01-29"]);
  });

  it("un'ancora vuota è bad_date; l'inizio dopo la scadenza start_after_due", () => {
    expect(errorOf(planTask(world(), eff({ dueDate: { anchor: "", days: 3 } }), automation, "olga", "2027-01-01T00:00:00Z"))).toBe("bad_date");
    expect(errorOf(planTask(world(), eff({ startDate: { anchor: "2027-01-10", days: 0 }, dueDate: { anchor: "2027-01-01", days: 0 } }), automation, "olga", "2027-01-01T00:00:00Z"))).toBe(
      "start_after_due",
    );
  });

  it("un padre vuoto o invisibile è task_not_found; un tipo spento invalid_input; un traguardo d'altri milestone_not_found", () => {
    const now = "2027-01-01T00:00:00Z";
    expect(errorOf(planTask(world(), eff({ parentId: "" }), automation, "olga", now))).toBe("task_not_found");
    expect(errorOf(planTask(world({ taskVisible: () => false }), eff({ blockedByIds: ["t9"] }), automation, "olga", now))).toBe("task_not_found");
    expect(errorOf(planTask(world({ taskTypeLive: () => false }), eff({ taskTypeId: "tt" }), automation, "olga", now))).toBe("invalid_input");
    expect(errorOf(planTask(world({ milestoneInProject: () => false }), eff({ milestoneId: "m9" }), automation, "olga", now))).toBe("milestone_not_found");
  });

  it("i valori iniziali secondo il tipo del campo; un campo che il tipo non ha ferma il passo", () => {
    const now = "2027-01-01T00:00:00Z";
    const types: Record<string, string> = { importo: "number", consegna: "date", nota: "text", owner: "person" };
    const w = world({ taskFieldType: (_p, _t, key) => types[key] ?? null });
    const r = planTask(
      w,
      eff({ taskTypeId: "tt", fields: [{ key: "importo", value: "12,5" }, { key: "consegna", value: "2027-02-01T10:00:00Z" }, { key: "nota", value: "" }, { key: "owner", person: { projectRole: "lead" } }] }),
      automation,
      "olga",
      now,
    );
    expect(r.ok && r.plan.fields).toEqual([
      { key: "importo", value: 12.5 },
      { key: "consegna", value: "2027-02-01" },
      { key: "owner", value: "olga" },
    ]);
    expect(errorOf(planTask(w, eff({ taskTypeId: "tt", fields: [{ key: "altro", value: "x" }] }), automation, "olga", now))).toBe("invalid_input");
    expect(errorOf(planTask(w, eff({ taskTypeId: "tt", fields: [{ key: "importo", value: "tanti" }] }), automation, "olga", now))).toBe("invalid_input");
  });

  it("review B1: valori o legami vogliono `tickets.edit` del proprietario (permission_lost)", () => {
    const now = "2027-01-01T00:00:00Z";
    const noEdit = world({
      checkEditTasks: () => {
        throw new Error("forbidden");
      },
    });
    expect(errorOf(planTask(noEdit, eff({ parentId: "t1" }), automation, "olga", now))).toBe("permission_lost");
    expect(errorOf(planTask(noEdit, eff({ blockedByIds: ["t1"] }), automation, "olga", now))).toBe("permission_lost");
    expect(errorOf(planTask(noEdit, eff({ taskTypeId: "tt", fields: [{ key: "x", value: "1" }] }), automation, "olga", now))).toBe("permission_lost");
    expect(planTask(noEdit, eff({}), automation, "olga", now).ok).toBe(true);
  });

  it("review B3: alle 23:30 UTC, con una regola sul passo anche `dueInDays` conta il giorno a Roma; senza, com'era", () => {
    const now = "2027-03-31T23:30:00Z";
    const withRule = planTask(world(), eff({ dueInDays: 0, startDate: { anchor: now, days: 0 } }), automation, "olga", now);
    expect(withRule.ok && [withRule.plan.startDate, withRule.plan.dueDate]).toEqual(["2027-04-01", "2027-04-01"]);
    const legacy = planTask(world(), eff({ dueInDays: 0 }), automation, "olga", now);
    expect(legacy.ok && legacy.plan.dueDate).toBe("2027-03-31");
  });

  it("review B6: bloccanti senza doppioni e senza il padre; B8: una task d'altro progetto è task_other_project", () => {
    const now = "2027-01-01T00:00:00Z";
    const r = planTask(world(), eff({ parentId: "p", blockedByIds: ["b", "b", "p"] }), automation, "olga", now);
    expect(r.ok && [r.plan.parentId, r.plan.blockedByIds]).toEqual(["p", ["b"]]);
    expect(errorOf(planTask(world({ taskInOtherProject: () => true }), eff({ parentId: "p" }), automation, "olga", now))).toBe("task_other_project");
  });

  it("fieldInitValue: una tabella non si scrive da un modello", () => {
    expect(fieldInitValue("table", "x")).toBeUndefined();
    expect(fieldInitValue("select", " opt-1 ")).toBe("opt-1");
  });
});
