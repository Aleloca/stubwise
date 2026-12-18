import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { COMPACT_QUERY } from "../compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Preferenze, Admin e Settings del progetto nel formato compatto (tappa 5):
// l'indirizzo nudo è l'elenco delle sezioni, a tutto schermo, invece del
// salto alla prima; una sezione ha ‹ che torna all'elenco. Le voci sono
// quelle della colonna di oggi (stessi permessi), niente ▾ nel titolo.

beforeEach(() => {
  setLatency(0);
  resetApi();
});

const pathOf = (router: ReturnType<typeof renderRoute>) => router.state.location.pathname;

describe("il primo livello nel compatto", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, true));

  it("/admin è l'elenco delle voci dell'Admin; una voce la apre", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/admin", "p-roberta");
    const nav = await screen.findByRole("navigation", { name: "Administration sections" });
    expect(document.querySelector("[data-context-caret]")).toBeNull();
    expect(pathOf(router)).toBe("/admin");
    await user.click(within(nav).getByRole("link", { name: "Roles" }));
    await waitFor(() => expect(pathOf(router)).toBe("/admin/roles"));
  });

  it("/preferences è l'elenco delle sezioni; una sezione la apre", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/preferences", "p-giulia");
    const nav = await screen.findByRole("navigation", { name: "Preferences sections" });
    expect(within(nav).getAllByRole("link").length).toBe(7);
    await user.click(within(nav).getByRole("link", { name: "Language & theme" }));
    await waitFor(() => expect(pathOf(router)).toBe("/preferences/look"));
  });

  it("/p/AUD/settings è l'elenco delle sezioni di Settings del progetto", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/p/AUD/settings", "p-roberta");
    const list = await screen.findByRole("list", { name: /AUD/ });
    expect(pathOf(router)).toBe("/p/AUD/settings");
    await user.click(within(list).getByRole("link", { name: "Members" }));
    await waitFor(() => expect(pathOf(router)).toBe("/p/AUD/settings/members"));
  });

  it("dentro una sezione il ▾ non c'è e ‹ torna all'elenco", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/admin/roles", "p-roberta");
    await screen.findByRole("heading", { level: 1, name: "Roles" });
    expect(document.querySelector("[data-context-caret]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(pathOf(router)).toBe("/admin"));
  });
});

describe("largo: come sempre", () => {
  beforeEach(() => setMatchMedia(COMPACT_QUERY, false));

  it("/preferences salta a Notifiche", async () => {
    const router = renderRoute("/preferences", "p-giulia");
    await waitFor(() => expect(pathOf(router)).toBe("/preferences/notifications"));
  });

  it("/p/AUD/settings salta alla prima sezione", async () => {
    const router = renderRoute("/p/AUD/settings", "p-roberta");
    await waitFor(() => expect(pathOf(router)).toMatch(/^\/p\/AUD\/settings\/[a-z-]+$/));
  });
});
