import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { automations, resetApi, setLatency } from "../api";
import { createTask, updateTask } from "../api-mutations";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import type { AutomationFlow } from "../types";
import { grantProjectRole, resetViewerGrants } from "../viewer";
import { taskHappening } from "./sources";

/**
 * Sviluppo prodotti, fetta 5 nel prototipo (la specifica): «crea cartella
 * Google» in un'esecuzione e nella prova, come il worker (`executor-w5.test.ts`):
 * la cartella del traguardo della task, creata dal service account; un
 * traguardo con la cartella la espone; i rifiuti col codice nella motivazione.
 */

const MKX = "prj-mkx";
const OWNER = "p-giulia";
const AUTO = { mode: "auto" } as const;
const SPRING = "ms-mkx-1"; // con la cartella collegata a mano (seme)
const SHOWROOM = "ms-mkx-2"; // senza
const idle = () => automations.whenAutomationsIdle();
const closedStatus = () => [...state.statuses].filter((s) => s.projectId === MKX && s.family === "closed").sort((a, b) => a.order - b.order)[0]!.id;

const flow: AutomationFlow = {
  trigger: { kind: "stubwise", event: "task_closed" },
  titleTemplate: "Cartella {{task.titolo}}",
  steps: [{ id: "c", kind: "createDriveFolder", milestoneKey: "task.traguardo.id", approval: AUTO }],
};

async function make(): Promise<string> {
  const a = await automations.createAutomation({ name: "Cartella", projectId: MKX, flow });
  await automations.activate(a.id);
  return a.id;
}

/** Una task del traguardo, chiusa: l'automazione parte. */
async function closeTaskIn(milestoneId: string) {
  const task = await createTask({ projectId: MKX, title: "Kickoff", type: "activity", milestoneId });
  await updateTask(task.id, { statusId: closedStatus() });
  await idle();
  return task;
}
const runOf = (automationId: string) => state.automationRuns.find((r) => r.automationId === automationId)!;

beforeEach(() => {
  resetApi();
  setLatency(0);
  setSessionPersonId(OWNER);
  grantProjectRole(OWNER, MKX, "project_lead");
});
afterEach(async () => {
  await idle();
  resetViewerGrants();
});

describe("«crea cartella Google» in un'esecuzione", () => {
  it("crea la cartella del traguardo col service account e scrive `cartella.url` e `cartella.nome`; il registro dice «automation»", async () => {
    const id = await make();
    await closeTaskIn(SHOWROOM);
    const run = runOf(id);
    expect(run.status).toBe("done");
    const link = state.folderLinks.find((l) => l.milestoneId === SHOWROOM)!;
    expect(link).toMatchObject({ viaServiceAccount: true, name: "Showroom event", linkedById: OWNER });
    expect(run.vars).toMatchObject({ "cartella.url": `https://drive.google.com/drive/folders/${link.googleFolderId}`, "cartella.nome": "Showroom event" });
    expect(run.log.find((e) => e.kind === "createDriveFolder")).toMatchObject({ outcome: "ok", output: { "cartella.nome": "Showroom event" } });
    expect(state.changelog.filter((e) => e.kind === "drive.folder_created").at(-1)).toMatchObject({ params: { via: "automation", milestone: "Showroom event" } });
  });

  it("un traguardo che ha già la cartella: il passo riesce ed espone quella, senza crearne un'altra", async () => {
    const id = await make();
    const links = state.folderLinks.length;
    await closeTaskIn(SPRING);
    const run = runOf(id);
    expect(run.status).toBe("done");
    expect(state.folderLinks.length).toBe(links);
    expect(run.vars).toMatchObject({ "cartella.url": "https://drive.google.com/drive/folders/gfolder-mkx-primavera", "cartella.nome": "MKX – Campagna primavera" });
  });

  it("senza madre il passo fallisce col codice nella motivazione (`driveFolder`, `parent_not_set`)", async () => {
    const id = await make();
    state.projectDriveSettings = state.projectDriveSettings.filter((s) => s.projectId !== MKX);
    await closeTaskIn(SHOWROOM);
    const run = runOf(id);
    expect(run.status).toBe("failed");
    expect(run.log.find((e) => e.kind === "createDriveFolder")).toMatchObject({ outcome: "failed", why: { code: "driveFolder", params: { error: "parent_not_set" } } });
    expect(state.folderLinks.some((l) => l.milestoneId === SHOWROOM)).toBe(false);
  });

  it("il proprietario senza `drive.manage` nel progetto: `driveManageLost`, niente nasce", async () => {
    const id = await make();
    // Il proprietario resta nel progetto, ma senza `drive.manage`; la task la chiude un'altra persona.
    grantProjectRole(OWNER, MKX, "viewer");
    grantProjectRole("p-laura", MKX, "project_lead");
    setSessionPersonId("p-laura");
    await closeTaskIn(SHOWROOM);
    const run = runOf(id);
    expect(run.log.find((e) => e.kind === "createDriveFolder")).toMatchObject({ outcome: "failed", why: { code: "driveManageLost" } });
    expect(state.folderLinks.some((l) => l.milestoneId === SHOWROOM)).toBe(false);
  });
});

describe("«crea cartella Google» nella prova", () => {
  it("dice la cartella che nascerebbe (nome del traguardo) e non crea niente", async () => {
    const a = await automations.createAutomation({ name: "Cartella", projectId: MKX, flow });
    const task = await createTask({ projectId: MKX, title: "Kickoff", type: "activity", milestoneId: SHOWROOM });
    const links = state.folderLinks.length;
    const id = await automations.startSimulation(a.id, "draft", taskHappening("task_closed", state.tasksById.get(task.id)!).payload);
    const sim = await automations.simulationStep(id, { kind: "run" });
    expect(sim.status).toBe("done");
    expect(sim.log.find((e) => e.kind === "createDriveFolder")?.output).toMatchObject({ "cartella.nome": "Showroom event", "cartella.url": expect.stringMatching(/^https:\/\/drive\.google\.com\//) });
    expect(state.folderLinks.length).toBe(links);
  });

  it("nella prova, senza madre, fallirebbe col suo codice", async () => {
    const a = await automations.createAutomation({ name: "Cartella", projectId: MKX, flow });
    state.projectDriveSettings = state.projectDriveSettings.filter((s) => s.projectId !== MKX);
    const task = await createTask({ projectId: MKX, title: "Kickoff", type: "activity", milestoneId: SHOWROOM });
    const id = await automations.startSimulation(a.id, "draft", taskHappening("task_closed", state.tasksById.get(task.id)!).payload);
    const sim = await automations.simulationStep(id, { kind: "run" });
    expect(sim.log.find((e) => e.kind === "createDriveFolder")).toMatchObject({ outcome: "failed", why: { code: "driveFolder", params: { error: "parent_not_set" } } });
  });
});
