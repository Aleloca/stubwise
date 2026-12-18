import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { writeAccess } from "../../data/access/state";
import { grantProjectPermission, grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";
import { renderWithData } from "../../test/renderWithData";
import { TaskTypeDialog } from "./TaskTypesSettings";
import { useBulkUpdateTasks, useCreateTask, useUpdateTask } from "../../data/queries";
import { useProjectTaskTypes } from "../../data/queries/projectSettings";

// La sezione «Task types» delle impostazioni di progetto (Sviluppo prodotti, fetta 1a, Task 8):
// elenco nell'ordine col conteggio, aggiungi, rinomina, riordina, archivia;
// in sola lettura per chi non gestisce le impostazioni.

const LEAD = "p-laura";
const DEV = "p-marco";

async function open(personId: string) {
  renderRoute("/p/MKX/settings/task-types", personId);
  await screen.findByRole("heading", { level: 1, name: "Task types" });
  return screen.findByRole("list", { name: "Task types" });
}
const names = (list: HTMLElement) => within(list).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"));

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-mkx", "project_lead");
  grantProjectRole(DEV, "prj-mkx", "developer");
});
afterEach(() => resetViewerGrants());

describe("Settings → Task types", () => {
  it("un Project Lead vede i tipi nell'ordine col numero di task; l'archiviato sotto l'interruttore", async () => {
    const list = await open(LEAD);
    expect(names(list)).toEqual(["Brief", "Creative", "Media plan"]);
    expect(within(list).getByRole("listitem", { name: "Creative" })).toHaveTextContent("2 tasks");
    await userEvent.click(screen.getByRole("switch", { name: "Show archived" }));
    expect(await within(list).findByRole("listitem", { name: "Print" })).toHaveTextContent("archived");
  });

  it("aggiunge un tipo in fondo; un nome già usato lo dice nel dialogo", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(screen.getByRole("button", { name: "New task type" }));
    let dialog = await screen.findByRole("dialog", { name: "New task type" });
    await user.type(within(dialog).getByLabelText("Name"), "creative");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("There is already a task type called creative.");
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.type(within(dialog).getByLabelText("Name"), "Analytics");
    await user.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(names(list)).toEqual(["Brief", "Creative", "Media plan", "Analytics"]));
    dialog = screen.queryByRole("dialog") as HTMLElement;
    expect(dialog).toBeNull();
  });

  it("rinomina, sposta e archivia", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(within(list).getByRole("button", { name: "Rename Brief" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename Brief" });
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.type(within(dialog).getByLabelText("Name"), "Kick-off");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(names(list)).toEqual(["Kick-off", "Creative", "Media plan"]));
    expect(within(list).getByRole("button", { name: "Move Kick-off up" })).toBeDisabled();
    await user.click(within(list).getByRole("button", { name: "Move Media plan up" }));
    await waitFor(() => expect(names(list)).toEqual(["Kick-off", "Media plan", "Creative"]));
    await user.click(within(list).getByRole("button", { name: "Archive Creative" }));
    const confirm = await screen.findByRole("dialog", { name: "Archive Creative?" });
    await user.click(within(confirm).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(names(list)).toEqual(["Kick-off", "Media plan"]));
    expect(state.projectTaskTypes.find((x) => x.id === "ptt-mkx-creative")!.archivedAt).not.toBeNull();
  });

  it("fetta 4b: Claude su un tipo — analisi, istruzioni e chi rivede; la riga lo dice", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(within(list).getByRole("button", { name: "Claude on Brief" }));
    const dialog = await screen.findByRole("dialog", { name: "Claude on “Brief”" });
    expect(within(dialog).queryByLabelText("Instructions for Claude")).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText("Claude's work"), "analysis");
    await user.type(within(dialog).getByLabelText("Instructions for Claude"), "Tre concorrenti, prezzi e recensioni.");
    await user.selectOptions(within(dialog).getByLabelText("Who reviews"), "role:project_lead");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(state.projectTaskTypes.find((x) => x.id === "ptt-mkx-brief")).toMatchObject({
      claudeWork: "analysis",
      claudeInstructions: "Tre concorrenti, prezzi e recensioni.",
      reviewer: { role: "project_lead" },
    });
    expect(await within(list).findByRole("listitem", { name: "Brief" })).toHaveTextContent("Claude: web analysis");
  });

  it("review C2: un revisore non più valido compare disattivato e non blocca il salvataggio; le scelte sono solo chi può confermare", async () => {
    const user = userEvent.setup();
    grantProjectRole("p-sara", "prj-mkx", "viewer");
    const brief = state.projectTaskTypes.find((x) => x.id === "ptt-mkx-brief")!;
    Object.assign(brief, { claudeWork: "analysis", reviewer: { personId: "p-sara" } });
    const list = await open(LEAD);
    await user.click(within(list).getByRole("button", { name: "Claude on Brief" }));
    const dialog = await screen.findByRole("dialog", { name: "Claude on “Brief”" });
    const select = within(dialog).getByLabelText("Who reviews") as HTMLSelectElement;
    const stale = within(select).getByRole("option", { name: "No longer valid: cannot confirm" }) as HTMLOptionElement;
    expect(stale.disabled).toBe(true);
    expect(within(select).queryByRole("option", { name: /Sara/ })).toBeNull();
    expect(within(select).queryByRole("option", { name: "Viewer" })).toBeNull();
    await user.type(within(dialog).getByLabelText("Instructions for Claude"), "Prezzi medi.");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(brief).toMatchObject({ claudeInstructions: "Prezzi medi.", reviewer: { personId: "p-sara" } });
  });

  it("verifica della review, C2: un revisore VALIDO per permesso in più non è «non più valido», e un ruolo fatto a mano con `tickets.edit` è fra le scelte", async () => {
    const user = userEvent.setup();
    grantProjectRole("p-sara", "prj-mkx", "viewer");
    grantProjectPermission("p-sara", "prj-mkx", "tickets.edit");
    writeAccess((s) => {
      s.roles.push({ id: "role-rev", key: "rm-rev", scope: "project", name: "Market reviewers", preset: false, permissions: ["tickets.view_all", "tickets.edit"] });
    });
    const brief = state.projectTaskTypes.find((x) => x.id === "ptt-mkx-brief")!;
    Object.assign(brief, { claudeWork: "analysis", reviewer: { personId: "p-sara" } });
    const list = await open(LEAD);
    await user.click(within(list).getByRole("button", { name: "Claude on Brief" }));
    const dialog = await screen.findByRole("dialog", { name: "Claude on “Brief”" });
    const select = within(dialog).getByLabelText("Who reviews") as HTMLSelectElement;
    expect(await within(select).findByRole("option", { name: "Market reviewers" })).toBeInTheDocument();
    expect(within(select).queryByRole("option", { name: "No longer valid: cannot confirm" })).toBeNull();
    expect(select.value).toBe("person:p-sara");
    await user.selectOptions(select, "Market reviewers");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(brief.reviewer).toEqual({ role: "rm-rev" });
  });

  it("un Developer li legge senza poterli cambiare", async () => {
    const list = await open(DEV);
    expect(names(list)).toEqual(["Brief", "Creative", "Media plan"]);
    expect(screen.queryByRole("button", { name: "New task type" })).toBeNull();
    expect(within(list).queryByRole("button", { name: /Rename|Archive|Move/ })).toBeNull();
  });
});

describe("il dialogo di un tipo (review della #215)", () => {
  const errorText = (r: { reason?: string }) => (r.reason === "name" ? "Give it a name, up to 80 characters." : "other");

  it("un nome vuoto (dopo il trim) si ferma nel client, col messaggio del nome", async () => {
    const onSave = vi.fn();
    renderWithData(<TaskTypeDialog errorText={errorText} onSave={onSave} onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "New task type" });
    await userEvent.type(within(dialog).getByLabelText("Name"), "   ");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Give it a name, up to 80 characters.");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("un 5xx o la rete giù: il messaggio, e il dialogo non resta bloccato", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("500"));
    const onClose = vi.fn();
    renderWithData(<TaskTypeDialog errorText={errorText} onSave={onSave} onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "New task type" });
    await userEvent.type(within(dialog).getByLabelText("Name"), "Analytics");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Couldn't save. Try again.");
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("il conteggio delle task di un tipo si rilegge (review della #215)", () => {
  function Probe() {
    const types = useProjectTaskTypes("prj-mkx").data;
    const update = useUpdateTask();
    const bulk = useBulkUpdateTasks();
    const create = useCreateTask();
    const brief = types && types.ok ? types.items.find((x) => x.id === "ptt-mkx-brief") : undefined;
    return (
      <div>
        <span data-testid="count">{brief?.taskCount ?? "-"}</span>
        <button type="button" onClick={() => update.mutate({ id: "t-mkx-4", patch: { taskTypeId: "ptt-mkx-brief" } })}>
          one
        </button>
        <button type="button" onClick={() => bulk.mutate({ ids: ["t-mkx-1"], patch: { type: "bug" } })}>
          bulk
        </button>
        <button type="button" onClick={() => create.mutate({ projectId: "prj-mkx", title: "Nuova", taskTypeId: "ptt-mkx-brief" })}>
          create
        </button>
      </div>
    );
  }

  it("dopo una patch del tipo (singola o in blocco) il conteggio è quello nuovo", async () => {
    renderWithData(<Probe />, { personId: LEAD });
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));
    await userEvent.click(screen.getByRole("button", { name: "one" }));
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));
    // Un tipo neutro diverso dall'attività toglie il tipo di progetto: il conteggio scende.
    await userEvent.click(screen.getByRole("button", { name: "bulk" }));
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("1"));
    // Anche una task NATA col tipo (useCreateTask).
    await userEvent.click(screen.getByRole("button", { name: "create" }));
    await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("2"));
  });
});
