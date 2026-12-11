import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// I Docs di prodotto nel formato compatto (tappa 4, Task 2): l'albero non si
// trascina, e il suo «⋯» (Move up/down, Indent/Outdent) è sempre visibile.

const LAURA = "p-laura";

const pageBy = (title: string) =>
  state.productPages.find((p) => p.projectId === "prj-acq" && p.title === title)!;

/** L'albero: nel compatto sta nel cassetto «Pages». */
async function openTree() {
  const user = userEvent.setup();
  renderRoute("/p/ACQ/docs/product", LAURA);
  await waitFor(() =>
    expect(
      screen.queryByRole("tree", { name: "Product pages of ACQ" }) ?? screen.queryByRole("button", { name: /^Pages/ }),
    ).not.toBeNull(),
  );
  const docked = screen.queryByRole("tree", { name: "Product pages of ACQ" });
  if (docked) return docked;
  await user.click(screen.getByRole("button", { name: /^Pages/ }));
  return screen.findByRole("tree", { name: "Product pages of ACQ" });
}

beforeEach(() => {
  setLatency(0);
  resetApi();
  window.localStorage.clear();
});

describe("l'albero dei Docs di prodotto nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("niente maniglie di trascinamento", async () => {
    const tree = await openTree();
    expect(within(tree).queryByRole("button", { name: "Move Bills" })).toBeNull();
  });

  it("il «⋯» di ogni pagina è visibile senza passaggio, e «Move down» sposta la pagina", async () => {
    const user = userEvent.setup();
    const tree = await openTree();
    const more = within(tree).getByRole("button", { name: "More for Sign-in" });
    // Il gruppo delle azioni non è nascosto in attesa del mouse.
    expect(more.parentElement!.parentElement!.className).not.toMatch(/(^|\s)opacity-0(\s|$)/);
    await user.click(more);
    const menu = await screen.findByRole("menu", { name: "More for Sign-in" });
    await user.click(within(menu).getByRole("menuitem", { name: "Move down" }));
    await waitFor(() => expect(pageBy("Sign-in").order).toBe(1));
  });
});

describe("l'albero largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("le maniglie di sempre", async () => {
    const tree = await openTree();
    expect(within(tree).getByRole("button", { name: "Move Bills" })).toBeInTheDocument();
  });
});

describe("i Docs generati nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("il «⋯» di una categoria dell'albero non aspetta il mouse", async () => {
    const user = userEvent.setup();
    renderRoute("/p/STW/docs/stubwise", LAURA);
    await waitFor(() =>
      expect(
        document.querySelector("[data-doc-category]") ?? screen.queryByRole("button", { name: /^Pages/ }),
      ).not.toBeNull(),
    );
    if (!document.querySelector("[data-doc-category]")) {
      await user.click(screen.getByRole("button", { name: /^Pages/ }));
    }
    const more = await waitFor(() => {
      const b = document.querySelector<HTMLElement>("[data-doc-category] [aria-haspopup]");
      expect(b).not.toBeNull();
      return b!;
    });
    expect(more.className).not.toMatch(/(^|\s)opacity-0(\s|$)/);
    // La misura dei 44 px la fa check:compact (Playwright): happy-dom non calcola il CSS.
  });
});
