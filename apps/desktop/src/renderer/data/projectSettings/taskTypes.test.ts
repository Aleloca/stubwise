import { beforeEach, describe, expect, it } from "vitest";
import { bulkUpdateTasks, createTask, projectSettings, resetApi, setLatency, updateTask } from "../api";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { writeAccess } from "../access/state";
import { grantProjectPermission, grantProjectRole } from "../viewer";
import type { ProjectResult } from "./types";

// I tipi di task del progetto nel finto (Sviluppo prodotti, fetta 1a, 14 dic 2026): gli stessi
// casi del server (`project-task-types.test.ts`, `tasks.task-type.test.ts`).

const MKX = "prj-mkx";
const AUD = "prj-aud";
const LEAD = "p-laura";
const DEV = "p-marco";
const BRIEF = "ptt-mkx-brief";
const CREATIVE = "ptt-mkx-creative";
const MEDIA = "ptt-mkx-media";
const PRINT = "ptt-mkx-print";

const as = (personId: string) => setSessionPersonId(personId);
let seeded = 0;
const entries = (kind?: string) => state.changelog.slice(seeded).filter((e) => !kind || e.kind === kind);
const snapshot = () => JSON.stringify({ t: state.projectTaskTypes, l: state.changelog.length });

function ok<T extends object>(r: ProjectResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}

async function refused(p: Promise<ProjectResult<object>>, error: string, reason?: string) {
  const before = snapshot();
  const r = await p;
  expect(r).toMatchObject({ ok: false, error, ...(reason ? { reason } : {}) });
  expect(snapshot()).toBe(before);
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  for (const p of [MKX, AUD]) {
    grantProjectRole(LEAD, p, "project_lead");
    grantProjectRole(DEV, p, "developer");
  }
  as(LEAD);
  seeded = state.changelog.length;
});

describe("tipi di task: la sezione", () => {
  it("i vivi nell'ordine del progetto, col conteggio delle task; gli archiviati solo con includeArchived; li legge anche chi non gestisce", async () => {
    as(DEV);
    const live = ok(await projectSettings.listProjectTaskTypes(MKX)).items;
    expect(live.map((t) => [t.name, t.taskCount])).toEqual([
      ["Brief", 1],
      ["Creative", 2],
      ["Media plan", 1],
    ]);
    const all = ok(await projectSettings.listProjectTaskTypes(MKX, { includeArchived: true })).items;
    expect(all.find((t) => t.id === PRINT)).toMatchObject({ name: "Print", taskCount: 1 });
  });

  it("chi non ha tickets.view_all conta solo le task che vede (le sue), come il server (review della #215)", async () => {
    grantProjectRole("p-sara", MKX, "contributor");
    as("p-sara");
    const mine = await createTask({ projectId: MKX, title: "Mia", taskTypeId: BRIEF });
    expect(mine.taskTypeId).toBe(BRIEF);
    const items = ok(await projectSettings.listProjectTaskTypes(MKX)).items;
    expect(items.map((t) => [t.name, t.taskCount])).toEqual([
      ["Brief", 1],
      ["Creative", 0],
      ["Media plan", 0],
    ]);
  });

  it("aggiungere: in fondo, una voce del registro; un nome vivo già usato (maiuscole diverse) è name_taken; quello di un archiviato è libero", async () => {
    const added = ok(await projectSettings.createProjectTaskType(MKX, { name: "  Analytics  " })).taskType;
    expect(added).toMatchObject({ name: "Analytics", position: 5, archivedAt: null, taskCount: 0 });
    expect(entries("project.task_type_created")).toHaveLength(1);
    await refused(projectSettings.createProjectTaskType(MKX, { name: "creative" }), "invalid", "name_taken");
    await refused(projectSettings.createProjectTaskType(MKX, { name: "   " }), "invalid", "name");
    ok(await projectSettings.createProjectTaskType(MKX, { name: "print" }));
  });

  it("chi non gestisce il progetto non scrive (forbidden), e niente cambia", async () => {
    as(DEV);
    await refused(projectSettings.createProjectTaskType(MKX, { name: "No" }), "forbidden");
    await refused(projectSettings.updateProjectTaskType(MKX, BRIEF, { name: "No" }), "forbidden");
    await refused(projectSettings.archiveProjectTaskType(MKX, BRIEF), "forbidden");
    await refused(projectSettings.reorderProjectTaskTypes(MKX, [MEDIA, CREATIVE, BRIEF]), "forbidden");
  });

  it("un tipo di un altro progetto è not_found", async () => {
    await refused(projectSettings.updateProjectTaskType(AUD, BRIEF, { name: "X" }), "not_found");
    await refused(projectSettings.archiveProjectTaskType(AUD, BRIEF), "not_found");
  });

  it("rinominare: prima e dopo nel registro; lo stesso nome non scrive; un archiviato non si rinomina", async () => {
    ok(await projectSettings.updateProjectTaskType(MKX, BRIEF, { name: "Brief & goals" }));
    expect(entries("project.task_type_updated")[0]).toMatchObject({ before: "Brief", after: "Brief & goals" });
    ok(await projectSettings.updateProjectTaskType(MKX, BRIEF, { name: "Brief & goals" }));
    expect(entries("project.task_type_updated")).toHaveLength(1);
    await refused(projectSettings.updateProjectTaskType(MKX, PRINT, { name: "Press" }), "invalid", "task_type_archived");
  });

  it("archiviare: sparisce dall'elenco, le task lo tengono; due volte è task_type_archived", async () => {
    ok(await projectSettings.archiveProjectTaskType(MKX, MEDIA));
    expect(ok(await projectSettings.listProjectTaskTypes(MKX)).items.map((t) => t.id)).not.toContain(MEDIA);
    expect(state.tasks.find((t) => t.id === "t-mkx-3")!.taskTypeId).toBe(MEDIA);
    await refused(projectSettings.archiveProjectTaskType(MKX, MEDIA), "invalid", "task_type_archived");
  });

  it("riordinare: i vivi prendono 1..n; un elenco che non è esattamente i vivi è invalid_order", async () => {
    const res = ok(await projectSettings.reorderProjectTaskTypes(MKX, [MEDIA, BRIEF, CREATIVE])).items;
    expect(res.map((t) => [t.name, t.position])).toEqual([
      ["Media plan", 1],
      ["Brief", 2],
      ["Creative", 3],
    ]);
    expect(entries("project.task_types_reordered")).toHaveLength(1);
    for (const ids of [[MEDIA, BRIEF], [MEDIA, BRIEF, CREATIVE, PRINT], [MEDIA, MEDIA, BRIEF]]) {
      await refused(projectSettings.reorderProjectTaskTypes(MKX, ids), "invalid", "invalid_order");
    }
  });
});

describe("tipi di task: sulle task", () => {
  it("una nuova attività con un tipo vivo del progetto; su un bug, archiviato o di un altro progetto è rifiutata", async () => {
    const task = await createTask({ projectId: MKX, title: "Nuova", taskTypeId: BRIEF });
    expect(task).toMatchObject({ type: "activity", taskTypeId: BRIEF });
    await expect(createTask({ projectId: MKX, title: "No", type: "bug", taskTypeId: BRIEF })).rejects.toThrow();
    await expect(createTask({ projectId: MKX, title: "No", taskTypeId: PRINT })).rejects.toThrow();
    await expect(createTask({ projectId: AUD, title: "No", taskTypeId: BRIEF })).rejects.toThrow();
  });

  it("D1: un tipo su un bug lo porta ad attività; un tipo neutro diverso toglie il tipo; la cronologia dice il nome", async () => {
    const bug = await createTask({ projectId: MKX, title: "Bug", type: "bug" });
    const typed = await updateTask(bug.id, { taskTypeId: CREATIVE });
    expect(typed).toMatchObject({ type: "activity", taskTypeId: CREATIVE });
    const back = await updateTask(bug.id, { type: "feature" });
    expect(back).toMatchObject({ type: "feature", taskTypeId: null });
    const feed = state.activity.filter((a) => a.taskId === bug.id && a.field === "type").map((a) => [a.from, a.to]);
    expect(feed).toEqual([
      ["bug", "Creative"],
      ["Creative", "feature"],
    ]);
    await expect(updateTask(bug.id, { taskTypeId: BRIEF, type: "bug" })).rejects.toThrow();
  });

  it("lo stesso tipo archiviato che la task ha già non è un cambio; uno archiviato nuovo è rifiutato", async () => {
    const old = state.tasks.find((t) => t.id === "t-mkx-12")!;
    expect(old.taskTypeId).toBe(PRINT);
    await updateTask(old.id, { taskTypeId: PRINT, title: "Ancora" });
    const plain = await createTask({ projectId: MKX, title: "Senza" });
    await expect(updateTask(plain.id, { taskTypeId: PRINT })).rejects.toThrow();
  });

  it("bulk: tutto o niente; un tipo di MKX su una task di AUD rifiuta tutto", async () => {
    const a = await createTask({ projectId: MKX, title: "A" });
    const b = await createTask({ projectId: AUD, title: "B" });
    await expect(bulkUpdateTasks([a.id, b.id], { taskTypeId: BRIEF })).rejects.toThrow();
    expect(state.tasks.find((t) => t.id === a.id)!.taskTypeId ?? null).toBeNull();
    const [done] = await bulkUpdateTasks([a.id], { taskTypeId: BRIEF });
    expect(done!.taskTypeId).toBe(BRIEF);
  });
});

// Sviluppo prodotti, fetta 4b: le impostazioni di Claude del tipo, gli stessi casi del server
// (`project-task-types.test.ts`, «le impostazioni di Claude del tipo»).
describe("tipi di task: le impostazioni di Claude (fetta 4b)", () => {
  it("un tipo nasce sulla strada del codice; si cambia in analisi, con istruzioni e chi rivede, una voce per impostazione", async () => {
    const before = ok(await projectSettings.listProjectTaskTypes(MKX)).items.find((t) => t.id === BRIEF)!;
    expect(before).toMatchObject({ claudeWork: "code", claudeInstructions: null, reviewer: null });
    const after = ok(await projectSettings.updateProjectTaskType(MKX, BRIEF, { claudeWork: "analysis", claudeInstructions: "  Tre concorrenti.  ", reviewer: { role: "project_lead" } })).taskType;
    expect(after).toMatchObject({ claudeWork: "analysis", claudeInstructions: "Tre concorrenti.", reviewer: { role: "project_lead" }, name: "Brief" });
    // Review B2: i valori leggibili nei parametri, le istruzioni mai stampate.
    expect(entries("project.task_type_updated").map((e) => (e as { params?: Record<string, string> }).params)).toEqual([
      { setting: "claudeWork", work: "analysis" },
      { setting: "claudeInstructions" },
      { setting: "reviewer", reviewerRole: "project_lead" },
    ]);
    expect(JSON.stringify(entries("project.task_type_updated"))).not.toContain("Tre concorrenti");
    // Lo stesso valore non è un cambio; istruzioni vuote = nessuna.
    ok(await projectSettings.updateProjectTaskType(MKX, BRIEF, { claudeWork: "analysis" }));
    expect(entries("project.task_type_updated")).toHaveLength(3);
    expect(ok(await projectSettings.updateProjectTaskType(MKX, BRIEF, { claudeInstructions: "   " })).taskType.claudeInstructions).toBeNull();
  });

  it("chi rivede: una persona attiva che vede il progetto va bene; Claude, un disattivato, un ruolo che non c'è sono `invalid_reviewer`", async () => {
    expect(ok(await projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { personId: DEV } })).taskType.reviewer).toEqual({ personId: DEV });
    await refused(projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { personId: "p-claude" } }), "invalid", "invalid_reviewer");
    await refused(projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { personId: "p-simone" } }), "invalid", "invalid_reviewer");
    await refused(projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { role: "ruolo_che_non_esiste" } }), "invalid", "invalid_reviewer");
  });

  it("review B1: chi rivede deve poter confermare — un Viewer e il ruolo viewer sono `invalid_reviewer`", async () => {
    grantProjectRole("p-sara", MKX, "viewer");
    await refused(projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { personId: "p-sara" } }), "invalid", "invalid_reviewer");
    await refused(projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { role: "viewer" } }), "invalid", "invalid_reviewer");
    expect(ok(await projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { role: "developer" } })).taskType.reviewer).toEqual({ role: "developer" });
  });

  it("verifica della review, C2 e B2: le scelte coi permessi effettivi; un ruolo fatto a mano si accetta e va nel registro col suo nome", async () => {
    as(LEAD);
    grantProjectRole("p-sara", MKX, "viewer");
    writeAccess((s) => {
      s.roles.push({ id: "role-rev", key: "rm-rev", scope: "project", name: "Market reviewers", preset: false, permissions: ["tickets.edit"] });
    });
    let choices = ok(await projectSettings.listTaskTypeReviewerChoices(MKX));
    expect(choices.people.some((p) => p.id === "p-sara")).toBe(false);
    expect(choices.roles).toContainEqual({ role: "rm-rev", presetKey: null, name: "Market reviewers" });
    expect(choices.roles.some((r) => r.role === "viewer")).toBe(false);
    grantProjectPermission("p-sara", MKX, "tickets.edit");
    choices = ok(await projectSettings.listTaskTypeReviewerChoices(MKX));
    expect(choices.people.some((p) => p.id === "p-sara")).toBe(true);
    ok(await projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { personId: "p-sara" } }));
    ok(await projectSettings.updateProjectTaskType(MKX, CREATIVE, { reviewer: { role: "rm-rev" } }));
    expect(entries("project.task_type_updated").at(-1)!.params).toEqual({ setting: "reviewer", reviewerName: "Market reviewers" });
    // Leggerle è di chi gestisce il progetto.
    as(DEV);
    await refused(projectSettings.listTaskTypeReviewerChoices(MKX), "forbidden");
  });

  it("chi non gestisce il progetto non cambia le impostazioni di Claude", async () => {
    as(DEV);
    await refused(projectSettings.updateProjectTaskType(MKX, MEDIA, { claudeWork: "analysis" }), "forbidden");
  });
});
