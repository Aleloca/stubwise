import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { setLatency } from "../data/api";
import { ViewerProvider } from "../data/viewer";
import { createAppRouter } from "../router";
import { setMatchMedia } from "../test/setup";
import { ThemeProvider } from "../theme/ThemeProvider";
import { previousHref } from "./backToParent";
import { COMPACT_QUERY } from "./compact";

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ViewerProvider initialPersonId="p-giulia">
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return { router, history };
}

const href = (router: ReturnType<typeof createAppRouter>) => router.history.location.href;

async function closeTask() {
  // Il ‹ del pannello a tutto schermo (compatto) o la × della task (largo).
  const panel = await screen.findByRole("dialog", { name: "Task MKX-2" });
  const back = panel.querySelector<HTMLButtonElement>('button[aria-label="Back"]');
  await userEvent.click(back ?? screen.getAllByRole("button", { name: "Close" })[0]!);
}

beforeEach(() => {
  setLatency(0);
});

describe("chiudere torna al livello sopra", () => {
  it("compatto, aperta da una lista: torna indietro nella cronologia (avanti riaprirebbe la task)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const { router } = renderAt("/p/MKX/tasks");
    await act(() => router.navigate({ to: "/p/MKX/tasks", search: { task: "MKX-2" } } as never));
    expect(previousHref(router)).toBe("/p/MKX/tasks");
    await closeTask();
    await waitFor(() => expect(href(router)).toBe("/p/MKX/tasks"));
    // Si è tornati indietro, non spinta una voce nuova: davanti c'è la task.
    act(() => router.history.forward());
    await waitFor(() => expect(href(router)).toBe("/p/MKX/tasks?task=MKX-2"));
  });

  it("compatto, link diretto: va alla lista sostituendo la voce, senza aggiungerne", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const { router } = renderAt("/p/MKX/tasks?task=MKX-2");
    await closeTask();
    await waitFor(() => expect(href(router)).toBe("/p/MKX/tasks"));
    expect(router.history.canGoBack()).toBe(false);
  });

  it("largo: la navigazione di sempre (una voce nuova)", async () => {
    const { router } = renderAt("/p/MKX/tasks");
    await act(() => router.navigate({ to: "/p/MKX/tasks", search: { task: "MKX-2" } } as never));
    await closeTask();
    await waitFor(() => expect(href(router)).toBe("/p/MKX/tasks"));
    expect(previousHref(router)).toBe("/p/MKX/tasks?task=MKX-2");
  });
});

describe("un doppio tocco su ‹ torna indietro una volta sola", () => {
  it("finché il primo «indietro» non è arrivato, il secondo non riparte", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const { router } = renderAt("/p/MKX/tasks");
    await act(() => router.navigate({ to: "/p/MKX/tasks", search: { task: "MKX-2" } } as never));
    // Nel browser il popstate arriva dopo: qui «indietro» non notifica subito.
    let backs = 0;
    const realBack = router.history.back;
    router.history.back = () => {
      backs++;
    };
    try {
      const panel = await screen.findByRole("dialog", { name: "Task MKX-2" });
      const back = panel.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!;
      await userEvent.click(back);
      await userEvent.click(back);
      expect(backs).toBe(1);
    } finally {
      router.history.back = realBack;
    }
  });
});

describe("lista → task A → task B → ‹", () => {
  it("torna alla voce della lista (go(-2)): indietro dopo non riapre A", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const { router } = renderAt("/p/MKX/tasks");
    await act(() => router.navigate({ to: "/p/MKX/tasks", search: { task: "MKX-2" } } as never));
    await act(() => router.navigate({ to: "/p/MKX/tasks", search: { task: "MKX-3" } } as never));
    const panel = await screen.findByRole("dialog", { name: "Task MKX-3" });
    await userEvent.click(panel.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!);
    await waitFor(() => expect(href(router)).toBe("/p/MKX/tasks"));
    // La lista era la prima voce: dietro non c'è più niente (nessuna A).
    expect(router.history.canGoBack()).toBe(false);
  });
});
