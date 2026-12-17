import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations as automationsApi, resetApi, setLatency } from "../../../data/api";
import { setSessionPersonId } from "../../../data/session";
import { state } from "../../../data/store";
import type { Step } from "../../../data/types";
import { resetViewerGrants } from "../../../data/viewer";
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

async function open(steps: Step[], stepId: string) {
  setSessionPersonId(GIULIA);
  const a = await automationsApi.createAutomation({
    name: "Fasi",
    projectId: "prj-mkx",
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
