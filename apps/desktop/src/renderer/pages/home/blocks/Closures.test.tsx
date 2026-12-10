import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as api from "../../../data/api";
import type { ClosureView } from "../../../data/closures/types";
import { familyOf, now, state } from "../../../data/store";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";
import { renderWithData } from "../../../test/renderWithData";
import { clearPendingAnswers } from "../pendingAnswers";
import { ClosureDecisionItem } from "./ClosureDecisionItem";

// Le chiusure automatiche in Home (design 2026-11-30, §2.4, §5, §6): la card
// «Sembra fatta: chiudere?» in Decide (STW-5 dal rilascio STW-V2 per Laura;
// OLV-1 e la richiesta OLV-R1 da una mail del cliente, per Giulia) e il blocco «Chiuse da sole» (MKX-1,
// chiusa da sola ieri) con «Riapri».

const ME = "p-giulia";

beforeEach(() => {
  api.setLatency(0);
  api.resetApi();
});
afterEach(() => {
  clearPendingAnswers();
  clearToasts();
});

const flat = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ");

async function card(id: string, person = ME): Promise<HTMLElement> {
  renderRoute("/home", person);
  const decide = await screen.findByRole("region", { name: "Decide" });
  await waitFor(async () => {
    const more = within(decide).queryByRole("button", { name: /^Show \d+ more$/ });
    if (more && !decide.querySelector(`[data-closure='${id}']`)) await userEvent.click(more);
    expect(decide.querySelector(`[data-closure='${id}']`)).not.toBeNull();
  });
  return decide.querySelector<HTMLElement>(`[data-closure='${id}']`)!;
}

const task = (id: string) => state.tasksById.get(id)!;

describe("Decide: «Sembra fatta: chiudere?»", () => {
  it("dalla posta: la domanda, la voce, chi l'ha scritto, quando e l'estratto", async () => {
    const row = await card("clo-olv-1");
    expect(flat(row)).toContain("Looks done: close it?");
    expect(flat(row)).toContain("From an email");
    expect(within(row).getByRole("button", { name: /^Open OLV-1: / })).toBeInTheDocument();
    const reason = row.querySelector("[data-closure-reason='email']")!;
    expect(flat(reason)).toMatch(/^Chiara Bassi wrote that it is done, on /);
    expect(flat(reason)).toContain("il nuovo testo della home è online");
    expect(within(row).getByRole("button", { name: "Close OLV-1" })).toBeEnabled();
    expect(within(row).getByRole("button", { name: "Keep OLV-1 open" })).toBeEnabled();
  });

  it("da un rilascio: il codice del rilascio apre la sua pagina", async () => {
    const row = await card("clo-stw-5", "p-laura");
    expect(flat(row)).toContain("From a release");
    const link = within(row).getByRole("link", { name: "STW-V2" });
    expect(link.getAttribute("href")).toContain("/p/STW/releases/STW-V2");
  });

  it("«Chiudi» chiude la task, lo dice e la card sparisce", async () => {
    const row = await card("clo-olv-1");
    await userEvent.click(within(row).getByRole("button", { name: "Close OLV-1" }));
    expect(await screen.findByText("OLV-1 closed.")).toBeInTheDocument();
    expect(familyOf(task("t-olv-1"))).toBe("closed");
    expect(state.closures.find((c) => c.id === "clo-olv-1")).toMatchObject({ state: "applied", decidedById: ME, auto: false });
    await waitFor(() => expect(document.querySelector("[data-closure='clo-olv-1']")).toBeNull());
  });

  it("«Lascia aperta»: la task resta com'è, la card sparisce e non torna", async () => {
    const row = await card("clo-stw-5", "p-laura");
    const before = task("t-stw-5").statusId;
    await userEvent.click(within(row).getByRole("button", { name: "Keep STW-5 open" }));
    expect(await screen.findByText("STW-5 stays open. This source won't suggest it again.")).toBeInTheDocument();
    expect(task("t-stw-5").statusId).toBe(before);
    expect(state.closures.find((c) => c.id === "clo-stw-5")!.state).toBe("dismissed");
    await waitFor(() => expect(document.querySelector("[data-closure='clo-stw-5']")).toBeNull());
  });

  it("una richiesta: il codice apre la richiesta nel suo progetto; «Chiudi» la archivia e la richiesta dice «Fatta»", async () => {
    const row = await card("clo-olv-r1");
    const link = within(row).getByRole("link", { name: /^Open request OLV-R1: / });
    expect(link.getAttribute("href")).toContain("/p/OLV/requests");
    expect(link.getAttribute("href")).toContain("request=req-olv-1");
    await userEvent.click(within(row).getByRole("button", { name: "Close OLV-R1" }));
    expect(await screen.findByText("OLV-R1 closed.")).toBeInTheDocument();
    expect(state.requests.find((r) => r.id === "req-olv-1")!.status).toBe("archived");
    expect((await api.getRequest("req-olv-1"))?.done).toBe(true);
  });

  it("409: la voce cambiata nel frattempo lo dice in un messaggio, e non si chiude niente", async () => {
    const row = await card("clo-olv-1");
    // Qualcuno la chiude a mano mentre la card è aperta.
    const t = task("t-olv-1");
    t.statusId = state.statuses.find((s) => s.projectId === t.projectId && s.family === "closed")!.id;
    await userEvent.click(within(row).getByRole("button", { name: "Close OLV-1" }));
    expect(
      await screen.findByText("OLV-1 has changed in the meantime: nothing was closed. Here is how it is now."),
    ).toBeInTheDocument();
    expect(state.closures.find((c) => c.id === "clo-olv-1")!.state).toBe("suggested");
  });

  it("senza il permesso (canDecide dal server) i bottoni sono spenti, col perché", () => {
    const view: ClosureView = {
      id: "clo-x",
      projectId: "prj-olv",
      projectCode: "OLV",
      target: { kind: "task", id: "t-olv-1", code: "OLV-1", title: "Refresh landing page hero copy" },
      reason: { source: "email", fromName: null, fromAddress: "a@b.test", receivedAt: null, excerpt: null, releaseId: null, releaseCode: null },
      state: "suggested",
      auto: false,
      createdAt: now(),
      decidedAt: null,
      canDecide: false,
      canReopen: false,
    };
    renderWithData(<ClosureDecisionItem closure={view} onOpenTask={() => {}} />, { personId: ME });
    expect(screen.getByRole("button", { name: "Close OLV-1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep OLV-1 open" })).toBeDisabled();
    expect(document.querySelector("[data-closure-no-permission]")?.textContent).toBe(
      "You can't close it in this project: someone who can edit it decides.",
    );
    expect(screen.getByText("a@b.test wrote that it is done.")).toBeInTheDocument();
  });
});

describe("una mail di un altro thread su cui chi guarda non era (senza mittente)", () => {
  it("dice «An email says it is done», mai «someone», e niente estratto", () => {
    const view: ClosureView = {
      id: "clo-h",
      projectId: "prj-olv",
      projectCode: "OLV",
      target: { kind: "task", id: "t-olv-1", code: "OLV-1", title: "Refresh landing page hero copy" },
      reason: { source: "email", fromName: null, fromAddress: null, receivedAt: null, excerpt: null, releaseId: null, releaseCode: null },
      state: "suggested",
      auto: false,
      createdAt: now(),
      decidedAt: null,
      canDecide: true,
      canReopen: false,
    };
    renderWithData(<ClosureDecisionItem closure={view} onOpenTask={() => {}} />, { personId: ME });
    const reason = document.querySelector("[data-closure-reason='email']")!;
    expect(reason.textContent).toBe("An email says it is done.");
    expect(reason.querySelector("blockquote")).toBeNull();
  });
});

describe("la card del controllo delle voci aperte (backfill)", () => {
  it("il motivo è «Dal controllo delle voci aperte» con la prova breve, e la fonte lo dice", () => {
    const view: ClosureView = {
      id: "clo-b",
      projectId: "prj-stw",
      projectCode: "STW",
      target: { kind: "task", id: "t-stw-12", code: "STW-12", title: "Timeline view of planned weeks" },
      reason: { source: "backfill", fromName: null, fromAddress: null, receivedAt: null, excerpt: null, releaseId: null, releaseCode: null, evidence: { kind: "commit", sha: "4f9c2e1" } },
      state: "suggested",
      auto: false,
      createdAt: now(),
      decidedAt: null,
      canDecide: true,
      canReopen: false,
    };
    renderWithData(<ClosureDecisionItem closure={view} onOpenTask={() => {}} />, { personId: ME });
    expect(document.querySelector("[data-closure-reason='backfill']")?.textContent).toBe("From the open items check: commit 4f9c2e1");
    expect(screen.getAllByText("From the open items check").length).toBeGreaterThan(0);
  });

  it("la prova arriva come codice e si traduce: una mail di un altro thread, una nota storica", () => {
    const base: ClosureView = {
      id: "clo-c",
      projectId: "prj-stw",
      projectCode: "STW",
      target: { kind: "task", id: "t-stw-12", code: "STW-12", title: "Timeline view of planned weeks" },
      reason: { source: "backfill", fromName: null, fromAddress: null, receivedAt: null, excerpt: null, releaseId: null, releaseCode: null, evidence: { kind: "other_thread" } },
      state: "suggested",
      auto: false,
      createdAt: now(),
      decidedAt: null,
      canDecide: true,
      canReopen: false,
    };
    const { unmount } = renderWithData(<ClosureDecisionItem closure={base} onOpenTask={() => {}} />, { personId: ME });
    expect(document.querySelector("[data-closure-reason='backfill']")?.textContent).toBe("From the open items check: an email from another thread");
    unmount();
    renderWithData(<ClosureDecisionItem closure={{ ...base, reason: { ...base.reason, evidence: { kind: "legacy_note" } } }} onOpenTask={() => {}} />, { personId: ME });
    expect(document.querySelector("[data-closure-reason='backfill']")?.textContent).toBe("From the open items check: a historical release note");
  });
});

describe("il blocco «Chiuse da sole»", () => {
  beforeEach(() => {
    state.personalHomes = state.personalHomes.filter((h) => h.personId !== ME);
    state.personalHomes.push({ personId: ME, blocks: [{ kind: "autoClosed" }], seenDepartmentUpdates: {} });
  });

  async function row(): Promise<HTMLElement> {
    renderRoute("/home", ME);
    const block = await screen.findByRole("region", { name: "Closed on their own" });
    return waitFor(() => {
      const el = block.querySelector<HTMLElement>("[data-auto-closure='clo-mkx-1']");
      if (!el) throw new Error("no row");
      return el;
    });
  }

  it("la voce chiusa da sola col motivo; «Riapri» rimette lo stato di prima e la riga sparisce", async () => {
    const r = await row();
    expect(within(r).getByRole("button", { name: /^Open MKX-1: / })).toBeInTheDocument();
    expect(flat(r)).toContain("Davide Marchi wrote that it is done");
    const previous = state.closures.find((c) => c.id === "clo-mkx-1")!.previous!.statusId;
    await userEvent.click(within(r).getByRole("button", { name: "Reopen MKX-1" }));
    expect(await screen.findByText("MKX-1 reopened, as it was before.")).toBeInTheDocument();
    expect(task("t-mkx-1").statusId).toBe(previous);
    await waitFor(() => expect(document.querySelector("[data-auto-closure='clo-mkx-1']")).toBeNull());
  });

  it("409 changed_after: toccata dopo la chiusura, il messaggio dice di riaprirla dalla task", async () => {
    const r = await row();
    const closedStatus = task("t-mkx-1").statusId;
    state.activity.push({
      id: "act-later",
      taskId: "t-mkx-1",
      kind: "field_change",
      authorId: "p-marco",
      at: now(),
      field: "title",
      from: "a",
      to: "b",
    });
    await userEvent.click(within(r).getByRole("button", { name: "Reopen MKX-1" }));
    expect(await screen.findByText("MKX-1 was changed after it closed: reopen it from the task.")).toBeInTheDocument();
    expect(task("t-mkx-1").statusId).toBe(closedStatus);
  });

  it("senza chiusure il blocco non si mostra (visibile solo se non vuoto, maintainer 30 nov 2026)", async () => {
    state.closures = [];
    renderRoute("/home", ME);
    // La Home è caricata (Decide c'è), e «Chiuse da sole» no.
    await screen.findByRole("region", { name: "Decide" });
    expect(screen.queryByRole("region", { name: "Closed on their own" })).not.toBeInTheDocument();
  });
});

// Il segno «Fatta» su una riga di stato (chiusure automatiche, design §2.3).
describe("RequestStatusLabel «Fatta»", () => {
  it("la richiesta chiusa da una chiusura dice «Fatta» nel riquadro e nello stato del dettaglio", async () => {
    const { setSessionPersonId } = await import("../../../data/session");
    setSessionPersonId(ME);
    expect(await api.closures.confirmClosure("clo-olv-r1")).toEqual({ ok: true });
    renderRoute("/p/OLV/requests?request=req-olv-1", ME);
    const banner = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-read-only][data-done]");
      if (!el) throw new Error("no banner");
      return el;
    });
    expect(flat(banner)).toBe("Done: the work it asked for is closed. Nothing changes here anymore.");
    expect(document.querySelector("[data-request-done]")?.textContent).toContain("Done");
  });

  it("done prende il posto del nome dello stato, col suo segno", async () => {
    const { RequestStatusLabel } = await import("../../requests/marks");
    const { container } = render(<RequestStatusLabel status="converted" done />);
    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(container.querySelector("[data-request-sign='done']")).not.toBeNull();
  });
});
