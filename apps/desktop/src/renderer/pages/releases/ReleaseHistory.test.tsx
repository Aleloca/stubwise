import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { resetViewerGrants } from "../../data/viewer";
import { setLanguage } from "../../i18n";
import { DOCKED_PANEL_QUERY } from "../../layout/useDetailPanel";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";
import { PR_PANEL_DOCKED_QUERY } from "./PrPanel";

// Lo storico delle note e i push diretti nell'elenco (rilasci unici, 29 nov
// 2026): la vista `?view=history`, coi filtri e la nota in sola lettura, e la
// riga «Direct push» dei rilasci.

beforeEach(() => {
  setLatency(0);
  resetApi();
  window.localStorage.clear();
  setMatchMedia(DOCKED_PANEL_QUERY, true);
  setMatchMedia(PR_PANEL_DOCKED_QUERY, true);
});
afterEach(() => {
  resetViewerGrants();
  act(() => setLanguage("en"));
});

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-history-note]")];
const ids = () => rows().map((r) => r.dataset.historyNote);

async function openHistory(path = "/p/STW/releases?view=history", person = "p-laura") {
  const router = renderRoute(path, person);
  await screen.findByRole("heading", { level: 1, name: "History" });
  return router;
}

describe("Releases — lo storico delle note", () => {
  it("dalla sezione: «Notes history» apre la vista, dalla più recente, con le minori segnate", async () => {
    const router = renderRoute("/p/STW/releases", "p-laura");
    await userEvent.click(await screen.findByRole("link", { name: "Notes history" }));
    await screen.findByRole("heading", { level: 1, name: "History" });
    expect(router.state.location.search).toMatchObject({ view: "history" });
    await screen.findByRole("list", { name: "History" });
    expect(ids()).toEqual(["rh-stw-3", "rh-stw-2", "rh-stw-1"]);
    expect(within(rows()[1]!).getByText("Minor")).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent("Stalled tasks now count a task waiting");
  });

  it("«Significant only» toglie le minori; la ricerca cerca nel testo e lo dice quando non trova", async () => {
    await openHistory();
    await screen.findByRole("list", { name: "History" });
    const toggle = screen.getByRole("switch", { name: "Significant only" });
    await userEvent.click(toggle);
    await waitFor(() => expect(ids()).toEqual(["rh-stw-3", "rh-stw-1"]));
    await userEvent.click(toggle);
    await userEvent.type(screen.getByRole("searchbox", { name: "Search the notes" }), "pipeline");
    await waitFor(() => expect(ids()).toEqual(["rh-stw-1"]));
    await userEvent.clear(screen.getByRole("searchbox", { name: "Search the notes" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search the notes" }), "export");
    expect(await screen.findByText("No notes match “export”")).toBeInTheDocument();
  });

  it("il filtro per repository c'è con più repository, e filtra", async () => {
    state.releaseHistory.push({
      id: "rh-aud-admin-1",
      projectId: "prj-aud",
      repositoryId: "repo-aud-admin",
      title: "1.0.0",
      body: "The admin console opens.",
      significant: true,
      pageIds: [],
      writtenAt: "2026-01-01T03:00:00Z",
      fromSha: null,
      toSha: null,
    });
    await openHistory("/p/AUD/releases?view=history");
    await screen.findByRole("list", { name: "History" });
    expect(ids()).toEqual(["rh-aud-2", "rh-aud-1", "rh-aud-admin-1"]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Repository" }), "repo-aud-admin");
    await waitFor(() => expect(ids()).toEqual(["rh-aud-admin-1"]));
  });

  it("«Load more» porta la pagina dopo (cursore del livello dati)", async () => {
    for (let i = 0; i < 52; i++) {
      state.releaseHistory.push({
        id: `rh-stw-x${String(i).padStart(2, "0")}`,
        projectId: "prj-stw",
        repositoryId: "repo-stw",
        title: `0.1.${i}`,
        body: "Old note.",
        significant: true,
        pageIds: [],
        writtenAt: `2025-0${1 + (i % 9)}-${String(1 + (i % 27)).padStart(2, "0")}T03:00:${String(i).padStart(2, "0")}Z`,
        fromSha: null,
        toSha: null,
      });
    }
    await openHistory();
    await screen.findByRole("list", { name: "History" });
    expect(rows()).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(rows()).toHaveLength(55));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("aprire una nota: in sola lettura, data, repository, testo e pagine toccate; «History» torna all'elenco", async () => {
    const router = await openHistory();
    await userEvent.click(await screen.findByRole("link", { name: /0\.9\.0/ }));
    const note = await screen.findByRole("article", { name: "0.9.0" });
    expect(router.state.location.search).toMatchObject({ view: "history", note: "rh-stw-3" });
    expect(note).toHaveTextContent("stubwise");
    expect(note).toHaveTextContent("Stalled tasks now count a task waiting for an answer to Claude.");
    expect(within(note).getByRole("link", { name: /How stalled tasks work/ })).toBeInTheDocument();
    expect(within(note).queryByRole("textbox")).toBeNull();
    await userEvent.click(within(note).getByRole("link", { name: "History" }));
    await screen.findByRole("list", { name: "History" });
    expect(router.state.location.search).not.toHaveProperty("note");
  });

  it("una nota di un progetto che non si vede, o che non c'è, dice la stessa cosa (R-G5)", async () => {
    await openHistory("/p/STW/releases?view=history&note=rh-aud-2");
    expect(
      await screen.findByText("This note doesn't exist, or you can't see it."),
    ).toBeInTheDocument();
  });

  it("chi non vede il progetto non ha lo storico", async () => {
    renderRoute("/p/AUD/releases?view=history", "p-sara");
    await waitFor(() => expect(rows()).toHaveLength(0));
  });
});

describe("Releases — un push diretto nell'elenco", () => {
  it("«Direct push» e chi ha pushato, senza «outside Stubwise» e senza un numero di PR", async () => {
    Object.assign(state.releases.find((r) => r.code === "STW-V2")!, {
      origin: "push",
      prUrl: "https://github.com/stubwise/stubwise/compare/a...b",
    });
    renderRoute("/p/STW/releases", "p-laura");
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-release-row="STW-V2"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(row).toHaveTextContent("Direct push · Marco");
    expect(row).not.toHaveTextContent("outside Stubwise");
    expect(row.getAttribute("aria-label")).toContain("Direct push");
  });
});
