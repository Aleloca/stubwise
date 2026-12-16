import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations, createMilestone, resetApi, setLatency } from "../api";
import { createMilestoneAs } from "../api-mutations";
import { grantProjectRole, resetViewerGrants } from "../viewer";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import type { AutomationFlow, Step } from "../types";

/**
 * Sviluppo prodotti, fetta 4.1 nel prototipo (la specifica): l'inizio «traguardo creato» (D4), i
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
  resetViewerGrants();
});

describe("Sviluppo prodotti, fetta 4.1 nel prototipo", () => {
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
    const m = await createMilestone(MKX, { name: "PRD14", dueDate: "2027-04-01" });
    await idle();
    const [run] = runsOf(id);
    expect(run).toMatchObject({ status: "done", title: "PRD14" });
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
    // Review D7: il registro nomina la chiave che non va.
    expect(runsOf(id)[0]!.log.find((e) => e.outcome === "failed")!.why).toMatchObject({ code: "badFieldValue", params: { key: "channel" } });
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

  it("review D13: il flusso 1 intero — 9 fasi in catena 7/21/14/7/28/45/14/10 dal traguardo, 5–9 bloccate dalla 4", async () => {
    const days = [0, 7, 21, 14, 7, 28, 45, 14, 10];
    const steps: Step[] = days.map((d, i) =>
      task(`f${i + 1}`, {
        as: `fase${i + 1}`,
        milestoneKey: "traguardo.id",
        startDate: { from: i === 0 ? "traguardo.data" : `fase${i}.scadenza`, days: 0 },
        dueDate: { from: i === 0 ? "traguardo.data" : `fase${i}.scadenza`, days: d },
        ...(i >= 4 ? { blockedByKeys: ["fase4.id"] } : {}),
      }),
    );
    const id = await make({ trigger: { kind: "stubwise", event: "milestone_created" }, titleTemplate: "{{traguardo.nome}}", steps });
    await createMilestone(MKX, { name: "PRD15", dueDate: "2027-01-01" });
    await idle();
    const [run] = runsOf(id);
    expect(run!.status).toBe("done");
    const phases = tasksOfRun(run!.id);
    expect(phases.map((t) => [t.startDate, t.dueDate])).toEqual([
      ["2027-01-01", "2027-01-01"],
      ["2027-01-01", "2027-01-08"],
      ["2027-01-08", "2027-01-29"],
      ["2027-01-29", "2027-02-12"],
      ["2027-02-12", "2027-02-19"],
      ["2027-02-19", "2027-03-19"],
      ["2027-03-19", "2027-05-03"],
      ["2027-05-03", "2027-05-17"],
      ["2027-05-17", "2027-05-27"],
    ]);
    const approval = state.tasksById.get(phases[3]!.id)!;
    expect(approval.links.filter((l) => l.kind === "blocks").map((l) => l.taskId)).toEqual(phases.slice(4).map((t) => t.id));
  });

  it("review D13: un traguardo nato chiuso fa zero esecuzioni", async () => {
    const id = await make({ trigger: { kind: "stubwise", event: "milestone_created" }, titleTemplate: "x", steps: [task("a")] });
    createMilestoneAs("p-giulia", MKX, { name: "Già chiuso" }, { closed: true });
    await idle();
    expect(runsOf(id)).toHaveLength(0);
  });

  it("review D1: un bloccante d'altro progetto ferma il passo PRIMA della task: niente task a metà, niente legami", async () => {
    grantProjectRole("p-giulia", "prj-aud", "project_lead");
    const id = await make({
      trigger: { kind: "manual" },
      titleTemplate: "x",
      steps: [task("x", { as: "altra", project: { mode: "fixed", projectId: "prj-aud" } }), task("a", { blockedByKeys: ["altra.id"] })],
    });
    const before = state.tasks.length;
    await automations.startManual(id);
    await idle();
    expect(runsOf(id)[0]).toMatchObject({ status: "failed", error: "task_other_project" });
    // Solo la task del primo passo; quella del secondo non è nata, e l'altra non ha legami nuovi.
    expect(state.tasks.length).toBe(before + 1);
    expect(state.tasks.at(-1)!.links).toEqual([]);
  });

  it("review B1 nel finto: chi crea ma non modifica (Contributor) non scrive legami: permission_lost e niente task", async () => {
    const id = await make({ trigger: { kind: "manual" }, titleTemplate: "x", steps: [task("p", { as: "padre" }), task("a", { parentKey: "padre.id" })] });
    grantProjectRole("p-giulia", MKX, "contributor");
    setSessionPersonId("p-roberta");
    const before = state.tasks.length;
    await automations.startManual(id);
    await idle();
    expect(runsOf(id)[0]).toMatchObject({ status: "failed", error: "permission_lost" });
    // Il padre sì (`tickets.create`), la figlia no.
    expect(state.tasks.length).toBe(before + 1);
  });

  it("review D12: il traguardo nasce coi valori (l'inizio li vede); un valore che non va non crea niente", async () => {
    const id = await make({ trigger: { kind: "stubwise", event: "milestone_created" }, titleTemplate: "x", steps: [task("a")] });
    await createMilestone(MKX, { name: "Coi valori", customFields: [{ key: "owner", value: "Olga" }] });
    await idle();
    expect(runsOf(id)[0]!.event).toMatchObject({ traguardo: { campi: { owner: "Olga" } } });
    const count = state.milestones.length;
    await expect(createMilestone(MKX, { name: "Sbagliato", customFields: [{ key: "nessuno", value: "x" }] })).rejects.toThrow();
    expect(state.milestones.length).toBe(count);
  });

  it("review D4: il finto segnala un tipo archiviato e un campo che il tipo non ha più", async () => {
    const id = await make({ trigger: { kind: "manual" }, titleTemplate: "x", steps: [task("a", { taskTypeId: "ptt-mkx-brief", fields: [{ key: "budget", value: "1" }] })] });
    expect(await automations.checkDraft(id, { trigger: { kind: "manual" }, titleTemplate: "x", steps: [task("a", { taskTypeId: "ptt-mkx-print" })] })).toMatchObject([{ code: "unknown_ref" }]);
    expect(await automations.checkDraft(id, { trigger: { kind: "manual" }, titleTemplate: "x", steps: [task("a", { taskTypeId: "ptt-mkx-brief", fields: [{ key: "notes", value: "x" }] })] })).toMatchObject([{ code: "unknown_ref" }]);
  });
});
