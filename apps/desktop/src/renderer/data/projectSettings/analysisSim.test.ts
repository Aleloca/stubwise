import { beforeEach, describe, expect, it } from "vitest";
import { createTask, resetApi, setLatency, updateTask } from "../api";
import { CLAUDE_ID } from "../ids";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { grantProjectRole } from "../viewer";

/**
 * Il prototipo alla pari (sviluppo prodotti, fetta 4b, review C4): nel seme un
 * tipo «analisi» in ACQ (istruzioni, chi rivede: Project Lead); assegnare
 * Claude a una task di quel tipo scrive le bozze con fonti e stime, il
 * commento di Claude, e porta la task in revisione a chi rivede.
 */
const ACQ = "prj-acq";
const LEAD = "p-laura";
const DEV = "p-marco";
const TYPE = "ptt-acq-analysis";

beforeEach(() => {
  setLatency(0);
  resetApi();
  grantProjectRole(LEAD, ACQ, "project_lead");
  grantProjectRole(DEV, ACQ, "developer");
  setSessionPersonId(DEV);
});

describe("il lavoro di analisi nel prototipo", () => {
  it("il seme ha il tipo «analisi» con le istruzioni e chi rivede", () => {
    expect(state.projectTaskTypes.find((t) => t.id === TYPE)).toMatchObject({ projectId: ACQ, claudeWork: "analysis", reviewer: { role: "project_lead" } });
    expect(state.projectTaskTypes.find((t) => t.id === TYPE)!.claudeInstructions).toBeTruthy();
  });

  it("assegnare Claude: bozze con fonti o stime (mai il confermato), il commento di Claude, revisione a chi rivede", async () => {
    const task = await createTask({ projectId: ACQ, title: "Analisi borracce", taskTypeId: TYPE });
    await updateTask(task.id, { assigneeId: CLAUDE_ID });
    const values = state.customFieldValues.filter((v) => v.taskId === task.id);
    expect(values.length).toBe(3);
    expect(values.every((v) => v.draft !== null && v.value === null && v.draft.byId === CLAUDE_ID)).toBe(true);
    const meta = values.map((v) => v.draft!.meta as { sources: unknown[]; estimate: boolean; note: string | null });
    expect(meta.every((m) => m.estimate ? !!m.note : m.sources.length > 0)).toBe(true);
    expect(meta.some((m) => m.estimate)).toBe(true);
    const after = state.tasksById.get(task.id)!;
    expect(after.assigneeId).toBe(LEAD);
    expect(state.statuses.find((s) => s.id === after.statusId)?.family).toBe("active");
    // Verifica della review, C4: il cambio di stato e di assegnatario della fine l'ha fatto CLAUDE, non chi l'ha assegnato.
    const changes = state.activity.filter((a) => a.taskId === task.id && a.kind === "field_change" && (a as { field?: string }).field !== "assignee");
    const lastStatus = changes.filter((a) => (a as { field?: string }).field === "status").at(-1);
    expect(lastStatus?.authorId).toBe(CLAUDE_ID);
    const toReviewer = state.activity.filter((a) => a.taskId === task.id && (a as { field?: string }).field === "assignee").at(-1);
    expect(toReviewer?.authorId).toBe(CLAUDE_ID);
    const comment = state.activity.find((a) => a.taskId === task.id && a.kind === "comment" && a.authorId === CLAUDE_ID);
    expect(comment?.body).toContain("3 fields as drafts");
    expect(comment?.body).not.toMatch(/https?:\/\//);
  });

  it("una task di un tipo «codice»: assegnare Claude non scrive niente", async () => {
    const task = await createTask({ projectId: ACQ, title: "Codice", type: "bug" });
    await updateTask(task.id, { assigneeId: CLAUDE_ID });
    expect(state.customFieldValues.filter((v) => v.taskId === task.id)).toEqual([]);
    expect(state.tasksById.get(task.id)!.assigneeId).toBe(CLAUDE_ID);
  });
});
