import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { ViewerProvider } from "../../data/viewer";
import { createAppRouter } from "../../router";
import { setMatchMedia } from "../../test/setup";
import { ThemeProvider } from "../../theme/ThemeProvider";
import { COMPACT_QUERY } from "../compact";
import { contextSheetOf } from "./CompactContextSheet";

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ViewerProvider initialPersonId="p-giulia">
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return router;
}

const title = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-compact-title]");
    if (!el) throw new Error("niente testata");
    return el;
  });

beforeEach(() => {
  resetApi();
  setLatency(0);
  setMatchMedia(COMPACT_QUERY, true);
});

describe("contextSheetOf", () => {
  it.each([
    // La Posta ha i suoi filtri in testa all'elenco (tappa 2).
    ["/mail", null],
    ["/mail/thr-1", null],
    // Posta e Chat hanno il loro primo livello (tappa 2).
    ["/chat/ch-1", null],
    // Tappa 5: Preferenze, Admin e Settings hanno il loro elenco come primo livello.
    ["/preferences/look", null],
    ["/admin/people", null],
    ["/drive", "drive"],
    ["/automations", "automations"],
    ["/p/MKX/chat", null],
    ["/p/MKX/settings/members", null],
    ["/p/MKX/docs", "p/MKX"],
    ["/claude", null],
    ["/calendar", null],
    ["/home", null],
    ["/filters", null],
    ["/projects", null],
    ["/more", null],
    ["/p/MKX/tasks", null],
  ] as const)("%s → %s", (path, context) => {
    expect(contextSheetOf(path)).toBe(context);
  });
});

describe("la colonna di oggi in un foglio (provvisoria)", () => {
  it("sul Drive il ▾ apre il foglio con le voci del Drive; una voce naviga e chiude il foglio", async () => {
    const router = renderAt("/drive");
    const button = await title();
    expect(button.tagName).toBe("BUTTON");
    expect(button.querySelector("[data-context-caret]")).not.toBeNull();
    await userEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "Drive" });
    expect(sheet).toHaveAttribute("data-context-sheet", "drive");
    const links = within(sheet).getAllByRole("link");
    expect(links.length).toBeGreaterThan(1);
    const target = links.find((a) => a.getAttribute("href") !== "/drive")!;
    const href = target.getAttribute("href")!;
    await userEvent.click(target);
    await waitFor(() => expect(router.state.location.href).toBe(href));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Drive" })).toBeNull());
  });

  it("su /home il ▾ non c'è", async () => {
    renderAt("/home");
    const el = await title();
    expect(el.tagName).not.toBe("BUTTON");
    expect(document.querySelector("[data-context-caret]")).toBeNull();
  });
});

describe("il foglio della colonna: sopra tutto e col fuoco", () => {
  it("sta in fondo al body (sopra un pannello aperto), il fuoco entra e torna al ▾", async () => {
    renderAt("/drive");
    const button = await title();
    await userEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "Drive" });
    expect(sheet.parentElement).toBe(document.body);
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
