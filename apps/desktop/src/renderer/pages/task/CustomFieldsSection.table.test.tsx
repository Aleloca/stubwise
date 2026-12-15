import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";
import { strangersTo } from "../../test/strangers";

// I campi «tabella» e «persona» nella task e nel traguardo (Wilco 1e, 15 dic
// 2026): la tabella si legge e si riscrive intera (righe nuove, spostate,
// tolte), la bozza di Claude con le sue righe; una persona si sceglie fra
// quelle del progetto; chi la pagina non conosce è «Someone», e una tabella che
// lo nomina non si riscrive (D3).

const LEAD = "p-laura";
const SPRING = "ms-mkx-1";

async function openTask() {
  renderRoute("/p/MKX/tasks?task=MKX-1", LEAD);
  return screen.findByRole("list", { name: "Brief" });
}
const row = (list: HTMLElement, label: string) => within(list).getByRole("listitem", { name: label });
const stored = () => state.customFieldValues.find((r) => r.taskId === "t-mkx-1" && r.fieldId === "cf-mkx-competitors")!;

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-mkx", "project_lead");
});
afterEach(() => resetViewerGrants());

describe("Task → campo tabella", () => {
  it("le righe con le colonne; la bozza di Claude con la riga in più", async () => {
    const list = await openTask();
    const competitors = row(list, "Competitors");
    const table = within(competitors).getByRole("table", { name: "Competitors" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Name", "Price", "Link", "Rating"]);
    expect(within(table).getByRole("row", { name: "Row 1" })).toHaveTextContent("Cucine Nord");
    expect(within(table).getByRole("row", { name: "Row 1" })).toHaveTextContent("€8,900.00");
    const draft = await within(competitors).findByRole("table", { name: "Claude's draft for Competitors" });
    expect(within(draft).getAllByRole("row")).toHaveLength(4);
    expect(competitors).toHaveTextContent("3 rows");
  });

  it("si riscrive intera: una riga nuova, una spostata, una tolta; un numero sbagliato si dice", async () => {
    const user = userEvent.setup();
    const list = await openTask();
    await user.click(within(row(list, "Competitors")).getByRole("button", { name: "Edit Competitors" }));
    const editor = within(row(list, "Competitors")).getByRole("list", { name: "Rows of Competitors" });
    await user.click(within(row(list, "Competitors")).getByRole("button", { name: "Add row" }));
    await user.type(within(editor).getByLabelText("Name, row 3"), "Linea Sud");
    await user.type(within(editor).getByLabelText("Price, row 3"), "9,4x");
    await user.click(within(row(list, "Competitors")).getByRole("button", { name: "Save" }));
    expect(await within(row(list, "Competitors")).findByRole("alert")).toHaveTextContent("doesn't fit");
    const price = within(editor).getByLabelText("Price, row 3");
    await user.clear(price);
    await user.type(price, "9400");
    await user.click(within(editor).getByRole("button", { name: "Move row 3 up" }));
    await user.click(within(editor).getByRole("button", { name: "Remove row 1" }));
    await user.click(within(row(list, "Competitors")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect((stored().value as unknown as { cells: { name: string } }[]).map((r) => r.cells.name)).toEqual(["Linea Sud", "Casa Legno"]));
    // La riga tenuta ha il suo id; la nuova ne ha uno dato dal livello dati.
    const rows = stored().value as { id: string }[];
    expect(rows[1]!.id).toBe("cfr-mkx-2");
    expect(rows[0]!.id).not.toBe("cfr-mkx-1");
  });

  it("D3: una tabella che nomina qualcuno che chi guarda non conosce non si riscrive", async () => {
    // Una colonna persona, con uno sconosciuto in una cella.
    const field = state.customFields.find((f) => f.id === "cf-mkx-competitors")!;
    field.config.columns!.push({ id: "cfc-mkx-who", key: "who", label: "Who", type: "person", config: {}, archived: false });
    const [ghost] = strangersTo(LEAD);
    (stored().value as { cells: Record<string, unknown> }[])[0]!.cells.who = ghost;
    const list = await openTask();
    const competitors = row(list, "Competitors");
    expect(within(within(competitors).getByRole("table", { name: "Competitors" })).getByRole("row", { name: "Row 1" })).toHaveTextContent("Someone");
    expect(within(competitors).queryByRole("button", { name: "Edit Competitors" })).toBeNull();
    expect(competitors).toHaveTextContent("names someone you can't see");
  });
});

describe("Traguardo → campo persona", () => {
  it("il nome, la scelta fra le persone del progetto (niente Claude), la storia coi nomi", async () => {
    const user = userEvent.setup();
    renderRoute(`/p/MKX/milestones/${SPRING}`, LEAD);
    const list = await screen.findByRole("list", { name: "Campaign" });
    const approver = within(list).getByRole("listitem", { name: "Approver" });
    await waitFor(() => expect(approver).toHaveTextContent("Elena"));
    await user.click(within(approver).getByRole("button", { name: "Edit Approver" }));
    const select = within(approver).getByLabelText("Value of Approver");
    const names = within(select).getAllByRole("option").map((o) => o.textContent);
    expect(names.some((n) => n?.includes("Claude"))).toBe(false);
    await user.selectOptions(select, "p-paolo");
    await user.click(within(approver).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(approver).toHaveTextContent("Paolo"));
    const history = await screen.findByRole("list", { name: "History" });
    await waitFor(() => expect(history).toHaveTextContent(/Elena .* → Paolo/));
  });
});
