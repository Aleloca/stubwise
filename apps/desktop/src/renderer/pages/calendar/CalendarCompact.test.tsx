import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { failNext, resetApi, setLatency } from "../../data/api";
import { clearToasts } from "../../tasks-ui/Toast";
import { state } from "../../data/store";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

beforeEach(() => {
  setLatency(0);
  resetApi();
  clearToasts();
});

const view = async (name: string) =>
  within(await screen.findByRole("radiogroup", { name: "View" })).getByRole("radio", { name });

describe("il Calendario nel compatto: giorno e mese come selettore", () => {
  it("parte dalla vista giorno; largo resta la settimana", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderRoute("/calendar", "p-giulia");
    expect(await view("Day")).toHaveAttribute("aria-checked", "true");
    // Il default del formato non si scrive nell'indirizzo.
    expect((router.state.location.search as { view?: string }).view).toBeUndefined();
  });

  it("largo: la settimana di sempre", async () => {
    renderRoute("/calendar", "p-giulia");
    expect(await view("Week")).toHaveAttribute("aria-checked", "true");
  });

  it("la data del titolo apre il mese; un giorno ci porta e chiude il foglio; niente ▾", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const router = renderRoute("/calendar", "p-giulia");
    await view("Day");
    expect(document.querySelector("[data-context-caret]")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Choose a day/ }));
    const sheet = await screen.findByRole("dialog", { name: "Choose a day" });
    await user.click(within(sheet).getByRole("button", { name: /^Tuesday, October 27/ }));
    await waitFor(() =>
      expect((router.state.location.search as { date?: string }).date).toBe("2026-10-27"),
    );
    expect(screen.queryByRole("dialog", { name: "Choose a day" })).toBeNull();
  });
});

const ev = (id: string) => state.calendarEvents.find((e) => e.id === id)!;
const panel = () =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-detail-panel][data-mode="fullscreen"]');
    if (!el) throw new Error("dettaglio non aperto");
    return el;
  });

describe("il foglio del mese ha anche il resto della colonna", () => {
  it("i calendari da mostrare (le spunte) e le serie ricorrenti, come nella colonna", async () => {
    // Le spunte compaiono con due calendari o più (`mailboxMarks`).
    const mine = state.calendarSync.find((c) => c.personId === "p-giulia")!;
    state.calendarSync.push({ ...mine, email: "ops@example.com" });
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    renderRoute("/calendar", "p-giulia");
    await view("Day");
    await user.click(screen.getByRole("button", { name: /^Choose a day/ }));
    const sheet = await screen.findByRole("dialog", { name: "Choose a day" });
    const boxes = await within(sheet).findAllByRole("checkbox", { name: /^Show / });
    expect(boxes.length).toBeGreaterThan(0);
    expect(within(sheet).getByText("Recurring series")).toBeInTheDocument();
  });
});

describe("il Calendario nel compatto: spostare e creare senza trascinare", () => {
  it("«Move to…» dal dettaglio sposta l'evento", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    renderRoute("/calendar?event=ev-aud-go-live-sofia", "p-giulia");
    const el = await panel();
    await user.click(await within(el).findByRole("button", { name: "Move to…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Go-live plan with Sofia" });
    fireEvent.change(within(dialog).getByLabelText("Start"), { target: { value: "15:00" } });
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    await waitFor(() =>
      expect(ev("ev-aud-go-live-sofia")).toMatchObject({ startsAt: "2026-10-23T15:00:00Z" }),
    );
  });

  it("un evento di una serie chiede «solo questo o tutta la serie» (Review 4)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    renderRoute("/calendar?event=ev-stw-standup-2026-10-23", "p-laura");
    const el = await panel();
    await user.click(await within(el).findByRole("button", { name: "Move to…" }));
    const dialog = await screen.findByRole("dialog", { name: /^Move / });
    fireEvent.change(within(dialog).getByLabelText("Start"), { target: { value: "15:00" } });
    await user.click(within(dialog).getByRole("button", { name: "Move" }));
    expect(await screen.findByRole("dialog", { name: "Move recurring event" })).toBeInTheDocument();
  });

  it("aperto da un link, ‹ torna alla vista del giorno e non esce dall'app (Review 5)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const router = renderRoute("/calendar?event=ev-aud-go-live-sofia", "p-giulia");
    const el = await panel();
    await user.click(within(el).getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect((router.state.location.search as { event?: string }).event).toBeUndefined(),
    );
    expect(router.state.location.pathname).toBe("/calendar");
    expect(await view("Day")).toHaveAttribute("aria-checked", "true");
  });

  it("aperto dalla vista giorno, ‹ torna indietro nella cronologia", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const router = renderRoute("/calendar?date=2026-10-23", "p-giulia");
    await user.click(await screen.findByRole("button", { name: /^Go-live plan with Sofia/ }));
    const el = await panel();
    const opened = router.state.location.href;
    await user.click(within(el).getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect((router.state.location.search as { event?: string }).event).toBeUndefined(),
    );
    // Il fuoco torna sul blocco dell'evento, come da largo.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-event-block")).toBe("ev-aud-go-live-sofia"),
    );
    // Indietro, non una voce nuova: avanti riporta all'evento.
    router.history.forward();
    await waitFor(() => expect(router.state.location.href).toBe(opened));
  });

  it("«New meeting» apre l'editor a tutto schermo, coi campi data e ora a tutta larghezza", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    renderRoute("/calendar", "p-giulia");
    await user.click(await screen.findByRole("button", { name: "New meeting" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("data-sheet", "fullscreen");
    expect(within(dialog).getByLabelText("Date")).toHaveClass("compact:w-full");
  });
});

/** «Move to…» dal dettaglio, con un nuovo orario d'inizio. */
async function moveFromDetail(user: ReturnType<typeof userEvent.setup>, time: string) {
  const el = await panel();
  await user.click(await within(el).findByRole("button", { name: "Move to…" }));
  const dialog = await screen.findByRole("dialog", { name: /^Move / });
  fireEvent.change(within(dialog).getByLabelText("Start"), { target: { value: time } });
  await user.click(within(dialog).getByRole("button", { name: "Move" }));
}

describe("«Move to…» dal dettaglio: Annulla, serie, rifiuti, largo", () => {
  it("«Undo» del messaggio riporta l'evento dov'era", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const before = ev("ev-aud-go-live-sofia").startsAt;
    renderRoute("/calendar?event=ev-aud-go-live-sofia", "p-giulia");
    await moveFromDetail(user, "15:00");
    await waitFor(() => expect(ev("ev-aud-go-live-sofia").startsAt).toBe("2026-10-23T15:00:00Z"));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(ev("ev-aud-go-live-sofia").startsAt).toBe(before));
  });

  it("serie, «This event»: si sposta solo quella data (Review 4)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const other = state.calendarEvents.find(
      (e) =>
        e.seriesId === ev("ev-stw-standup-2026-10-23").seriesId &&
        e.id !== "ev-stw-standup-2026-10-23",
    )!;
    const otherBefore = other.startsAt;
    renderRoute("/calendar?event=ev-stw-standup-2026-10-23", "p-laura");
    await moveFromDetail(user, "15:00");
    const scope = await screen.findByRole("dialog", { name: "Move recurring event" });
    await user.click(within(scope).getByRole("radio", { name: /^This event/ }));
    await user.click(within(scope).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(ev("ev-stw-standup-2026-10-23").startsAt).toMatch(/T15:00:00Z$/));
    expect(ev(other.id).startsAt).toBe(otherBefore);
  });

  it("serie, «All events in the series»: si spostano anche le altre date (Review 4)", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const other = state.calendarEvents.find(
      (e) =>
        e.seriesId === ev("ev-stw-standup-2026-10-23").seriesId &&
        e.id !== "ev-stw-standup-2026-10-23",
    )!;
    const otherBefore = other.startsAt;
    renderRoute("/calendar?event=ev-stw-standup-2026-10-23", "p-laura");
    await moveFromDetail(user, "15:00");
    const scope = await screen.findByRole("dialog", { name: "Move recurring event" });
    await user.click(within(scope).getByRole("radio", { name: /^All events in the series/ }));
    await user.click(within(scope).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(ev(other.id).startsAt).not.toBe(otherBefore));
  });

  it("un rifiuto del server: il messaggio lo dice e l'evento resta", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const before = ev("ev-aud-go-live-sofia").startsAt;
    renderRoute("/calendar?event=ev-aud-go-live-sofia", "p-giulia");
    failNext("calendar.moveEvent");
    await moveFromDetail(user, "15:00");
    expect(await screen.findByText("Couldn't move the event")).toBeInTheDocument();
    await waitFor(() => expect(ev("ev-aud-go-live-sofia").startsAt).toBe(before));
  });

  it("largo: nessun «Move to…» nel dettaglio (resta il ⋯ del blocco)", async () => {
    renderRoute("/calendar?event=ev-aud-go-live-sofia", "p-giulia");
    const el = await waitFor(() => {
      const d = document.querySelector<HTMLElement>("[data-event-detail]");
      if (!d) throw new Error("dettaglio non aperto");
      return d;
    });
    await within(el).findByRole("button", { name: "Edit" });
    expect(within(el).queryByRole("button", { name: "Move to…" })).toBeNull();
  });
});

describe("il pannello di una serie nel compatto", () => {
  it("chiuderlo torna indietro: avanti lo riapre, nessuna voce nuova", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const router = renderRoute("/calendar", "p-giulia");
    await view("Day");
    await router.navigate({ to: "/calendar", search: { series: "ser-stw-standup" } as never });
    const el = await panel();
    const opened = router.state.location.href;
    await user.click(within(el).getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect((router.state.location.search as { series?: string }).series).toBeUndefined(),
    );
    router.history.forward();
    await waitFor(() => expect(router.state.location.href).toBe(opened));
  });
});

describe("la vista mese nel compatto (tappa 5)", () => {
  it("la cella è il bottone del giorno e gli eventi sono puntini: un tocco porta al giorno", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const user = userEvent.setup();
    const router = renderRoute("/calendar?view=month&date=2026-10-23", "p-giulia");
    const grid = await waitFor(() => {
      const g = document.querySelector<HTMLElement>('[data-calendar-grid="month"]');
      expect(g).not.toBeNull();
      return g!;
    });
    const cell = await waitFor(() => {
      const c = grid.querySelector<HTMLElement>('[data-day-cell="2026-10-22"]');
      expect(c?.querySelector("[data-day-dots]")).not.toBeNull();
      return c!;
    });
    // Nessuna riga d'evento né «+N more» nella cella: solo il giorno e i puntini.
    expect(within(cell).getAllByRole("button")).toHaveLength(1);
    await user.click(within(cell).getByRole("button"));
    await waitFor(() => {
      const search = router.state.location.search as { view?: string; date?: string };
      // Il 23 è oggi nel seme: si prova su un altro giorno, che resta nell'indirizzo.
      expect(search.date).toBe("2026-10-22");
      expect(search.view).not.toBe("month");
    });
  });

  it("largo: le righe degli eventi restano, niente puntini", async () => {
    renderRoute("/calendar?view=month&date=2026-10-23", "p-giulia");
    const cell = await waitFor(() => {
      const c = document.querySelector<HTMLElement>('[data-day-cell="2026-10-23"]');
      expect(c).not.toBeNull();
      expect(within(c!).getAllByRole("button").length).toBeGreaterThan(1);
      return c!;
    });
    expect(cell.querySelector("[data-day-dots]")).toBeNull();
  });
});
