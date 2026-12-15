import { beforeEach, describe, expect, it } from "vitest";
import { addLink, getTaskByCode, listStalled, listTasks, resetApi, setLatency, updateTask } from "./api";
import { setSessionPersonId } from "./session";
import { state } from "./store";

// Wilco 2 nel finto (piano `docs/plans/2026-12-15-wilco-2-inizio-blocco-plan.md`):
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
