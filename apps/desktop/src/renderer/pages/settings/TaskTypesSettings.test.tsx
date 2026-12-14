import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// La sezione «Task types» delle impostazioni di progetto (Wilco 1a, Task 8):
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

  it("un Developer li legge senza poterli cambiare", async () => {
    const list = await open(DEV);
    expect(names(list)).toEqual(["Brief", "Creative", "Media plan"]);
    expect(screen.queryByRole("button", { name: "New task type" })).toBeNull();
    expect(within(list).queryByRole("button", { name: /Rename|Archive|Move/ })).toBeNull();
  });
});
