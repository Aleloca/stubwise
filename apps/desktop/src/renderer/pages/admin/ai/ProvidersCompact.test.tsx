import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../../data/api";
import { COMPACT_QUERY } from "../../../layout/compact";
import { renderRoute } from "../../../test/renderRoute";
import { setMatchMedia } from "../../../test/setup";

// Admin → AI → Providers nel formato compatto (tappa 5): la riga è una
// scheda e l'ordine si cambia dal «⋯» (Move up / Move down), non trascinando.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const row = (name: string) => screen.getByRole("listitem", { name });

describe("i provider nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("niente maniglia; il «⋯» ha Move up e Move down", async () => {
    const user = userEvent.setup();
    renderRoute("/admin/ai?tab=providers", "p-roberta");
    await screen.findByRole("listitem", { name: "Team Max" });
    const backup = row("Backup Max");
    expect(within(backup).queryByRole("button", { name: "Move Backup Max" })).toBeNull();
    await user.click(within(backup).getByRole("button", { name: "More for Backup Max" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Move up" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Move down" })).toBeInTheDocument();
  });
});

describe("i provider largo", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("la maniglia di trascinamento c'è, come sempre", async () => {
    renderRoute("/admin/ai?tab=providers", "p-roberta");
    await screen.findByRole("listitem", { name: "Team Max" });
    expect(
      within(row("Backup Max")).getByRole("button", { name: "Move Backup Max" }),
    ).toBeInTheDocument();
  });
});
