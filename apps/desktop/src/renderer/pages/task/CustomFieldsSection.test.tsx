import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// I campi personalizzati nel dettaglio della task (Sviluppo prodotti, fetta 1c, 14 dic 2026):
// un blocco per gruppo del tipo, i valori confermati, la modifica di un campo,
// la bozza di Claude con fonti e stima, Conferma e Scarta; sola lettura per
// chi non ha `tickets.edit`.

const LEAD = "p-laura";
const VIEWER = "p-marco";

async function open(personId: string) {
  renderRoute("/p/MKX/tasks?task=MKX-1", personId);
  return screen.findByRole("list", { name: "Brief" });
}
const row = (list: HTMLElement, label: string) =>
  within(list).getByRole("listitem", { name: label });

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-mkx", "project_lead");
  grantProjectRole(VIEWER, "prj-mkx", "viewer");
});
afterEach(() => resetViewerGrants());

describe("Task → campi personalizzati", () => {
  it("i valori confermati del gruppo del tipo; la bozza di Claude con stima e fonti", async () => {
    const list = await open(LEAD);
    expect(row(list, "Budget")).toHaveTextContent("12,000");
    expect(row(list, "Main channel")).toHaveTextContent("Social");
    const audience = row(list, "Target audience");
    await waitFor(() =>
      expect(within(audience).getByText(/Families renovating a kitchen/)).toBeInTheDocument(),
    );
    expect(audience).toHaveTextContent("estimate");
    // Fetta 4b: il testo del link è il dominio vero dell'URL; il titolo (da fuori) resta accanto, come testo.
    expect(within(audience).getByRole("link", { name: "example.com" })).toHaveAttribute(
      "href",
      "https://example.com/kitchen-market-report",
    );
    expect(within(audience).queryByRole("link", { name: "Kitchen market report" })).toBeNull();
    expect(audience).toHaveTextContent("Kitchen market report");
    // Il campo archiviato non c'è.
    expect(within(list).queryByRole("listitem", { name: "Notes" })).toBeNull();
  });

  it("modifica un campo; un valore sbagliato si dice e non si salva; la storia lo racconta", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(within(row(list, "Budget")).getByRole("button", { name: "Edit Budget" }));
    const input = within(row(list, "Budget")).getByLabelText("Value of Budget");
    await user.clear(input);
    await user.type(input, "9.999");
    await user.click(within(row(list, "Budget")).getByRole("button", { name: "Save" }));
    expect(await within(row(list, "Budget")).findByRole("alert")).toHaveTextContent("doesn't fit");
    await user.clear(input);
    await user.type(input, "15000");
    await user.click(within(row(list, "Budget")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(row(list, "Budget")).toHaveTextContent("15,000"));
    expect(
      state.customFieldValues.find((v) => v.taskId === "t-mkx-1" && v.fieldId === "cf-mkx-budget")!
        .value,
    ).toBe(15000);
    expect(await screen.findByText(/Budget: 12000 → 15000/)).toBeInTheDocument();
  });

  it("Conferma: la bozza diventa il valore, e la storia lo dice", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(
      await within(row(list, "Target audience")).findByRole("button", {
        name: "Confirm Claude's draft for Target audience",
      }),
    );
    await waitFor(() =>
      expect(
        within(row(list, "Target audience")).queryByRole("button", { name: /Confirm/ }),
      ).toBeNull(),
    );
    expect(row(list, "Target audience")).toHaveTextContent("Families renovating a kitchen");
    expect(await screen.findByText(/confirmed Claude's draft/)).toBeInTheDocument();
  });

  it("Scarta: la bozza se ne va, il confermato resta", async () => {
    const user = userEvent.setup();
    state.customFieldValues.find((v) => v.fieldId === "cf-mkx-budget")!.draft = {
      value: 20000,
      meta: { sources: [], estimate: false, note: null, provider: null },
      byId: "p-claude",
      at: "2026-12-14T10:00:00Z",
    };
    const list = await open(LEAD);
    await user.click(
      await within(row(list, "Budget")).findByRole("button", {
        name: "Discard Claude's draft for Budget",
      }),
    );
    await waitFor(() =>
      expect(within(row(list, "Budget")).queryByText(/Claude's draft/)).toBeNull(),
    );
    expect(row(list, "Budget")).toHaveTextContent("12,000");
  });

  it("K1: cambiare il tipo dal dettaglio rilegge i campi e i valori del tipo nuovo", async () => {
    // Un gruppo sul tipo «Media plan» con un valore già scritto su MKX-1 (nascosto finché la task è Brief).
    state.customFieldGroups.push({ id: "cfg-mkx-media", projectId: "prj-mkx", name: "Media", appliesTo: "task_type", taskTypeId: "ptt-mkx-media", position: 1, archivedAt: null, createdAt: "2026-10-02T09:00:00Z", createdById: "p-giulia" });
    state.customFields.push({ id: "cf-mkx-reach", projectId: "prj-mkx", groupId: "cfg-mkx-media", key: "reach", label: "Reach", type: "number", required: false, config: { decimals: 0 }, position: 1, archivedAt: null, createdAt: "2026-10-02T09:00:00Z", createdById: "p-giulia" });
    state.customFieldValues.push({ taskId: "t-mkx-1", fieldId: "cf-mkx-reach", value: 4000, updatedAt: "2026-10-05T10:00:00Z", updatedById: "p-giulia", draft: null });
    const user = userEvent.setup();
    await open(LEAD);
    await user.click(await screen.findByRole("button", { name: /^Type: .*\. Change$/ }));
    const menu = await screen.findByRole("menu", { name: "Type of MKX-1" });
    await user.click(within(menu).getByRole("menuitemradio", { name: "Media plan" }));
    const media = await screen.findByRole("list", { name: "Media" });
    await waitFor(() => expect(row(media, "Reach")).toHaveTextContent("4,000"));
  });

  it("K2: la virgola dei decimali si legge; un numero che non si legge non cancella il valore", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(within(row(list, "Budget")).getByRole("button", { name: "Edit Budget" }));
    const input = within(row(list, "Budget")).getByLabelText("Value of Budget");
    await user.clear(input);
    await user.type(input, "dodici");
    await user.click(within(row(list, "Budget")).getByRole("button", { name: "Save" }));
    expect(await within(row(list, "Budget")).findByRole("alert")).toHaveTextContent("doesn't fit");
    expect(state.customFieldValues.find((v) => v.taskId === "t-mkx-1" && v.fieldId === "cf-mkx-budget")!.value).toBe(12000);
    await user.clear(input);
    await user.type(input, "12.500,50");
    await user.click(within(row(list, "Budget")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(state.customFieldValues.find((v) => v.taskId === "t-mkx-1" && v.fieldId === "cf-mkx-budget")!.value).toBe(12500.5));
  });

  it("K2: una data che il browser non legge (badInput) non cancella il valore", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    state.customFields.push({ id: "cf-mkx-start", projectId: "prj-mkx", groupId: "cfg-mkx-brief", key: "start", label: "Start", type: "date", required: false, config: {}, position: 9, archivedAt: null, createdAt: "2026-10-02T09:00:00Z", createdById: "p-giulia" });
    state.customFieldValues.push({ taskId: "t-mkx-1", fieldId: "cf-mkx-start", value: "2026-11-02", updatedAt: "2026-10-05T10:00:00Z", updatedById: "p-giulia", draft: null });
    void list;
    cleanup();
    const again = await open(LEAD);
    await user.click(within(row(again, "Start")).getByRole("button", { name: "Edit Start" }));
    const input = within(row(again, "Start")).getByLabelText("Value of Start") as HTMLInputElement;
    await user.clear(input);
    Object.defineProperty(input, "validity", { value: { ...input.validity, badInput: true } });
    await user.click(within(row(again, "Start")).getByRole("button", { name: "Save" }));
    expect(await within(row(again, "Start")).findByRole("alert")).toHaveTextContent("doesn't fit");
    expect(state.customFieldValues.find((v) => v.fieldId === "cf-mkx-start")!.value).toBe("2026-11-02");
  });

  it("K7: «true» scritto in un campo di testo resta «true» nella storia", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(within(row(list, "Target audience")).getByRole("button", { name: "Edit Target audience" }));
    await user.type(within(row(list, "Target audience")).getByLabelText("Value of Target audience"), "true");
    await user.click(within(row(list, "Target audience")).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Target audience/, { selector: "p" })).toHaveTextContent("true");
    expect(screen.queryByText(/Target audience.*Yes/)).toBeNull();
  });

  it("chi non ha tickets.edit li legge senza poterli cambiare né decidere le bozze", async () => {
    const list = await open(VIEWER);
    await within(row(list, "Target audience")).findByText(/Families renovating a kitchen/);
    expect(within(list).queryByRole("button")).toBeNull();
  });
});
