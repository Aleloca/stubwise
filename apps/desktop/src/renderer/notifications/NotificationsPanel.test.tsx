import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  alerts,
  chat,
  failNext,
  listNotifications,
  markAllNotificationsRead,
  markNotification,
  resetApi,
  setLatency,
} from "../data/api";
import { setSessionPersonId } from "../data/session";
import { now, state } from "../data/store";
import { DEPARTMENTS } from "../data/seed/departments";
import { PROJECTS } from "../data/seed/projects";
import { ViewerProvider } from "../data/viewer";
import { setLanguage } from "../i18n";
import { createAppRouter } from "../router";
import { ThemeProvider } from "../theme/ThemeProvider";
import { isCatalogKind } from "../domain/alerts/catalog";
import { renderRoute } from "../test/renderRoute";
import { tabOf } from "./time";

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ViewerProvider>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  setLatency(0);
  resetApi();
  window.localStorage.clear();
});

afterEach(() => {
  setLanguage("en");
});

/** I nomi della legenda dei reparti, in ordine. */
const legendItems = (legend: HTMLElement) =>
  [...legend.querySelectorAll("[data-dept-legend-item]")].map((el) => el.textContent);

const bell = () => screen.findByRole("button", { name: /^Notifications/ });

async function openPanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await bell());
  return screen.findByRole("dialog", { name: "Notifications" });
}

const byRecency = (list: Awaited<ReturnType<typeof listNotifications>>) =>
  [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

describe("pannello largo", () => {
  it("rientra dall'area sicura a destra (iPhone Pro Max in orizzontale)", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    expect(panel.className).toContain("right-[env(safe-area-inset-right)]");
    expect(panel.className).not.toMatch(/(^| )right-0( |$)/);
  });
});

describe("campanella", () => {
  it("mostra un punto e dice quante sono le non lette", async () => {
    renderAt("/home");
    const unread = (await listNotifications()).filter((n) => !n.read).length;
    expect(unread).toBeGreaterThan(0);
    const button = await screen.findByRole("button", { name: `Notifications, ${unread} unread` });
    // Punto d'inchiostro: il blu di `--focus` è solo per gli anelli di fuoco.
    expect(button.querySelector("[data-unread-dot]")).toHaveClass("bg-ink");
  });

  it("senza non lette niente punto e nome semplice", async () => {
    for (const n of await listNotifications()) await markNotification(n.id, { read: true });
    renderAt("/home");
    const button = await screen.findByRole("button", { name: "Notifications" });
    expect(button.querySelector("[data-unread-dot]")).toBeNull();
  });

  it("l'etichetta segue la lingua", async () => {
    setLanguage("it");
    renderAt("/home");
    expect(await screen.findByRole("button", { name: /^Notifiche, \d+ da leggere$/ })).toBeTruthy();
  });
});

describe("pannello", () => {
  it("elenca le non archiviate per data, dalla più recente", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    const all = byRecency(await listNotifications());
    const items = await within(panel).findAllByRole("listitem");
    expect(items).toHaveLength(all.length);
    expect(within(items[0]!).getByText(all[0]!.title)).toBeTruthy();
    expect(within(items.at(-1)!).getByText(all.at(-1)!.title)).toBeTruthy();
  });

  it("ogni riga parte dal codice del suo oggetto, col progetto accanto", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    const all = byRecency(await listNotifications());
    const items = await within(panel).findAllByRole("listitem");
    expect(items).toHaveLength(all.length);
    items.forEach((item, i) => {
      const n = all[i]!;
      const code = item.querySelector<HTMLElement>("[data-object-code]")!;
      expect(code.textContent).toBe(n.objectCode);
      // Il codice è il primo testo visibile della riga.
      const button = within(item).getAllByRole("button")[0]!;
      const firstText = [...button.querySelectorAll("span")].find(
        (el) => el.children.length === 0 && el.textContent && !el.classList.contains("sr-only"),
      );
      expect(firstText).toBe(code);
      const project = PROJECTS.find((p) => p.id === n.projectId);
      if (project) expect(item).toHaveTextContent(project.name);
    });
  });

  it("anche gli eventi senza progetto hanno un codice e la loro provenienza", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    const items = await within(panel).findAllByRole("listitem");
    const byCode = (code: string) =>
      items.find((i) => i.querySelector("[data-object-code]")?.textContent === code);
    expect(byCode("SEC-2")).toHaveTextContent("Account security");
    expect(byCode("SEC-1")).toHaveTextContent("Account security");
    for (const n of await listNotifications()) {
      if (n.projectId === null) expect(n.objectCode).toMatch(/^SEC-\d+$/);
    }
  });

  it("striscia di reparto (col nome accessibile) solo sulle notifiche di una task", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    const all = byRecency(await listNotifications());
    const items = await within(panel).findAllByRole("listitem");
    expect(all.some((n) => n.departmentId)).toBe(true);
    expect(all.some((n) => !n.departmentId)).toBe(true);
    items.forEach((item, i) => {
      const n = all[i]!;
      const strip = item.querySelector("[data-dept-strip]");
      const button = within(item).getAllByRole("button")[0]!;
      if (n.departmentId) {
        const dept = DEPARTMENTS.find((d) => d.id === n.departmentId)!;
        expect(strip).toHaveAttribute("data-dept-strip", dept.id);
        expect(strip).toHaveAttribute("aria-hidden", "true");
        expect(button).toHaveAccessibleName(new RegExp("Department: " + dept.name));
        expect(button).toHaveAttribute("title", "Department: " + dept.name);
      } else {
        expect(strip).toBeNull();
        expect(button).not.toHaveAccessibleName(/Department:/);
        expect(button).not.toHaveAttribute("title");
      }
    });
  });

  it("righe compatte: le azioni non riservano spazio, il testo arriva a due righe", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    const item = (await within(panel).findAllByRole("listitem"))[0]!;
    expect(item.querySelector("[data-notification-actions]")).toHaveClass("absolute");
    expect(within(item).getByRole("button", { name: "Archive" })).toBeInTheDocument();
    expect(item.querySelector(".line-clamp-2")).not.toBeNull();
    expect(item.querySelector("[data-unread-dot]")).toHaveClass("bg-ink");
  });

  it("il piede ha la legenda dei soli reparti presenti nella scheda mostrata", async () => {
    renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    await within(panel).findAllByRole("listitem");
    const shown = (await listNotifications()).filter((x) => !x.archived);
    const expected = DEPARTMENTS.filter((d) => shown.some((x) => x.departmentId === d.id)).map(
      (d) => d.name,
    );
    const legend = within(panel).getByRole("group", { name: "Departments" });
    expect(legendItems(legend)).toEqual(expected);
    expect(legend).toHaveClass("text-xs");
    // Nessun nome tagliato: nei 400 px del pannello la legenda va a capo fra un reparto e l'altro.
    for (const el of legend.querySelectorAll("[data-dept-legend-item]")) {
      expect(el).toHaveClass("whitespace-nowrap");
    }
    // Archiviata una sola notifica di task, la scheda Archived ne mostra solo il reparto.
    const task = byRecency(shown).find((x) => x.departmentId)!;
    const row = within(panel)
      .getAllByRole("listitem")
      .find((li) => li.querySelector("[data-object-code]")?.textContent === task.objectCode)!;
    await user.click(within(row).getByRole("button", { name: "Archive" }));
    await user.click(within(panel).getByRole("tab", { name: /^Archived/ }));
    await waitFor(() =>
      expect(legendItems(within(panel).getByRole("group", { name: "Departments" }))).toEqual([
        DEPARTMENTS.find((d) => d.id === task.departmentId)!.name,
      ]),
    );
  });

  it("senza notifiche di task la legenda non c'è", async () => {
    for (const x of await listNotifications()) {
      if (x.departmentId) await markNotification(x.id, { archived: true });
    }
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    await within(panel).findAllByRole("listitem");
    expect(within(panel).queryByRole("group", { name: "Departments" })).toBeNull();
  });

  it("il titolo del pannello non è in maiuscoletto spaziato", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    const title = within(panel).getByRole("heading", { level: 2, name: "Notifications" });
    expect(title).not.toHaveClass("heading-group");
  });

  it("segna le non lette con un testo per i lettori di schermo", async () => {
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    expect((await within(panel).findAllByText("Unread")).length).toBeGreaterThan(0);
  });

  it("Archive sposta la notifica nella scheda Archived", async () => {
    renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const total = (await listNotifications()).length;
    const item = (await within(panel).findAllByRole("listitem"))[0]!;
    await user.click(within(item).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(total - 1));
    await user.click(within(panel).getByRole("tab", { name: /^Archived/ }));
    expect(await within(panel).findAllByRole("listitem")).toHaveLength(1);
  });

  it("Snooze → Tomorrow la sposta in Snoozed, con la data", async () => {
    renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const first = byRecency(await listNotifications())[0]!;
    const item = (await within(panel).findAllByRole("listitem"))[0]!;
    await user.click(within(item).getByRole("button", { name: "Snooze" }));
    await user.click(within(item).getByRole("menuitem", { name: "Tomorrow" }));
    await waitFor(async () =>
      expect((await listNotifications()).find((n) => n.id === first.id)!.snoozedUntil).toBe(
        "2026-10-24T09:00:00Z",
      ),
    );
    await user.click(within(panel).getByRole("tab", { name: /^Snoozed/ }));
    const snoozed = await within(panel).findAllByRole("listitem");
    expect(snoozed).toHaveLength(1);
    expect(snoozed[0]!.textContent).toMatch(/Until Oct 24/);
  });

  it("clic su una notifica naviga al suo link e la segna letta", async () => {
    const router = renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const sorted = byRecency(await listNotifications());
    const target = sorted.find((n) => !n.read && n.link.startsWith("#/p/"))!;
    const items = await within(panel).findAllByRole("listitem");
    const row = items[sorted.indexOf(target)]!;
    await user.click(within(row).getByRole("button", { name: new RegExp(target.title) }));
    await waitFor(() => expect(router.state.location.pathname).toContain(target.link.slice(1)));
    await waitFor(async () =>
      expect((await listNotifications()).find((n) => n.id === target.id)!.read).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull());
  });

  it("Mark as read toglie il segno senza navigare", async () => {
    const router = renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const before = (await within(panel).findAllByText("Unread")).length;
    const item = within(panel).getAllByText("Unread")[0]!.closest("li")!;
    await user.click(within(item).getByRole("button", { name: "Mark as read" }));
    await waitFor(() => expect(within(panel).getAllByText("Unread")).toHaveLength(before - 1));
    expect(router.state.location.pathname).toBe("/home");
  });

  it("area 9: «Mark as unread» dal «⋯» di una letta rimette il segno, senza navigare", async () => {
    const router = renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const before = (await within(panel).findAllByText("Unread")).length;
    const item = within(panel).getAllByText("Unread")[0]!.closest("li")!;
    await user.click(within(item).getByRole("button", { name: "Mark as read" }));
    await waitFor(() => expect(within(panel).queryAllByText("Unread")).toHaveLength(before - 1));
    // Una letta ha il «⋯» con «Mark as unread»; una non letta no.
    await user.click(within(item).getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Mark as unread" }));
    await waitFor(() => expect(within(panel).getAllByText("Unread")).toHaveLength(before));
    expect(within(item).queryByRole("menuitem", { name: "Mark as unread" })).toBeNull();
    expect(router.state.location.pathname).toBe("/home");
  });

  it("Esc chiude il pannello e il fuoco torna alla campanella", async () => {
    renderAt("/home");
    const user = userEvent.setup();
    const button = await bell();
    button.focus();
    await user.click(button);
    await screen.findByRole("dialog", { name: "Notifications" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Notifications/ }));
  });

  it("Esc chiude il pannello anche con il fuoco fuori dal pannello", async () => {
    renderAt("/home");
    const user = userEvent.setup();
    await openPanel(user);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.body).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull());
  });

  it("Esc nel menu del rinvio chiude solo il menu, non il pannello", async () => {
    renderAt("/home");
    const user = userEvent.setup();
    const panel = await openPanel(user);
    const item = (await within(panel).findAllByRole("listitem"))[0]!;
    await user.click(within(item).getByRole("button", { name: "Snooze" }));
    const menuItem = within(item).getByRole("menuitem", { name: "Tomorrow" });
    menuItem.focus();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(within(item).queryByRole("menuitem", { name: "Tomorrow" })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "Notifications" })).toBeInTheDocument();
  });

  it("stato vuoto: You're all caught up", async () => {
    for (const n of await listNotifications()) await markNotification(n.id, { archived: true });
    renderAt("/home");
    const panel = await openPanel(userEvent.setup());
    expect(await within(panel).findByText("You're all caught up")).toBeTruthy();
  });

  it("errore di caricamento con Try again che ricarica", async () => {
    renderAt("/home");
    await bell();
    failNext("listNotifications");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("stubwise:notifications"));
    });
    const panel = await screen.findByRole("dialog", { name: "Notifications" });
    const retry = await within(panel).findByRole("button", { name: "Try again" });
    await userEvent.setup().click(retry);
    expect(await within(panel).findAllByRole("listitem")).not.toHaveLength(0);
  });
});

// Task 8: una menzione diretta della Chat nelle notifiche. Si apre sul
// messaggio (nel thread, se è una risposta), dopo averlo riletto: se nel
// frattempo non c'è più, un avviso e nessun testo (R-G5).
describe("«Mark all as read»", () => {
  it("segna lette tutte le mie, il contatore della campanella va a zero SUBITO, e il bottone si spegne", async () => {
    const user = userEvent.setup();
    renderAt("/home");
    const unread = (await listNotifications()).filter((n) => !n.read && tabOf(n) === "new").length;
    expect(unread).toBeGreaterThan(0);
    const panel = await openPanel(user);
    const button = within(panel).getByRole("button", { name: "Mark all as read" });
    expect(button).toBeEnabled();

    // Con la latenza il contatore cambia PRIMA che la chiamata finisca (ottimistico).
    setLatency(400);
    await user.click(button);
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Mark all as read" })).toBeDisabled();

    // Poi il livello dati le ha segnate davvero.
    setLatency(0);
    await waitFor(async () => expect((await listNotifications()).filter((n) => !n.read)).toEqual([]), {
      timeout: 2_000,
    });
  });

  it("non tocca archiviate e rinviate, e non segna quelle di un altro", async () => {
    setSessionPersonId("p-marco");
    const marcoUnread = (await listNotifications()).filter((x) => !x.read).map((x) => x.id);
    expect(marcoUnread.length).toBeGreaterThan(0);
    setSessionPersonId("p-giulia");
    const mine = await listNotifications();
    expect(mine.some((x) => !x.read)).toBe(true);
    await markAllNotificationsRead();
    const after = await listNotifications();
    expect(after.map((x) => [x.id, tabOf(x)])).toEqual(mine.map((x) => [x.id, tabOf(x)]));
    expect(after.every((x) => x.read)).toBe(true);
    // Le stesse notifiche, per Marco, restano non lette: «letta» è di chi la legge.
    setSessionPersonId("p-marco");
    expect((await listNotifications()).filter((x) => !x.read).map((x) => x.id)).toEqual(marcoUnread);
  });

  it("se la chiamata fallisce il contatore torna com'era e un avviso lo dice", async () => {
    const user = userEvent.setup();
    renderAt("/home");
    const unread = (await listNotifications()).filter((n) => !n.read && tabOf(n) === "new").length;
    const panel = await openPanel(user);
    failNext("markAllNotificationsRead");
    await user.click(within(panel).getByRole("button", { name: "Mark all as read" }));
    expect(await screen.findByText("Couldn't mark them as read. Nothing changed.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: `Notifications, ${unread} unread` })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Mark all as read" })).toBeEnabled();
  });

  it("spento quando non c'è niente da leggere", async () => {
    await markAllNotificationsRead();
    const user = userEvent.setup();
    renderAt("/home");
    const panel = await openPanel(user);
    expect(within(panel).getByRole("button", { name: "Mark all as read" })).toBeDisabled();
  });

  it("in italiano", async () => {
    setLanguage("it");
    const user = userEvent.setup();
    renderAt("/home");
    await user.click(await screen.findByRole("button", { name: /^Notifiche/ }));
    expect(await screen.findByRole("button", { name: "Segna tutte come lette" })).toBeTruthy();
  });
});

describe("menzioni della Chat", () => {
  const TEXT = "@Giulia Ferri the desktop build is red";

  async function marcoMentionsGiulia(threadOf?: string) {
    setSessionPersonId("p-marco");
    const m = await chat.sendMessage("ch-stw-desktop", { text: TEXT, threadOf });
    setSessionPersonId("p-giulia");
    return m;
  }

  it("aprirla porta al messaggio nel canale", async () => {
    const m = await marcoMentionsGiulia();
    const user = userEvent.setup();
    const router = renderAt("/home");
    const panel = await openPanel(user);
    const item = await within(panel).findByText("Marco Bellini mentioned you in STW · desktop-app");
    expect(within(panel).getByText(TEXT)).toBeInTheDocument();
    await user.click(item);
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/ch-stw-desktop"));
    expect(router.state.location.search).toMatchObject({ message: m.id });
  });

  it("una risposta in un thread apre il thread sul messaggio", async () => {
    setSessionPersonId("p-giulia");
    const root = await chat.sendMessage("ch-stw-desktop", { text: "Build status?" });
    const m = await marcoMentionsGiulia(root.id);
    const user = userEvent.setup();
    const router = renderAt("/home");
    const panel = await openPanel(user);
    await user.click(
      await within(panel).findByText("Marco Bellini mentioned you in STW · desktop-app"),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/ch-stw-desktop"));
    expect(router.state.location.search).toMatchObject({ thread: root.id, message: m.id });
  });

  it("un messaggio sparito nel frattempo: avviso, si resta qui", async () => {
    const m = await marcoMentionsGiulia();
    const user = userEvent.setup();
    const router = renderAt("/home");
    const panel = await openPanel(user);
    const item = await within(panel).findByText("Marco Bellini mentioned you in STW · desktop-app");
    // Eliminato senza che la lista lo sappia ancora (una lettura vecchia).
    const stored = state.chatMessages.find((x) => x.id === m.id)!;
    stored.deletedAt = now();
    stored.deletedById = "p-marco";
    stored.text = "";
    await user.click(item);
    expect(await screen.findByText("This message is no longer available")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/home");
  });

  it("chi non legge il canale non la riceve", async () => {
    setSessionPersonId("p-laura");
    await chat.sendMessage("ch-aud-pricing", { text: "@Giulia Ferri do you agree on 15%?" });
    setSessionPersonId("p-giulia");
    const user = userEvent.setup();
    renderAt("/home");
    const panel = await openPanel(user);
    await within(panel).findAllByRole("listitem");
    expect(within(panel).queryByText(/15%/)).toBeNull();
    expect(within(panel).queryByText(/Laura Costa mentioned you/)).toBeNull();
  });
});

describe("«Don't alert me about this in <progetto>» (area 8a)", () => {
  /** Un avviso nel pannello di Laura. */
  const itemOf = (panel: HTMLElement, id: string) =>
    panel.querySelector<HTMLElement>(`[data-notification="${id}"]`)!;
  const alertsRow = async (type: string) => {
    setSessionPersonId("p-laura");
    return (await alerts.subscriptionRows())
      .find((p) => p.code === "AUD")!
      .rows.find((r) => r.type === type)!;
  };

  it("spegne il tipo per il futuro, l'avviso resta; «Undo» lo riaccende", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-laura");
    const panel = await openPanel(user);
    const item = await waitFor(() => itemOf(panel, "n-a8-4"));
    expect(item).toHaveTextContent("New release");
    await user.click(within(item).getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Don't alert me about this in AUD" }));
    expect(
      await screen.findByText("You won't get “Release merged” alerts from AUD anymore."),
    ).toBeVisible();
    expect(await alertsRow("release.merged")).toMatchObject({ app: false, state: "off" });
    // L'avviso cliccato resta dov'è, non letto come prima.
    expect(itemOf(panel, "n-a8-4")).toBeInTheDocument();
    expect(within(itemOf(panel, "n-a8-4")).getByText("Unread")).toBeInTheDocument();

    // Già spento: il menu lo dice e offre di riaccendere.
    await user.click(within(itemOf(panel, "n-a8-4")).getByRole("button", { name: "More actions" }));
    expect(
      await screen.findByRole("menuitem", { name: "Alerts like this are off in AUD" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("menuitem", { name: /Don't alert me/ })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(async () =>
      expect(await alertsRow("release.merged")).toMatchObject({ app: true, state: "on" }),
    );
  });

  it("un «Undo» che fallisce lo dice con un toast d'errore", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-laura");
    const panel = await openPanel(user);
    const item = await waitFor(() => itemOf(panel, "n-a8-4"));
    await user.click(within(item).getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Don't alert me about this in AUD" }));
    await screen.findByText("You won't get “Release merged” alerts from AUD anymore.");
    failNext("alerts.undo");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Couldn't undo the change in AUD.")).toBeVisible();
    expect(await alertsRow("release.merged")).toMatchObject({ state: "off" });
  });

  it("«Turn back on» riaccende il tipo dal pannello", async () => {
    setSessionPersonId("p-laura");
    await alerts.setSubscription("prj-aud", "release.merged", { app: false });
    const user = userEvent.setup();
    renderRoute("/home", "p-laura");
    const panel = await openPanel(user);
    const item = await waitFor(() => itemOf(panel, "n-a8-4"));
    await user.click(within(item).getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Turn back on" }));
    expect(await screen.findByText("“Release merged” alerts from AUD are back on.")).toBeVisible();
    expect(await alertsRow("release.merged")).toMatchObject({ app: true, state: "on" });
  });

  it("obbligatorio: la ragione è scritta sotto il corpo, e nel menu non si spegne", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-laura");
    const panel = await openPanel(user);
    const item = await waitFor(() => itemOf(panel, "n-a8-5"));
    expect(item).toHaveTextContent("You get this because you did the merge");
    await user.click(within(item).getByRole("button", { name: "More actions" }));
    const menu = await screen.findByRole("menu", { name: "More actions" });
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
      "Alert settings for AUD",
    ]);
    // «Alert settings for AUD» apre la pagina col gruppo di AUD e chiude il pannello.
    await user.click(within(menu).getByRole("menuitem", { name: "Alert settings for AUD" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/preferences/notifications"));
    expect(router.state.location.search).toMatchObject({ project: "AUD" });
    expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull();
  });

  it("obbligatorio: un'altra ragione, scritta sotto il corpo (l'autore della PR)", async () => {
    // Era «segui la conversazione» su Support, uscita con l'area 8, F3: la
    // stessa prova su un'altra ragione del seme, le card della PR di Marco.
    const user = userEvent.setup();
    renderRoute("/home", "p-marco");
    const panel = await openPanel(user);
    const reasons = await within(panel).findAllByText("You get this because you opened this PR");
    expect(reasons.length).toBeGreaterThan(0);
    for (const r of reasons) expect(r).toBeVisible();
  });

  it("fuori dal catalogo (decisioni, menzioni, sicurezza) nessuna voce d'avviso: non letta niente «⋯», letta solo «Mark as unread»", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-laura");
    const panel = await openPanel(user);
    await waitFor(() => expect(itemOf(panel, "n-a8-4")).toBeInTheDocument());
    setSessionPersonId("p-laura");
    const outside = (await listNotifications()).filter(
      (n) => !isCatalogKind(n.kind) && tabOf(n) === "new",
    );
    expect(outside.length).toBeGreaterThan(0);
    for (const n of outside) {
      const more = within(itemOf(panel, n.id)).queryByRole("button", { name: "More actions" });
      if (!n.read) {
        expect(more).toBeNull();
        continue;
      }
      // Area 9 (decisione del maintainer): una letta ha il «⋯», ma solo con «Mark as unread».
      await user.click(more!);
      const items = (await screen.findAllByRole("menuitem")).map((i) => i.textContent);
      expect(items).toEqual(["Mark as unread"]);
      // Esc chiuderebbe anche il pannello: si richiude dal «⋯».
      await user.click(more!);
    }
  });
});
