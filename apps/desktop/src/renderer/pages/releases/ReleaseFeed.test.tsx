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

// L'elenco UNICO dei rilasci (30 nov 2026): i rilasci e le note dello
// storico in una lista sola, per data; la nota si apre in sola lettura
// (`?note=`), i filtri e «Load more» nella vista `?view=releases`, il
// vecchio `?view=history` ci riporta. E la riga «Direct push» dei rilasci.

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

/** Le righe dell'elenco, in ordine: il codice di un rilascio o l'id di una nota. */
const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-release-row], [data-history-note]")].map(
    (el) => el.dataset.releaseRow ?? el.dataset.historyNote,
  );
const noteRow = (id: string) => document.querySelector<HTMLElement>(`[data-history-note="${id}"]`)!;

async function openFull(path = "/p/STW/releases?view=releases", person = "p-laura") {
  const router = renderRoute(path, person);
  await screen.findByRole("heading", { level: 1, name: "Releases" });
  await waitFor(() => expect(order().length).toBeGreaterThan(0));
  return router;
}

describe("Releases — l'elenco unico", () => {
  it("nella sezione: rilasci e note intrecciati per data, la nota con «History» e senza stato; niente «Notes history»", async () => {
    renderRoute("/p/STW/releases", "p-laura");
    await waitFor(() =>
      expect(order()).toEqual(["STW-V2", "rh-stw-3", "STW-V1", "rh-stw-2", "rh-stw-1"]),
    );
    const note = noteRow("rh-stw-2");
    expect(within(note).getByText("History")).toBeInTheDocument();
    expect(within(note).getByText("Minor")).toBeInTheDocument();
    expect(note).toHaveTextContent("Typos fixed in the notifications guide.");
    expect(note.getAttribute("aria-label")).toMatch(/^History, 0\.8\.3, Minor/);
    expect(screen.queryByRole("link", { name: "Notes history" })).toBeNull();
    // I filtri stanno nella vista intera.
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("«Significant only» toglie le note minori e i rilasci con nota minore, non quelli senza nota", async () => {
    await openFull();
    await userEvent.click(screen.getByRole("switch", { name: "Significant only" }));
    await waitFor(() => expect(order()).toEqual(["STW-V2", "rh-stw-3", "rh-stw-1"]));
  });

  it("la ricerca: le note per testo, i rilasci per titolo e per il testo della loro nota; e lo dice quando non trova", async () => {
    await openFull();
    const box = screen.getByRole("searchbox", { name: "Search releases and notes" });
    await userEvent.type(box, "pipeline");
    await waitFor(() => expect(order()).toEqual(["rh-stw-1"]));
    await userEvent.clear(box);
    await userEvent.type(box, "keyboard");
    await waitFor(() => expect(order()).toEqual(["STW-V1"]));
    await userEvent.clear(box);
    await userEvent.type(box, "notifications");
    await waitFor(() => expect(order()).toEqual(["STW-V1", "rh-stw-2"]));
    await userEvent.clear(box);
    await userEvent.type(box, "export");
    expect(await screen.findByText("Nothing matches “export”")).toBeInTheDocument();
  });

  it("il filtro per repository c'è con più repository, e filtra rilasci e note", async () => {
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
    await openFull("/p/AUD/releases?view=releases");
    await waitFor(() =>
      expect(order()).toEqual(["AUD-V3", "AUD-V2", "rh-aud-2", "rh-aud-1", "AUD-V1", "rh-aud-admin-1"]),
    );
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Repository" }), "repo-aud-admin");
    await waitFor(() => expect(order()).toEqual(["rh-aud-admin-1"]));
  });

  it("«Load more» porta la pagina dopo dello storico; un rilascio più vecchio dell'ultima nota caricata aspetta", async () => {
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
    state.releases.find((r) => r.code === "STW-V1")!.mergedAt = "2024-06-01T10:00:00Z";
    await openFull();
    await waitFor(() => expect(order()).toHaveLength(51));
    expect(order()).not.toContain("STW-V1");
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(order()).toHaveLength(57));
    expect(order().at(-1)).toBe("STW-V1");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("aprire una nota: in sola lettura, data, repository, testo e pagine toccate; «Releases» torna all'elenco", async () => {
    const router = renderRoute("/p/STW/releases", "p-laura");
    await waitFor(() => expect(noteRow("rh-stw-3")).not.toBeNull());
    await userEvent.click(noteRow("rh-stw-3"));
    const note = await screen.findByRole("article", { name: "0.9.0" });
    expect(router.state.location.search).toEqual({ note: "rh-stw-3" });
    expect(screen.getByRole("heading", { level: 1, name: /Release note/ })).toBeInTheDocument();
    expect(note).toHaveTextContent("stubwise");
    expect(note).toHaveTextContent("Stalled tasks now count a task waiting for an answer to Claude.");
    expect(within(note).getByRole("link", { name: /How stalled tasks work/ })).toBeInTheDocument();
    expect(within(note).queryByRole("textbox")).toBeNull();
    await userEvent.click(screen.getByRole("link", { name: "Releases" }));
    await waitFor(() => expect(order()).toContain("rh-stw-3"));
    expect(router.state.location.search).not.toHaveProperty("note");
  });

  it("il vecchio `?view=history` porta all'elenco intero, e `&note=` apre la nota", async () => {
    const router = renderRoute("/p/STW/releases?view=history", "p-laura");
    await waitFor(() => expect(router.state.location.search).toEqual({ view: "releases" }));
    await waitFor(() => expect(order()).toContain("rh-stw-3"));
    expect(screen.getByRole("searchbox", { name: "Search releases and notes" })).toBeInTheDocument();

    const again = renderRoute("/p/STW/releases?view=history&note=rh-stw-3", "p-laura");
    await screen.findByRole("article", { name: "0.9.0" });
    expect(again.state.location.search).toEqual({ view: "releases", note: "rh-stw-3" });
  });

  it("una nota di un progetto che non si vede, o che non c'è, dice la stessa cosa (R-G5)", async () => {
    renderRoute("/p/STW/releases?note=rh-aud-2", "p-laura");
    expect(
      await screen.findByText("This note doesn't exist, or you can't see it."),
    ).toBeInTheDocument();
  });

  it("chi non vede il progetto non ha né rilasci né note", async () => {
    renderRoute("/p/AUD/releases?view=releases", "p-sara");
    await new Promise((r) => setTimeout(r, 50));
    expect(order()).toHaveLength(0);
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
