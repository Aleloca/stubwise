import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations, createMilestone, resetApi, setLatency } from "../api";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import type { AutomationFlow, Step } from "../types";

/**
 * Wilco 4.1 nel prototipo (la specifica): l'inizio «traguardo creato» (D4), i
 * dati nuovi dell'inizio (D3), i dati in uscita (D2) e il «crea task» ricco
 * (D5, D6), come il worker (`executor-w4.test.ts`, `consumer-w4.test.ts`).
 */

const MKX = "prj-mkx";
const idle = () => automations.whenAutomationsIdle();
const AUTO = { mode: "auto" } as const;
const task = (id: string, extra: Partial<Extract<Step, { kind: "createTask" }>> = {}): Step => ({
  id,
  kind: "createTask",
  title: `Fase ${id}`,
  description: "",
  assignee: null,
  dueInDays: null,
  project: { mode: "own" },
  milestoneRef: null,
  approval: AUTO,
  ...extra,
});
const runsOf = (automationId: string) => state.automationRuns.filter((r) => r.automationId === automationId);
const tasksOfRun = (runId: string) => state.tasks.filter((t) => t.automationRef?.runId === runId);
const valueOf = (taskId: string, fieldId: string) => state.customFieldValues.find((v) => v.taskId === taskId && v.fieldId === fieldId)?.value;

async function make(flow: AutomationFlow): Promise<string> {
  const a = await automations.createAutomation({ name: "Prodotto", projectId: MKX, flow });
  await automations.activate(a.id);
  return a.id;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  setSessionPersonId("p-giulia");
});
afterEach(async () => {
  await idle();
});

describe("Wilco 4.1 nel prototipo", () => {
  it("il flusso 1 in piccolo: dal traguardo creato, fasi in catena, tipo, azienda, valori, blocco e padre", async () => {
    const id = await make({
      trigger: { kind: "stubwise", event: "milestone_created" },
      titleTemplate: "{{traguardo.nome}}",
      steps: [
        task("a", { as: "fase1", milestoneKey: "traguardo.id", startDate: { from: "traguardo.data", days: 0 }, dueDate: { from: "traguardo.data", days: 7 } }),
        task("b", {
          as: "fase2",
          milestoneKey: "traguardo.id",
          taskTypeId: "ptt-mkx-brief",
          clientId: "pcl-mkx-vetreria",
          blockedByKeys: ["fase1.id"],
          startDate: { from: "fase1.scadenza", days: 0 },
          dueDate: { from: "fase1.scadenza", days: 21 },
          fields: [
            { key: "budget", value: "1200" },
            { key: "channel", value: "cfo-mkx-social" },
          ],
        }),
        task("c", { title: "Sotto-attività", parentKey: "fase2.id" }),
      ],
    });
    const m = await createMilestone(MKX, { name: "VIT14", dueDate: "2027-04-01" });
    await idle();
    const [run] = runsOf(id);
    expect(run).toMatchObject({ status: "done", title: "VIT14" });
    const [f1, f2, sub] = tasksOfRun(run!.id);
    expect(f1).toMatchObject({ startDate: "2027-04-01", dueDate: "2027-04-08", milestoneId: m.id });
    expect(f2).toMatchObject({ startDate: "2027-04-08", dueDate: "2027-04-29", taskTypeId: "ptt-mkx-brief", clientId: "pcl-mkx-vetreria", milestoneId: m.id });
    expect(valueOf(f2!.id, "cf-mkx-budget")).toBe(1200);
    expect(valueOf(f2!.id, "cf-mkx-channel")).toBe("cfo-mkx-social");
    expect(state.tasksById.get(f1!.id)!.links).toContainEqual({ kind: "blocks", taskId: f2!.id });
    expect(state.tasksById.get(f2!.id)!.links).toContainEqual({ kind: "parent", taskId: sub!.id });
    // Il registro dice cosa ha scritto il passo col nome.
    expect(run!.log.find((e) => e.stepId === "a" && e.outcome === "ok")!.output).toMatchObject({ "fase1.id": f1!.id, "fase1.scadenza": "2027-04-08" });
  });

  it("un traguardo nato chiuso non è un evento; uno aperto sì, coi suoi campi", async () => {
    const id = await make({ trigger: { kind: "stubwise", event: "milestone_created" }, titleTemplate: "{{traguardo.nome}}", steps: [task("a")] });
    await createMilestone(MKX, { name: "Aperto" });
    await idle();
    expect(runsOf(id)).toHaveLength(1);
    expect(runsOf(id)[0]!.event).toMatchObject({ traguardo: { nome: "Aperto", campi: {} } });
  });

  it("un valore che il campo non accetta: il passo fallisce e la task non nasce", async () => {
    const id = await make({
      trigger: { kind: "manual" },
      titleTemplate: "Prova",
      // «TV» è un'opzione archiviata: la rifiuta lo scrittore dei campi, non il piano.
      steps: [task("a", { taskTypeId: "ptt-mkx-brief", fields: [{ key: "channel", value: "cfo-mkx-tv" }] })],
    });
    const before = state.tasks.length;
    await automations.startManual(id);
    await idle();
    expect(runsOf(id)[0]).toMatchObject({ status: "failed", error: "invalid_input" });
    expect(state.tasks.length).toBe(before);
  });

  it("i filtri sui dati nuovi: per tipo di task", async () => {
    const id = await make({
      trigger: { kind: "stubwise", event: "task_created", filter: { left: { ref: "task.tipo.id" }, op: "is", right: { value: "ptt-mkx-brief" } } },
      titleTemplate: "{{task.tipo.nome}}",
      steps: [task("a", { title: "Seguito" })],
    });
    const runner = await make({ trigger: { kind: "manual" }, titleTemplate: "Crea", steps: [task("x", { taskTypeId: "ptt-mkx-brief" }), task("y")] });
    await automations.startManual(runner);
    await idle();
    expect(runsOf(id).map((r) => r.title)).toEqual(["Brief"]);
  });
});
