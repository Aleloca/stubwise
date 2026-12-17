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

// Sviluppo prodotti, fetta 4.2 nel costruttore: le form di «trova task», «chiedi una
// decisione», «registra decisione» e «aggiorna task», e il rifiuto di un dato
// di Claude nel registro (`claude_in_decision`).

const GIULIA = "p-giulia";
const settle = () => act(() => new Promise((r) => setTimeout(r, 500)));
const AUTO = { mode: "auto" } as const;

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
    name: "Fasi",
    projectId,
    flow: { trigger: { kind: "stubwise", event: "task_closed" }, steps, titleTemplate: "{{task.titolo}}" },
  });
  renderRoute(`/automations/${a.code}/edit?step=${stepId}`, GIULIA);
  await screen.findByRole("tree");
  return a;
}
const savedStep = (automationId: string, i: number) => state.automations.find((x) => x.id === automationId)!.versions.at(-1)!.flow.steps[i]!;

describe("Sviluppo prodotti, fetta 4.2 nel costruttore", () => {
  it("«Chiedi una decisione»: la task dell'evento, la domanda e le opzioni; la bozza le salva", async () => {
    const a = await open([{ id: "d", kind: "askDecision", taskKey: "", who: { personId: GIULIA }, question: "", options: [], approval: AUTO }], "d");
    const panel = await screen.findByRole("region", { name: "What it does" });
    fireEvent.change(within(panel).getByRole("combobox", { name: "Task" }), { target: { value: "task.id" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Add an option" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Option 1" }), { target: { value: "Approvato" } });
    expect(within(panel).getByText(/waits for the answer with no deadline/)).toBeInTheDocument();
    await settle();
    expect(savedStep(a.id, 0)).toMatchObject({ taskKey: "task.id", options: ["Approvato"] });
  });

  it("«Trova task» e «Aggiorna task»: il nome dei dati, poi la task trovata da aggiornare", async () => {
    const a = await open(
      [
        { id: "f", kind: "findTask", milestoneKey: null, taskTypeId: null, openOnly: true, as: "", approval: AUTO },
        { id: "u", kind: "updateTask", taskKey: "", approval: AUTO },
      ],
      "f",
    );
    const find = await screen.findByRole("region", { name: "What it does" });
    fireEvent.change(within(find).getByRole("textbox", { name: /Name/ }), { target: { value: "fase" } });
    fireEvent.change(within(find).getByRole("combobox", { name: "Milestone from data" }), { target: { value: "task.traguardo.id" } });
    await settle();
    expect(savedStep(a.id, 0)).toMatchObject({ as: "fase", milestoneKey: "task.traguardo.id", openOnly: true });
    // Review 15: la form di «aggiorna task» si tocca davvero: la task trovata e lo stato.
    await userEvent.click(screen.getByRole("tree").querySelector<HTMLElement>('[data-tree-row="u"]')!.firstElementChild as HTMLElement);
    const update = await screen.findByRole("region", { name: "What it does" });
    await waitFor(() => expect(within(update).getByRole("combobox", { name: "Task" })).toBeInTheDocument());
    fireEvent.change(within(update).getByRole("combobox", { name: "Task" }), { target: { value: "fase.id" } });
    const status = within(update).getByRole("combobox", { name: "Status" });
    const active = [...(status as HTMLSelectElement).options].find((o) => o.value !== "")!.value;
    fireEvent.change(status, { target: { value: active } });
    await settle();
    expect(savedStep(a.id, 1)).toMatchObject({ taskKey: "fase.id", statusId: active });
  });

  it("i problemi sotto i campi (review 8): chi decide, cosa cambiare, il progetto", async () => {
    await open([{ id: "d", kind: "askDecision", taskKey: "task.id", who: { personId: "" }, question: "Ok?", options: [], approval: AUTO }], "d");
    expect(await screen.findAllByText("Incomplete: choose who decides")).not.toHaveLength(0);
  });

  it("«Aggiorna task» senza niente da cambiare, e fuori da un progetto (review 8)", async () => {
    await open([{ id: "u", kind: "updateTask", taskKey: "task.id", approval: AUTO }], "u");
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).getByText("Incomplete: choose at least one thing to change")).toBeInTheDocument();
  });

  it("in un'automazione generale «trova task» dice che vale solo in un progetto (review 8)", async () => {
    await open([{ id: "f", kind: "findTask", milestoneKey: null, taskTypeId: null, openOnly: true, as: "fase", approval: AUTO }], "f", null);
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).getByText("This step works only in an automation of a project.")).toBeInTheDocument();
  });

  it("eliminare «trova task» avvisa che «aggiorna task» perde la task trovata (review 10)", async () => {
    await open(
      [
        { id: "f", kind: "findTask", milestoneKey: null, taskTypeId: null, openOnly: true, as: "fase", approval: AUTO },
        { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: null, approval: AUTO },
      ],
      "f",
    );
    const row = screen.getByRole("tree").querySelector<HTMLElement>('[data-tree-row="f"]')!;
    row.focus();
    await userEvent.keyboard("{Delete}");
    const dialog = await screen.findByRole("dialog", { name: /Delete step 1/ });
    expect(dialog.querySelector("[data-delete-broken]")).toHaveTextContent(/Step 1 uses data from it/);
  });

  it("«Aggiorna task» su una task di tipo noto offre solo i campi di quel tipo (review 12)", async () => {
    // Un secondo tipo coi suoi campi: non deve comparire.
    const brief = state.customFieldGroups.find((g) => g.id === "cfg-mkx-brief")!;
    state.customFieldGroups.push({ ...brief, id: "cfg-mkx-creative", name: "Creative", taskTypeId: "ptt-mkx-creative" });
    const budget = state.customFields.find((f) => f.id === "cf-mkx-budget")!;
    state.customFields.push({ ...budget, id: "cf-mkx-copy", groupId: "cfg-mkx-creative", key: "copy_words", label: "Copy words", type: "text", config: {} });
    await open(
      [
        { id: "f", kind: "findTask", milestoneKey: null, taskTypeId: "ptt-mkx-brief", openOnly: true, as: "fase", approval: AUTO },
        { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: null, approval: AUTO },
      ],
      "u",
    );
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).getByLabelText("Budget")).toBeInTheDocument();
    expect(within(panel).queryByLabelText("Copy words")).toBeNull();
  });

  it("«Aggiorna task»: un valore di un campo di un altro tipo si vede e si toglie (ritocco dopo la #225)", async () => {
    const brief = state.customFieldGroups.find((g) => g.id === "cfg-mkx-brief")!;
    state.customFieldGroups.push({ ...brief, id: "cfg-mkx-creative", name: "Creative", taskTypeId: "ptt-mkx-creative" });
    const budget = state.customFields.find((f) => f.id === "cf-mkx-budget")!;
    state.customFields.push({ ...budget, id: "cf-mkx-copy", groupId: "cfg-mkx-creative", key: "copy_words", label: "Copy words", type: "text", config: {} });
    const a = await open(
      [
        { id: "f", kind: "findTask", milestoneKey: null, taskTypeId: "ptt-mkx-brief", openOnly: true, as: "fase", approval: AUTO },
        { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: null, fields: [{ key: "copy_words", value: "300" }], approval: AUTO },
      ],
      "u",
    );
    const panel = await screen.findByRole("region", { name: "What it does" });
    const row = within(panel).getByText(/A value for “copy_words”, a field this task's type doesn't have/).parentElement!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await settle();
    expect(savedStep(a.id, 1)).toMatchObject({ fields: [] });
    expect(within(panel).queryByText(/copy_words/)).toBeNull();
  });

  it("col tipo della task sconosciuto, o per un campo che non è di nessun altro tipo, non segna niente (review della #227, 6)", async () => {
    await open(
      [{ id: "u", kind: "updateTask", taskKey: "task.id", statusId: null, fields: [{ key: "budget", value: "3" }, { key: "archiviato", value: "x" }], approval: AUTO }],
      "u",
    );
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).queryByText(/a field this task's type doesn't have/)).toBeNull();
  });

  it("col tipo noto, un campo archiviato (di nessun tipo vivo) non si segna da togliere", async () => {
    await open(
      [
        { id: "f", kind: "findTask", milestoneKey: null, taskTypeId: "ptt-mkx-brief", openOnly: true, as: "fase", approval: AUTO },
        { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: null, fields: [{ key: "archiviato", value: "x" }], approval: AUTO },
      ],
      "u",
    );
    const panel = await screen.findByRole("region", { name: "What it does" });
    expect(within(panel).queryByText(/a field this task's type doesn't have/)).toBeNull();
  });

  it("«Registra decisione» con un campo di Claude: `claude_in_decision` fra i problemi", async () => {
    const claude: Step = {
      id: "cl",
      kind: "claude",
      instruction: "Riassumi",
      inputs: ["task.titolo"],
      outcomes: [],
      fields: [{ key: "sintesi", label: "Sintesi", type: "text" }],
      branches: {},
    };
    await open(
      [claude, { id: "r", kind: "recordDecision", title: "Fase", decision: "{{sintesi}}", context: "", consequences: "", taskKey: "task.id", decidedBy: null, approval: AUTO }],
      "r",
    );
    expect(await screen.findAllByText("The decision log doesn't take data written by Claude")).not.toHaveLength(0);
  });
});
