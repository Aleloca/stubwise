import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations, listDecisionLog, listDecisionRequests, resetApi, setLatency } from "../api";
import { answerDecision, createTask, updateTask, withdrawDecision } from "../api-mutations";
import { resetViewerGrants } from "../viewer";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import type { AutomationFlow, Step } from "../types";

/**
 * Sviluppo prodotti, fetta 4.2 nel prototipo (la specifica): il flusso 2 — una fase chiusa,
 * la prossima trovata nel traguardo, la decisione chiesta e aspettata senza
 * scadenza, registrata, e la fase avviata se approvata — come il worker
 * (`executor-w42.test.ts`).
 */

const MKX = "prj-mkx";
const OWNER = "p-giulia";
const AUTO = { mode: "auto" } as const;
const idle = () => automations.whenAutomationsIdle();
const runsOf = (automationId: string) => state.automationRuns.filter((r) => r.automationId === automationId);
const statusOf = (family: "todo" | "active" | "closed") =>
  [...state.statuses].filter((s) => s.projectId === MKX && s.family === family).sort((a, b) => a.order - b.order)[0]!.id;

let decider: string;

function flow2(): AutomationFlow {
  const steps: Step[] = [
    { id: "f", kind: "findTask", milestoneKey: "task.traguardo.id", taskTypeId: null, openOnly: true, as: "fase", approval: AUTO },
    { id: "d", kind: "askDecision", taskKey: "task.id", who: { personId: decider }, question: "Approvare {{task.titolo}}?", options: ["Approvato", "Non approvato"], approval: AUTO },
    {
      id: "c",
      kind: "condition",
      when: { left: { ref: "decisione.risposta" }, op: "is", right: { value: "Approvato" } },
      then: [
        { id: "r", kind: "recordDecision", title: "Fase {{task.titolo}}", decision: "{{decisione.risposta}}", context: "", consequences: "", taskKey: "task.id", decidedBy: { personRef: "decisione.da" }, approval: AUTO },
        { id: "u", kind: "updateTask", taskKey: "fase.id", statusId: statusOf("active"), approval: AUTO },
      ],
      else: [],
    },
  ];
  return { trigger: { kind: "stubwise", event: "task_closed" }, titleTemplate: "Fase {{task.titolo}}", steps };
}

/** Due fasi nello stesso traguardo; si chiude la prima e l'automazione parte. */
async function phases() {
  const milestoneId = state.milestones.find((m) => m.projectId === MKX)!.id;
  const first = await createTask({ projectId: MKX, title: "Concept", type: "activity", milestoneId });
  const second = await createTask({ projectId: MKX, title: "Design", type: "activity", milestoneId });
  // Le altre task aperte del traguardo (dal seme) le chiudo, così «la prossima» è la seconda.
  for (const t of state.tasks.filter((x) => x.milestoneId === milestoneId && x.id !== first.id && x.id !== second.id)) t.statusId = statusOf("closed");
  return { first, second };
}

async function make(): Promise<string> {
  const a = await automations.createAutomation({ name: "Fasi", projectId: MKX, flow: flow2() });
  await automations.activate(a.id);
  return a.id;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  setSessionPersonId(OWNER);
  decider = state.projectsById.get(MKX)!.memberIds.find((p) => p !== OWNER && p.startsWith("p-") && p !== "p-claude")!;
});
afterEach(async () => {
  await idle();
  resetViewerGrants();
});

describe("Sviluppo prodotti, fetta 4.2 nel prototipo: il flusso 2", () => {
  it("Approvato: trova, chiede, aspetta senza scadenza, registra («ha deciso» chi ha risposto) e avvia la fase dopo", async () => {
    const id = await make();
    const { first, second } = await phases();
    await updateTask(first.id, { statusId: statusOf("closed") });
    await idle();
    const [run] = runsOf(id);
    expect(run).toMatchObject({ status: "waiting_event", waitingUntil: null });
    expect(run!.vars).toMatchObject({ "fase.trovata": true, "fase.id": second.id });
    const request = state.decisions.find((d) => d.automationRef?.runId === run!.id)!;
    expect(request).toMatchObject({ taskId: first.id, askedById: OWNER, askedOfId: decider, question: "Approvare Concept?" });
    // Chi guarda la legge «chiesta dall'automazione …».
    const [view] = await listDecisionRequests({ taskId: first.id });
    expect(view!.automation).toMatchObject({ runNumber: run!.n });

    setSessionPersonId(decider);
    await answerDecision(request.id, { optionIndex: 0 });
    setSessionPersonId(OWNER);
    await idle();
    expect(run!.status).toBe("done");
    expect(state.tasksById.get(second.id)!.statusId).toBe(statusOf("active"));
    const entry = (await listDecisionLog(MKX)).find((d) => d.source === "automation")!;
    expect(entry).toMatchObject({ title: "Fase Concept", decision: "Approvato", decidedById: decider, taskId: first.id });
    expect(entry.automation).toMatchObject({ runNumber: run!.n });
  });

  it("Non approvato: niente registro né aggiornamento", async () => {
    const id = await make();
    const { first, second } = await phases();
    await updateTask(first.id, { statusId: statusOf("closed") });
    await idle();
    const [run] = runsOf(id);
    const request = state.decisions.find((d) => d.automationRef?.runId === run!.id)!;
    setSessionPersonId(decider);
    await answerDecision(request.id, { optionIndex: 1 });
    setSessionPersonId(OWNER);
    await idle();
    expect(run!.status).toBe("done");
    expect(state.decisionLog.some((d) => d.source === "automation")).toBe(false);
    expect(state.tasksById.get(second.id)!.statusId).not.toBe(statusOf("active"));
  });

  it("ritirata: `decisione.arrivata = false` e i dati vuoti; annullata in attesa: la decisione si ritira", async () => {
    const id = await make();
    const { first } = await phases();
    await updateTask(first.id, { statusId: statusOf("closed") });
    await idle();
    const [run] = runsOf(id);
    const request = state.decisions.find((d) => d.automationRef?.runId === run!.id)!;
    await withdrawDecision(request.id);
    await idle();
    expect(run).toMatchObject({ status: "done", vars: expect.objectContaining({ "decisione.arrivata": false, "decisione.risposta": "", "decisione.da": "" }) });

    // Un'altra esecuzione, annullata mentre aspetta.
    const { first: again } = await phases();
    await updateTask(again.id, { statusId: statusOf("closed") });
    await idle();
    const second = runsOf(id).find((r) => r.id !== run!.id)!;
    expect(second.status).toBe("waiting_event");
    await automations.cancelRun(second.id);
    await idle();
    const open = state.decisions.find((d) => d.automationRef?.runId === second.id)!;
    expect(open.withdrawnAt).not.toBeNull();
  });
});
