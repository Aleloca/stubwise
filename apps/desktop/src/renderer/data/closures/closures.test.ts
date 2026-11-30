import { beforeEach, describe, expect, it } from "vitest";
import * as api from "../api";
import { setSessionPersonId } from "../session";
import { familyOf, state } from "../store";
import { NOTIFICATIONS } from "../seed/notifications";

// Le chiusure automatiche nel prototipo (design 2026-11-30, §2.4, §3, §6): il
// seme, il pubblico delle card (permesso della voce E persona della card), la
// finestra di 7 giorni di «Chiuse da sole», e «Riapri» fedele.

beforeEach(() => {
  api.setLatency(0);
  api.resetApi();
});

const as = (person: string) => setSessionPersonId(person);

describe("il seme delle chiusure", () => {
  it("Giulia vede le card di OLV-1 e OLV-R1, Laura quella di STW-5 dal rilascio, Sara nessuna", async () => {
    as("p-giulia");
    expect((await api.closures.listClosureSuggestions()).map((c) => c.target.code)).toEqual(["OLV-R1", "OLV-1"]);
    as("p-laura");
    const [stw] = await api.closures.listClosureSuggestions();
    expect(stw).toMatchObject({ target: { code: "STW-5" }, reason: { source: "release", releaseCode: "STW-V2" }, canDecide: true });
    as("p-sara");
    expect(await api.closures.listClosureSuggestions()).toEqual([]);
  });

  it("MKX-1 è chiusa da sola: la task è chiusa, l'attività ha il motivo senza autore, Giulia ha la notifica", async () => {
    as("p-giulia");
    const [auto] = await api.closures.listAutoClosures();
    expect(auto).toMatchObject({ target: { code: "MKX-1" }, state: "applied", auto: true, canReopen: true });
    expect(familyOf(state.tasksById.get("t-mkx-1")!)).toBe("closed");
    const entry = state.activity.find((e) => e.closure?.closureId === "clo-mkx-1")!;
    expect(entry).toMatchObject({ authorId: null, field: "status", closure: { action: "closed", source: "email", auto: true } });
    const n = NOTIFICATIONS.find((x) => x.kind === "closure.applied")!;
    expect(n).toMatchObject({ objectCode: "MKX-1", recipientIds: ["p-giulia"], link: "#/p/MKX/tasks?task=MKX-1" });
  });

  it("«Chiuse da sole» tiene solo le automatiche degli ultimi 7 giorni", async () => {
    as("p-giulia");
    const c = state.closures.find((x) => x.id === "clo-mkx-1")!;
    c.decidedAt = new Date(Date.parse(c.decidedAt!) - 8 * 24 * 3_600_000).toISOString();
    expect(await api.closures.listAutoClosures()).toEqual([]);
  });
});

describe("Chiudi, Lascia aperta, Riapri", () => {
  it("chi non ha il permesso della voce riceve forbidden e niente cambia", async () => {
    as("p-sara");
    expect(await api.closures.confirmClosure("clo-olv-1")).toEqual({ ok: false, reason: expect.stringMatching(/forbidden|not_found/) });
    expect(state.closures.find((c) => c.id === "clo-olv-1")!.state).toBe("suggested");
  });

  it("Riapri dopo Chiudi rimette lo stato di prima e scrive un reopened con chi ha riaperto; una seconda volta è changed", async () => {
    as("p-giulia");
    const before = state.tasksById.get("t-olv-1")!.statusId;
    expect(await api.closures.confirmClosure("clo-olv-1")).toEqual({ ok: true });
    expect(await api.closures.reopenClosure("clo-olv-1")).toEqual({ ok: true });
    expect(state.tasksById.get("t-olv-1")!.statusId).toBe(before);
    const last = state.activity.filter((e) => e.taskId === "t-olv-1").at(-1)!;
    expect(last).toMatchObject({ authorId: "p-giulia", closure: { action: "reopened", closureId: "clo-olv-1" } });
    expect(await api.closures.reopenClosure("clo-olv-1")).toEqual({ ok: false, reason: "changed" });
  });

  it("una richiesta: Chiudi la archivia e la dice «Fatta»; Riapri la rimette nuova e non più «Fatta»", async () => {
    as("p-giulia");
    expect(await api.closures.confirmClosure("clo-olv-r1")).toEqual({ ok: true });
    expect((await api.getRequest("req-olv-1"))?.done).toBe(true);
    expect(await api.closures.reopenClosure("clo-olv-r1")).toEqual({ ok: true });
    const r = await api.getRequest("req-olv-1");
    expect(r?.status).toBe("new");
    expect(r?.done).toBeUndefined();
  });

  it("una convertita è «Fatta» quando tutte le sue task sono chiuse, non prima", async () => {
    as("p-giulia");
    const request = state.requests.find((r) => r.status === "converted" && r.taskIds.length > 0)!;
    const closedOf = (projectId: string) => state.statuses.find((s) => s.projectId === projectId && s.family === "closed")!.id;
    const openOf = (projectId: string) => state.statuses.find((s) => s.projectId === projectId && s.family !== "closed")!.id;
    for (const id of request.taskIds) {
      const t = state.tasksById.get(id);
      if (t) t.statusId = openOf(t.projectId);
    }
    expect((await api.getRequest(request.id))?.done).toBeUndefined();
    for (const id of request.taskIds) {
      const t = state.tasksById.get(id);
      if (t) t.statusId = closedOf(t.projectId);
    }
    expect((await api.getRequest(request.id))?.done).toBe(true);
  });
});
