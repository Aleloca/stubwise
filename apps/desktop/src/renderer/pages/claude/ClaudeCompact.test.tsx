import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const work = () => document.querySelector<HTMLElement>('main[data-zone="work"]')!;

describe("Claude nel compatto", () => {
  it("/claude: sotto la casella nuova gli elenchi della colonna (Working now, Recent…), senza ▾", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderRoute("/claude", "p-giulia");
    await screen.findByRole("heading", { level: 1, name: "New conversation" });
    const nav = await within(work()).findByRole("navigation", { name: "Claude views" });
    expect(within(nav).getByRole("link", { name: /Working now/ })).toBeInTheDocument();
    // «New conversation» è già la pagina: non si ripete nell'elenco.
    expect(within(nav).queryByRole("link", { name: /New conversation/ })).toBeNull();
    expect(document.querySelector("[data-context-caret]")).toBeNull();
  });

  it("largo: la pagina non ripete la colonna", async () => {
    renderRoute("/claude", "p-giulia");
    await screen.findByRole("heading", { level: 1, name: "New conversation" });
    expect(within(work()).queryByRole("navigation", { name: "Claude views" })).toBeNull();
  });
});
