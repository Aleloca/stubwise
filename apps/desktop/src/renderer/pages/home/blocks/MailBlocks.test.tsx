import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as api from "../../../data/api";
import { CALENDAR_CASES } from "../../../data/seed/calendar/events";
import { EV_AUD_REVIEW_YESTERDAY, MAIL_CASES } from "../../../data/seed/mail";
import { setSessionPersonId } from "../../../data/session";
import { now, state } from "../../../data/store";
import { VIEW_AS_PERSONAS, grantProjectRole, viewerFor } from "../../../data/viewer";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";
import { formatDateTime } from "../../../notifications/time";
import { clearPendingAnswers, setUndoWindow } from "../pendingAnswers";
import { BLOCKS, CATALOG_KINDS } from "./registry";

// Posta e Calendario nella Home (area 6, Task 11): i blocchi «Upcoming» e
// «Important email», le proposte della posta in «Decide» e la privacy
// (Review Focus 1): un admin e un collega dello stesso progetto che non è
// destinatario non vedono NULLA della posta degli altri — come se non
// esistesse. Giulia è destinataria della condivisa di AUD (con Matteo, Laura
// in cc); Roberta è admin; Alessia è in AUD ma in nessuna email.

const SHARED_THREAD = "th-aud-billing-vat";
const SHARED_SUBJECT = "Billing export: we need the VAT number column by Monday";
const SHARED_PROPOSAL = "mp-aud-billing-vat";

const MEETING_PROPOSAL = "mp-aud-weekly-review";

const block = (name: string) => screen.findByRole("region", { name });
/** La voce di una proposta in «Decide», quando c'è. */
async function mailItem(id: string): Promise<HTMLElement> {
  const decide = await block("Decide");
  return waitFor(() => {
    // Oltre le prime 5 voci, «Show N more» espande sul posto.
    const more = within(decide).queryByRole("button", { name: /^Show \d+ more$/ });
    if (more) fireEvent.click(more);
    const el = decide.querySelector<HTMLElement>(`[data-mail-decision="${id}"]`);
    if (!el) throw new Error(`no proposal ${id} yet`);
    return el;
  });
}
const pathname = (router: ReturnType<typeof renderRoute>) => router.state.location.pathname;
const searchOf = (router: ReturnType<typeof renderRoute>) =>
  router.state.matches.at(-1)!.search as Record<string, unknown>;

/** Un account Google collegato per chi non ce l'ha: i blocchi leggono, non chiedono di collegare. */
function connect(personId: string) {
  state.googleAccounts.push({
    personId,
    email: `${personId}@example.com`,
    status: "connected",
    since: now(),
  });
}

/** Tutti gli oggetti delle email del seme: nessuno deve comparire a chi non le vede. */
const allSubjects = () => [...new Set(state.mailMessages.map((m) => m.subject))];

beforeEach(() => {
  api.setLatency(0);
  api.resetApi();
  setUndoWindow(0);
});

afterEach(() => {
  clearPendingAnswers();
  clearToasts();
  setUndoWindow(null);
});

describe("Home: catalogo e Home nuove", () => {
  it("i due blocchi sono nel catalogo per tutti, senza permessi", () => {
    expect(CATALOG_KINDS).toEqual(expect.arrayContaining(["upcomingEvents", "importantMail"]));
    for (const persona of VIEW_AS_PERSONAS) {
      const viewer = viewerFor(persona.personId);
      expect(BLOCKS.upcomingEvents.available(viewer)).toBe(true);
      expect(BLOCKS.importantMail.available(viewer)).toBe(true);
    }
  });

  it("una Home nuova: Decide → My week → Upcoming → Important email, poi il reparto", async () => {
    renderRoute("/home", "p-giulia");
    await block("Decide");
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    // «New requests» subito dopo Decide per chi può trasformarle (1° dic 2026).
    expect(titles.slice(0, 6)).toEqual([
      "Decide",
      "New requests",
      "My week",
      "Upcoming",
      "Important email",
      "My tasks",
    ]);
  });

  it("una Home già personalizzata non cambia (Marco)", async () => {
    renderRoute("/home", "p-marco");
    await block("Decide");
    expect(screen.queryByRole("region", { name: "Upcoming" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Important email" })).toBeNull();
  });
});

describe("Home: «Important email»", () => {
  it("le alte non lette di chi guarda, con mittente, oggetto, progetto, scadenza; aprire una la toglie", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    const region = await block("Important email");
    const row = await waitFor(() => {
      const el = region.querySelector<HTMLElement>(`[data-important-mail="${SHARED_THREAD}"]`);
      if (!el) throw new Error("no row yet");
      return el;
    });
    expect(row).toHaveTextContent("Sofia Marchetti");
    expect(row).toHaveTextContent(SHARED_SUBJECT);
    expect(row).toHaveTextContent("AUD");
    const link = within(row).getByRole("link");
    // Il nome accessibile dice tutto a parole, importanza compresa.
    expect(link).toHaveAccessibleName(
      /^Unread · High importance · Sofia Marchetti · Billing export.* · AUD Audin 2.0 · Due Oct 26/,
    );
    expect(within(region).getByRole("link", { name: "Open Mail" })).toBeInTheDocument();

    await user.click(link);
    await waitFor(() => expect(pathname(router)).toBe(`/mail/${SHARED_THREAD}`));
    // La Posta la segna letta (dopo la permanenza): al ritorno la riga non c'è più.
    await waitFor(
      () =>
        expect(
          state.mailMessages.find((m) => m.id === MAIL_CASES.shared)!.readByPersonIds,
        ).toContain("p-giulia"),
      { timeout: 4000 },
    );
    act(() => router.history.push("/home"));
    const again = await block("Important email");
    await waitFor(() => expect(again.querySelectorAll("[data-important-mail]")).toHaveLength(1));
    expect(again.querySelector(`[data-important-mail="${SHARED_THREAD}"]`)).toBeNull();
  });

  it("senza account Google il blocco c'è e lo dice, con «Connect»", async () => {
    renderRoute("/home", "p-alessia");
    const region = await block("Important email");
    expect(
      await within(region).findByText("Connect your Google account to see important email here"),
    ).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  it("collegamento scaduto: le righe restano, con «Connection expired · Reconnect»", async () => {
    renderRoute("/home", "p-laura");
    const region = await block("Important email");
    expect(await within(region).findByText(/Connection expired/)).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
  });
});

describe("Home: «Upcoming»", () => {
  it("da adesso a fine di domani, in TODAY, il «tutto il giorno» in testa; clic → Calendario sul giorno con l'evento", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    const region = await block("Upcoming");
    const today = await within(region).findByRole("group", { name: "Today" });
    const ids = [...today.querySelectorAll("[data-upcoming-event]")].map((el) =>
      el.getAttribute("data-upcoming-event"),
    );
    // Finito alle 12:00 (adesso): fuori. Il «tutto il giorno» prima degli eventi con orario.
    expect(ids).not.toContain(CALENDAR_CASES.goLive);
    expect(ids[0]).toBe(CALENDAR_CASES.pressDay);
    expect(ids).toEqual(expect.arrayContaining([CALENDAR_CASES.lunch, CALENDAR_CASES.invite]));
    // L'invito senza risposta lo dice a parole; il progetto con la scheda ha il segno.
    const invite = today.querySelector<HTMLElement>(
      `[data-upcoming-event="${CALENDAR_CASES.invite}"]`,
    )!;
    expect(invite).toHaveTextContent("Not answered");
    const review = today.querySelector<HTMLElement>(
      `[data-upcoming-event="${CALENDAR_CASES.visualsReview}"]`,
    )!;
    expect(within(review).getByRole("link")).toHaveAccessibleName(/MKX/);

    await user.click(
      within(
        today.querySelector<HTMLElement>(`[data-upcoming-event="${CALENDAR_CASES.lunch}"]`)!,
      ).getByRole("link"),
    );
    await waitFor(() => expect(pathname(router)).toBe("/calendar"));
    expect(searchOf(router)).toMatchObject({
      view: "day",
      date: "2026-10-23",
      event: CALENDAR_CASES.lunch,
    });
  });

  it("un evento rifiutato non c'è", async () => {
    const lunch = state.calendarEvents.find((e) => e.id === CALENDAR_CASES.visualsReview)!;
    lunch.attendees.find((a) => a.personId === "p-giulia")!.response = "declined";
    renderRoute("/home", "p-giulia");
    const region = await block("Upcoming");
    await within(region).findByRole("group", { name: "Today" });
    expect(
      region.querySelector(`[data-upcoming-event="${CALENDAR_CASES.visualsReview}"]`),
    ).toBeNull();
  });
});

describe("Home: proposte della posta in «Decide»", () => {
  it("5 dic 2026: nella Home il menu di «Another project…» non sta dentro il blocco «Decide» (portal: niente overflow che lo taglia)", async () => {
    renderRoute("/home", "p-giulia");
    const decide = await block("Decide");
    const more = within(decide).queryByRole("button", { name: /^Show \d+ more/ });
    if (more) fireEvent.click(more);
    const item = await waitFor(() => {
      const el = decide.querySelector<HTMLElement>('[data-mail-decision="mp-video-testimonials"]');
      if (!el) throw new Error("no proposal yet");
      return el;
    });
    const user = userEvent.setup();
    await user.click(within(item).getByRole("button", { name: "Another project…" }));
    const menu = await screen.findByRole("menu", { name: "Another project…" });
    expect(decide.contains(menu)).toBe(false);
    expect(within(menu).getByRole("searchbox", { name: "Search projects" })).toHaveFocus();
    // Esc lo chiude e rende il fuoco al bottone.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "Another project…" })).toBeNull();
    expect(within(item).getByRole("button", { name: "Another project…" })).toHaveFocus();
  });

  it("4 dic 2026: la «Which project?» del CALENDARIO sceglie solo fra i candidati, senza «Another project…»", async () => {
    const cal = state.mailProposals.find(
      (p) => p.source === "calendar" && p.sourceId === CALENDAR_CASES.chooseDeadline,
    )!;
    const candidates = (cal.actions[0]!.args.projectIds as string[]) ?? [];
    // C'è un progetto che Matteo vede fuori dai candidati: senza la regola, il menu ci sarebbe.
    expect(state.projects.some((p) => p.memberIds.includes("p-matteo") && !candidates.includes(p.id))).toBe(true);
    renderRoute("/home", "p-matteo");
    const decide = await block("Decide");
    // Oltre le prime voci del blocco: «Show N more».
    fireEvent.click(await within(decide).findByRole("button", { name: /^Show \d+ more/ }));
    const item = await waitFor(() => {
      const el = decide.querySelector<HTMLElement>(`[data-mail-decision="${cal.id}"]`);
      if (!el) throw new Error("no proposal yet");
      return el;
    });
    expect(within(item).getByRole("button", { name: "Nothing to do" })).toBeInTheDocument();
    expect(within(item).queryByRole("button", { name: "Another project…" })).toBeNull();
  });

  it("Giulia ha la condivisa con l'origine; conferma sul posto con «Undo», nasce una sola task", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const decide = await block("Decide");
    const item = await waitFor(() => {
      const el = decide.querySelector<HTMLElement>(`[data-mail-decision="${SHARED_PROPOSAL}"]`);
      if (!el) throw new Error("no proposal yet");
      return el;
    });
    expect(item).toHaveTextContent(`From an email · Sofia Marchetti · ${SHARED_SUBJECT}`);
    expect(within(item).getByRole("link", { name: "Open email" })).toHaveAttribute(
      "href",
      expect.stringContaining(`/mail/${SHARED_THREAD}`),
    );
    const tasksBefore = state.tasks.length;
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Confirmed for AUD")).toBeInTheDocument();
    await waitFor(() =>
      expect(state.mailProposals.find((p) => p.id === SHARED_PROPOSAL)!.status).toBe("confirmed"),
    );
    expect(state.tasks.length).toBe(tasksBefore + 1);
    await waitFor(() =>
      expect(decide.querySelector(`[data-mail-decision="${SHARED_PROPOSAL}"]`)).toBeNull(),
    );
  });

  it("«Undo» entro la finestra: la conferma non parte e la proposta torna", async () => {
    setUndoWindow(60_000);
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const decide = await block("Decide");
    const item = await waitFor(() => {
      const el = decide.querySelector<HTMLElement>(`[data-mail-decision="${SHARED_PROPOSAL}"]`);
      if (!el) throw new Error("no proposal yet");
      return el;
    });
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(state.mailProposals.find((p) => p.id === SHARED_PROPOSAL)!.status).toBe("open");
    await waitFor(() =>
      expect(
        decide.querySelector(`[data-mail-decision="${SHARED_PROPOSAL}"]`)!.closest("li"),
      ).not.toHaveAttribute("data-closed"),
    );
  });

  it("decisa da un altro: sparisce da «Decide» di tutti gli altri destinatari", async () => {
    // Prima c'è, per Giulia e per Laura (in cc).
    for (const personId of ["p-giulia", "p-laura"]) {
      setSessionPersonId(personId);
      expect((await api.mail.listMailDecisions()).map((v) => v.proposal.id)).toContain(
        SHARED_PROPOSAL,
      );
    }
    setSessionPersonId("p-matteo");
    await api.mail.confirmMailProposal(SHARED_PROPOSAL, {});
    for (const personId of ["p-giulia", "p-laura"]) {
      renderRoute("/home", personId);
      const region = await block("Decide");
      // Le altre voci ci sono (il blocco è pronto), la proposta decisa no.
      await waitFor(() => expect(region.querySelector("ul")).not.toBeNull());
      expect(region.querySelector(`[data-mail-decision="${SHARED_PROPOSAL}"]`)).toBeNull();
      cleanup();
    }
  });

  it("la seconda decisione: «Already confirmed by Matteo Conti» col link alla task nata, nulla due volte", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    setSessionPersonId("p-matteo");
    const outcome = await api.mail.confirmMailProposal(SHARED_PROPOSAL, {});
    const born = (outcome as { resultCodes: string[] }).resultCodes[0]!;
    setSessionPersonId("p-giulia");
    const tasksAfterMatteo = state.tasks.length;
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("Already confirmed by Matteo Conti. Nothing was created twice."),
    ).toBeInTheDocument();
    expect(state.tasks.length).toBe(tasksAfterMatteo);
    await user.click(screen.getByRole("button", { name: `Open ${born}` }));
    await waitFor(() => expect(searchOf(router)).toMatchObject({ task: born }));
  });

  it("chiusa da sola da una mail mentre «Decide» era aperto: lo dice senza persona, nulla due volte", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    setSessionPersonId("p-matteo");
    await api.mail.alreadyDoneMailProposal(SHARED_PROPOSAL, {});
    setSessionPersonId("p-giulia");
    const p = state.mailProposals.find((x) => x.id === SHARED_PROPOSAL)!;
    Object.assign(p, { closedByMessage: true, decidedById: null });
    const before = state.tasks.length;
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("Already closed on its own: an email says it's done. Nothing was created twice."),
    ).toBeInTheDocument();
    expect(state.tasks.length).toBe(before);
  });

  it("già ignorata da un altro: «Already ignored by …», senza link", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    setSessionPersonId("p-laura");
    await api.mail.ignoreMailProposal(SHARED_PROPOSAL);
    setSessionPersonId("p-giulia");
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("Already ignored by Laura Costa. Nothing was created."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Open [A-Z]+-\d+$/ })).toBeNull();
  });

  it("una conferma non eseguita (tutto o niente) lo dice, col link all'email in Posta", async () => {
    // Un titolo vuoto: la mutazione la rifiuta a metà, la proposta finisce `failed`.
    const p = state.mailProposals.find((x) => x.id === SHARED_PROPOSAL)!;
    p.actions[0]!.args.title = "  ";
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    const tasksBefore = state.tasks.length;
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    expect(
      await screen.findByText("The proposal for AUD couldn't be completed. Nothing was changed."),
    ).toBeInTheDocument();
    expect(p.status).toBe("failed");
    expect(state.tasks.length).toBe(tasksBefore);
    await user.click(screen.getByRole("button", { name: "Open email" }));
    await waitFor(() => expect(pathname(router)).toBe(`/mail/${SHARED_THREAD}`));
  });

  it("densità di blocco: la prima azione per intero, «+3 more» espande sul posto", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const item = await mailItem(MEETING_PROPOSAL);
    expect(item).toHaveTextContent(/From the meeting Weekly review with Audin/);
    expect(item.querySelectorAll("[data-action-row]")).toHaveLength(1);
    await user.click(within(item).getByRole("button", { name: "+3 more" }));
    expect(item.querySelectorAll("[data-action-row]")).toHaveLength(4);
    expect(within(item).queryByRole("button", { name: "+3 more" })).toBeNull();
    // L'estratto è sempre aperto in «Decide».
    expect(
      within(item).getByRole("button", { name: "Hide what Stubwise read" }),
    ).toBeInTheDocument();
  });

  it("cambiare persona nella finestra dell'«Undo»: la conferma parte a nome di Giulia", async () => {
    setUndoWindow(60_000);
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    await user.click(within(item).getByRole("button", { name: "Confirm" }));
    expect(state.mailProposals.find((x) => x.id === SHARED_PROPOSAL)!.status).toBe("open");
    await user.click(screen.getByRole("button", { name: "Profile and settings" }));
    await user.click(await screen.findByRole("radio", { name: /Marco Bellini/ }));
    await waitFor(() =>
      expect(state.mailProposals.find((x) => x.id === SHARED_PROPOSAL)).toMatchObject({
        status: "confirmed",
        decidedById: "p-giulia",
      }),
    );
    await block("Decide");
    expect(screen.queryByText(/It's back in Decide|couldn't be completed/)).toBeNull();
  });

  it("decisa da un altro mentre «Decide» è aperto: sparisce alla prima rilettura", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const decide = await block("Decide");
    await mailItem(SHARED_PROPOSAL);
    setSessionPersonId("p-matteo");
    await api.mail.confirmMailProposal(SHARED_PROPOSAL, {});
    setSessionPersonId("p-giulia");
    // Ancora lì: nessuno ha riletto. Giulia ignora un'altra proposta: la
    // decisione rilegge «Decide», e quella condivisa se ne va.
    expect(decide.querySelector(`[data-mail-decision="${SHARED_PROPOSAL}"]`)).not.toBeNull();
    const other = await mailItem("mp-stw-copy-freeze");
    await user.click(within(other).getByRole("button", { name: "Ignore" }));
    await waitFor(() =>
      expect(decide.querySelector(`[data-mail-decision="${SHARED_PROPOSAL}"]`)).toBeNull(),
    );
  });
});

describe("Decide: «Sembra fatta · rilascio» sulla card della proposta (proposte superate, parte C)", () => {
  it("la proposta che un rilascio sembra aver risolto lo dice sotto l'intestazione, col link al rilascio; nessun bottone nuovo", async () => {
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    const line = item.querySelector<HTMLElement>("[data-seems-done]");
    expect(line).not.toBeNull();
    expect(line).toHaveTextContent("Seems done · release AUD-V3");
    expect(within(line!).getByRole("link", { name: "AUD-V3" })).toHaveAttribute("href", "/p/AUD/releases/AUD-V3");
    expect(within(line!).queryByRole("button")).toBeNull();
  });

  it("una proposta senza un rilascio che la risolve non ha la riga", async () => {
    renderRoute("/home", "p-giulia");
    await mailItem(SHARED_PROPOSAL);
    const p = state.mailProposals.find((x) => x.id !== SHARED_PROPOSAL && x.status === "open" && !x.seemsDoneBy)!;
    expect(p).toBeDefined();
    expect(document.querySelectorAll("[data-seems-done]")).toHaveLength(1);
  });

  it("decisa la proposta, la riga non c'è più", async () => {
    const user = userEvent.setup();
    setUndoWindow(0);
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    await user.click(within(item).getByRole("button", { name: "Ignore" }));
    await waitFor(() => expect(state.mailProposals.find((p) => p.id === SHARED_PROPOSAL)!.status).toBe("ignored"));
    await waitFor(() => expect(document.querySelector("[data-seems-done]")).toBeNull());
  });
});

describe("Calendario: `?newMeeting=1` si toglie comunque", () => {
  it("lettura dell'account fallita: niente dialogo, e il parametro se ne va", async () => {
    api.failNext("drive.getGoogleAccount");
    const router = renderRoute("/calendar?newMeeting=1", "p-giulia");
    await waitFor(() => expect(searchOf(router).newMeeting).toBeUndefined());
    expect(screen.queryByRole("dialog", { name: "New meeting" })).toBeNull();
  });

  it("senza account Google: niente dialogo, e il parametro se ne va", async () => {
    const router = renderRoute("/calendar?newMeeting=1", "p-alessia");
    await waitFor(() => expect(searchOf(router).newMeeting).toBeUndefined());
    expect(screen.queryByRole("dialog", { name: "New meeting" })).toBeNull();
  });
});

describe("Home: J/K fra le righe dei blocchi", () => {
  it("«Important email» e «Upcoming»: J e K muovono il fuoco fra le righe, Enter apre", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    const mail = await block("Important email");
    const mailLinks = await waitFor(() => {
      const links = [...mail.querySelectorAll<HTMLElement>("[data-important-mail] > a")];
      if (links.length < 2) throw new Error("rows not yet");
      return links;
    });
    mailLinks[0]!.focus();
    await user.keyboard("j");
    expect(mailLinks[1]).toHaveFocus();
    await user.keyboard("j");
    expect(mailLinks[1]).toHaveFocus(); // all'estremità resta
    await user.keyboard("k");
    expect(mailLinks[0]).toHaveFocus();

    const upcoming = await block("Upcoming");
    const eventLinks = await waitFor(() => {
      const links = [...upcoming.querySelectorAll<HTMLElement>("[data-upcoming-event] > a")];
      if (links.length < 2) throw new Error("rows not yet");
      return links;
    });
    eventLinks[0]!.focus();
    await user.keyboard("j");
    expect(eventLinks[1]).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(pathname(router)).toBe("/calendar"));
  });

  it("fuori dal blocco J/K non muovono le righe", async () => {
    const user = userEvent.setup();
    renderRoute("/home", "p-giulia");
    const mail = await block("Important email");
    await waitFor(() => expect(mail.querySelector("[data-important-mail] > a")).not.toBeNull());
    screen.getByRole("button", { name: "Customize" }).focus();
    await user.keyboard("j");
    expect(mail.contains(document.activeElement)).toBe(false);
  });
});

describe("Privacy della posta nella Home e in ⌘K (Review Focus 1)", () => {
  for (const [personId, who] of [
    ["p-roberta", "l'admin"],
    ["p-alessia", "un collega di AUD non destinatario"],
  ] as const) {
    it(`${who}: «Important email» vuoto, in «Decide» nessuna email, niente in ⌘K`, async () => {
      connect(personId);
      const user = userEvent.setup();
      renderRoute("/home", personId);
      const mail = await block("Important email");
      expect(await within(mail).findByText("Nothing important")).toBeInTheDocument();
      const decide = await block("Decide");
      // Pronto: con voci (le altre risposte dell'admin) o vuoto (Alessia).
      await waitFor(() =>
        expect(
          decide.querySelector("ul") ?? within(decide).queryByText("Nothing to decide"),
        ).not.toBeNull(),
      );
      await new Promise((r) => setTimeout(r, 50));
      // Nemmeno la passata di STW all'admin: ha il permesso, ma non è membro (R-I25).
      expect(decide.querySelector("[data-mail-decision]")).toBeNull();
      const page = document.body.textContent ?? "";
      for (const subject of allSubjects()) expect(page).not.toContain(subject);

      await user.keyboard("{Control>}k{/Control}");
      const dialog = await screen.findByRole("dialog", { name: "Search and commands" });
      await user.keyboard("VAT number");
      // Le altre ricerche arrivano (la riga «Search all mail» c'è sempre), la posta no.
      await within(dialog).findByRole("option", { name: "Search all mail for “VAT number”" });
      await new Promise((r) => setTimeout(r, 200));
      expect(within(dialog).queryByRole("group", { name: "Mail" })).toBeNull();
      expect(dialog.querySelector("[data-palette-mail]")).toBeNull();
    });
  }
});

describe("Proposte passate al progetto in «Decide», a chi non è destinatario", () => {
  it("dall'email: chi l'ha passata e a chi era, con l'estratto aperto, senza origine", async () => {
    // Marco: membro di STW, Project Lead, non destinatario dell'email di Ivo
    // (era Simone, disattivato dal Task 5 dell'area 9a: niente più permessi).
    grantProjectRole("p-marco", "prj-stw", "project_lead");
    connect("p-marco");
    renderRoute("/home", "p-marco");
    const item = await mailItem("mp-stw-release-notes-date");
    expect(within(item).queryByRole("link", { name: "Open email" })).toBeNull();
    expect(item.textContent).not.toMatch(/From an email|From the meeting/);
    expect(item).toHaveTextContent("Handed to STW by Giulia Ferri");
    expect(item).toHaveTextContent("from an email to Giulia Ferri");
    expect(within(item).getByRole("button", { name: "Hide what Stubwise read" })).toBeInTheDocument();
    expect(item.querySelector("blockquote")).toHaveTextContent(
      "The wording of the release notes is approved on our side.",
    );
  });

  it("da una riunione a cui non era: solo le azioni e «from a meeting», niente estratto (R-I24)", async () => {
    grantProjectRole("p-giulia", "prj-aud", "viewer");
    setSessionPersonId("p-giulia");
    await api.mail.handMailProposal(MEETING_PROPOSAL);
    grantProjectRole("p-stefano", "prj-aud", "project_lead");
    connect("p-stefano");
    renderRoute("/home", "p-stefano");
    const item = await mailItem(MEETING_PROPOSAL);
    expect(item).toHaveTextContent("Handed to AUD by Giulia Ferri");
    expect(item).toHaveTextContent("from a meeting");
    expect(item).not.toHaveTextContent("from an email to");
    expect(item.querySelector("blockquote")).toBeNull();
    expect(within(item).queryByRole("button", { name: /what Stubwise read/ })).toBeNull();
    const summary = state.mailProposals.find((p) => p.id === MEETING_PROPOSAL)!.excerpt;
    expect(document.body.textContent).not.toContain(summary.slice(0, 40));
  });
});

describe("⌘K: gruppo «Mail» e azioni", () => {
  it("Giulia trova l'email (dopo File, prima di Channels/Messages); la riga apre la conversazione", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    await screen.findByRole("heading", { name: "Home", level: 1 });
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Search and commands" });
    await user.keyboard("VAT number");
    const group = await within(dialog).findByRole("group", { name: "Mail" });
    const row = await waitFor(() => {
      const el = group.querySelector<HTMLElement>("[data-palette-mail]");
      if (!el) throw new Error("no mail yet");
      return el;
    });
    expect(row).toHaveTextContent(SHARED_SUBJECT);
    const headings = [...dialog.querySelectorAll(".heading-group")].map((h) => h.textContent);
    const at = headings.indexOf("Mail");
    for (const before of ["Files"]) {
      if (headings.includes(before)) expect(headings.indexOf(before)).toBeLessThan(at);
    }
    for (const after of ["Channels", "Messages", "Actions", "More"]) {
      if (headings.includes(after)) expect(headings.indexOf(after)).toBeGreaterThan(at);
    }
    expect(headings.at(-1)).toBe("More");
    await user.click(row);
    await waitFor(() => expect(pathname(router)).toBe(`/mail/${SHARED_THREAD}`));
  });

  it("«New email» e «New meeting»: la nuova email nella Posta, il dialogo sul Calendario", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    await screen.findByRole("heading", { name: "Home", level: 1 });
    await user.keyboard("{Control>}k{/Control}");
    let dialog = await screen.findByRole("dialog", { name: "Search and commands" });
    await user.keyboard("new email");
    await within(dialog).findByRole("option", { name: "New email", selected: true });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(searchOf(router)).toMatchObject({ compose: "new" }));

    await user.keyboard("{Control>}k{/Control}");
    dialog = await screen.findByRole("dialog", { name: "Search and commands" });
    await user.keyboard("new meeting");
    await within(dialog).findByRole("option", { name: "New meeting", selected: true });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(pathname(router)).toBe("/calendar"));
    expect(await screen.findByRole("dialog", { name: "New meeting" })).toBeInTheDocument();
    // Il parametro si toglie: tornare indietro non riapre il dialogo.
    await waitFor(() => expect(searchOf(router).newMeeting).toBeUndefined());
  });
});

// Q-A = a (13 nov 2026): un invitato SENZA l'email di Gemini decide le
// proposte della riunione (decisione M, Q1), ma la conversazione non ce l'ha:
// il link diventa «Open the meeting» — l'evento se ce l'ha, altrimenti il
// riassunto della riunione per nota, in un pannello.
describe("Decide: la proposta di una riunione per chi non ha l'email", () => {
  /** Laura resta invitata e membro di AUD, ma non riceve l'email di Gemini. */
  function lauraWithoutEmail() {
    const m = state.mailMessages.find((x) => x.id === MAIL_CASES.transcript)!;
    m.to = m.to.filter((a) => a.personId !== "p-laura");
    m.cc = (m.cc ?? []).filter((a) => a.personId !== "p-laura");
    m.mailboxPersonIds = m.mailboxPersonIds.filter((id) => id !== "p-laura");
  }

  it("con l'evento: «Open the meeting» porta all'evento, niente «Open email»", async () => {
    lauraWithoutEmail();
    const router = renderRoute("/home", "p-laura");
    const item = await mailItem(MEETING_PROPOSAL);
    expect(within(item).queryByRole("link", { name: "Open email" })).toBeNull();
    await userEvent.click(within(item).getByRole("link", { name: "Open the meeting" }));
    await waitFor(() => expect(pathname(router)).toBe("/calendar"));
    expect(searchOf(router).event).toBe(EV_AUD_REVIEW_YESTERDAY);
  });

  it("senza l'evento: «Open the meeting» apre il riassunto della riunione e le task, mai la Posta", async () => {
    lauraWithoutEmail();
    // Fuori dalla finestra del calendario: Laura non legge l'evento, ma c'era.
    const e = state.calendarEvents.find((x) => x.id === EV_AUD_REVIEW_YESTERDAY)!;
    const shift = 90 * 86_400_000;
    e.startsAt = new Date(Date.parse(e.startsAt) - shift).toISOString();
    e.endsAt = new Date(Date.parse(e.endsAt) - shift).toISOString();
    const notes = state.meetingTranscripts.find((t) => t.eventId === EV_AUD_REVIEW_YESTERDAY)!;
    const router = renderRoute("/home", "p-laura");
    const item = await mailItem(MEETING_PROPOSAL);
    await userEvent.click(within(item).getByRole("button", { name: "Open the meeting" }));
    // Il titolo è quello della riga d'origine: senza l'evento, l'oggetto dell'email di Gemini.
    const subject = state.mailMessages.find((x) => x.id === MAIL_CASES.transcript)!.subject;
    const panel = await screen.findByRole("dialog", { name: subject });
    expect(await within(panel).findByText(notes.summary!)).toBeInTheDocument();
    expect(within(panel).getByRole("heading", { name: "Tasks from this meeting" })).toBeInTheDocument();
    expect(pathname(router)).toBe("/home");
  });

  // Lotto 4, §3: nel pannello per nota la lista non sa il progetto
  // (`projectCode={null}`); il link di una richiesta nata viene dalla riga.
  it("una richiesta nata dalla riunione: nel pannello per nota ha il link alla sua pagina", async () => {
    setSessionPersonId("p-giulia");
    const out = await api.mail.confirmMailProposal(MEETING_PROPOSAL, { actionIndexes: [0] });
    if (out.status !== "confirmed") throw new Error("not confirmed");
    const p = state.mailProposals.find((x) => x.id === MEETING_PROPOSAL)!;
    const request = state.requests.find((r) => r.projectId === p.projectId && r.status !== "converted")!;
    p.resultCodes = [...(p.resultCodes ?? []), request.code];
    lauraWithoutEmail();
    const e = state.calendarEvents.find((x) => x.id === EV_AUD_REVIEW_YESTERDAY)!;
    const shift = 90 * 86_400_000;
    e.startsAt = new Date(Date.parse(e.startsAt) - shift).toISOString();
    e.endsAt = new Date(Date.parse(e.endsAt) - shift).toISOString();
    state.mailProposals.push({ ...p, id: "mp-aud-weekly-review-3", status: "open" });
    renderRoute("/home", "p-laura");
    const item = await mailItem("mp-aud-weekly-review-3");
    await userEvent.click(within(item).getByRole("button", { name: "Open the meeting" }));
    const subject = state.mailMessages.find((x) => x.id === MAIL_CASES.transcript)!.subject;
    const panel = await screen.findByRole("dialog", { name: subject });
    const link = await within(panel).findByRole("link", { name: new RegExp(request.code) });
    expect(link.getAttribute("href")).toContain(`/requests`);
    expect(link.getAttribute("href")).toContain(request.id);
  });

  it("aprire una task nata dal pannello chiude il pannello prima di andare alla task (review F5a, 10)", async () => {
    setSessionPersonId("p-giulia");
    const out = await api.mail.confirmMailProposal(MEETING_PROPOSAL, { actionIndexes: [0] });
    if (out.status !== "confirmed") throw new Error("not confirmed");
    const code = out.resultCodes[0]!;
    lauraWithoutEmail();
    const e = state.calendarEvents.find((x) => x.id === EV_AUD_REVIEW_YESTERDAY)!;
    const shift = 90 * 86_400_000;
    e.startsAt = new Date(Date.parse(e.startsAt) - shift).toISOString();
    e.endsAt = new Date(Date.parse(e.endsAt) - shift).toISOString();
    // La proposta è confermata: un'altra aperta della stessa riunione porta la card in «Decide».
    const p = state.mailProposals.find((x) => x.id === MEETING_PROPOSAL)!;
    state.mailProposals.push({ ...p, id: "mp-aud-weekly-review-2", status: "open" });
    const router = renderRoute("/home", "p-laura");
    const item = await mailItem("mp-aud-weekly-review-2");
    await userEvent.click(within(item).getByRole("button", { name: "Open the meeting" }));
    const subject = state.mailMessages.find((x) => x.id === MAIL_CASES.transcript)!.subject;
    const panel = await screen.findByRole("dialog", { name: subject });
    await userEvent.click(await within(panel).findByRole("button", { name: new RegExp(code) }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: subject })).toBeNull());
    // La task si apre nel pannello di dettaglio della pagina (`?task=`), col dialogo già chiuso.
    await waitFor(() => expect(searchOf(router).task).toBe(code));
  });
});

describe("«Already done» sulle proposte in «Decide» (1 dic 2026)", () => {
  it("accanto a Confirm: la task nasce chiusa, la proposta esce da «Decide», e la Posta dice «Marked as already done by you»", async () => {
    const user = userEvent.setup();
    const router = renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    const tasksBefore = state.tasks.length;
    await user.click(within(item).getByRole("button", { name: "Already done" }));
    expect(await screen.findByText("Marked as already done for AUD")).toBeInTheDocument();
    await waitFor(() =>
      expect(state.mailProposals.find((p) => p.id === SHARED_PROPOSAL)).toMatchObject({
        status: "confirmed",
        alreadyDone: true,
      }),
    );
    expect(state.tasks.length).toBe(tasksBefore + 1);
    const born = state.tasks.at(-1)!;
    expect(state.statuses.find((s) => s.id === born.statusId)?.family).toBe("closed");
    const decide = await block("Decide");
    await waitFor(() => expect(decide.querySelector(`[data-mail-decision="${SHARED_PROPOSAL}"]`)).toBeNull());

    await act(() => router.navigate({ to: "/mail/$threadId", params: { threadId: SHARED_THREAD } }));
    expect(await screen.findByText("Marked as already done by you")).toBeInTheDocument();
  });

  it("NEGATIVO: chi non può confermarla (Viewer) non ha il bottone", async () => {
    grantProjectRole("p-giulia", "prj-aud", "viewer");
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    expect(within(item).queryByRole("button", { name: "Already done" })).toBeNull();
    expect(within(item).queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(state.mailProposals.find((p) => p.id === SHARED_PROPOSAL)!.status).toBe("open");
  });
});

describe("Decide — una proposta eseguita in parte, raccolta (chiusure per azione, 0263)", () => {
  it("da raccolta un «Sembra fatta» su un'azione nascosta si vede sull'intestazione; le azioni chiuse sono nella riga compatta", async () => {
    renderRoute("/home", "p-laura");
    const item = await mailItem("mp-vrd-plans-partial");
    // Raccolta: si vede la prima azione aperta (la 1), il «Sembra fatta» è sulla 2, nascosta.
    await waitFor(() => expect(item.querySelector("[data-seems-done-hidden]")).toHaveTextContent("Seems done · email, on 1 action"));
    expect(item.querySelector('[data-action-row="0"]')).toBeNull();
    expect(item.querySelector("[data-auto-done]")).toHaveTextContent("Done on their own · VRD-4");
  });

  it("chi non è sulla mail riceve «Sembra fatta · mail» senza oggetto (il server non lo manda)", async () => {
    const p = state.mailProposals.find((x) => x.id === "mp-vrd-plans-partial")!;
    p.seemsDoneBy = { kind: "mail", releaseId: null, code: null, emailMessageId: null, subject: null, actionIndices: [] };
    renderRoute("/home", "p-laura");
    const item = await mailItem("mp-vrd-plans-partial");
    const seems = await waitFor(() => {
      const el = item.querySelector('[data-seems-done-kind="mail"]');
      if (!el) throw new Error("no seems");
      return el;
    });
    expect(seems.textContent?.trim()).toBe("Seems done · email");
  });
});

describe("Decide — date e fonti della proposta (10 dic 2026)", () => {
  it("«Created … · updated …», e le fonti in ordine col ruolo e le azioni; la mail d'origine si apre sul messaggio, una mail nascosta no; niente riga d'origine doppia", async () => {
    renderRoute("/home", "p-laura");
    const item = await mailItem("mp-vrd-plans-partial");
    await waitFor(() => expect(item.querySelector("[data-proposal-dates]")?.textContent).toMatch(/^Created .+ · updated .+$/));
    const rows = [...item.querySelectorAll<HTMLElement>("[data-proposal-source]")];
    expect(rows.map((r) => r.dataset.proposalSource)).toEqual(["origin", "auto_done", "seems_done"]);
    expect(rows[0]).toHaveTextContent(/^Original email · Nadia Verdi <nadia\.verdi@palestraverde\.example> · Membership plans and prices · /);
    const link = within(rows[0]!).getByRole("link", { name: /Membership plans and prices/ });
    expect(link).toHaveAttribute("href", expect.stringContaining("/mail/th-vrd-membership-plans"));
    expect(link.getAttribute("href")).toContain("message=");
    // Una mail di un altro thread su cui Laura non era: «An email», solo la data, nessun link.
    expect(rows[1]).toHaveTextContent(/^Closed an action · action 1 · An email · /);
    expect(within(rows[1]!).queryByRole("link")).toBeNull();
    expect(rows[2]).toHaveTextContent(/^Seems done · action 3 · /);
    // La mail d'origine sta nelle fonti: la riga «From an email · … · Open email» non si ripete.
    expect(within(item).queryByRole("link", { name: "Open email" })).toBeNull();
  });

  it("una riproposta: «Created» è la nascita della catena (`chainCreatedAt`), non quella della riga", async () => {
    const p = state.mailProposals.find((x) => x.id === "mp-vrd-plans-partial")!;
    p.chainCreatedAt = "2026-10-01T08:00:00Z";
    renderRoute("/home", "p-laura");
    const item = await mailItem("mp-vrd-plans-partial");
    const dates = await waitFor(() => {
      const el = item.querySelector("[data-proposal-dates]");
      if (!el) throw new Error("no dates");
      return el;
    });
    expect(dates.textContent).toContain(`Created ${formatDateTime("2026-10-01T08:00:00Z", "en")} · updated`);
  });

  it("una proposta SENZA i campi nuovi (fixture di prima): solo «Created …», nessuna fonte, e la riga d'origine di sempre", async () => {
    renderRoute("/home", "p-giulia");
    const item = await mailItem(SHARED_PROPOSAL);
    await waitFor(() => expect(item.querySelector("[data-proposal-dates]")?.textContent).toMatch(/^Created [^·]+$/));
    expect(item.querySelector("[data-proposal-sources]")).toBeNull();
    expect(within(item).getByRole("link", { name: "Open email" })).toBeInTheDocument();
  });
});

describe("Decide — la «Which project?» dice di quale mail si tratta (10 dic 2026)", () => {
  it("sotto il titolo il riassunto; poi la fonte con la mail cliccabile e «Show what Stubwise read»; i bottoni di scelta restano", async () => {
    renderRoute("/home", "p-giulia");
    const item = await mailItem("mp-video-testimonials");
    const summary = await waitFor(() => {
      const el = item.querySelector<HTMLElement>("[data-proposal-summary]");
      if (!el) throw new Error("no summary");
      return el;
    });
    expect(summary).toHaveTextContent(/^Cristina Valli can shoot the customer testimonials/);
    const origin = item.querySelector<HTMLElement>('[data-proposal-source="origin"]')!;
    const link = within(origin).getByRole("link", { name: /Video testimonials: dates for the shooting/ });
    expect(link).toHaveAttribute("href", expect.stringContaining("/mail/th-video-testimonials"));
    // L'estratto c'è (in Home parte aperto); il bottone lo chiude e lo riapre.
    const user = userEvent.setup();
    expect(within(item).getByText(/which campaign are they for/i)).toBeInTheDocument();
    await user.click(within(item).getByRole("button", { name: "Hide what Stubwise read" }));
    expect(within(item).queryByText(/which campaign are they for/i)).toBeNull();
    await user.click(within(item).getByRole("button", { name: "Show what Stubwise read" }));
    expect(within(item).getByText(/which campaign are they for/i)).toBeInTheDocument();
    expect(within(item).getByRole("button", { name: "Another project…" })).toBeInTheDocument();
  });

  it("il menu della «Which project?» offre l'estratto, mai «Move to another project»: lo decide il livello dati (`canReassign` falso), la guardia della card è una difesa in più", async () => {
    renderRoute("/home", "p-giulia");
    const item = await mailItem("mp-video-testimonials");
    const user = userEvent.setup();
    await user.click(await within(item).findByRole("button", { name: "Proposal actions" }));
    const menu = await screen.findByRole("menu", { name: "Proposal actions" });
    expect(within(menu).getByRole("menuitem", { name: /what Stubwise read/ })).toBeInTheDocument();
    expect(within(menu).queryByRole("group", { name: "Move to another project" })).toBeNull();
    expect(within(menu).queryByText("Move to another project")).toBeNull();
  });

  it("senza riassunto (fixture di prima) niente riga vuota; una proposta CON azioni non mostra il riassunto: lì parlano le azioni", async () => {
    const choose = state.mailProposals.find((x) => x.id === "mp-video-testimonials")!;
    delete choose.summary;
    const normal = state.mailProposals.find((x) => x.id === SHARED_PROPOSAL)!;
    normal.summary = "A summary the actions already tell.";
    renderRoute("/home", "p-giulia");
    const item = await mailItem("mp-video-testimonials");
    await waitFor(() => expect(item.querySelector("[data-proposal-dates]")).not.toBeNull());
    expect(item.querySelector("[data-proposal-summary]")).toBeNull();
    const shared = await mailItem(SHARED_PROPOSAL);
    await waitFor(() => expect(shared.querySelector("[data-proposal-dates]")).not.toBeNull());
    expect(shared.querySelector("[data-proposal-summary]")).toBeNull();
    expect(shared).not.toHaveTextContent("A summary the actions already tell.");
  });
});

