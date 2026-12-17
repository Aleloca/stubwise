import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations as automationsApi, resetApi, setLatency } from "../../data/api";
import { answerDecision, createTask, updateTask } from "../../data/api-mutations";
import { PEOPLE } from "../../data/seed/people";
import { setSessionPersonId } from "../../data/session";
import { state } from "../../data/store";
import type { Step } from "../../data/types";
import { resetViewerGrants } from "../../data/viewer";
import { DOCKED_PANEL_QUERY } from "../../layout/useDetailPanel";
import { clearToasts } from "../../tasks-ui/Toast";
import { renderRoute } from "../../test/renderRoute";
import { setMatchMedia } from "../../test/setup";

// Review 11 della 4.2: le righe del registro dei passi nuovi (l'attesa dice CHI
// deve decidere, le righe `ok` col link alla task) e la frase di stato (D10).

const MKX = "prj-mkx";
const OWNER = "p-giulia";
const AUTO = { mode: "auto" } as const;
const nameOf = (id: string) => PEOPLE.find((p) => p.id === id)!.name;
const statusOf = (family: "active" | "closed") =>
  [...state.statuses].filter((s) => s.projectId === MKX && s.family === family).sort((a, b) => a.order - b.order)[0]!.id;

beforeEach(() => {
  setLatency(0);
  resetApi();
  setMatchMedia(DOCKED_PANEL_QUERY, true);
  setSessionPersonId(OWNER);
});
afterEach(async () => {
  await automationsApi.whenAutomationsIdle();
  resetViewerGrants();
  clearToasts();
});

describe("Sviluppo prodotti, fetta 4.2 nel registro di un'esecuzione", () => {
  it("in attesa: «Waiting for X to decide»; poi trovata, risposta, registrata, aggiornata", async () => {
    const decider = state.projectsById.get(MKX)!.memberIds.find((p) => p !== OWNER && p.startsWith("p-") && p !== "p-claude")!;
    const milestoneId = state.milestones.find((m) => m.projectId === MKX)!.id;
    const first = await createTask({ projectId: MKX, title: "Concept", type: "activity", milestoneId });
    const second = await createTask({ projectId: MKX, title: "Design", type: "activity", milestoneId });
    for (const t of state.tasks.filter((x) => x.milestoneId === milestoneId && x.id !== first.id && x.id !== second.id)) t.statusId = statusOf("closed");
    const steps: Step[] = [
      { id: "f", kind: "findTask", milestoneKey: "task.traguardo.id", taskTypeId: null, openOnly: true, as: "fase", approval: AUTO },
      { id: "d", kind: "askDecision", taskKey: "task.id", who: { personId: decider }, question: "Approvare?", options: ["Approvato"], approval: AUTO },
      { id: "r", kind: "recordDecision", title: "Fase {{task.titolo}}", decision: "{{decisione.risposta}}", context: "", consequences: "", taskKey: "task.id", decidedBy: null, approval: AUTO },
      { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: statusOf("active"), approval: AUTO },
    ];
    const a = await automationsApi.createAutomation({ name: "Fasi", projectId: MKX, flow: { trigger: { kind: "stubwise", event: "task_closed" }, titleTemplate: "Fase", steps } });
    await automationsApi.activate(a.id);
    await updateTask(first.id, { statusId: statusOf("closed") });
    await automationsApi.whenAutomationsIdle();
    const code = state.automations.find((x) => x.id === a.id)!.code;
    const run = state.automationRuns.find((r) => r.automationId === a.id)!;

    renderRoute(`/automations/${code}`, OWNER);
    expect(await screen.findByText(new RegExp(`${nameOf(decider)} must decide`))).toBeInTheDocument();
    cleanup();

    renderRoute(`/automations/${code}/runs/${run.n}`, OWNER);
    expect(await screen.findByText(`Waiting for ${nameOf(decider)} to decide`)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: second.code })).toBeInTheDocument();
    cleanup();

    setSessionPersonId(decider);
    const request = state.decisions.find((d) => d.automationRef?.runId === run.id)!;
    await answerDecision(request.id, { optionIndex: 0 });
    setSessionPersonId(OWNER);
    await automationsApi.whenAutomationsIdle();

    renderRoute(`/automations/${code}/runs/${run.n}`, OWNER);
    expect(await screen.findByText(`${nameOf(decider)} decided “Approvato”`)).toBeInTheDocument();
    expect(screen.getByText(/Recorded the decision “Fase Concept”/)).toBeInTheDocument();
    expect(screen.getByText(/Updated task/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: second.code }).length).toBeGreaterThanOrEqual(2);
  });
});
