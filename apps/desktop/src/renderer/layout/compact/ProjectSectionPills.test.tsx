import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { ViewerProvider } from "../../data/viewer";
import { createAppRouter } from "../../router";
import { setMatchMedia } from "../../test/setup";
import { ThemeProvider } from "../../theme/ThemeProvider";
import { COMPACT_QUERY } from "../compact";

function renderAt(path: string, personId: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ViewerProvider initialPersonId={personId}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return router;
}

const sectionsIn = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-section]")].map((a) => a.dataset.section);

/** Le voci di oggi: la colonna del progetto, sullo schermo largo, a dati fermi. */
async function columnSections(path: string, person: string) {
  renderAt(path, person);
  const nav = await screen.findByRole("navigation", { name: /sections/i });
  // Le voci condizionate (Automations, Credentials) arrivano con le loro letture.
  await new Promise((r) => setTimeout(r, 50));
  const list = sectionsIn(nav);
  cleanup();
  return list;
}

async function pills() {
  const nav = await waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-project-pills]");
    if (!el) throw new Error("niente pillole");
    return el;
  });
  await new Promise((r) => setTimeout(r, 50));
  return nav;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
});

describe("le pillole del progetto (formato compatto)", () => {
  it.each(["p-sara", "p-roberta"])(
    "senza il modulo dei server: esattamente le voci della colonna, in ordine (%s)",
    async (person) => {
      const project = state.projectsById.get("prj-acq")!;
      project.modules = project.modules.filter((m) => m !== "servers");
      const path = `/p/${project.code}/tasks`;
      const expected = await columnSections(path, person);
      expect(expected).not.toContain("servers");
      setMatchMedia(COMPACT_QUERY, true);
      renderAt(path, person);
      expect(sectionsIn(await pills())).toEqual(expected);
    },
  );

  it("la pillola attiva è la sezione dell'indirizzo; un tocco ci naviga", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderAt("/p/MKX/tasks", "p-giulia");
    const nav = await pills();
    expect(within(nav).getByRole("link", { current: "page" })).toHaveAttribute("data-section", "tasks");
    await userEvent.click(nav.querySelector<HTMLElement>('[data-section="overview"]')!);
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/MKX/overview"));
    expect(within(nav).getByRole("link", { current: "page" })).toHaveAttribute("data-section", "overview");
  });

  it("la testata dice codice e nome, e ‹ torna all'elenco dei progetti", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderAt("/p/MKX/tasks", "p-giulia");
    await waitFor(() =>
      expect(document.querySelector("[data-compact-title]")?.textContent).toMatch(/^MKX.+/),
    );
    const header = document.querySelector<HTMLElement>("[data-compact-topbar]")!;
    await userEvent.click(within(header).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
  });
});
