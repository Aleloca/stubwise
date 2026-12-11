import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failNext, resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";
import { clearToasts } from "../../tasks-ui/Toast";

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(COMPACT_QUERY, true);
});
afterEach(() => clearToasts());

const taskOf = (code: string) => state.tasks.find((t) => t.code === code)!;
/** Il blocco persona (o «pool») in cui sta la carta, nella settimana in vista. */
const placesOf = (code: string) =>
  [...document.querySelectorAll(`[data-chip="${code}"]`)].map((el) =>
    el.closest("[data-pool]") ? "pool" : (el.closest<HTMLElement>("[data-person]")?.dataset.person ?? null),
  );
const blocks = () =>
  [...document.querySelectorAll<HTMLElement>("[data-compact-planning] [data-person]")].map((b) => b.dataset.person);

/** «⋯ → Plan for…», poi persona e settimana dal menu di sempre. */
async function planViaMore(code: string, person: string, week: RegExp) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: `Actions for ${code}` }));
  await user.click(screen.getByRole("menuitem", { name: "Plan for…" }));
  const menu = await screen.findByRole("menu", { name: `Plan ${code}` });
  await user.click(within(menu).getByRole("menuitemradio", { name: new RegExp(person) }));
  const weeks = await screen.findByRole("menu", { name: `Plan ${code} for ${person}` });
  await user.click(within(weeks).getByRole("menuitemradio", { name: week }));
}

describe("Planning nel compatto: una settimana alla volta", () => {
  it("le persone una sotto l'altra, Claude per ultimo; niente griglia né vasca affiancata", async () => {
    renderRoute("/p/MKX/planning");
    await waitFor(() => expect(blocks().length).toBeGreaterThan(1));
    expect(blocks().at(-1)).toBe("p-claude");
    expect(blocks()).toContain("p-paolo");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(document.querySelector("[data-pool]")).toBeNull();
    // MKX-5 (di Matteo, in W43) sta nel suo blocco.
    expect(placesOf("MKX-5")).toEqual(["p-matteo"]);
  });

  it("il selettore delle settimane scorre dentro il suo riquadro, con la settimana in vista segnata", async () => {
    renderRoute("/p/MKX/planning");
    const weeks = await screen.findByRole("navigation", { name: "Choose the week" });
    expect(weeks).toHaveAttribute("data-scroll-x");
    expect(within(weeks).getByRole("button", { name: /^W43/ })).toHaveAttribute("aria-current", "true");
    await userEvent.click(within(weeks).getByRole("button", { name: /^W44/ }));
    expect(within(weeks).getByRole("button", { name: /^W44/ })).toHaveAttribute("aria-current", "true");
  });

  it("oltre le 8 settimane del selettore (› in testa) le pillole restano di fila, senza buchi", async () => {
    const user = userEvent.setup();
    renderRoute("/p/MKX/planning");
    const weeks = await screen.findByRole("navigation", { name: "Choose the week" });
    for (let i = 0; i < 9; i++) await user.click(screen.getByRole("button", { name: "Next week" }));
    const labels = within(weeks).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["W43", "W44", "W45", "W46", "W47", "W48", "W49", "W50", "W51", "W52"]);
    expect(within(weeks).getByRole("button", { name: "W52" })).toHaveAttribute("aria-current", "true");
  });

  it("«To plan (N)» apre la vasca a tutto schermo; da lì «Plan for…» pianifica (Review 1: una settimana non in vista, con Undo)", async () => {
    const user = userEvent.setup();
    const before = { week: taskOf("MKX-8").plannedWeek, assignee: taskOf("MKX-8").assigneeId };
    renderRoute("/p/MKX/planning");
    await user.click(await screen.findByRole("button", { name: /^To plan/ }));
    const pool = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-detail-panel][data-mode="fullscreen"] [data-pool]');
      if (!el) throw new Error("vasca non aperta");
      return el;
    });
    expect(within(pool).getByRole("heading", { name: "To plan" })).toBeInTheDocument();
    await planViaMore("MKX-8", "Paolo Gatti", /^W44 /);
    await waitFor(() => expect(taskOf("MKX-8").plannedWeek).toBe("2026-W44"));
    expect(taskOf("MKX-8").assigneeId).toBe("p-paolo");
    // In vista c'è W43: la task non è nel blocco di Paolo, e il messaggio lo dice con «Undo».
    const toast = await screen.findByText("MKX-8 planned for Paolo Gatti · W44");
    await user.click(within(toast.closest("[role=status], [role=alert], li, div")!).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(taskOf("MKX-8").plannedWeek).toBe(before.week));
    expect(taskOf("MKX-8").assigneeId).toBe(before.assignee);
  });

  it("uno spostamento che non riesce: lo stesso messaggio della griglia, la task resta (Review 2)", async () => {
    renderRoute("/p/MKX/planning");
    await waitFor(() => expect(blocks().length).toBeGreaterThan(1));
    failNext("planTask");
    await planViaMore("MKX-5", "Paolo Gatti", /^W43 /);
    expect(await screen.findByText("Couldn't move MKX-5. It's back where it was.")).toBeInTheDocument();
    await waitFor(() => expect(placesOf("MKX-5")).toEqual(["p-matteo"]));
  });

  it("senza planning.others il «⋯» c'è solo sulle proprie task (Review 3)", async () => {
    renderRoute("/p/STW/planning", "p-sara");
    await waitFor(() => expect(blocks().length).toBeGreaterThan(1));
    await waitFor(() => expect(document.querySelector('[data-chip="STW-3"]')).not.toBeNull());
    expect(screen.queryByRole("button", { name: "Actions for STW-3" })).toBeNull();
    expect(screen.getByRole("button", { name: "Actions for STW-6" })).toBeInTheDocument();
  });

  it("la riga della settimana fa da titolo con ‹ › da 44 px, senza «This week» (lo fa la prima pillola)", async () => {
    renderRoute("/p/MKX/planning");
    await waitFor(() => expect(blocks().length).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: "This week" })).toBeNull();
    expect(screen.getByRole("button", { name: "Previous week" })).toHaveClass("compact:size-11");
    expect(screen.getByRole("button", { name: "Next week" })).toHaveClass("compact:size-11");
  });

  it("il selettore del reparto (Planning personale) è un bersaglio da 44 px", async () => {
    renderRoute("/planning");
    expect(await screen.findByRole("button", { name: /^Department/ })).toHaveClass("compact:h-11");
  });

  it("il motivo del lucchetto si legge senza passare il mouse", async () => {
    renderRoute("/p/STW/planning", "p-sara");
    await waitFor(() => expect(document.querySelector('[data-chip="STW-3"]')).not.toBeNull());
    const wrap = document.querySelector<HTMLElement>('[data-chip="STW-3"]')!.parentElement!;
    expect(wrap).toHaveTextContent("You can only plan your own tasks here");
  });

  it("le carte non si trascinano nel compatto (lo scorrimento col dito resta della pagina)", async () => {
    renderRoute("/p/MKX/planning");
    await waitFor(() => expect(placesOf("MKX-5")).toEqual(["p-matteo"]));
    const card = document.querySelector<HTMLElement>('[data-chip="MKX-5"]')!;
    expect(card).not.toHaveAttribute("aria-roledescription");
    expect(card).toHaveClass("compact:h-11");
  });
});
