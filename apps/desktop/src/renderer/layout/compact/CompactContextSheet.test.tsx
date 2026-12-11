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
    ["/mail", "mail"],
    ["/mail/thr-1", "mail"],
    ["/chat/ch-1", "chat"],
    ["/preferences/look", "preferences"],
    ["/admin/people", "admin"],
    ["/p/MKX/chat", "p/MKX"],
    ["/p/MKX/settings/members", "p/MKX"],
    ["/p/MKX/docs", "p/MKX"],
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
  it("su /mail il ▾ apre il foglio con le voci della Posta; una voce naviga e chiude il foglio", async () => {
    const router = renderAt("/mail");
    const button = await title();
    expect(button.tagName).toBe("BUTTON");
    expect(button.querySelector("[data-context-caret]")).not.toBeNull();
    await userEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "Mail" });
    expect(sheet).toHaveAttribute("data-context-sheet", "mail");
    const links = within(sheet).getAllByRole("link");
    expect(links.length).toBeGreaterThan(1);
    const target = links.find((a) => a.getAttribute("href") !== "/mail")!;
    const href = target.getAttribute("href")!;
    await userEvent.click(target);
    await waitFor(() => expect(router.state.location.href).toBe(href));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Mail" })).toBeNull());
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
    renderAt("/chat");
    const button = await title();
    await userEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "Chat" });
    expect(sheet.parentElement).toBe(document.body);
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
