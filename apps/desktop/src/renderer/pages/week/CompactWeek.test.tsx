import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { failNext, resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { COMPACT_QUERY } from "../../layout/compact";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";
import { clearToasts } from "../../tasks-ui/Toast";
import { setLanguage } from "../../i18n";

beforeEach(() => {
  setLatency(0);
  resetApi();
  clearToasts();
  setMatchMedia(COMPACT_QUERY, true);
});

const row = (code: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(`[data-week-row="${code}"]`);
    if (!el) throw new Error(`${code} non c'è`);
    return el;
  });
const dayOf = (code: string) =>
  document.querySelector(`[data-week-row="${code}"]`)?.closest<HTMLElement>("[data-day]")?.dataset.day;

describe("My week nel compatto: un gruppo per giorno", () => {
  it("sei gruppi uno sotto l'altro, nessuna griglia a colonne", async () => {
    renderRoute("/home?view=week", "p-marco");
    await row("AUD-3");
    const days = [...document.querySelectorAll<HTMLElement>("[data-day]")].map((d) => d.dataset.day);
    expect(days).toEqual(["0", "1", "2", "3", "4", "5"]);
    expect(document.querySelector(".grid-cols-6")).toBeNull();
    expect(dayOf("AUD-3")).toBe("1");
    expect(dayOf("STW-13")).toBe("5");
  });

  it("«Sposta a…» offre i sei posti con quello attuale segnato, anche per un giorno passato (Review 3)", async () => {
    const user = userEvent.setup();
    renderRoute("/home?view=week", "p-marco");
    await row("AUD-3");
    // AUD-3 sta lunedì: oggi è venerdì, un giorno passato.
    await user.click(screen.getByRole("button", { name: "Actions for AUD-3" }));
    const menu = screen.getByRole("menu", { name: "Actions for AUD-3" });
    const places = within(menu).getAllByRole("menuitemradio");
    expect(places).toHaveLength(6);
    expect(places.filter((p) => p.getAttribute("aria-checked") === "true").map((p) => p.textContent)).toEqual([
      expect.stringMatching(/^Monday/),
    ]);
    await user.click(within(menu).getByRole("menuitemradio", { name: /^Wednesday/ }));
    await waitFor(() => expect(dayOf("AUD-3")).toBe("3"));
    await waitFor(() => expect(state.arrangements.find((a) => a.taskId === "t-aud-3")?.day).toBe(3));
    // Lo stesso annuncio del trascinamento, anche nel compatto.
    expect(screen.getByTestId("week-announcer")).toHaveTextContent("AUD-3 moved to Wednesday");
  });

  it("una task senza giorno: il posto attuale è «This week»; spostarla su un giorno la sistema", async () => {
    const user = userEvent.setup();
    // Nel seme ogni task di Marco ha un giorno: STW-13 lo perde.
    const stw13 = state.tasks.find((t) => t.code === "STW-13")!;
    state.arrangements = state.arrangements.filter((a) => a.taskId !== stw13.id);
    renderRoute("/home?view=week", "p-marco");
    await row("STW-13");
    const code = "STW-13";
    expect(dayOf(code)).toBe("0");
    await user.click(screen.getByRole("button", { name: `Actions for ${code}` }));
    const places = within(screen.getByRole("menu")).getAllByRole("menuitemradio");
    expect(places[0]).toHaveAttribute("aria-checked", "true");
    await user.click(places[2]!);
    await waitFor(() => expect(dayOf(code)).toBe("2"));
  });

  it("uno spostamento che non riesce torna indietro col messaggio della board", async () => {
    const user = userEvent.setup();
    renderRoute("/home?view=week", "p-marco");
    await row("AUD-3");
    failNext("setDay");
    await user.click(screen.getByRole("button", { name: "Actions for AUD-3" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^Wednesday/ }));
    expect(await screen.findByText("Couldn't move AUD-3. It's back where it was.")).toBeInTheDocument();
    await waitFor(() => expect(dayOf("AUD-3")).toBe("1"));
  });

  it("in italiano i giorni si raggiungono con «Sposta a», non «Sposta in»", async () => {
    setLanguage("it");
    try {
      const user = userEvent.setup();
      renderRoute("/home?view=week", "p-marco");
      await row("AUD-3");
      await user.click(screen.getByRole("button", { name: "Azioni per AUD-3" }));
      expect(within(screen.getByRole("menu")).getByRole("group", { name: "Sposta a" })).toBeInTheDocument();
    } finally {
      setLanguage("en");
    }
  });

  it("il reparto è scritto nella riga, non solo nel colore", async () => {
    renderRoute("/home?view=week", "p-marco");
    const aud3 = await row("AUD-3");
    const task = state.tasks.find((t) => t.code === "AUD-3")!;
    const dept = state.departments.find((d) => d.id === task.departmentId)!;
    expect(aud3).toHaveTextContent(dept.name);
  });

  it("una settimana passata è in sola lettura: niente «⋯»", async () => {
    const user = userEvent.setup();
    renderRoute("/home?view=week", "p-marco");
    await row("AUD-3");
    await user.click(screen.getByRole("button", { name: "Previous week" }));
    await row("AUD-9");
    expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
  });
});
