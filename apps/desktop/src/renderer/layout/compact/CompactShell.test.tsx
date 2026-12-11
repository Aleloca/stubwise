import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { ViewerProvider } from "../../data/viewer";
import { createAppRouter } from "../../router";
import { setMatchMedia } from "../../test/setup";
import { ThemeProvider } from "../../theme/ThemeProvider";
import {
  CLAUDE_PANEL_EVENT,
  openClaudePanel,
  resetPanelToggle,
  setClaudePanelStatus,
} from "../claudePanel/panelEvents";
import { COMPACT_QUERY } from "../compact";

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

const tabBar = () => screen.queryByRole("navigation", { name: "Sections" });
const rail = () => screen.queryByRole("navigation", { name: "Main navigation" });

beforeEach(() => {
  resetApi();
  setLatency(0);
});
afterEach(() => {
  setClaudePanelStatus({ open: false, signal: null });
  resetPanelToggle();
});

describe("il guscio compatto", () => {
  it("compatto: barra in basso con cinque voci, niente binario", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/home");
    const nav = await screen.findByRole("navigation", { name: "Sections" });
    expect(within(nav).getAllByRole("link")).toHaveLength(5);
    expect(rail()).toBeNull();
    expect(document.querySelector('[data-shell="compact"] main[data-zone="work"]')).not.toBeNull();
  });

  it("largo: il binario c'è, la barra no", async () => {
    renderAt("/home");
    await waitFor(() => expect(rail()).not.toBeNull());
    expect(tabBar()).toBeNull();
  });

  it("dentro un progetto la voce attiva è Progetti", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/p/MKX/tasks");
    const nav = await screen.findByRole("navigation", { name: "Sections" });
    expect(within(nav).getByRole("link", { current: "page" })).toHaveAttribute("data-tab", "projects");
  });

  it("toccare la voce attiva riporta alla radice della sezione", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderAt("/mail/abc");
    const nav = await screen.findByRole("navigation", { name: "Sections" });
    const mail = within(nav).getByRole("link", { current: "page" });
    expect(mail).toHaveAttribute("data-tab", "mail");
    await userEvent.click(mail);
    await waitFor(() => expect(router.state.location.pathname).toBe("/mail"));
  });

  it("la tastiera aperta su un campo nasconde la barra; chiusa, torna", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/home");
    await waitFor(() => expect(tabBar()).not.toBeNull());
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight / 2 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    const field = document.createElement("textarea");
    document.body.append(field);
    try {
      act(() => field.focus());
      expect(tabBar()).toBeNull();
      act(() => field.blur());
      expect(tabBar()).not.toBeNull();
    } finally {
      field.remove();
      if (original) Object.defineProperty(window, "visualViewport", original);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });

  it("un campo col fuoco ma senza tastiera (viewport intero) lascia la barra", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/home");
    await waitFor(() => expect(tabBar()).not.toBeNull());
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    const field = document.createElement("input");
    document.body.append(field);
    try {
      act(() => field.focus());
      expect(tabBar()).not.toBeNull();
    } finally {
      field.remove();
      if (original) Object.defineProperty(window, "visualViewport", original);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });

  it("Claude dalla testata: apre il riquadro e mostra il pallino a risposta finita", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/home");
    await waitFor(() => expect(tabBar()).not.toBeNull());
    const opened: unknown[] = [];
    const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
    window.addEventListener(CLAUDE_PANEL_EVENT, onOpen);
    try {
      const button = document.querySelector<HTMLButtonElement>("[data-claude-topbar]")!;
      fireEvent.click(button);
      expect(opened).toEqual([{ mode: "toggle" }]);
      act(() => setClaudePanelStatus({ open: false, signal: "answered" }));
      expect(button.querySelector("[data-unread-dot]")).not.toBeNull();
      expect(button).toHaveAccessibleName(/answer/i);
    } finally {
      window.removeEventListener(CLAUDE_PANEL_EVENT, onOpen);
    }
  });

  it("‹ in una pagina raggiunta da Altro torna ad Altro", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderAt("/calendar");
    await waitFor(() => expect(tabBar()).not.toBeNull());
    await userEvent.click(within(document.querySelector("header")!).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/more"));
  });
});

describe("le aree sicure ai lati (iPhone in orizzontale)", () => {
  it("compatto: barra in basso e pagina rientrano dalla tacca", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/home");
    const nav = await screen.findByRole("navigation", { name: "Sections" });
    expect(nav.className).toContain("safe-area-inset-left");
    expect(nav.className).toContain("safe-area-inset-right");
    expect(document.querySelector('main[data-zone="work"]')!.className).toContain("safe-area-inset-left");
  });

  it("largo: la griglia rientra dalla tacca (viewport-fit=cover vale a ogni larghezza)", async () => {
    renderAt("/home");
    await waitFor(() => expect(rail()).not.toBeNull());
    const grid = rail()!.parentElement!;
    expect(grid.className).toContain("safe-area-inset-left");
    expect(grid.className).toContain("safe-area-inset-right");
  });
});

describe("attraversare la soglia (rotazione)", () => {
  it("il riquadro di Claude resta aperto, col testo non inviato", async () => {
    renderAt("/home");
    await waitFor(() => expect(rail()).not.toBeNull());
    act(() => openClaudePanel());
    const panel = () => document.getElementById("claude-panel")!;
    const box = await within(panel()).findByRole("textbox", { name: "Message to Claude" });
    await userEvent.type(box, "una bozza");
    act(() => setMatchMedia(COMPACT_QUERY, true));
    // Il fuoco è nella casella: la barra in basso è nascosta (tastiera), il guscio no.
    await waitFor(() => expect(document.querySelector('[data-shell="compact"]')).not.toBeNull());
    expect(panel()).toHaveAttribute("data-claude-panel", "open");
    expect(panel()).toHaveAttribute("data-sheet", "fullscreen");
    expect(within(panel()).getByRole("textbox", { name: "Message to Claude" })).toHaveTextContent("una bozza");
    act(() => setMatchMedia(COMPACT_QUERY, false));
    await waitFor(() => expect(rail()).not.toBeNull());
    expect(panel()).toHaveAttribute("data-claude-panel", "open");
    expect(within(panel()).getByRole("textbox", { name: "Message to Claude" })).toHaveTextContent("una bozza");
  });
});
