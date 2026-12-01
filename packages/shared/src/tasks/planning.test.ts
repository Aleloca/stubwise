import { describe, expect, it } from "vitest";
import { type PlannableTask } from "./load.js";
import { assignedRecipientOf, busiestCell, canMove, isToPlan, peopleLoad, planBlock, planRecipientsOf, type PlanRights } from "./planning.js";

// Portati da `apps/desktop/src/renderer/domain/planning.test.ts` (integrazione area 2, fetta 2).

type T = PlannableTask & { statusId: string };
/** Una task di prova: solo i campi che carico e pianificazione leggono. */
function makeTask(over: Partial<T> = {}): T {
  return {
    id: "t1",
    projectId: "p1",
    assigneeId: "u1",
    size: null,
    plannedWeek: null,
    slipCount: 0,
    closedAt: null,
    statusId: "s-active",
    ...over,
  };
}

const person = (id: string): { id: string } => ({ id });

const W43 = "2026-W43";
const W44 = "2026-W44";
const CLOSED = "2026-10-20T10:00:00Z";

describe("peopleLoad", () => {
  const people = [person("u1"), person("u2")];
  const tasks = [
    makeTask({ id: "a", assigneeId: "u1", projectId: "p1", plannedWeek: W43, size: "M" }),
    makeTask({ id: "b", assigneeId: "u1", projectId: "p2", plannedWeek: W43, size: "L" }),
    makeTask({ id: "c", assigneeId: "u1", projectId: "p1", plannedWeek: W43, size: null }),
    makeTask({ id: "d", assigneeId: "u1", projectId: "p1", plannedWeek: W44, size: "S", slipCount: 2 }),
    makeTask({ id: "e", assigneeId: "u1", projectId: "p1", plannedWeek: null, size: "XL" }),
    // Chiusa: non pesa e non conta.
    makeTask({ id: "f", assigneeId: "u1", projectId: "p1", plannedWeek: W43, size: "XL", closedAt: CLOSED }),
    // Persona fuori dalla vista: ignorata.
    makeTask({ id: "g", assigneeId: "u9", projectId: "p1", plannedWeek: W43, size: "M" }),
    makeTask({ id: "h", assigneeId: null, projectId: "p1", plannedWeek: W43, size: "M" }),
  ];

  it("conta qui e ovunque, e le slittate di questo progetto", () => {
    const u1 = peopleLoad(tasks, people, [W43, W44], { projectId: "p1" }).get("u1")!;
    expect(u1.openHere).toBe(4);
    expect(u1.openEverywhere).toBe(5);
    expect(u1.slipped).toBe(1);
  });

  it("per settimana: peso di tutti i progetti, la parte di questo a sé, senza stima a parte", () => {
    const u1 = peopleLoad(tasks, people, [W43, W44], { projectId: "p1" }).get("u1")!;
    expect(u1.byWeek[W43]).toEqual({ weight: 8, hereWeight: 3, count: 3, unsized: 1, slipped: 0 });
    expect(u1.byWeek[W44]).toEqual({ weight: 2, hereWeight: 2, count: 1, unsized: 0, slipped: 1 });
  });

  it("chi non ha task ha zeri; senza progetto «qui» è ovunque", () => {
    const loads = peopleLoad(tasks, people, [W43], {});
    expect(loads.get("u2")).toEqual({
      openHere: 0,
      openEverywhere: 0,
      slipped: 0,
      byWeek: { [W43]: { weight: 0, hereWeight: 0, count: 0, unsized: 0, slipped: 0 } },
    });
    expect(loads.get("u1")!.openHere).toBe(5);
    expect(loads.get("u1")!.byWeek[W43]!.hereWeight).toBe(8);
  });

  it("la cella più carica della vista fa da massimo", () => {
    const loads = peopleLoad(tasks, people, [W43, W44], { projectId: "p1" });
    expect(busiestCell(loads, [W43, W44])).toBe(8);
    expect(busiestCell(loads, [W44])).toBe(2);
  });
});

describe("isToPlan", () => {
  it("aperte senza settimana o senza persona, e slittate ancora nella settimana corrente", () => {
    expect(isToPlan(makeTask({ plannedWeek: null }), W43)).toBe(true);
    expect(isToPlan(makeTask({ plannedWeek: W43, assigneeId: null }), W43)).toBe(true);
    expect(isToPlan(makeTask({ plannedWeek: W43, slipCount: 1 }), W43)).toBe(true);
    expect(isToPlan(makeTask({ plannedWeek: W44, slipCount: 1 }), W43)).toBe(false);
    expect(isToPlan(makeTask({ plannedWeek: W43 }), W43)).toBe(false);
    expect(isToPlan(makeTask({ plannedWeek: null, closedAt: CLOSED }), W43)).toBe(false);
  });
});

describe("planBlock", () => {
  const lead: PlanRights = { me: "u1", others: true, edit: true, members: ["u1", "u2"] };
  const member: PlanRights = { me: "u1", others: false, edit: true, members: ["u1", "u2"] };

  it("con planning.others: chiunque sia membro, o nessuno", () => {
    const task = makeTask({ assigneeId: "u2" });
    expect(planBlock(task, "u1", lead)).toBeNull();
    expect(planBlock(task, "u3", lead)).toBe("member");
    expect(planBlock(makeTask({ assigneeId: null }), null, lead)).toBeNull();
  });

  it("senza: solo il proprio, o prendere per sé una non assegnata", () => {
    expect(planBlock(makeTask({ assigneeId: "u1" }), "u1", member)).toBeNull();
    expect(planBlock(makeTask({ assigneeId: "u1" }), null, member)).toBeNull();
    expect(planBlock(makeTask({ assigneeId: "u1" }), "u2", member)).toBe("others");
    expect(planBlock(makeTask({ assigneeId: "u2" }), "u1", member)).toBe("others");
    expect(planBlock(makeTask({ assigneeId: null }), "u1", member)).toBeNull();
    expect(planBlock(makeTask({ assigneeId: null }), "u1", { ...member, edit: false })).toBe("others");
    expect(planBlock(makeTask({ assigneeId: null }), null, member)).toBe("others");
  });

  it("canMove: le chiuse mai; le altrui solo con planning.others", () => {
    expect(canMove(makeTask({ assigneeId: "u2" }), lead)).toBe(true);
    expect(canMove(makeTask({ assigneeId: "u2" }), member)).toBe(false);
    expect(canMove(makeTask({ assigneeId: "u1" }), member)).toBe(true);
    expect(canMove(makeTask({ assigneeId: "u1", closedAt: CLOSED }), lead)).toBe(false);
  });
});

describe("assignedRecipientOf (la regola di task.assigned, all'UPDATE e alla nascita)", () => {
  it("chi la riceve da un altro; mai nessuno senza persona, mai chi se la dà da sé, mai un agente", () => {
    const isAgent = (id: string) => id === "claude";
    expect(assignedRecipientOf("lead", "u2", isAgent)).toBe("u2");
    expect(assignedRecipientOf("lead", null, isAgent)).toBeNull();
    expect(assignedRecipientOf("lead", "lead", isAgent)).toBeNull();
    expect(assignedRecipientOf("lead", "claude", isAgent)).toBeNull();
  });
});

describe("planRecipientsOf", () => {
  it("planning.changed a chi la perde o la tiene spostata, task.assigned a chi la riceve; mai l'attore né un agente", () => {
    const task = { assigneeId: "u1", plannedWeek: "2026-W46" };
    expect(planRecipientsOf("lead", task, { assigneeId: "u2", week: "2026-W46" })).toEqual({
      assigned: "u2",
      planningChanged: ["u1"],
    });
    expect(planRecipientsOf("lead", task, { assigneeId: "u1", week: "2026-W47" })).toEqual({
      assigned: null,
      planningChanged: ["u1"],
    });
    // Presa per sé: nessun avviso.
    expect(planRecipientsOf("u3", { assigneeId: null, plannedWeek: null }, { assigneeId: "u3", week: "2026-W46" })).toEqual({
      assigned: null,
      planningChanged: [],
    });
    expect(planRecipientsOf("u1", task, { assigneeId: "u1", week: "2026-W48" }).planningChanged).toEqual([]);
    expect(planRecipientsOf("lead", task, { assigneeId: "claude", week: "2026-W46" }, (id) => id === "claude").assigned).toBeNull();
  });
});
