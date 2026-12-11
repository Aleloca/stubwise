import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../../data/api";
import { resetViewerGrants } from "../../../data/viewer";
import { COMPACT_QUERY } from "../../../layout/compact";
import { renderRoute } from "../../../test/renderRoute";
import { setMatchMedia } from "../../../test/setup";

// Il costruttore nel formato compatto (tappa 4, Task 7): il flusso resta
// verticale, non si trascina, e ogni passo ha il suo «⋯» da 44 px con le
// azioni di sempre (Add after, Move to…, Move up/down, Delete). Toccare un
// passo apre il suo pannello a tutto schermo; ‹ torna al flusso.

const MATTEO = "p-matteo";
const GIULIA = "p-giulia";

const tree = () => screen.getByRole("tree");
const row = (id: string) => tree().querySelector<HTMLElement>(`[data-tree-row="${id}"]`)!;
const idsInOrder = () =>
  [...tree().querySelectorAll<HTMLElement>("[data-step-path]")].map((r) => r.dataset.treeRow);
const numbers = () =>
  [...tree().querySelectorAll<HTMLElement>("[data-step-path]")].map((r) =>
    Number(r.querySelector(".num")?.textContent),
  );

async function open(path: string, personId = MATTEO) {
  renderRoute(path, personId);
  await screen.findByRole("heading", { level: 1 });
  await screen.findByRole("tree");
}

beforeEach(() => {
  setLatency(0);
  resetApi();
  resetViewerGrants();
  window.localStorage.clear();
});

describe("costruttore nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("niente maniglie né «Add step here»: il «⋯» di ogni passo è in vista", async () => {
    await open("/automations/AUD-A1/edit");
    expect(tree().querySelector("[data-step-handle]")).toBeNull();
    expect(tree().querySelector("[data-add-here]")).toBeNull();
    const more = within(row("cd-wait")).getByRole("button", { name: "Actions for step 2" });
    // La misura dei 44 px la fa check:compact (Playwright): happy-dom non calcola il CSS.
    expect(more.className).not.toMatch(/(^|\s)opacity-0(\s|$)/);
  });

  it("«⋯ → Move down» sposta il passo: l'ordine e i numeri cambiano, e l'annuncio lo dice", async () => {
    const user = userEvent.setup();
    await open("/automations/AUD-A1/edit");
    const before = idsInOrder();
    const at = before.indexOf("cd-wait");
    await user.click(within(row("cd-wait")).getByRole("button", { name: "Actions for step 2" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move down" }));
    await waitFor(() => expect(idsInOrder().indexOf("cd-wait")).toBe(at + 1));
    expect(numbers().slice(0, 3)).toEqual([1, 2, 3]);
    await waitFor(() =>
      expect(document.querySelector("[data-builder-live]")!.textContent).not.toBe(""),
    );
  });

  it("«⋯ → Move to…» apre il dialogo dal posto di adesso, come con la tastiera", async () => {
    const user = userEvent.setup();
    await open("/automations/AUD-A1/edit");
    await user.click(within(row("cd-wait")).getByRole("button", { name: "Actions for step 2" }));
    await user.click(await screen.findByRole("menuitem", { name: /Move to/ }));
    const dialog = await screen.findByRole("dialog", { name: "Move step 2" });
    expect(within(dialog).getByRole("combobox", { name: "Into" })).toHaveValue("main");
  });

  it("toccare un passo apre il suo pannello a tutto schermo; ‹ torna al flusso sul passo", async () => {
    const user = userEvent.setup();
    await open("/automations/AUD-A1/edit");
    await user.click(row("cd-wait").firstElementChild as HTMLElement);
    const panel = await waitFor(() => {
      const p = document.querySelector<HTMLElement>('[data-mode="fullscreen"]');
      expect(p).not.toBeNull();
      return p!;
    });
    await user.click(within(panel).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(document.querySelector('[data-mode="fullscreen"]')).toBeNull());
    expect(row("cd-wait").contains(document.activeElement)).toBe(true);
  });

  it("chi non può gestire l'automazione non ha il «⋯» dei passi", async () => {
    await open("/automations/AUD-A1/edit", GIULIA);
    expect(within(tree()).queryByRole("button", { name: /^Actions for step/ })).toBeNull();
  });
});

describe("costruttore largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("maniglie di trascinamento e «Add step here» come sempre", async () => {
    await open("/automations/AUD-A1/edit");
    expect(tree().querySelector("[data-step-handle]")).not.toBeNull();
    expect(tree().querySelector("[data-add-here]")).not.toBeNull();
  });
});
