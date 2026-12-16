import { beforeEach, describe, expect, it } from "vitest";
import { addLink, bulkUpdateTasks, getTaskByCode, listStalled, listTasks, resetApi, setLatency, startRun, updateTask } from "./api";
import { setSessionPersonId } from "./session";
import { PEOPLE } from "./seed/people";
import { visibleProjectIds } from "./store";
import { applyActions } from "./api-mutations";
import { state } from "./store";

// Sviluppo prodotti, fetta 2 nel finto (piano `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`):
// gli stessi casi del server (`apps/server/src/routes/task-blocks.test.ts`) sul
// seme MKX: l'approvazione MKX-13 blocca MKX-14 e MKX-15; MKX-16 è figlia di MKX-14.

const LEAD = "p-giulia";
const id = (n: number) => `t-mkx-${n}`;
const statusOf = (family: "todo" | "active" | "closed") => state.statuses.find((s) => s.projectId === "prj-mkx" && s.family === family)!.id;
const codeOfError = async (p: Promise<unknown>) => {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).message;
  }
};

beforeEach(() => {
  resetApi();
  setLatency(0);
  setSessionPersonId(LEAD);
});

describe("il blocco vero nel finto", () => {
  it("una bloccata non entra in active né closed; verso todo sì; chiuso il bloccante sì", async () => {
    expect(await codeOfError(updateTask(id(14), { statusId: statusOf("active") }))).toBe("blocked_by_open");
    expect(await codeOfError(updateTask(id(14), { statusId: statusOf("closed") }))).toBe("blocked_by_open");
    await updateTask(id(13), { statusId: statusOf("closed") });
    await expect(updateTask(id(14), { statusId: statusOf("active") })).resolves.toBeTruthy();
  });

  it("D2: la sotto-task eredita il blocco, e la vista dice da chi e tramite chi", async () => {
    expect(await codeOfError(updateTask(id(16), { statusId: statusOf("active") }))).toBe("blocked_by_open");
    const sub = await getTaskByCode("MKX-16");
    expect(sub!.blockedBy).toEqual({ taskId: id(13), viaParentId: id(14) });
    const tasks = await listTasks();
    expect(tasks.find((t) => t.id === id(14))!.blockedBy).toEqual({ taskId: id(13), viaParentId: null });
    expect(tasks.find((t) => t.id === id(13))!.blockedBy).toBeNull();
  });

  it("review della #220, D2: «Avvia» su una task bloccata è rifiutato, come `startRun` del server", async () => {
    expect(await codeOfError(startRun(id(14)))).toBe("blocked_by_open");
    expect(await codeOfError(startRun(id(16)))).toBe("blocked_by_open");
  });

  it("review della #220, D6: le azioni di Claude: il blocco è «conflict», un inizio dopo la scadenza e un ciclo «invalid»", () => {
    const run = (fn: string, args: Record<string, unknown>) => applyActions(LEAD, [{ fn, args, summary: "x" } as never]);
    expect(run("updateTask", { id: id(14), patch: { statusId: statusOf("active") } })).toMatchObject({ ok: false, code: "conflict" });
    expect(run("updateTask", { id: id(14), patch: { startDate: "2099-01-01" } })).toMatchObject({ ok: false, code: "invalid" });
    // Verifica della #220, 3: anche un ciclo e un secondo padre sono «invalid».
    const linksOf = (n: number) => state.tasksById.get(id(n))!.links;
    expect(run("updateTask", { id: id(14), patch: { links: [...linksOf(14), { kind: "blocks", taskId: id(13) }] } })).toMatchObject({ ok: false, code: "invalid" });
    expect(run("updateTask", { id: id(15), patch: { links: [...linksOf(15), { kind: "parent", taskId: id(16) }] } })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("review della #220, D7/B2: in massa, bloccante e bloccata insieme — «Done» passa (prima il bloccante), in qualunque ordine", async () => {
    await expect(bulkUpdateTasks([id(14), id(13)], { statusId: statusOf("closed") })).resolves.toHaveLength(2);
    expect([13, 14].map((n) => state.tasksById.get(id(n))!.statusId)).toEqual([statusOf("closed"), statusOf("closed")]);
  });

  it("D7/B2: il padre e la sua figlia insieme al bloccante, in ordine qualunque: «Done» passa", async () => {
    await expect(bulkUpdateTasks([id(16), id(14), id(13)], { statusId: statusOf("closed") })).resolves.toHaveLength(3);
  });

  it("verifica della #220, 1: il bloccante del padre (fuori dalla selezione) e la figlia insieme passano, con l'id del bloccante prima e dopo", async () => {
    // MKX-13 (id «t-mkx-13», prima di «t-mkx-16») e MKX-9 («t-mkx-9», dopo) bloccano a turno il padre MKX-14.
    for (const blocker of [13, 9]) {
      resetApi();
      for (const t of state.tasks) t.links = t.links.filter((l) => !(l.kind === "blocks" && l.taskId === id(14)));
      const b = state.tasksById.get(id(blocker))!;
      expect(state.statusById.get(b.statusId)?.family).not.toBe("closed");
      b.links.push({ kind: "blocks", taskId: id(14) });
      await expect(bulkUpdateTasks([id(16), id(blocker)], { statusId: statusOf("closed") }), `MKX-${blocker}`).resolves.toHaveLength(2);
    }
  });

  it("D7/B2: «In progress» su bloccante e bloccata resta rifiutato, e non cambia niente (tutto o niente)", async () => {
    const before = [13, 14].map((n) => state.tasksById.get(id(n))!.statusId);
    expect(await codeOfError(bulkUpdateTasks([id(13), id(14)], { statusId: statusOf("active") }))).toBe("blocked_by_open");
    expect([13, 14].map((n) => state.tasksById.get(id(n))!.statusId)).toEqual(before);
  });

  it("review della #220, D8: un bloccante di un progetto che chi guarda non vede esce null, e il blocco resta", async () => {
    // Una persona che vede MKX e non vede un altro progetto: da lì viene il bloccante.
    let reader = "";
    let hiddenTask = "";
    for (const p of PEOPLE.filter((x) => !x.isClaude)) {
      const visible = visibleProjectIds(p.id);
      if (!visible.has("prj-mkx")) continue;
      const other = state.tasks.find((t) => !visible.has(t.projectId) && state.statusById.get(t.statusId)?.family !== "closed");
      if (other) {
        reader = p.id;
        hiddenTask = other.id;
        break;
      }
    }
    expect(reader).not.toBe("");
    state.tasksById.get(hiddenTask)!.links.push({ kind: "blocks", taskId: id(11) });
    setSessionPersonId(reader);
    const view = await getTaskByCode("MKX-11");
    expect(view!.blockedBy).toEqual({ taskId: null, viaParentId: null });
  });

  it("D8: la «ferma» conta anche il blocco ereditato", async () => {
    const stalled = await listStalled();
    expect(stalled.find((r) => r.task.id === id(16))?.stall.reason).toEqual({ kind: "blocked_by", taskId: id(13) });
  });

  it("D9: la data di inizio mai dopo la scadenza", async () => {
    expect(await codeOfError(updateTask(id(14), { startDate: "2099-01-01" }))).toBe("start_after_due");
    // Cambiando solo la scadenza, prima dell'inizio che c'è.
    expect(await codeOfError(updateTask(id(14), { dueDate: "1999-01-01" }))).toBe("start_after_due");
  });

  it("D6: un solo padre, niente cicli", async () => {
    expect(await codeOfError(addLink(id(15), { kind: "parent", taskId: id(16) }))).toBe("second_parent");
    expect(await codeOfError(addLink(id(16), { kind: "blocks", taskId: id(14) }))).toBe("link_cycle");
    expect(await codeOfError(addLink(id(14), { kind: "blocks", taskId: id(13) }))).toBe("link_cycle");
  });
});
