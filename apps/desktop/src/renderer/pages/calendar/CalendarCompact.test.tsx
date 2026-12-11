import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const view = async (name: string) =>
  within(await screen.findByRole("radiogroup", { name: "View" })).getByRole("radio", { name });

describe("il Calendario nel compatto: giorno e mese come selettore", () => {
  it("parte dalla vista giorno; largo resta la settimana", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderRoute("/calendar", "p-giulia");
    expect(await view("Day")).toHaveAttribute("aria-checked", "true");
    // Il default del formato non si scrive nell'indirizzo.
    expect((router.state.location.search as { view?: string }).view).toBeUndefined();
  });

  it("largo: la settimana di sempre", async () => {
    renderRoute("/calendar", "p-giulia");
    expect(await view("Week")).toHaveAttribute("aria-checked", "true");
  });

  it("la data del titolo apre il mese; un giorno ci porta e chiude il foglio; niente ▾", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const router = renderRoute("/calendar", "p-giulia");
    await view("Day");
    expect(document.querySelector("[data-context-caret]")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Choose a day/ }));
    const sheet = await screen.findByRole("dialog", { name: "Choose a day" });
    await user.click(within(sheet).getByRole("button", { name: /^Tuesday, October 27/ }));
    await waitFor(() => expect((router.state.location.search as { date?: string }).date).toBe("2026-10-27"));
    expect(screen.queryByRole("dialog", { name: "Choose a day" })).toBeNull();
  });
});
