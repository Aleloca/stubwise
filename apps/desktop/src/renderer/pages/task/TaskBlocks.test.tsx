import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { renderRoute } from "../../test/renderRoute";

// Wilco 2 (D11): il blocco vero e la data di inizio nel dettaglio della task,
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
        expect(item, name).toBeDisabled();
        expect(item).toHaveAttribute("title", "Blocked by MKX-13, still open");
      } else expect(item, name).not.toBeDisabled();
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
});
