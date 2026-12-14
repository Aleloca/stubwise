import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// I campi personalizzati nel dettaglio della task (Wilco 1c, 14 dic 2026):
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
    expect(within(audience).getByRole("link", { name: "Kitchen market report" })).toHaveAttribute(
      "href",
      "https://example.com/kitchen-market-report",
    );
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
      meta: { sources: [], estimate: false, note: null },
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

  it("chi non ha tickets.edit li legge senza poterli cambiare né decidere le bozze", async () => {
    const list = await open(VIEWER);
    await within(row(list, "Target audience")).findByText(/Families renovating a kitchen/);
    expect(within(list).queryByRole("button")).toBeNull();
  });
});
