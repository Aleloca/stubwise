import { describe, expect, it } from "vitest";
import type { StatusFamily, Task } from "../data/model";
import { entersGuardedFamily, linksHaveCycle, openBlockerOf } from "./blocks";
import { makeTask } from "./fixtures";

// Sviluppo prodotti, fetta 2 (D1, D2, D6): la regola del blocco vero nel prototipo, la stessa del
// trigger del server.

const family: Record<string, StatusFamily> = { todo: "todo", doing: "active", done: "closed" };
const familyOf = (t: Task) => family[t.statusId];
const task = (id: string, statusId = "todo", links: Task["links"] = []) => makeTask({ id, code: id, statusId, links });

describe("openBlockerOf", () => {
  it("un bloccante diretto aperto; chiuso non blocca", () => {
    const all = [task("a", "todo", [{ kind: "blocks", taskId: "b" }]), task("b")];
    expect(openBlockerOf("b", all, familyOf)).toEqual({ blockerId: "a", viaId: null });
    all[0]!.statusId = "done";
    expect(openBlockerOf("b", all, familyOf)).toBeNull();
  });

  it("D2: ereditato dal padre, e dal padre del padre", () => {
    const all = [
      task("a", "doing", [{ kind: "blocks", taskId: "p" }]),
      task("p", "todo", [{ kind: "parent", taskId: "c" }]),
      task("c", "todo", [{ kind: "parent", taskId: "g" }]),
      task("g"),
    ];
    expect(openBlockerOf("c", all, familyOf)).toEqual({ blockerId: "a", viaId: "p" });
    expect(openBlockerOf("g", all, familyOf)).toEqual({ blockerId: "a", viaId: "p" });
  });
});

describe("entersGuardedFamily (D1)", () => {
  it("verso active o closed da un'altra famiglia sì; verso todo e dentro la stessa famiglia no", () => {
    expect(entersGuardedFamily("todo", "active")).toBe(true);
    expect(entersGuardedFamily("active", "closed")).toBe(true);
    expect(entersGuardedFamily("closed", "active")).toBe(true);
    expect(entersGuardedFamily("active", "active")).toBe(false);
    expect(entersGuardedFamily("active", "todo")).toBe(false);
  });
});

describe("linksHaveCycle (D6)", () => {
  it("A blocca B e B blocca A; una figlia che blocca il padre; un padre discendente", () => {
    expect(linksHaveCycle([task("a", "todo", [{ kind: "blocks", taskId: "b" }]), task("b", "todo", [{ kind: "blocks", taskId: "a" }])])).toBe(true);
    expect(linksHaveCycle([task("p", "todo", [{ kind: "parent", taskId: "c" }]), task("c", "todo", [{ kind: "blocks", taskId: "p" }])])).toBe(true);
    expect(linksHaveCycle([task("x", "todo", [{ kind: "parent", taskId: "y" }]), task("y", "todo", [{ kind: "parent", taskId: "x" }])])).toBe(true);
    expect(linksHaveCycle([task("a", "todo", [{ kind: "blocks", taskId: "b" }]), task("b", "todo", [{ kind: "parent", taskId: "c" }]), task("c")])).toBe(false);
  });
});
