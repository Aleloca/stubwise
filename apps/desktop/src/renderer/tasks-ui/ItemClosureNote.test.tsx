import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as api from "../data/api";
import { setSessionPersonId } from "../data/session";
import { now, state } from "../data/store";
import { renderRoute } from "../test/renderRoute";
import { renderWithData } from "../test/renderWithData";
import { ItemClosureNote } from "./ItemClosureNote";
import { clearToasts } from "./Toast";

// «Riapri» sulla VOCE stessa (chiusure automatiche, revisione del 30 nov
// 2026, punto 2): la task e la richiesta chiuse da una chiusura lo offrono
// nel loro pannello, anche quando la chiusura è stata confermata da una
// persona o è più vecchia dei 7 giorni di «Chiuse da sole». `canReopen` viene
// dalla vista (il server), il client non lo deduce. Nel seme: MKX-1 chiusa
// da sola ieri, per Giulia; OLV-R1 con una card da una mail.

const ME = "p-giulia";

beforeEach(() => {
  api.setLatency(0);
  api.resetApi();
});
afterEach(() => clearToasts());

async function note(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-item-closure]");
    if (!el) throw new Error("no note");
    return el;
  });
}

describe("la vista della voce porta la chiusura (prototipo, come il server)", () => {
  it("MKX-1: la chiusura col permesso di riaprirla; dopo «Riapri» non c'è più", async () => {
    setSessionPersonId(ME);
    expect((await api.getTaskByCode("MKX-1"))?.closure).toMatchObject({ id: "clo-mkx-1", canReopen: true, auto: true, source: "email" });
    expect(await api.closures.reopenClosure("clo-mkx-1")).toEqual({ ok: true });
    expect((await api.getTaskByCode("MKX-1"))?.closure).toBeUndefined();
  });

  it("una richiesta archiviata da una chiusura confermata la porta; una aperta no", async () => {
    setSessionPersonId(ME);
    expect((await api.getRequest("req-olv-1"))?.closure).toBeUndefined();
    expect(await api.closures.confirmClosure("clo-olv-r1")).toEqual({ ok: true });
    expect((await api.getRequest("req-olv-1"))?.closure).toMatchObject({ id: "clo-olv-r1", canReopen: true, auto: false });
  });
});

describe("«Riapri» nel pannello della task", () => {
  it("chiusa da sola: il perché e «Riapri», che rimette lo stato di prima", async () => {
    renderRoute("/p/MKX/tasks?task=MKX-1", ME);
    const n = await note();
    expect(n.textContent).toContain("Closed on its own: an email in the thread says it's done.");
    const previous = state.closures.find((c) => c.id === "clo-mkx-1")!.previous!.statusId;
    await userEvent.click(within(n).getByRole("button", { name: "Reopen MKX-1" }));
    expect(await screen.findByText("MKX-1 reopened, as it was before.")).toBeInTheDocument();
    expect(state.tasksById.get("t-mkx-1")!.statusId).toBe(previous);
    await waitFor(() => expect(document.querySelector("[data-item-closure]")).toBeNull());
  });

  it("anche quando «Chiuse da sole» non la mostra più (oltre i 7 giorni)", async () => {
    const c = state.closures.find((x) => x.id === "clo-mkx-1")!;
    c.decidedAt = new Date(Date.parse(c.decidedAt!) - 10 * 24 * 3_600_000).toISOString();
    setSessionPersonId(ME);
    expect(await api.closures.listAutoClosures()).toEqual([]);
    renderRoute("/p/MKX/tasks?task=MKX-1", ME);
    expect(within(await note()).getByRole("button", { name: "Reopen MKX-1" })).toBeEnabled();
  });

  it("409 changed_after: toccata dopo la chiusura, il messaggio dice di riaprirla a mano", async () => {
    renderRoute("/p/MKX/tasks?task=MKX-1", ME);
    const n = await note();
    state.activity.push({ id: "act-later", taskId: "t-mkx-1", kind: "field_change", authorId: "p-marco", at: now(), field: "title", from: "a", to: "b" });
    await userEvent.click(within(n).getByRole("button", { name: "Reopen MKX-1" }));
    expect(await screen.findByText("MKX-1 was changed after it closed, so it wasn't reopened. Reopen it by hand.")).toBeInTheDocument();
  });
});

describe("«Riapri» nel dettaglio della richiesta", () => {
  it("chiusa da una persona da una card: il perché e «Riapri», che la rimette com'era", async () => {
    setSessionPersonId(ME);
    expect(await api.closures.confirmClosure("clo-olv-r1")).toEqual({ ok: true });
    renderRoute("/p/OLV/requests?request=req-olv-1", ME);
    const n = await note();
    expect(n.textContent).toContain("Closed because an email in the thread says it's done.");
    await userEvent.click(within(n).getByRole("button", { name: /^Reopen / }));
    await waitFor(() => expect(state.requests.find((r) => r.id === "req-olv-1")!.status).toBe("new"));
  });
});

describe("ItemClosureNote", () => {
  it("senza `canReopen` dice il perché ma non offre «Riapri»", () => {
    renderWithData(<ItemClosureNote closure={{ id: "c1", canReopen: false, source: "release", auto: true, closedAt: null }} code="MKX-9" kind="task" />, { personId: ME });
    expect(screen.getByRole("note").textContent).toBe("Closed on its own: a release says it resolves it.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("una proposta della posta risolta da una mail: il suo perché, e «Riapri» per chi può", () => {
    renderWithData(<ItemClosureNote closure={{ id: "c2", canReopen: true, source: "email", auto: true, closedAt: null }} code="Spostare DB Hotel" kind="email_proposal" inset={false} />, { personId: ME });
    expect(screen.getByRole("note").textContent).toContain("Resolved by an email in the thread: nothing left to decide.");
    expect(screen.getByRole("button", { name: "Reopen Spostare DB Hotel" })).toBeEnabled();
  });
});
