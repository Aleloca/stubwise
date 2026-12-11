import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../../data/api";
import { state } from "../../../data/store";
import { COMPACT_QUERY } from "../../../layout/compact";
import { renderRoute } from "../../../test/renderRoute";
import { setMatchMedia } from "../../../test/setup";

// L'editor a blocchi nel formato compatto (tappa 4, Task 3): il gutter sta
// dentro la colonna, solo sul blocco col fuoco, con bersagli da 44 px; ⋮⋮ non
// trascina e apre il menu di sempre (Move up/down, Duplicate, Delete…).

const LAURA = "p-laura";
const SARA = "p-sara";
const SIGNIN = "ACQ-D5";

const signIn = () => state.productPages.find((p) => p.code === SIGNIN)!;
const body = () => document.querySelector<HTMLElement>("[data-editor-body]")!;
const shell = (id: string) => body().querySelector<HTMLElement>(`[data-block-id="${id}"]`)!;
const gutter = (id: string) => shell(id).querySelector<HTMLElement>("[data-block-gutter]");

async function openSignIn(person = LAURA) {
  renderRoute(`/p/ACQ/docs/product/${SIGNIN}`, person);
  await screen.findByRole("heading", { level: 1, name: "Sign-in" });
}

beforeEach(() => {
  setLatency(0);
  resetApi();
});

describe("l'editor nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("il gutter sta dentro la colonna, con bottoni e non si vede sui blocchi senza fuoco", async () => {
    await openSignIn();
    const [first] = signIn().blocks;
    const g = gutter(first!.id)!;
    expect(g).not.toBeNull();
    expect(g.className).not.toContain("-left-12");
    // Invisibile (non solo trasparente): un tocco lì non deve premere un bottone che non si vede.
    expect(g.className).toMatch(/(^|\s)invisible(\s|$)/);
    expect(g.className).toContain("group-focus-within/block:visible");
    // La misura dei 44 px la fa check:compact (Playwright): happy-dom non calcola il CSS.
  });

  it("⋮⋮ non trascina: niente istruzioni di trascinamento sul bottone", async () => {
    await openSignIn();
    const [first] = signIn().blocks;
    const handle = within(gutter(first!.id)!).getByRole("button", { name: /^Block menu/ });
    expect(handle).not.toHaveAttribute("aria-describedby");
    expect(handle).not.toHaveAttribute("title", "Drag to move · click for the menu");
  });

  it("toccare ⋮⋮ non toglie il fuoco al blocco (il gutter si vede solo col fuoco)", async () => {
    await openSignIn();
    const [first] = signIn().blocks;
    const handle = within(gutter(first!.id)!).getByRole("button", { name: /^Block menu/ });
    // `fireEvent` restituisce false se il default è stato impedito.
    expect(fireEvent.mouseDown(handle)).toBe(false);
  });

  it("«Move up» è spento sul primo blocco; su un altro lo sposta sopra il precedente", async () => {
    const user = userEvent.setup();
    await openSignIn();
    const ids = signIn().blocks.map((b) => b.id);
    await user.click(within(gutter(ids[0]!)!).getByRole("button", { name: /^Block menu/ }));
    let menu = await screen.findByRole("menu", { name: "Block menu" });
    expect(within(menu).getByRole("menuitem", { name: /^Move up/ })).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.click(within(gutter(ids[2]!)!).getByRole("button", { name: /^Block menu/ }));
    menu = await screen.findByRole("menu", { name: "Block menu" });
    await user.click(within(menu).getByRole("menuitem", { name: "Move up" }));
    await waitFor(() => expect(signIn().blocks.map((b) => b.id).indexOf(ids[2]!)).toBe(1));
  });

  it("la tabella scorre di lato nel suo riquadro, e il suo «⋯» c'è", async () => {
    renderRoute("/p/ACQ/docs/product/ACQ-D7", LAURA);
    await screen.findByRole("heading", { level: 1, name: "Meter reading" });
    const table = shell("blk-acq-meter-table");
    expect(table.querySelector("[data-scroll-x]")?.querySelector("table")).not.toBeNull();
    const more = within(table).getByRole("button", { name: "Table menu" });
    // La misura dei 44 px la fa check:compact (Playwright): happy-dom non calcola il CSS.
    expect(more.parentElement!.parentElement!.className).toMatch(/(^|\s)invisible(\s|$)/);
  });

  it("chi legge soltanto non ha gutter", async () => {
    await openSignIn(SARA);
    expect(body().querySelector("[data-block-gutter]")).toBeNull();
  });
});

describe("l'editor largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("il gutter di sempre, a sinistra della colonna, e ⋮⋮ che si trascina", async () => {
    await openSignIn();
    const [first] = signIn().blocks;
    const g = gutter(first!.id)!;
    expect(g.className).toContain("-left-12");
    const handle = within(g).getByRole("button", { name: /^Block menu/ });
    expect(handle).toHaveAttribute("title", "Drag to move · click for the menu");
  });
});
