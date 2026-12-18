import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations as automationsApi, resetApi, setLatency } from "../../../data/api";
import { setSessionPersonId } from "../../../data/session";
import { state } from "../../../data/store";
import type { Step } from "../../../data/types";
import { grantInstancePermission, resetViewerGrants } from "../../../data/viewer";
import { DOCKED_PANEL_QUERY } from "../../../layout/useDetailPanel";
import { clearToasts } from "../../../tasks-ui/Toast";
import { renderRoute } from "../../../test/renderRoute";
import { setMatchMedia } from "../../../test/setup";

// Sviluppo prodotti, fetta 5 nel costruttore: il passo «crea cartella Google» —
// nel menu dei passi, la form col traguardo scelto fra i dati che portano l'id
// di un traguardo, la frase dell'albero, i problemi (traguardo mancante, solo
// nel progetto dell'automazione) e i dati che offre ai passi dopo.

const GIULIA = "p-giulia";
const settle = () => act(() => new Promise((r) => setTimeout(r, 500)));
const AUTO = { mode: "auto" } as const;
const folderStep = (milestoneKey = ""): Step => ({ id: "c", kind: "createDriveFolder", milestoneKey, approval: AUTO });

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(DOCKED_PANEL_QUERY, true);
});
afterEach(() => {
  resetViewerGrants();
  clearToasts();
});

async function open(steps: Step[], stepId: string, projectId: string | null = "prj-mkx") {
  setSessionPersonId(GIULIA);
  if (projectId === null) grantInstancePermission(GIULIA, "automations.general.manage");
  const a = await automationsApi.createAutomation({
    name: "Cartelle",
    projectId,
    flow: { trigger: { kind: "stubwise", event: "task_closed" }, steps, titleTemplate: "{{task.titolo}}" },
  });
  renderRoute(`/automations/${a.code}/edit?step=${stepId}`, GIULIA);
  await screen.findByRole("tree");
  return a;
}
const savedStep = (automationId: string, i: number) => state.automations.find((x) => x.id === automationId)!.versions.at(-1)!.flow.steps[i]!;
const rowEl = (id: string) => screen.getByRole("tree").querySelector<HTMLElement>(`[data-tree-row="${id}"]`)!;

describe("Sviluppo prodotti, fetta 5 nel costruttore", () => {
  it("il menu dei passi offre «Crea una cartella Google», e il passo nasce incompleto", async () => {
    await open([{ id: "n", kind: "notify", who: { personId: GIULIA }, text: "Ciao", approval: AUTO }], "n");
    rowEl("n").focus();
    await userEvent.keyboard("a");
    const menu = await screen.findByRole("dialog", { name: "Add a step" });
    expect(within(menu).getByRole("option", { name: /Create a Google folder/ })).toHaveTextContent("The milestone's folder, with the project's subfolders");
    await userEvent.type(within(menu).getByRole("combobox"), "google folder");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getAllByText("Incomplete: choose the milestone").length).toBeGreaterThan(0));
    await settle();
    expect(state.automations.at(-1)!.versions.at(-1)!.flow.steps.map((s) => s.kind)).toEqual(["notify", "createDriveFolder"]);
  });

  it("la form: il traguardo dai dati (quello della task), la nota sul service account; la bozza lo salva", async () => {
    const a = await open([folderStep()], "c");
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).getByText("Incomplete: choose the milestone")).toBeInTheDocument();
    expect(within(panel).getByText(/The instance's service account creates it in the project's parent folder/)).toBeInTheDocument();
    const select = within(panel).getByRole("combobox", { name: "Milestone" });
    // Solo i dati con l'id di un traguardo.
    expect([...(select as HTMLSelectElement).options].map((o) => o.value)).toEqual(["", "task.traguardo.id"]);
    fireEvent.change(select, { target: { value: "task.traguardo.id" } });
    await settle();
    expect(savedStep(a.id, 0)).toMatchObject({ kind: "createDriveFolder", milestoneKey: "task.traguardo.id" });
    await waitFor(() => expect(within(panel).queryByText("Incomplete: choose the milestone")).toBeNull());
    // La frase dell'albero, col traguardo come gettone.
    expect(rowEl("c")).toHaveTextContent(/Create the Google folder of/);
    expect(rowEl("c")).toHaveTextContent(/by the instance's service account/);
  });

  it("i passi dopo leggono il link e il nome della cartella", async () => {
    await open([folderStep("task.traguardo.id"), { id: "n", kind: "notify", who: { personId: GIULIA }, text: "", approval: AUTO }], "n");
    const panel = await screen.findByRole("region", { name: "What it does" });
    await userEvent.click(within(panel).getByRole("button", { name: /Insert data into/ }));
    const picker = await screen.findByRole("dialog", { name: /data/i });
    expect(within(picker).getByText("Step 1 · Google folder")).toBeInTheDocument();
    expect(within(picker).getByText("Folder link")).toBeInTheDocument();
    expect(within(picker).getByText("Folder name")).toBeInTheDocument();
  });

  it("in un'automazione generale dice che vale solo in un progetto", async () => {
    await open([folderStep("task.traguardo.id")], "c", null);
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).getByText("This step works only in an automation of a project.")).toBeInTheDocument();
  });
});
