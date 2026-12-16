import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { renderRoute } from "../../test/renderRoute";
import { renderWithData } from "../../test/renderWithData";
import { useBlockedReason } from "../../tasks-ui/blocked";

// Sviluppo prodotti, fetta 2 (D11): il blocco vero e la data di inizio nel dettaglio della task,
// sul seme MKX (MKX-13 blocca MKX-14; MKX-16 è figlia di MKX-14).

const LEAD = "p-giulia";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

async function open(code: string) {
  renderRoute(`/p/MKX/tasks?task=${code}`, LEAD);
  return screen.findByRole("heading", { name: new RegExp(code === "MKX-14" ? "Print the dealers" : code === "MKX-16" ? "Proof the catalogue" : ".") });
}

describe("Task → blocco vero e data di inizio", () => {
  it("dice da chi è bloccata, e nel menu dello stato active e closed sono spenti col motivo", async () => {
    const user = userEvent.setup();
    await open("MKX-14");
    await waitFor(() => expect(document.querySelector("[data-blocked]")).toHaveTextContent("Blocked by MKX-13, still open"));
    await user.click(screen.getByRole("button", { name: /^Status: .*\. Change$/ }));
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitemradio");
    const family = (name: string) => state.statuses.find((s) => s.projectId === "prj-mkx" && s.name === name)!.family;
    for (const item of items) {
      const name = item.textContent!.trim();
      const f = family(name);
      if (f === "active" || f === "closed") {
        expect(item, name).toHaveAttribute("aria-disabled", "true");
        expect(item).toHaveAttribute("title", "Blocked by MKX-13, still open");
      } else expect(item, name).not.toHaveAttribute("aria-disabled");
    }
  });

  it("review della #220, D4: da tastiera le frecce attraversano le voci spente, e Invio su una spenta non cambia niente", async () => {
    const user = userEvent.setup();
    await open("MKX-14");
    await waitFor(() => expect(document.querySelector("[data-blocked]")).not.toBeNull());
    const before = state.tasksById.get("t-mkx-14")!.statusId;
    await user.click(screen.getByRole("button", { name: /^Status: .*\. Change$/ }));
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitemradio");
    const firstOff = items.findIndex((i) => i.getAttribute("aria-disabled") === "true");
    expect(firstOff).toBeGreaterThan(-1);
    // Dalla voce di partenza, giù fino alla prima spenta: ci si arriva, e la si supera.
    let guard = 0;
    while (document.activeElement !== items[firstOff] && guard++ < items.length * 2) await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[firstOff]);
    await user.keyboard("{Enter}");
    expect(state.tasksById.get("t-mkx-14")!.statusId).toBe(before);
    if (firstOff + 1 < items.length) {
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(items[firstOff + 1]);
    }
  });

  it("una sotto-task dice il padre da cui eredita il blocco", async () => {
    await open("MKX-16");
    await waitFor(() => expect(document.querySelector("[data-blocked]")).toHaveTextContent("Blocked by MKX-13, through its parent MKX-14"));
  });

  it("la data di inizio si legge nel dettaglio", async () => {
    await open("MKX-14");
    expect(await screen.findByRole("button", { name: /^Start: .*\. Change$/ })).toBeInTheDocument();
  });

  it("review della #220, D5: mentre la lista carica, il motivo è neutro («Blocked»), non «una task che non vedi»", async () => {
    setLatency(400);
    function Probe() {
      return <span data-testid="why">{useBlockedReason({ blockedBy: { taskId: "t-mkx-13", viaParentId: null } })}</span>;
    }
    renderWithData(<Probe />, { personId: LEAD });
    expect(screen.getByTestId("why")).toHaveTextContent(/^Blocked$/);
    await waitFor(() => expect(screen.getByTestId("why")).toHaveTextContent("Blocked by MKX-13, still open"), { timeout: 3000 });
  });

  it("review della #220, D9: un lavoro di Claude di una task che si è bloccata dice che aspetta il bloccante", async () => {
    // MKX-11 ha un lavoro di Claude in corso nel seme; MKX-13 (aperta) la blocca.
    state.tasksById.get("t-mkx-13")!.links.push({ kind: "blocks", taskId: "t-mkx-11" });
    renderRoute("/p/MKX/tasks?task=MKX-11", LEAD);
    expect(await screen.findByText("Waiting for the blocking task to close.")).toBeInTheDocument();
  });

  it("review della #220, D10: l'inizio non va oltre la scadenza, la scadenza non prima dell'inizio", async () => {
    await open("MKX-14");
    await screen.findByRole("button", { name: /^Start: .*\. Change$/ });
    const task = state.tasksById.get("t-mkx-14")!;
    expect(document.querySelector('[data-date-input="start"]')).toHaveAttribute("max", task.dueDate!);
    expect(document.querySelector('[data-date-input="due"]')).toHaveAttribute("min", task.startDate!);
  });
});
