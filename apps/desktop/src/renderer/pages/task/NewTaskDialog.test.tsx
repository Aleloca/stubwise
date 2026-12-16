import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createProject, createRequest, listProjects, resetApi, setLatency } from "../../data/api";
import { setSessionPersonId } from "../../data/session";
import { state } from "../../data/store";
import { ViewerProvider, can, grantProjectRole, viewerFor } from "../../data/viewer";
import { createAppRouter } from "../../router";
import { renderWithData } from "../../test/renderWithData";
import { ThemeProvider } from "../../theme/ThemeProvider";
import { NewTaskDialog } from "./NewTaskDialog";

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

const search = (router: ReturnType<typeof renderAt>) => router.state.matches.at(-1)!.search;

/** Un progetto che Giulia vede da Viewer: lo vede, ma non ci crea task. */
async function viewOnlyProject() {
  setSessionPersonId("p-roberta");
  const project = await createProject({ code: "ZZV", name: "Solo lettura", template: "empty" });
  state.projectsById.get(project.id)!.memberIds.push("p-giulia");
  grantProjectRole("p-giulia", project.id, "viewer");
  return project;
}

beforeEach(() => {
  setLatency(0);
  resetApi();
});

describe("NewTaskDialog", () => {
  it("senza progetto elenca solo i progetti dove si possono creare task", async () => {
    const readOnly = await viewOnlyProject();
    setSessionPersonId("p-giulia");
    const visible = await listProjects();
    const allowed = visible.filter((p) => can(viewerFor("p-giulia"), "tickets.create", p.id));
    expect(visible.some((p) => p.id === readOnly.id)).toBe(true);

    renderAt("/home?newTask=1", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await userEvent.click(within(dialog).getByRole("button", { name: /^Project/ }));
    const menu = await screen.findByRole("menu", { name: "Project" });
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items).toHaveLength(allowed.length);
    expect(within(menu).queryByText("Solo lettura")).toBeNull();
  });

  it("project=<CODE> dove non si può creare: si torna alla scelta del progetto", async () => {
    await viewOnlyProject();
    renderAt("/home?newTask=1&project=ZZV", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    expect(within(dialog).getByRole("button", { name: /^Project/ })).toHaveTextContent(
      "Choose a project",
    );
  });

  it("crea la task nel progetto preselezionato e ne apre il pannello", async () => {
    const router = renderAt("/p/MKX/tasks?newTask=1&project=MKX", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    expect(within(dialog).getByRole("button", { name: /^Project/ })).toHaveTextContent("MKX");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Title" }), "Shoot the hero");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull());
    const created = state.tasks.find((t) => t.title === "Shoot the hero")!;
    expect(created.projectId).toBe("prj-mkx");
    // Reparto proposto: il primo di chi crea; stato: il primo «da fare».
    expect(created.departmentId).toBe("dep-marketing");
    await waitFor(() => expect(search(router)).toMatchObject({ task: created.code }));
    expect(search(router)).not.toHaveProperty("newTask", "1");
    const panel = await screen.findByRole("dialog", { name: `Task ${created.code}` });
    expect(await within(panel).findByRole("heading", { name: "Shoot the hero" })).toBeInTheDocument();
  });

  it("Annulla chiude e toglie il parametro", async () => {
    const router = renderAt("/home?newTask=1", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(search(router).newTask).toBeUndefined());
  });

  it("con un titolo scritto, Esc e il clic fuori chiedono se buttarlo", async () => {
    const router = renderAt("/home?newTask=1", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Title" }), "Da non perdere");
    await userEvent.keyboard("{Escape}");
    // Il dialogo resta, con la domanda nel piede.
    expect(screen.getByRole("dialog", { name: "New task" })).toBeInTheDocument();
    expect(within(dialog).getByText("Discard this task? What you wrote will be lost.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(within(dialog).getByRole("textbox", { name: "Title" })).toHaveValue("Da non perdere");

    // Clic sul fondo: stessa domanda; «Discard» chiude davvero.
    await userEvent.click(dialog.parentElement!);
    await userEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull());
    expect(search(router).newTask).toBeUndefined();
  });

  it("senza testo scritto Esc chiude il dialogo senza chiedere", async () => {
    renderAt("/home?newTask=1", "p-giulia");
    await screen.findByRole("dialog", { name: "New task" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull());
  });
});

describe("il cliente di progetto nella task nuova (4 dic 2026)", () => {
  it("in un progetto coi clienti si sceglie il cliente, e la task nasce con lui", async () => {
    renderAt("/p/AUD/tasks?newTask=1&project=AUD", "p-laura");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Title" }), "Per Acme");
    await userEvent.click(await within(dialog).findByRole("button", { name: /^Company/ }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitemradio", { name: /Borsa/ })).toBeNull();
    await userEvent.click(within(menu).getByRole("menuitemradio", { name: /^Acme Srl/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(state.tasks.find((t) => t.title === "Per Acme")?.clientId).toBe("pcl-aud-acme"));
  });

  it("in un progetto senza clienti il campo non c'è", async () => {
    // Dalla sviluppo prodotti, fetta 3 il seme ha due fornitori in MKX: qui il progetto è senza aziende.
    state.projectClients = state.projectClients.filter((c) => c.projectId !== "prj-mkx");
    renderAt("/p/MKX/tasks?newTask=1&project=MKX", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await within(dialog).findByRole("button", { name: /^Project/ });
    expect(within(dialog).queryByRole("button", { name: /^Company/ })).toBeNull();
  });
});

describe("il cliente nella trasformazione di una richiesta (5 dic 2026)", () => {
  // Come il server: la task eredita il cliente vivo della richiesta (il campo lo
  // mostra già scelto), un archiviato no, e «No client» scelto qui vince.
  async function convertDialog(clientId: string) {
    setSessionPersonId("p-laura");
    grantProjectRole("p-laura", "prj-aud", "project_lead");
    const request = await createRequest({ projectId: "prj-aud", title: "Per un cliente" });
    state.requests.find((r) => r.id === request.id)!.clientId = clientId;
    renderWithData(<NewTaskDialog fromRequestId={request.id} onClose={vi.fn()} onCreated={vi.fn()} />, { personId: "p-laura" });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Title" })).toHaveValue("Per un cliente"));
    return { dialog, field: await within(dialog).findByRole("button", { name: /^Company/ }) };
  }
  const created = () => state.tasks.find((t) => t.title === "Per un cliente");

  it("il cliente vivo della richiesta è già nel campo, e la task nasce con lui", async () => {
    const { dialog, field } = await convertDialog("pcl-aud-acme");
    expect(field).toHaveTextContent("Acme Srl");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(created()?.clientId).toBe("pcl-aud-acme"));
  });

  it("un cliente archiviato non si propone: il campo dice «No client»", async () => {
    const { dialog, field } = await convertDialog("pcl-aud-borsa");
    expect(field).not.toHaveTextContent("Borsa");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(created()).toBeDefined());
    expect(created()!.clientId ?? null).toBeNull();
  });

  it("«No client» scelto nel dialogo vince sull'eredità", async () => {
    const { dialog, field } = await convertDialog("pcl-aud-acme");
    await userEvent.click(field);
    const menu = await screen.findByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitemradio", { name: "No company" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(created()).toBeDefined());
    expect(created()!.clientId ?? null).toBeNull();
  });
});

describe("il tipo di task del progetto nella task nuova (Sviluppo prodotti, fetta 1a, D5)", () => {
  it("in un progetto coi tipi il campo offre «Activity» e i tipi vivi; la task nasce con il tipo", async () => {
    renderAt("/p/MKX/tasks?newTask=1&project=MKX", "p-giulia");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Title" }), "Brief di giugno");
    await userEvent.click(await within(dialog).findByRole("button", { name: /^Type/ }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitemradio", { name: "Activity" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitemradio", { name: /Print/ })).toBeNull();
    await userEvent.click(within(menu).getByRole("menuitemradio", { name: "Brief" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(state.tasks.find((t) => t.title === "Brief di giugno")).toMatchObject({ type: "activity", taskTypeId: "ptt-mkx-brief" }));
  });

  it("in un progetto senza tipi il campo non c'è", async () => {
    renderAt("/p/AUD/tasks?newTask=1&project=AUD", "p-laura");
    const dialog = await screen.findByRole("dialog", { name: "New task" });
    await within(dialog).findByRole("button", { name: /^Project/ });
    expect(within(dialog).queryByRole("button", { name: /^Type/ })).toBeNull();
  });
});
