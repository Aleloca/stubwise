import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Le Automazioni nel formato compatto (tappa 4, Task 6): le azioni che sul
// Mac compaiono al passaggio stanno in vista, in un «⋯» da 44 px.

const ROBERTA = "p-roberta";
const hiddenByHover = (el: Element) => /(^|\s)opacity-0(\s|$)/.test(el.className);

beforeEach(() => {
  setLatency(0);
  resetApi();
  window.localStorage.clear();
});

describe("Automazioni nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("ogni riga dell'elenco ha il suo «⋯» in vista, senza «Open» (la riga apre già)", async () => {
    const user = userEvent.setup();
    renderRoute("/automations", ROBERTA);
    const more = await screen.findByRole("button", { name: "More actions for AUD-A1" });
    // La misura dei 44 px la fa check:compact (Playwright): happy-dom non calcola il CSS.
    const row = more.closest("li")!;
    expect(hiddenByHover(more.closest("span.absolute")!)).toBe(false);
    expect(within(row).queryByRole("link", { name: "Open" })).toBeNull();
    await user.click(more);
    const menu = await screen.findByRole("menu", { name: "More actions for AUD-A1" });
    expect(within(menu).getByRole("menuitem", { name: "Copy link" })).toBeInTheDocument();
  });

  it("nella tabella dei clienti il «⋯» di ogni cliente è in vista", async () => {
    renderRoute("/automations/sources", ROBERTA);
    const more = await waitFor(() => {
      // Solo i «⋯» delle righe dei clienti (la riga ha la colonna «Added by»).
      const b = screen
        .getAllByRole("button", { name: /^More actions for / })
        .filter((el) => el.closest(".group")?.querySelector("[data-added-by]"));
      expect(b.length).toBeGreaterThan(0);
      return b[0]!;
    });
    expect(hiddenByHover(more)).toBe(false);
    // La misura dei 44 px la fa check:compact (Playwright): happy-dom non calcola il CSS.
  });
});

describe("Automazioni nel compatto: aggiungere un cliente", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("la riga per aggiungere un cliente è una colonna sola, non la griglia a due colonne delle schede", async () => {
    const user = userEvent.setup();
    renderRoute("/automations/sources", ROBERTA);
    await user.click(await screen.findByRole("button", { name: "Add client" }));
    const add = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-add-client]");
      expect(el).not.toBeNull();
      return el!;
    });
    // Due `grid-cols` importanti nella stessa media: vince quello che Tailwind emette dopo.
    expect(add.className).not.toContain("compact:grid-cols-[minmax(0,1fr)_44px]");
  });
});

describe("Automazioni largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("«Open» e «⋯» al passaggio, come sempre", async () => {
    renderRoute("/automations", ROBERTA);
    const more = await screen.findByRole("button", { name: "More actions for AUD-A1" });
    expect(hiddenByHover(more.closest("span.absolute")!)).toBe(true);
    expect(within(more.closest("li")!).getByRole("link", { name: "Open" })).toBeInTheDocument();
  });
});
