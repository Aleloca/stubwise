import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// La pagina del traguardo (Wilco 1d, 15 dic 2026, D9): i campi dei gruppi dei
// traguardi con la bozza di Claude, le task del traguardo, la storia (D5);
// sola lettura per chi non ha `tickets.edit`.

const LEAD = "p-laura";
const VIEWER = "p-marco";
const SPRING = "ms-mkx-1";

async function open(personId: string) {
  renderRoute(`/p/MKX/milestones/${SPRING}`, personId);
  return screen.findByRole("list", { name: "Campaign" });
}
const row = (list: HTMLElement, label: string) => within(list).getByRole("listitem", { name: label });

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, "prj-mkx", "project_lead");
  grantProjectRole(VIEWER, "prj-mkx", "viewer");
});
afterEach(() => resetViewerGrants());

describe("Traguardo → pagina", () => {
  it("nome, campi con la bozza di Claude, le sue task", async () => {
    const list = await open(LEAD);
    expect(screen.getByRole("heading", { level: 1, name: "Spring campaign" })).toBeInTheDocument();
    expect(row(list, "Owner")).toHaveTextContent("Giulia");
    const launch = row(list, "Launch date");
    await waitFor(() => expect(within(launch).getByText(/Claude's draft/)).toBeInTheDocument());
    expect(within(launch).getByRole("link", { name: "Trade fair calendar" })).toHaveAttribute("href", "https://example.com/trade-fair-calendar");
    const own = state.tasks.filter((x) => x.milestoneId === SPRING);
    const tasks = screen.getByRole("list", { name: "Tasks" });
    expect(within(tasks).getAllByRole("listitem")).toHaveLength(own.length);
  });

  it("modifica un campo e conferma la bozza: la storia lo racconta", async () => {
    const user = userEvent.setup();
    const list = await open(LEAD);
    await user.click(within(row(list, "Owner")).getByRole("button", { name: "Edit Owner" }));
    const input = within(row(list, "Owner")).getByLabelText("Value of Owner");
    await user.clear(input);
    await user.type(input, "Anna");
    await user.click(within(row(list, "Owner")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(row(list, "Owner")).toHaveTextContent("Anna"));
    await user.click(await within(row(list, "Launch date")).findByRole("button", { name: "Confirm Claude's draft for Launch date" }));
    await waitFor(() => expect(within(row(list, "Launch date")).queryByText(/Claude's draft/)).toBeNull());
    const history = await screen.findByRole("list", { name: "History" });
    await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(2));
    const [last, first] = within(history).getAllByRole("listitem");
    expect(first).toHaveTextContent(/changed Owner/);
    expect(first).toHaveTextContent("Giulia → Anna");
    expect(last).toHaveTextContent(/confirmed Claude's draft for Launch date/);
    expect(last).toHaveTextContent("— → 2027-03-15");
  });

  it("chi legge soltanto: i campi sì, nessun Modifica, Conferma né «Manage milestones»", async () => {
    const list = await open(VIEWER);
    expect(row(list, "Owner")).toHaveTextContent("Giulia");
    await waitFor(() => expect(within(row(list, "Launch date")).getByText(/Claude's draft/)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage milestones" })).toBeNull();
  });

  it("un traguardo che non c'è lo dice", async () => {
    renderRoute("/p/MKX/milestones/ms-nope", LEAD);
    expect(await screen.findByText("This milestone doesn't exist, or you can't see it.")).toBeInTheDocument();
  });
});
