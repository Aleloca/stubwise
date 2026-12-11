import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { queryKeys } from "../../data/queries";
import { state } from "../../data/store";
import { ViewerProvider } from "../../data/viewer";
import { COMPACT_QUERY } from "../../layout/compact";
import { createAppRouter } from "../../router";
import { setMatchMedia } from "../../test/setup";
import { ThemeProvider } from "../../theme/ThemeProvider";

let client: QueryClient;

function renderAt(path: string, personId = "p-giulia") {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ViewerProvider initialPersonId={personId}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return router;
}

/** La pagina (il titolo «More» sta nella testata del guscio). */
const list = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-more]");
    if (!el) throw new Error("Altro non c'è ancora");
    return el;
  });

beforeEach(() => {
  resetApi();
  setLatency(0);
});
afterEach(() => {
  state.vault.active = true;
});

describe("Altro (formato compatto)", () => {
  it("i collegamenti portano alle rotte giuste", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/more");
    const page = await list();
    const href = (name: string) => within(page).getByRole("link", { name }).getAttribute("href");
    expect(href("Calendar")).toBe("/calendar");
    expect(href("Drive")).toBe("/drive");
    expect(href("Claude")).toBe("/claude");
    expect(href("Automations")).toMatch(/^\/automations/);
    expect(href("My week")).toBe("/home?view=week");
    expect(href("All filters")).toBe("/filters");
    expect(href("Preferences")).toBe("/preferences");
  });

  it("la Cassaforte c'è solo quando il binario la mostra", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/more", "p-roberta");
    const page = await list();
    await waitFor(() => expect(within(page).getByRole("link", { name: /^Vault/ })).toHaveAttribute("href", "/vault"));
    cleanup();
    state.vault.active = false;
    renderAt("/more", "p-roberta");
    const off = await list();
    // La lettura della voce della Cassaforte è arrivata (e dice «no»), poi si guarda.
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.vaultEntry("p-roberta"))).toMatchObject({ show: false }),
    );
    expect(within(off).queryByRole("link", { name: /^Vault/ })).toBeNull();
  });

  it.each(["p-roberta", "p-sara", "p-marco"])(
    "Amministrazione come nel menu del profilo di oggi (%s)",
    async (person) => {
      // Largo: quello che il menu del profilo mostra oggi.
      renderAt("/home", person);
      await userEvent.click(await screen.findByRole("button", { name: "Profile and settings" }));
      const menu = await screen.findByRole("dialog", { name: "Profile and settings" });
      const links = within(menu).getByRole("navigation", { name: "Settings" });
      const adminLink = within(links)
        .queryAllByRole("link")
        .find((a) => a.getAttribute("href")?.startsWith("/admin"));
      const expected = adminLink?.textContent ?? null;
      cleanup();
      // Compatto: Altro dice la stessa cosa.
      setMatchMedia(COMPACT_QUERY, true);
      renderAt("/more", person);
      const page = await list();
      const row = within(page)
        .queryAllByRole("link")
        .find((a) => a.getAttribute("href")?.startsWith("/admin"));
      expect(row?.textContent ?? null).toBe(expected);
    },
  );

  it("profilo ed Esci stanno in fondo ad Altro", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/more");
    await list();
    const profile = screen.getByRole("region", { name: "Profile and settings" });
    expect(within(profile).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    // L'account Google personale si gestiva solo dal menu del profilo.
    expect(within(profile).getByRole("button", { name: "Google account" })).toBeInTheDocument();
  });

  it("su uno schermo largo /more finisce sulla Home", async () => {
    const router = renderAt("/more");
    await waitFor(() => expect(router.state.location.pathname).toBe("/home"));
  });
});
