import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import {
  addComment,
  askDecision,
  failNext,
  getTaskByCode,
  listStalled,
  listTasks,
  resetApi,
  setLatency,
} from "../../data/api";
import { setSessionPersonId } from "../../data/session";
import { state } from "../../data/store";
import { ViewerProvider } from "../../data/viewer";
import { COMPACT_QUERY } from "../../layout/compact";
import { DOCKED_PANEL_QUERY } from "../../layout/useDetailPanel";
import { createAppRouter } from "../../router";
import { setMatchMedia } from "../../test/setup";
import { ThemeProvider } from "../../theme/ThemeProvider";

function renderAt(path: string, personId?: string) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ViewerProvider initialPersonId={personId}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </ViewerProvider>
    </QueryClientProvider>,
  );
  return router;
}

/** Il pannello della task (sotto i 1200 px è sovrapposto: un dialogo non modale). */
async function panelOf(code: string) {
  return screen.findByRole("dialog", { name: `Task ${code}` });
}

async function switchPersona(name: RegExp) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Profile and settings" }));
  const menu = await screen.findByRole("dialog", { name: "Profile and settings" });
  await user.click(within(menu).getByRole("radio", { name }));
}

/** Una task aperta di un progetto, non ferma: la decisione nuova sarà il suo motivo. */
async function calmTask(projectId: string, me: string) {
  setSessionPersonId(me);
  const tasks = await listTasks({ projectIds: [projectId], families: ["todo", "active"] });
  const stalled = new Set((await listStalled({ projectIds: [projectId] })).map((r) => r.task.id));
  return tasks.find((t) => !stalled.has(t.id))!;
}

beforeEach(() => {
  setLatency(0);
  resetApi();
});

describe("pannello della task", () => {
  it("si apre su ?task= in ogni route, con codice e titolo; Esc lo chiude", async () => {
    const task = (await getTaskByCode("MKX-2"))!;
    const router = renderAt("/home?task=MKX-2", "p-giulia");
    const panel = await panelOf("MKX-2");
    expect(await within(panel).findByRole("heading", { name: task.title })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.queryByRole("dialog", { name: "Task MKX-2" })).toBeNull();
  });

  it("task inesistente: il pannello lo dice", async () => {
    renderAt("/home?task=MKX-999", "p-giulia");
    const panel = await panelOf("MKX-999");
    expect(
      await within(panel).findByText("This task doesn't exist or you can't see it."),
    ).toBeInTheDocument();
  });

  it("errore di caricamento: Retry", async () => {
    failNext("getTaskByCode");
    renderAt("/home?task=MKX-2", "p-giulia");
    const panel = await panelOf("MKX-2");
    await userEvent.click(await within(panel).findByRole("button", { name: "Retry" }));
    const task = (await getTaskByCode("MKX-2"))!;
    expect(await within(panel).findByRole("heading", { name: task.title })).toBeInTheDocument();
  });

  it("cambiare lo stato scrive una riga nell'attività", async () => {
    setSessionPersonId("p-giulia");
    const task = (await getTaskByCode("MKX-2"))!;
    renderAt("/p/MKX/tasks?task=MKX-2", "p-giulia");
    const panel = await panelOf("MKX-2");
    const status = await within(panel).findByRole("button", { name: /^Status: .*Change$/ });
    await userEvent.click(status);
    const menu = await within(panel).findByRole("menu", { name: "Status of MKX-2" });
    const target = within(menu)
      .getAllByRole("menuitemradio")
      .find((item) => item.getAttribute("aria-checked") === "false")!;
    const name = target.textContent!;
    await userEvent.click(target);
    const feed = within(panel).getByRole("list", { name: "Activity" });
    await waitFor(() =>
      expect(
        within(feed)
          .getAllByRole("listitem")
          .some(
            (li) => /Giulia Ferri/.test(li.textContent!) && li.textContent!.includes(`→ ${name}`),
          ),
      ).toBe(true),
    );
    expect(task.statusId).toBeDefined();
  });

  it("review della #221: nel selettore un'azienda coi soli ruoli ignoti sta in un gruppo senza intestazione, senza un ruolo vuoto", async () => {
    state.projectClients.push({ id: "pcl-aud-nuova", projectId: "prj-aud", name: "Nuova Spa", responsibleUserId: null, rootFolderId: "dfo-x", roles: [], archivedAt: null, createdAt: "2026-12-01T09:00:00Z", createdById: null, contacts: [] });
    const task = await calmTask("prj-aud", "p-laura");
    renderAt(`/p/AUD/tasks?task=${task.code}`, "p-laura");
    const panel = await panelOf(task.code);
    await userEvent.click(await within(panel).findByRole("button", { name: /^Company: No company\. Change$/ }));
    const menu = await within(panel).findByRole("menu", { name: `Company of ${task.code}` });
    const clients = within(menu).getByRole("group", { name: "Client" });
    expect(within(clients).getByRole("menuitemradio", { name: /^Acme Srl/ })).toBeInTheDocument();
    expect(within(clients).queryByRole("menuitemradio", { name: /Nuova/ })).toBeNull();
    const nuova = within(menu).getByRole("menuitemradio", { name: /^Nuova Spa/ });
    expect(nuova.querySelector("[data-company-roles]")).toBeNull();
  });

  it("cliente di progetto (4 dic 2026): sceglierlo nell'intestazione lo mostra sulla riga", async () => {
    const task = await calmTask("prj-aud", "p-laura");
    renderAt(`/p/AUD/tasks?task=${task.code}`, "p-laura");
    const panel = await panelOf(task.code);
    await userEvent.click(await within(panel).findByRole("button", { name: /^Company: No company\. Change$/ }));
    const menu = await within(panel).findByRole("menu", { name: `Company of ${task.code}` });
    // L'archiviato non si offre.
    expect(within(menu).queryByRole("menuitemradio", { name: /Borsa/ })).toBeNull();
    // Review della #221, D5: con un solo ruolo fra le aziende il ruolo si vede comunque accanto al nome.
    const acme = within(menu).getByRole("menuitemradio", { name: /^Acme Srl/ });
    expect(acme).toHaveTextContent("Acme SrlClient");
    await userEvent.click(acme);
    await waitFor(() => expect(state.tasks.find((t) => t.id === task.id)!.clientId).toBe("pcl-aud-acme"));
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-task-row="${task.code}"]`);
      if (!el) throw new Error("no row");
      return el;
    });
    await waitFor(() => expect(within(row).getByText("Acme Srl")).toBeInTheDocument());
  });

  it("tipo di task del progetto (Sviluppo prodotti, fetta 1a): il menu «Type» offre i tipi vivi; sceglierne uno, poi «Bug» lo toglie", async () => {
    const task = await calmTask("prj-mkx", "p-giulia");
    renderAt(`/p/MKX/tasks?task=${task.code}`, "p-giulia");
    const panel = await panelOf(task.code);
    const field = () => within(panel).findByRole("button", { name: /^Type: .*\. Change$/ });
    await userEvent.click(await field());
    let menu = await within(panel).findByRole("menu", { name: `Type of ${task.code}` });
    expect(within(menu).queryByRole("menuitemradio", { name: /Print/ })).toBeNull();
    await userEvent.click(await within(menu).findByRole("menuitemradio", { name: "Media plan" }));
    await waitFor(() => expect(state.tasks.find((t) => t.id === task.id)).toMatchObject({ type: "activity", taskTypeId: "ptt-mkx-media" }));
    await waitFor(async () => expect(await field()).toHaveAccessibleName("Type: Media plan. Change"));
    await userEvent.click(await field());
    menu = await within(panel).findByRole("menu", { name: `Type of ${task.code}` });
    await userEvent.click(within(menu).getByRole("menuitemradio", { name: "Bug" }));
    await waitFor(() => expect(state.tasks.find((t) => t.id === task.id)).toMatchObject({ type: "bug", taskTypeId: null }));
  });

  it("Sara (Contributor) vede i campi in sola lettura ma può commentare", async () => {
    renderAt("/home?task=STW-6", "p-sara");
    const panel = await panelOf("STW-6");
    await within(panel).findByText("Status");
    expect(within(panel).queryByRole("button", { name: /^Status: .*Change$/ })).toBeNull();
    expect(within(panel).queryByRole("button", { name: /^Assignee: .*Change$/ })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Edit description" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Mark as stalled" })).toBeNull();
    expect(within(panel).getByRole("textbox", { name: "Write a comment" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Ask for a decision" })).toBeInTheDocument();
  });

  it("senza tickets.comment: niente commenti né «Ask for a decision»", async () => {
    setSessionPersonId("p-roberta");
    // Andrea ha il ruolo Viewer: entra in MKX come membro.
    const { state } = await import("../../data/store");
    state.projectsById.get("prj-mkx")!.memberIds.push("p-andrea");
    renderAt("/home?task=MKX-2", "p-andrea");
    const panel = await panelOf("MKX-2");
    await within(panel).findByText("Status");
    expect(within(panel).queryByRole("textbox", { name: "Write a comment" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Ask for a decision" })).toBeNull();
  });

  it("eliminare un commento: resta «Comment deleted · by <nome>», senza il testo", async () => {
    setSessionPersonId("p-giulia");
    const task = (await getTaskByCode("MKX-2"))!;
    await addComment(task.id, "Questo testo deve sparire");
    renderAt("/home?task=MKX-2", "p-giulia");
    const panel = await panelOf("MKX-2");
    const text = await within(panel).findByText("Questo testo deve sparire");
    const item = text.closest("li")!;
    await userEvent.click(within(item).getByRole("button", { name: "Delete" }));
    expect(within(item).getByText(/Its text disappears for everyone/)).toBeInTheDocument();
    await userEvent.click(within(item).getByRole("button", { name: "Delete comment" }));
    expect(await within(panel).findByText("Comment deleted · by Giulia Ferri")).toBeInTheDocument();
    expect(within(panel).queryByText("Questo testo deve sparire")).toBeNull();
  });
});

describe("commenti e ferme", () => {
  it("Esc nel campo del commento con una bozza non chiude il pannello e tiene il testo", async () => {
    const router = renderAt("/home?task=MKX-2", "p-giulia");
    const panel = await panelOf("MKX-2");
    const field = await within(panel).findByRole("textbox", { name: "Write a comment" });
    await userEvent.type(field, "Bozza da tenere");
    await userEvent.keyboard("{Escape}");
    expect(router.state.location.search).toEqual({ task: "MKX-2" });
    expect(field).toHaveValue("Bozza da tenere");
    // A campo vuoto Esc chiude come sempre.
    await userEvent.clear(field);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it("un commento su una task ferma per inattività toglie il segno di ferma", async () => {
    setSessionPersonId("p-giulia");
    const idle = (await listStalled()).find((s) => s.stall.reason.kind === "idle")!;
    renderAt(`/home?task=${idle.task.code}`, "p-giulia");
    const panel = await panelOf(idle.task.code);
    await waitFor(() => expect(panel.querySelector("[data-stall-section]")).not.toBeNull());
    await userEvent.type(
      within(panel).getByRole("textbox", { name: "Write a comment" }),
      "Ci sto lavorando",
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(panel.querySelector("[data-stall-section]")).toBeNull());
    expect(within(panel).getByText("Not stalled")).toBeInTheDocument();
  });
});

describe("richieste di decisione", () => {
  it("«Ask for a decision» crea la richiesta e la task è ferma per quella persona", async () => {
    const task = await calmTask("prj-mkx", "p-giulia");
    renderAt(`/home?task=${task.code}`, "p-giulia");
    const panel = await panelOf(task.code);
    await userEvent.click(await within(panel).findByRole("button", { name: "Ask for a decision" }));
    const dialog = await screen.findByRole("dialog", { name: "Ask for a decision" });
    await userEvent.click(within(dialog).getByRole("button", { name: /^Who decides/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Elena Moretti/ }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Question" }), "Go or wait?");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Option 1" }), "Go");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ask for a decision" })).toBeNull());
    expect(await within(panel).findByText(/Waiting for Elena's decision/)).toBeInTheDocument();
    expect(within(panel).getByText("Go or wait?")).toBeInTheDocument();
    // Chi ha chiesto può ritirarla.
    expect(within(panel).getByRole("button", { name: "Withdraw" })).toBeInTheDocument();
  });

  it("una seconda richiesta aperta alla stessa persona: il dialogo lo dice", async () => {
    const task = await calmTask("prj-mkx", "p-giulia");
    await askDecision({ taskId: task.id, askedOfId: "p-elena", question: "First?", options: [] });
    renderAt(`/home?task=${task.code}`, "p-giulia");
    const panel = await panelOf(task.code);
    await userEvent.click(await within(panel).findByRole("button", { name: "Ask for a decision" }));
    const dialog = await screen.findByRole("dialog", { name: "Ask for a decision" });
    await userEvent.click(within(dialog).getByRole("button", { name: /^Who decides/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: /Elena Moretti/ }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Question" }), "Again?");
    await userEvent.click(within(dialog).getByRole("button", { name: "Ask" }));
    expect(
      await within(dialog).findByText(/Elena Moretti already has an open question on this task/),
    ).toBeInTheDocument();
  });

  it("chi è interpellato risponde (cambio persona); chi non ha chiesto non vede «Withdraw»", async () => {
    // Giulia (Contributor in STW) chiede a Laura.
    const task = await calmTask("prj-stw", "p-giulia");
    await askDecision({
      taskId: task.id,
      askedOfId: "p-laura",
      question: "Ship on Friday?",
      options: ["Yes", "No"],
    });
    renderAt(`/home?task=${task.code}`, "p-giulia");
    let panel = await panelOf(task.code);
    expect(await within(panel).findByText("Ship on Friday?")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Answer" })).toBeNull();

    await switchPersona(/Laura Costa/);
    panel = await panelOf(task.code);
    expect(await within(panel).findByText("Ship on Friday?")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Withdraw" })).toBeNull();
    await userEvent.click(within(panel).getByRole("radio", { name: "Yes" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Answer" }));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Answer" })).toBeNull());
    expect(await within(panel).findByText(/Laura Costa chose «Yes»/)).toBeInTheDocument();
    expect(within(panel).queryByText(/Waiting for Laura's decision/)).toBeNull();
  });
});

describe("il pannello della task nel formato compatto", () => {
  it("si apre a tutto schermo e, ruotando, si aggancia senza chiudersi né cambiare indirizzo", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    const router = renderAt("/p/MKX/tasks?task=MKX-2", "p-giulia");
    const panel = await panelOf("MKX-2");
    expect(panel).toHaveAttribute("data-mode", "fullscreen");
    act(() => {
      setMatchMedia(COMPACT_QUERY, false);
      setMatchMedia(DOCKED_PANEL_QUERY, true);
    });
    const docked = await screen.findByRole("region", { name: "Task MKX-2" });
    expect(docked).toHaveAttribute("data-mode", "docked");
    expect(router.state.location.search).toMatchObject({ task: "MKX-2" });
  });

  it("anche in Planning (dove largo è sempre sovrapposto) è a tutto schermo", async () => {
    setMatchMedia(COMPACT_QUERY, true);
    renderAt("/p/MKX/planning?task=MKX-2", "p-giulia");
    expect(await panelOf("MKX-2")).toHaveAttribute("data-mode", "fullscreen");
  });
});
