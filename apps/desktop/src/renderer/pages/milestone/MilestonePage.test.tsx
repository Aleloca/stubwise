import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetApi, setLatency } from "../../data/api";
import { state } from "../../data/store";
import { grantProjectRole, resetViewerGrants } from "../../data/viewer";
import { renderRoute } from "../../test/renderRoute";

// La pagina del traguardo (Sviluppo prodotti, fetta 1d, 15 dic 2026, D9): i campi dei gruppi dei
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
    // K8: sotto l'h1 le sezioni sono h2.
    expect(screen.getByRole("heading", { level: 2, name: "Campaign" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "History" })).toBeInTheDocument();
    expect(row(list, "Owner")).toHaveTextContent("Giulia");
    const launch = row(list, "Launch date");
    await waitFor(() => expect(within(launch).getByText(/Claude's draft/)).toBeInTheDocument());
    // Fetta 4b (review): il testo del link di una fonte è il dominio vero dell'URL; il titolo (da fuori) resta accanto.
    expect(within(launch).getByRole("link", { name: "example.com" })).toHaveAttribute("href", "https://example.com/trade-fair-calendar");
    expect(launch).toHaveTextContent("Trade fair calendar");
    const own = state.tasks.filter((x) => x.milestoneId === SPRING);
    const tasks = await screen.findByRole("list", { name: "Tasks" });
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

  it("un traguardo che non c'è lo dice, con la strada per tornare (K5)", async () => {
    renderRoute("/p/MKX/milestones/ms-nope", LEAD);
    expect(await screen.findByText("This milestone doesn't exist, or you can't see it.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the project overview" })).toHaveAttribute("href", expect.stringContaining("/p/MKX/overview"));
  });

  it("K5: eliminare il traguardo da «Manage milestones» aperto dalla pagina porta alla panoramica", async () => {
    const user = userEvent.setup();
    const router = renderRoute(`/p/MKX/milestones/${SPRING}`, LEAD);
    await screen.findByRole("heading", { level: 1, name: "Spring campaign" });
    await user.click(screen.getByRole("button", { name: "Manage milestones" }));
    const dialog = await screen.findByRole("dialog");
    const item = dialog.querySelector(`[data-manage-milestone="${SPRING}"]`) as HTMLElement;
    await user.click(within(item).getByRole("button", { name: /More|Actions/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/MKX/overview"));
    expect(state.milestones.some((m) => m.id === SPRING)).toBe(false);
  });

  it("K7: la storia dice chi come nella task («Stubwise» senza persona, come «System» della task) e l'ora", async () => {
    state.milestoneActivity.push({ id: "mact-x", milestoneId: SPRING, actorId: null, at: "2026-12-14T09:00:00Z", fieldId: "cf-mkx-owner", fieldLabel: "Owner", fieldType: "text", confirmedDraft: false, from: "Giulia", to: "Anna" });
    await open(LEAD);
    const history = await screen.findByRole("list", { name: "History" });
    const [entry] = within(history).getAllByRole("listitem");
    expect(entry).toHaveTextContent(/^Stubwise changed Owner/);
    expect(within(entry!).getByRole("time")).toHaveAttribute("datetime", "2026-12-14T09:00:00Z");
  });
});
