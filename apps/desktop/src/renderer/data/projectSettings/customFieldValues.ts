import { checkCustomFieldValue } from "@stubwise/shared";
import type { CustomFieldDraftView, CustomFieldRecord, CustomFieldValue, CustomFieldValueRecord, CustomFieldValueView, Task } from "../model";
import { copy, gate, newId, now, state } from "../store";
import { writer } from "../writer";
import { managedProject, refuse } from "./common";
import { openProject } from "./reads";
import type { ProjectRefusal, ProjectResult } from "./types";

// I valori dei campi personalizzati sulle task nel finto (Wilco 1c, 14 dic
// 2026; piano `docs/plans/2026-12-14-wilco-1c-valori-plan.md`). Le regole del
// server (`apps/server/src/services/custom-field-values.ts`), con la stessa
// `checkCustomFieldValue` di `@stubwise/shared`:
// - una task ha i campi VIVI dei gruppi VIVI del suo tipo; un valore di un
//   campo che non ha più resta e non si mostra (D4);
// - ogni riga ha il confermato e la bozza (D1); scrivere a mano un campo ne
//   scarta la bozza (D3); per chiave, tutto o niente;
// - la vista porta il confermato e il SEGNALE della bozza; il contenuto della
//   bozza si legge a parte (D5 ritoccata);
// - la storia registra solo i cambi del confermato (D8).
// Le bozze le scrive Claude (4b): nel finto c'è solo quella del seme.

type Values = { values: CustomFieldValueView[] };

function taskOf(me: string, taskId: string): Task | null {
  const task = state.tasks.find((t) => t.id === taskId);
  return task && openProject(me, task.projectId) ? task : null;
}

/** I campi vivi dei gruppi vivi del tipo della task, nell'ordine di gruppi e campi. */
function liveFieldsOf(task: Task): CustomFieldRecord[] {
  if (task.type !== "activity" || !task.taskTypeId) return [];
  const groups = state.customFieldGroups
    .filter((g) => g.projectId === task.projectId && g.appliesTo === "task_type" && g.taskTypeId === task.taskTypeId && g.archivedAt === null)
    .sort((a, b) => a.position - b.position);
  return groups.flatMap((g) => state.customFields.filter((f) => f.groupId === g.id && f.archivedAt === null).sort((a, b) => a.position - b.position));
}

/** Per chiave il campo vivo, se no l'archiviato del tipo (→ `field_archived`), se no niente. */
function fieldForKey(task: Task, key: string): CustomFieldRecord | ProjectRefusal {
  const live = liveFieldsOf(task).find((f) => f.key === key);
  if (live) return live;
  const groups = new Set(state.customFieldGroups.filter((g) => g.projectId === task.projectId && g.appliesTo === "task_type" && g.taskTypeId === task.taskTypeId).map((g) => g.id));
  const archived = task.type === "activity" && task.taskTypeId ? state.customFields.find((f) => groups.has(f.groupId) && f.key === key) : undefined;
  return archived ? refuse.invalid("field_archived") : refuse.invalid("unknown_field");
}

const copyValue = (v: CustomFieldValue | null): CustomFieldValue | null => (Array.isArray(v) ? [...v] : v);
const rowOf = (taskId: string, fieldId: string) => state.customFieldValues.find((r) => r.taskId === taskId && r.fieldId === fieldId);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function valuesOf(task: Task): CustomFieldValueView[] {
  return liveFieldsOf(task).flatMap((f) => {
    const r = rowOf(task.id, f.id);
    if (!r) return [];
    return [{ fieldId: f.id, key: f.key, value: Array.isArray(r.value) ? [...r.value] : r.value, updatedAt: r.updatedAt, updatedById: r.value === null ? null : r.updatedById, draft: r.draft ? { byId: r.draft.byId, at: r.draft.at } : null }];
  });
}

/**
 * Il racconto di un valore nella storia, A LETTURA come il server: le opzioni
 * per l'etichetta di adesso (gli id non si riusano). Lo usa `listActivity`.
 */
export function describeCustomFieldValue(fieldId: string, value: CustomFieldValue | null): string | null {
  const field = state.customFields.find((f) => f.id === fieldId);
  if (!field) return value === null ? null : Array.isArray(value) ? value.join(", ") : String(value);
  return describe(field, value);
}

function describe(field: CustomFieldRecord, value: CustomFieldValue | null): string | null {
  if (value === null) return null;
  const label = (id: string) => field.config.options?.find((o) => o.id === id)?.label ?? id;
  if (field.type === "choice" && typeof value === "string") return label(value);
  if (Array.isArray(value)) return value.map(label).join(", ");
  return String(value);
}

/** Il confermato di un campo diventa `value` (null toglie), la bozza se ne va; la storia se è cambiato. */
function setConfirmed(me: string, task: Task, field: CustomFieldRecord, value: CustomFieldValue | null, confirmedDraft = false): void {
  const row = rowOf(task.id, field.id);
  const at = now();
  if (!same(row?.value, value)) {
    state.activity.push({
      id: newId("act"),
      taskId: task.id,
      kind: "field_change",
      authorId: me,
      at,
      field: "customField",
      fieldLabel: field.label,
      fieldType: field.type,
      ...(confirmedDraft ? { confirmedDraft: true } : {}),
      // I valori grezzi (K6): `listActivity` li rende a lettura, come il server.
      customValue: { fieldId: field.id, from: copyValue(row?.value ?? null), to: copyValue(value) },
      from: null,
      to: null,
    });
    task.lastActivityAt = at;
  }
  if (value === null) {
    if (row) state.customFieldValues.splice(state.customFieldValues.indexOf(row), 1);
  } else if (row) {
    if (!same(row.value, value)) Object.assign(row, { value, updatedAt: at, updatedById: me });
    row.draft = null;
  } else {
    state.customFieldValues.push({ taskId: task.id, fieldId: field.id, value, updatedAt: at, updatedById: me, draft: null });
  }
}

function checked(field: CustomFieldRecord, value: unknown, current: unknown): { value: CustomFieldValue | null } | ProjectRefusal {
  const r = checkCustomFieldValue({ type: field.type, config: field.config }, value, current);
  return r.ok ? { value: r.value } : refuse.invalid(r.reason);
}
const isRefusal = (x: object): x is ProjectRefusal => "ok" in x && (x as { ok: boolean }).ok === false;

/** Il confermato e il segnale delle bozze della task (`customFields` della vista). */
export async function listTaskFieldValues(taskId: string): Promise<ProjectResult<Values>> {
  const me = await gate("projectSettings.listTaskFieldValues");
  const task = taskOf(me, taskId);
  if (!task) return refuse.notFound();
  return { ok: true, values: valuesOf(task) };
}

/** Il contenuto delle bozze (`…/fields/drafts`). */
export async function listTaskFieldDrafts(taskId: string): Promise<ProjectResult<{ drafts: CustomFieldDraftView[] }>> {
  const me = await gate("projectSettings.listTaskFieldDrafts");
  const task = taskOf(me, taskId);
  if (!task) return refuse.notFound();
  const drafts = liveFieldsOf(task).flatMap((f) => {
    const r = rowOf(task.id, f.id);
    return r?.draft ? [{ fieldId: f.id, key: f.key, value: Array.isArray(r.draft.value) ? [...r.draft.value] : r.draft.value, meta: copy(r.draft.meta), byId: r.draft.byId, at: r.draft.at }] : [];
  });
  return { ok: true, drafts };
}

async function writableTask(fn: Parameters<typeof writer>[0], taskId: string): Promise<{ me: string; task: Task } | ProjectRefusal> {
  const me = await writer(fn);
  const task = taskOf(me, taskId);
  if (!task) return refuse.notFound();
  const managed = managedProject(me, task.projectId, "tickets.edit");
  if ("refusal" in managed) return managed.refusal;
  return { me, task };
}

/** Per chiave, tutto o niente; `null` toglie; scrivere un campo ne scarta la bozza. */
export async function setTaskFieldValues(taskId: string, values: { key: string; value: CustomFieldValue | null }[]): Promise<ProjectResult<Values>> {
  const w = await writableTask("projectSettings.setTaskFieldValues", taskId);
  if ("ok" in w) return w;
  const { me, task } = w;
  const plan: { field: CustomFieldRecord; value: CustomFieldValue | null }[] = [];
  for (const v of values) {
    const field = fieldForKey(task, v.key);
    if (isRefusal(field)) return field;
    const c = checked(field, v.value, rowOf(task.id, field.id)?.value ?? null);
    if (isRefusal(c)) return c;
    plan.push({ field, value: c.value });
  }
  for (const p of plan) setConfirmed(me, task, p.field, p.value);
  return { ok: true, values: valuesOf(task) };
}

/** Le righe con una bozza delle chiavi date (tutte senza); una chiave senza bozza è `no_draft`. */
function draftRows(task: Task, keys: string[] | undefined): { field: CustomFieldRecord; row: CustomFieldValueRecord }[] | ProjectRefusal {
  const fields: CustomFieldRecord[] = [];
  if (keys) {
    for (const k of keys) {
      const f = fieldForKey(task, k);
      if (isRefusal(f)) return f;
      if (!rowOf(task.id, f.id)?.draft) return refuse.invalid("no_draft");
      fields.push(f);
    }
  } else {
    fields.push(...liveFieldsOf(task).filter((f) => rowOf(task.id, f.id)?.draft));
  }
  return fields.map((field) => ({ field, row: rowOf(task.id, field.id)! }));
}

/** Conferma le bozze, rivalidate adesso (un'opzione archiviata nel frattempo è `unknown_option`). */
export async function confirmTaskFieldDrafts(taskId: string, keys?: string[]): Promise<ProjectResult<Values>> {
  const w = await writableTask("projectSettings.confirmTaskFieldDrafts", taskId);
  if ("ok" in w) return w;
  const { me, task } = w;
  const rows = draftRows(task, keys);
  if (isRefusal(rows)) return rows;
  const plan: { field: CustomFieldRecord; value: CustomFieldValue | null }[] = [];
  for (const { field, row } of rows) {
    const c = checked(field, row.draft!.value, row.value);
    if (isRefusal(c)) return c;
    plan.push({ field, value: c.value });
  }
  for (const p of plan) setConfirmed(me, task, p.field, p.value, true);
  return { ok: true, values: valuesOf(task) };
}

/** Scarta le bozze: il confermato resta. */
export async function discardTaskFieldDrafts(taskId: string, keys?: string[]): Promise<ProjectResult<Values>> {
  const w = await writableTask("projectSettings.discardTaskFieldDrafts", taskId);
  if ("ok" in w) return w;
  const rows = draftRows(w.task, keys);
  if (isRefusal(rows)) return rows;
  for (const { row } of rows) {
    if (row.value === null) state.customFieldValues.splice(state.customFieldValues.indexOf(row), 1);
    else row.draft = null;
  }
  return { ok: true, values: valuesOf(w.task) };
}
