import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Settings → Statuses nel formato compatto (tappa 5, review di 46): ogni
// operazione col trascinamento ha il suo comando al tocco. La maniglia è un
// menu con Move up / Move down, la stessa operazione delle frecce sul Mac.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

async function open() {
  renderRoute("/p/STW/settings/statuses", "p-roberta");
  return screen.findByRole("list", { name: "Statuses, in order" });
}

const order = (list: HTMLElement) =>
  [...list.querySelectorAll("[data-status-row]")].map((r) => r.getAttribute("data-status-row"));

describe("gli stati nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("«Move …» apre Move up / Move down: Move down scambia lo stato col successivo", async () => {
    const user = userEvent.setup();
    const list = await open();
    const before = order(list);
    const first = list.querySelector<HTMLElement>("[data-status-row]")!;
    const name = (first.querySelector("[data-status-name]") as HTMLInputElement).value;
    await user.click(within(first).getByRole("button", { name: `Move ${name}` }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Move up" })).toBeDisabled();
    await user.click(within(menu).getByRole("menuitem", { name: "Move down" }));
    await waitFor(() => expect(order(list)).toEqual([before[1], before[0], ...before.slice(2)]));
  });
});

describe("gli stati largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("la maniglia è quella di sempre (trascinamento e frecce), non un menu", async () => {
    const list = await open();
    const handle = list.querySelector<HTMLElement>("[data-status-handle]")!;
    expect(handle).not.toHaveAttribute("aria-haspopup");
  });
});
