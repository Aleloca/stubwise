import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { ViewerProvider } from "../../data/viewer";
import { createAppRouter } from "../../router";
import { setMatchMedia } from "../../test/setup";
import { ThemeProvider } from "../../theme/ThemeProvider";
import { openClaudePanel } from "../claudePanel/panelEvents";
import { COMPACT_QUERY } from "../compact";
import { openNotifications, openPalette } from "../useShortcuts";

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ViewerProvider initialPersonId="p-giulia">
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
});

describe.each([
  ["compatto", true],
  ["largo", false],
])("i fogli — %s", (_name, compact) => {
  const expected = compact ? "fullscreen" : null;
  beforeEach(() => setMatchMedia(COMPACT_QUERY, compact));

  it("un dialogo (New task)", async () => {
    renderAt("/home?newTask=1");
    const dialog = await screen.findByRole("dialog", { name: /new task/i });
    expect(dialog.getAttribute("data-sheet")).toBe(expected);
    if (compact) {
      // ‹ in testa chiude: sul telefono non c'è Esc.
      await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: /new task/i })).toBeNull());
    }
  });

  it("la palette", async () => {
    renderAt("/home");
    await screen.findByRole("main");
    act(() => openPalette("open"));
    const palette = await screen.findByRole("dialog", { name: "Search and commands" });
    expect(palette.getAttribute("data-sheet")).toBe(expected);
    if (compact) {
      await userEvent.click(within(palette).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search and commands" })).toBeNull());
    }
  });

  it("le notifiche", async () => {
    renderAt("/home");
    await screen.findByRole("main");
    act(() => openNotifications());
    const panel = await screen.findByRole("dialog", { name: "Notifications" });
    expect(panel.getAttribute("data-sheet")).toBe(expected);
  });

  it("compatto: il riquadro di Claude si chiude quando l'indirizzo cambia sotto di lui", async () => {
    const router = renderAt("/home");
    await screen.findByRole("main");
    act(() => openClaudePanel({ mode: "open" }));
    await waitFor(() =>
      expect(document.querySelector('[data-claude-panel="open"]')).not.toBeNull(),
    );
    await act(() => router.navigate({ to: "/mail" } as never));
    if (compact) {
      await waitFor(() =>
        expect(document.querySelector('[data-claude-panel="closed"]')).not.toBeNull(),
      );
    } else {
      // Largo il riquadro sta accanto alla pagina: resta aperto, come prima.
      expect(document.querySelector('[data-claude-panel="open"]')).not.toBeNull();
    }
  });

  it("il riquadro di Claude: a tutto schermo, senza larghezza propria", async () => {
    renderAt("/home");
    await screen.findByRole("main");
    act(() => openClaudePanel({ mode: "open" }));
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-claude-panel="open"]');
      if (!el) throw new Error("chiuso");
      return el;
    });
    expect(panel.getAttribute("data-sheet")).toBe(expected);
    expect(panel.style.width === "").toBe(compact);
  });
});
