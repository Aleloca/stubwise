import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations, listDecisionLog, listDecisionRequests, resetApi, setLatency } from "../api";
import { answerDecision, createTask, updateTask, withdrawDecision } from "../api-mutations";
import { resetViewerGrants } from "../viewer";
import { taskHappening } from "./sources";
import { setSessionPersonId } from "../session";
import { onAutomationSignal, state } from "../store";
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

describe("Sviluppo prodotti, fetta 4.2 nella prova: il flusso 2 (review 7)", () => {
  async function trial() {
    const a = await automations.createAutomation({ name: "Fasi", projectId: MKX, flow: flow2() });
    const { first, second } = await phases();
    // La prima è chiusa (l'automazione è una bozza: non parte); la prova cerca dalla seconda.
    state.tasksById.get(first.id)!.statusId = statusOf("closed");
    const event = taskHappening("task_closed", state.tasksById.get(first.id)!).payload;
    const id = await automations.startSimulation(a.id, "draft", event);
    return { id, first, second };
  }

  it("trova la fase, chiede la decisione e si ferma; la risposta data nella prova registra e avvia, senza scrivere niente", async () => {
    const { id, second } = await trial();
    const decisions = state.decisions.length;
    const log = state.decisionLog.length;
    const statusBefore = state.tasksById.get(second.id)!.statusId;
    let sim = await automations.simulationStep(id, { kind: "run" });
    expect(sim.status).toBe("waiting_event");
    expect(sim.log.find((e) => e.kind === "findTask")?.output).toMatchObject({ "fase.trovata": true, "fase.id": second.id });
    expect(sim.waiting).toMatchObject({ kind: "decision", askedOfId: decider, question: "Approvare Concept?", options: ["Approvato", "Non approvato"] });
    const w = sim.waiting as { decisionId: string };
    sim = await automations.simulationStep(id, {
      kind: "event",
      payload: { kind: "decision", decisionId: w.decisionId, arrivata: true, risposta: "Approvato", da: decider },
    });
    sim = await automations.simulationStep(id, { kind: "run" });
    expect(sim.status).toBe("done");
    expect(sim.log.filter((e) => e.outcome === "ok").map((e) => e.kind)).toEqual(
      expect.arrayContaining(["recordDecision", "updateTask"]),
    );
    // La prova non scrive: niente richieste, niente registro, la fase com'era.
    expect(state.decisions).toHaveLength(decisions);
    expect(state.decisionLog).toHaveLength(log);
    expect(state.tasksById.get(second.id)!.statusId).toBe(statusBefore);
  });

  it("ritirata nella prova: `decisione.arrivata = false`, niente registro né aggiornamento", async () => {
    const { id } = await trial();
    let sim = await automations.simulationStep(id, { kind: "run" });
    const w = sim.waiting as { decisionId: string };
    sim = await automations.simulationStep(id, {
      kind: "event",
      payload: { kind: "decision", decisionId: w.decisionId, arrivata: false, risposta: "", da: "" },
    });
    expect(sim.status).toBe("done");
    expect(sim.log.some((e) => e.kind === "recordDecision" || e.kind === "updateTask")).toBe(false);
  });

  it("con l'approvazione chiesta, il passo al cursore non si rompe (nessuna anteprima, nessun errore)", async () => {
    const f = flow2();
    (f.steps[1] as { approval: unknown }).approval = { mode: "ask", who: { owner: true } };
    const a = await automations.createAutomation({ name: "Fasi", projectId: MKX, flow: f });
    const { first } = await phases();
    state.tasksById.get(first.id)!.statusId = statusOf("closed");
    const id = await automations.startSimulation(a.id, "draft", taskHappening("task_closed", state.tasksById.get(first.id)!).payload);
    const sim = await automations.simulationStep(id, { kind: "run" });
    expect(sim.status).toBe("waiting_approval");
    expect(sim.current).toMatchObject({ kind: "askDecision", preview: null, failure: null });
  });
});

describe("«Aggiorna task» nel prototipo come il worker (review 13)", () => {
  /** «Chiudi la task appena creata» coi valori `fields`. */
  async function updating(fields: { key: string; value: string }[]) {
    const a = await automations.createAutomation({
      name: "Chiudi",
      projectId: MKX,
      flow: {
        trigger: { kind: "stubwise", event: "task_created" },
        titleTemplate: "x",
        steps: [{ id: "u", kind: "updateTask", taskKey: "task.id", statusId: statusOf("closed"), fields, approval: AUTO }],
      },
    });
    await automations.activate(a.id);
  }

  it("i segnali partono DOPO i valori: chi riceve «task chiusa» vede già il campo scritto", async () => {
    await updating([{ key: "budget", value: "500" }]);
    const seen: unknown[] = [];
    const stop = onAutomationSignal((sig) => {
      if (sig.kind !== "task_closed") return;
      seen.push(state.customFieldValues.find((v) => v.taskId === sig.taskId && v.fieldId === "cf-mkx-budget")?.value ?? null);
    });
    try {
      const milestoneId = state.milestones.find((m) => m.projectId === MKX)!.id;
      await createTask({ projectId: MKX, title: "Altro brief", type: "activity", milestoneId, taskTypeId: "ptt-mkx-brief" });
      await idle();
    } finally {
      stop();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBeNull();
  });

  it("un'azienda già presente nel valore non si riverifica (invariante della fetta 3)", async () => {
    const budget = state.customFields.find((f) => f.id === "cf-mkx-budget")!;
    state.customFields.push({ ...budget, id: "cf-mkx-agency", key: "agency", label: "Agency", type: "company", config: {} });
    const milestoneId = state.milestones.find((m) => m.projectId === MKX)!.id;
    const task = await createTask({ projectId: MKX, title: "Brief vecchio", type: "activity", milestoneId, taskTypeId: "ptt-mkx-brief" });
    state.customFieldValues.push({ taskId: task.id, fieldId: "cf-mkx-agency", value: "pcl-mkx-vetreria", updatedAt: "2026-12-01T00:00:00Z", updatedById: OWNER, draft: null } as never);
    // L'azienda poi si archivia: rimetterla uguale non è «nuova», e il passo non fallisce.
    state.projectClients.find((c) => c.id === "pcl-mkx-vetreria")!.archivedAt = "2026-12-10T00:00:00Z";
    const a = await automations.createAutomation({
      name: "Rimetti",
      projectId: MKX,
      flow: {
        trigger: { kind: "stubwise", event: "task_closed" },
        titleTemplate: "x",
        steps: [{ id: "u", kind: "updateTask", taskKey: "task.id", fields: [{ key: "agency", value: "pcl-mkx-vetreria" }, { key: "budget", value: "7" }], approval: AUTO }],
      },
    });
    await automations.activate(a.id);
    await updateTask(task.id, { statusId: statusOf("closed") });
    await idle();
    const [run] = runsOf(a.id);
    expect(run).toMatchObject({ status: "done" });
  });
});

describe("chi decide: il full admin è membro implicito (review 14)", () => {
  it("una decisione chiesta a un full admin che non è fra i membri parte, come nel worker", async () => {
    const admin = "p-roberta";
    expect(state.projectsById.get(MKX)!.memberIds).not.toContain(admin);
    decider = admin;
    const id = await make();
    const { first } = await phases();
    await updateTask(first.id, { statusId: statusOf("closed") });
    await idle();
    const [run] = runsOf(id);
    expect(run).toMatchObject({ status: "waiting_event" });
    expect(state.decisions.find((d) => d.automationRef?.runId === run!.id)).toMatchObject({ askedOfId: admin });
  });
});
