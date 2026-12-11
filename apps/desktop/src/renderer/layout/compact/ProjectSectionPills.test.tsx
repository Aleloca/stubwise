import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { instance, resetApi, setLatency } from "../../data/api";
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

describe("gli avvisi del progetto sopra le pillole (compatto)", () => {
  it("STW in pausa: «‖ Queue paused by Roberta Fontana» e il tipo del progetto; ripresa, sparisce", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/p/STW/tasks", "p-roberta");
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-project-notices] [data-queue-paused]");
      if (!el) throw new Error("niente pausa");
      return el;
    });
    expect(line).toHaveTextContent("Queue paused by Roberta Fontana");
    expect(document.querySelector("[data-project-notices] [data-project-kind]")).not.toBeNull();
    await act(async () => {
      await instance.resumeQueue("prj-stw");
    });
    await waitFor(() =>
      expect(document.querySelector("[data-project-notices] [data-queue-paused]")).toBeNull(),
    );
  });
});

describe("con un pannello a tutto schermo aperto", () => {
  it("la testata non ha il suo ‹: c'è solo quello del pannello", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/p/MKX/tasks?task=MKX-2", "p-giulia");
    const panel = await screen.findByRole("dialog", { name: "Task MKX-2" });
    expect(within(panel).getByRole("button", { name: "Back" })).toBeInTheDocument();
    const header = document.querySelector<HTMLElement>("[data-compact-topbar]")!;
    expect(within(header).queryByRole("button", { name: "Back" })).toBeNull();
    await userEvent.click(within(panel).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(within(header).getByRole("button", { name: "Back" })).toBeInTheDocument());
  });
});

describe("una campanella sola dentro un progetto", () => {
  it("gli avvisi del progetto si aprono dal «⋯» della testata; la campanella è solo quella delle notifiche", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/p/STW/overview", "p-giulia");
    const trigger = await screen.findByRole("button", { name: "Alerts for STW" });
    expect(trigger).toHaveAttribute("data-alerts-trigger", "more");
    expect(trigger).toHaveClass("size-11");
    // Il riassunto degli avvisi (che al tocco il `title` non mostra) descrive il «⋯».
    // (Non dal `title`, che vale anche lui come descrizione ma al tocco non si vede.)
    await waitFor(() => {
      const id = trigger.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      expect(document.getElementById(id!)).toHaveTextContent(/.+/);
    });
    // Un solo bottone a forma di campanella: quello delle notifiche.
    expect(document.querySelectorAll("[data-compact-topbar] [data-bell-glyph]")).toHaveLength(1);
    await userEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Alerts in STW" })).toBeInTheDocument();
  });

  it("largo: la campanella del progetto resta nella colonna", async () => {
    renderAt("/p/STW/overview", "p-giulia");
    const trigger = await screen.findByRole("button", { name: "Alerts for STW" });
    expect(trigger).toHaveAttribute("data-alerts-trigger", "bell");
  });
});
