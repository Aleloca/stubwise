import {
  checkCustomFieldValue,
  customFieldChangeValues,
  entryContent,
  mapPersonIdsOfValue,
  visibleCustomFieldValue,
  wireOf,
  type CompanyToCheck,
  type CustomFieldValueEntry,
  type StoredCustomFieldValue,
} from "@stubwise/shared";
import { isActivePerson, isFullAdmin, isMember } from "../access/index";
import { personMasker } from "../access/hidden";
import { CLAUDE_ID, PEOPLE } from "../seed/people";
import type {
  CustomFieldDraftView,
  CustomFieldRecord,
  CustomFieldValue,
  CustomFieldValueRecord,
  CustomFieldValueView,
  Milestone,
  MilestoneActivityEntryView,
  Task,
} from "../model";
import { copy, gate, newId, now, state } from "../store";
import { writer } from "../writer";
import { managedProject, refuse } from "./common";
import { openProject } from "./reads";
import type { ProjectRefusal, ProjectResult } from "./types";

// I valori dei campi personalizzati sulle task nel finto (Sviluppo prodotti, fetta 1c, 14 dic
// 2026; piano `docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`). Le regole del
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
//
// Sviluppo prodotti, fetta 1d (15 dic 2026): le stesse regole su un traguardo, coi campi dei
// gruppi `milestone` del suo progetto; la storia del traguardo sta in
// `state.milestoneActivity` (D5), coi valori grezzi resi a lettura.
//
// Sviluppo prodotti, fetta 1e (15 dic 2026): persona e tabella. Una persona in un campo o in una
// cella è attiva, membro del progetto (o full admin), mai Claude (D1); quella
// che il valore ha già resta valida. Le viste mascherano chi guarda non
// conosce (D2); le righe di una tabella viaggiano in `rows` (D4, scelta B); la
// storia di una tabella tiene i conteggi delle righe (D6).

type Values = { values: CustomFieldValueView[] };

/** Di chi sono i valori: una task o un traguardo (Sviluppo prodotti, fetta 1d, D3). */
type Target = { kind: "task"; task: Task } | { kind: "milestone"; milestone: Milestone };
const projectOf = (t: Target) => (t.kind === "task" ? t.task.projectId : t.milestone.projectId);

function taskOf(me: string, taskId: string): Task | null {
  const task = state.tasks.find((t) => t.id === taskId);
  return task && openProject(me, task.projectId) ? task : null;
}
function milestoneOf(me: string, milestoneId: string): Milestone | null {
  const m = state.milestones.find((x) => x.id === milestoneId);
  return m && openProject(me, m.projectId) ? m : null;
}

/** I gruppi del bersaglio (vivi o no): quelli del tipo della task, o quelli dei traguardi. */
function groupsOf(target: Target) {
  if (target.kind === "milestone") return state.customFieldGroups.filter((g) => g.projectId === target.milestone.projectId && g.appliesTo === "milestone");
  const { task } = target;
  if (task.type !== "activity" || !task.taskTypeId) return [];
  return state.customFieldGroups.filter((g) => g.projectId === task.projectId && g.appliesTo === "task_type" && g.taskTypeId === task.taskTypeId);
}

/** I campi vivi dei gruppi vivi del bersaglio, nell'ordine di gruppi e campi. */
function liveFieldsOf(target: Target): CustomFieldRecord[] {
  const groups = groupsOf(target)
    .filter((g) => g.archivedAt === null)
    .sort((a, b) => a.position - b.position);
  return groups.flatMap((g) => state.customFields.filter((f) => f.groupId === g.id && f.archivedAt === null).sort((a, b) => a.position - b.position));
}

/** Per chiave il campo vivo, se no l'archiviato del bersaglio (→ `field_archived`), se no niente. */
function fieldForKey(target: Target, key: string): CustomFieldRecord | ProjectRefusal {
  const live = liveFieldsOf(target).find((f) => f.key === key);
  if (live) return live;
  const groups = new Set(groupsOf(target).map((g) => g.id));
  const archived = state.customFields.find((f) => groups.has(f.groupId) && f.key === key);
  return archived ? refuse.invalid("field_archived") : refuse.invalid("unknown_field");
}

const copyValue = <T,>(v: T): T => (v === null || typeof v !== "object" ? v : structuredClone(v));
const rowOf = (target: Target, fieldId: string) =>
  state.customFieldValues.find((r) => r.fieldId === fieldId && (target.kind === "task" ? r.taskId === target.task.id : r.milestoneId === target.milestone.id));
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

type Mask = ReturnType<typeof personMasker>;

/** Il valore come lo vede chi guarda: senza le colonne archiviate, e coi segnaposto (D2). */
function shown(field: CustomFieldRecord, stored: unknown, mask: Mask): unknown {
  const f = { type: field.type, config: field.config };
  return mapPersonIdsOfValue(f, copyValue(visibleCustomFieldValue(f, stored)), (id) => mask(id));
}

function valuesOf(me: string, target: Target): CustomFieldValueView[] {
  const mask = personMasker(me);
  return liveFieldsOf(target).flatMap((f) => {
    const r = rowOf(target, f.id);
    if (!r) return [];
    return [
      {
        fieldId: f.id,
        key: f.key,
        ...wireOf(f.type, shown(f, r.value, mask)),
        updatedAt: r.updatedAt,
        updatedById: r.value === null ? null : mask(r.updatedById),
        draft: r.draft ? { byId: mask(r.draft.byId), at: r.draft.at } : null,
      },
    ];
  });
}

/**
 * Il racconto di un valore nella storia, A LETTURA come il server: le opzioni
 * per l'etichetta di adesso (gli id non si riusano). Lo usa `listActivity`.
 */
export function describeCustomFieldValue(fieldId: string, value: unknown): string | null {
  const field = state.customFields.find((f) => f.id === fieldId);
  if (!field) return value === null || value === undefined ? null : Array.isArray(value) ? value.join(", ") : String(value);
  return describe(field, value);
}

function describe(field: CustomFieldRecord, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  // Una tabella: il numero delle righe (D6); una persona: il suo id (la pagina la nomina).
  if (field.type === "table") return typeof value === "number" ? String(value) : null;
  const label = (id: string) => field.config.options?.find((o) => o.id === id)?.label ?? id;
  if (field.type === "choice" && typeof value === "string") return label(value);
  // Un'azienda col suo nome di oggi, come il server (Sviluppo prodotti, fetta 3, review della #221, B3); una che non c'è più resta l'id.
  if (field.type === "company" && typeof value === "string") return state.projectClients.find((c) => c.id === value)?.name ?? value;
  if (Array.isArray(value)) return value.map(label).join(", ");
  return String(value);
}

/** La voce della storia del bersaglio: della task, o del traguardo (D5). */
function recordChange(me: string, target: Target, field: CustomFieldRecord, before: unknown, after: unknown, at: string, confirmedDraft: boolean): void {
  // Una tabella: i conteggi delle righe, non le righe (D6).
  const change = customFieldChangeValues(field.type, before, after);
  const from = ("fromRows" in change ? change.fromRows : change.from) as CustomFieldValue | number | null;
  const to = ("toRows" in change ? change.toRows : change.to) as CustomFieldValue | number | null;
  if (target.kind === "milestone") {
    state.milestoneActivity.push({ id: newId("mact"), milestoneId: target.milestone.id, actorId: me, at, fieldId: field.id, fieldLabel: field.label, fieldType: field.type, confirmedDraft, from, to });
    return;
  }
  state.activity.push({
    id: newId("act"),
    taskId: target.task.id,
    kind: "field_change",
    authorId: me,
    at,
    field: "customField",
    fieldLabel: field.label,
    fieldType: field.type,
    ...(confirmedDraft ? { confirmedDraft: true } : {}),
    // I valori grezzi (K6): `listActivity` li rende a lettura, come il server.
    customValue: { fieldId: field.id, from, to },
    from: null,
    to: null,
  });
  target.task.lastActivityAt = at;
}

/** Il confermato di un campo diventa `value` (null toglie), la bozza se ne va; la storia se è cambiato. */
function setConfirmed(me: string, target: Target, field: CustomFieldRecord, value: StoredCustomFieldValue | null, confirmedDraft = false): void {
  const row = rowOf(target, field.id);
  const at = now();
  if (!same(row?.value, value)) recordChange(me, target, field, copyValue(row?.value ?? null), copyValue(value), at, confirmedDraft);
  if (value === null) {
    if (row) state.customFieldValues.splice(state.customFieldValues.indexOf(row), 1);
  } else if (row) {
    if (!same(row.value, value)) Object.assign(row, { value, updatedAt: at, updatedById: me });
    row.draft = null;
  } else {
    const owner = target.kind === "task" ? { taskId: target.task.id } : { milestoneId: target.milestone.id };
    state.customFieldValues.push({ ...owner, fieldId: field.id, value, updatedAt: at, updatedById: me, draft: null });
  }
}

/** D1: chi può stare in un campo persona (o in una cella) del progetto. */
const allowedPerson = (id: string, projectId: string) =>
  id !== CLAUDE_ID && PEOPLE.some((p) => p.id === id) && isActivePerson(id) && (isMember(id, projectId) || isFullAdmin(id));

/**
 * Sviluppo prodotti, fetta 3 (D8): un'azienda NUOVA in un valore (o in una cella) è viva, dello
 * stesso progetto e col ruolo del campo o della colonna (`null` = qualunque).
 * La stessa regola di `verifyCompanies` del server; quelle che il valore aveva
 * già non arrivano qui.
 */
const allowedCompany = (id: string, role: string | null, projectId: string) =>
  state.projectClients.some((c) => c.id === id && c.projectId === projectId && c.archivedAt === null && (role === null || (c.roles as readonly string[]).includes(role)));

type Checked = { value: StoredCustomFieldValue | null; personIds: string[]; companies: CompanyToCheck[] };

/**
 * La FORMA di un valore (review della #221, D11): persone e aziende si
 * verificano dopo, per tutte le voci insieme (`verified`), nell'ordine del
 * server: prima tutte le forme, poi tutte le persone, poi tutte le aziende.
 */
function checked(field: CustomFieldRecord, value: unknown, current: unknown, opts: { archivedFrom?: unknown } = {}): Checked | ProjectRefusal {
  const r = checkCustomFieldValue({ type: field.type, config: field.config }, value, current, {
    newId: () => newId("cfr"),
    isPersonId: (id) => PEOPLE.some((p) => p.id === id),
    // Gli id del finto non sono uuid: un'azienda è un id che lo stato conosce (la regola vera sta sotto).
    isCompanyId: (id) => state.projectClients.some((c) => c.id === id),
    ...opts,
  });
  if (!r.ok) return refuse.invalid(r.reason);
  return { value: r.value, personIds: r.personIds, companies: r.companies };
}

/** Le persone, poi le aziende, di TUTTE le voci (`verifyPeople`, `verifyCompanies` del server). */
function verified(all: readonly Checked[], projectId: string): ProjectRefusal | null {
  if (all.some((c) => c.personIds.some((id) => !allowedPerson(id, projectId)))) return refuse.invalid("person_not_allowed");
  if (all.some((c) => c.companies.some((x) => !allowedCompany(x.id, x.role, projectId)))) return refuse.invalid("invalid_value");
  return null;
}
const isRefusal = (x: object): x is ProjectRefusal => "ok" in x && (x as { ok: boolean }).ok === false;

function draftsOf(me: string, target: Target): CustomFieldDraftView[] {
  const mask = personMasker(me);
  return liveFieldsOf(target).flatMap((f) => {
    const r = rowOf(target, f.id);
    if (!r?.draft) return [];
    const value = shown(f, r.draft.value, mask);
    // Una bozza di tabella: `value` resta `[]`, le righe in `rows` (D4, scelta B).
    const wire = f.type === "table" ? { value: [] as string[], rows: wireOf(f.type, value).rows } : { value: value as CustomFieldValue, rows: null };
    return [{ fieldId: f.id, key: f.key, ...wire, meta: copy(r.draft.meta), byId: mask(r.draft.byId), at: r.draft.at }];
  });
}

/** Per chiave, tutto o niente; `null` toglie; scrivere un campo ne scarta la bozza. */
function writeValues(me: string, target: Target, values: CustomFieldValueEntry[]): ProjectResult<Values> {
  const plan: { field: CustomFieldRecord; value: StoredCustomFieldValue | null; c: Checked }[] = [];
  for (const v of values) {
    const field = fieldForKey(target, v.key);
    if (isRefusal(field)) return field;
    // Le righe in `rows` solo per una tabella, il valore in `value` per gli altri (D4, scelta B).
    const content = entryContent(field.type, v);
    if (!content.ok) return refuse.invalid("invalid_value");
    const c = checked(field, content.content, rowOf(target, field.id)?.value ?? null);
    if (isRefusal(c)) return c;
    plan.push({ field, value: c.value, c });
  }
  const refused = verified(plan.map((p) => p.c), projectOf(target));
  if (refused) return refused;
  for (const p of plan) setConfirmed(me, target, p.field, p.value);
  return { ok: true, values: valuesOf(me, target) };
}

/**
 * Sviluppo prodotti, fetta 4.1 (D6): i valori iniziali di una task che un'automazione sta per
 * creare, controllati PRIMA di crearla (le regole di `writeValues`: campo vivo
 * del tipo, valore, persone, aziende), così un rifiuto non lascia una task a
 * metà — come la transazione unica del server (`writeFieldValuesTx`).
 * `commit` li scrive sulla task creata, a nome di `me`.
 */
export function planNewTaskValues(
  draft: Pick<Task, "projectId" | "type" | "taskTypeId">,
  values: CustomFieldValueEntry[],
  /**
   * Sviluppo prodotti, fetta 4.2 (review 13): la task che c'è già («aggiorna task»): i
   * valori si controllano contro quelli di adesso, così un'azienda (o una
   * persona) già presente non si riverifica, come in `writeValues`.
   */
  existing?: Task,
): { ok: true; commit(me: string, task: Task): void } | (ProjectRefusal & { key?: string }) {
  const pending: Target = { kind: "task", task: existing ?? ({ ...draft, id: "__pending__" } as Task) };
  const plan: { field: CustomFieldRecord; value: StoredCustomFieldValue | null; c: Checked; key: string }[] = [];
  for (const v of values) {
    const field = fieldForKey(pending, v.key);
    if (isRefusal(field)) return { ...field, key: v.key };
    const content = entryContent(field.type, v);
    if (!content.ok) return { ...refuse.invalid("invalid_value"), key: v.key };
    const c = checked(field, content.content, existing ? (rowOf(pending, field.id)?.value ?? null) : null);
    if (isRefusal(c)) return { ...c, key: v.key };
    plan.push({ field, value: c.value, c, key: v.key });
  }
  // Review D7: la chiave che non passa la verifica di persone o aziende.
  for (const p of plan) {
    const refused = verified([p.c], draft.projectId);
    if (refused) return { ...refused, key: p.key };
  }
  return {
    ok: true,
    commit: (me, task) => {
      for (const p of plan) setConfirmed(me, { kind: "task", task }, p.field, p.value);
    },
  };
}

/**
 * Sviluppo prodotti, fetta 4.1 (P1, review D12): i valori di un traguardo che sta per nascere,
 * controllati PRIMA di crearlo (le regole di `writeValues`), come
 * `POST /api/milestones` con `customFields` (una transazione sul server).
 */
export function planNewMilestoneValues(
  projectId: string,
  values: CustomFieldValueEntry[],
): { ok: true; commit(me: string, milestone: Milestone): void } | (ProjectRefusal & { key?: string }) {
  const pending: Target = { kind: "milestone", milestone: { id: "__pending__", projectId } as Milestone };
  const plan: { field: CustomFieldRecord; value: StoredCustomFieldValue | null; c: Checked }[] = [];
  for (const v of values) {
    const field = fieldForKey(pending, v.key);
    if (isRefusal(field)) return { ...field, key: v.key };
    const content = entryContent(field.type, v);
    if (!content.ok) return { ...refuse.invalid("invalid_value"), key: v.key };
    const c = checked(field, content.content, null);
    if (isRefusal(c)) return { ...c, key: v.key };
    plan.push({ field, value: c.value, c });
  }
  const refused = verified(plan.map((p) => p.c), projectId);
  if (refused) return refused;
  return {
    ok: true,
    commit: (me, milestone) => {
      for (const p of plan) setConfirmed(me, { kind: "milestone", milestone }, p.field, p.value);
    },
  };
}

/** Le righe con una bozza delle chiavi date (tutte senza); una chiave senza bozza è `no_draft`. */
function draftRows(target: Target, keys: string[] | undefined): { field: CustomFieldRecord; row: CustomFieldValueRecord }[] | ProjectRefusal {
  const fields: CustomFieldRecord[] = [];
  if (keys) {
    for (const k of keys) {
      const f = fieldForKey(target, k);
      if (isRefusal(f)) return f;
      if (!rowOf(target, f.id)?.draft) return refuse.invalid("no_draft");
      fields.push(f);
    }
  } else {
    fields.push(...liveFieldsOf(target).filter((f) => rowOf(target, f.id)?.draft));
  }
  return fields.map((field) => ({ field, row: rowOf(target, field.id)! }));
}

/** Il «valore di prima» di una bozza alla conferma: per una tabella, il confermato più le righe nuove della bozza. */
function draftBase(field: CustomFieldRecord, row: CustomFieldValueRecord): unknown {
  if (field.type !== "table" || !Array.isArray(row.draft?.value)) return row.value;
  const confirmed = Array.isArray(row.value) ? (row.value as { id: string }[]) : [];
  const known = new Set(confirmed.map((r) => r.id));
  return [...confirmed, ...(row.draft.value as { id: string }[]).filter((r) => !known.has(r.id)).map((r) => ({ id: r.id, cells: {} }))];
}

/** Conferma le bozze, rivalidate adesso (un'opzione archiviata nel frattempo è `unknown_option`). */
function confirmDrafts(me: string, target: Target, keys: string[] | undefined): ProjectResult<Values> {
  const rows = draftRows(target, keys);
  if (isRefusal(rows)) return rows;
  const plan: { field: CustomFieldRecord; value: StoredCustomFieldValue | null; c: Checked }[] = [];
  for (const { field, row } of rows) {
    // Come il server (review della #219, S1–S3): le celle archiviate fuori dalla bozza e riprese dal
    // confermato; le righe nuove senza un «prima»; le persone già presenti sono quelle del confermato.
    const draft = visibleCustomFieldValue({ type: field.type, config: field.config }, row.draft!.value);
    const c = checked(field, draft, draftBase(field, row), { archivedFrom: row.value });
    if (isRefusal(c)) return c;
    plan.push({ field, value: c.value, c });
  }
  const refused = verified(plan.map((p) => p.c), projectOf(target));
  if (refused) return refused;
  for (const p of plan) setConfirmed(me, target, p.field, p.value, true);
  return { ok: true, values: valuesOf(me, target) };
}

/** Scarta le bozze: il confermato resta. */
function discardDrafts(me: string, target: Target, keys: string[] | undefined): ProjectResult<Values> {
  const rows = draftRows(target, keys);
  if (isRefusal(rows)) return rows;
  for (const { row } of rows) {
    if (row.value === null) state.customFieldValues.splice(state.customFieldValues.indexOf(row), 1);
    else row.draft = null;
  }
  return { ok: true, values: valuesOf(me, target) };
}

/** Chi scrive: `tickets.edit` nel progetto del bersaglio (D8), come le task e come modificare il traguardo. */
function canWrite(me: string, target: Target): ProjectRefusal | null {
  const managed = managedProject(me, projectOf(target), "tickets.edit");
  return "refusal" in managed ? managed.refusal : null;
}

// --- task (1c) -------------------------------------------------------------------------

async function writableTask(fn: Parameters<typeof writer>[0], taskId: string): Promise<{ me: string; target: Target } | ProjectRefusal> {
  const me = await writer(fn);
  const task = taskOf(me, taskId);
  if (!task) return refuse.notFound();
  const target: Target = { kind: "task", task };
  return canWrite(me, target) ?? { me, target };
}

/** Il confermato e il segnale delle bozze della task (`customFields` della vista). */
export async function listTaskFieldValues(taskId: string): Promise<ProjectResult<Values>> {
  const me = await gate("projectSettings.listTaskFieldValues");
  const task = taskOf(me, taskId);
  if (!task) return refuse.notFound();
  return { ok: true, values: valuesOf(me, { kind: "task", task }) };
}

/** Il contenuto delle bozze (`…/fields/drafts`). */
export async function listTaskFieldDrafts(taskId: string): Promise<ProjectResult<{ drafts: CustomFieldDraftView[] }>> {
  const me = await gate("projectSettings.listTaskFieldDrafts");
  const task = taskOf(me, taskId);
  if (!task) return refuse.notFound();
  return { ok: true, drafts: draftsOf(me, { kind: "task", task }) };
}

export async function setTaskFieldValues(taskId: string, values: CustomFieldValueEntry[]): Promise<ProjectResult<Values>> {
  const w = await writableTask("projectSettings.setTaskFieldValues", taskId);
  return "ok" in w ? w : writeValues(w.me, w.target, values);
}

export async function confirmTaskFieldDrafts(taskId: string, keys?: string[]): Promise<ProjectResult<Values>> {
  const w = await writableTask("projectSettings.confirmTaskFieldDrafts", taskId);
  return "ok" in w ? w : confirmDrafts(w.me, w.target, keys);
}

export async function discardTaskFieldDrafts(taskId: string, keys?: string[]): Promise<ProjectResult<Values>> {
  const w = await writableTask("projectSettings.discardTaskFieldDrafts", taskId);
  return "ok" in w ? w : discardDrafts(w.me, w.target, keys);
}

// --- traguardi (1d) --------------------------------------------------------------------

async function writableMilestone(fn: Parameters<typeof writer>[0], milestoneId: string): Promise<{ me: string; target: Target } | ProjectRefusal> {
  const me = await writer(fn);
  const milestone = milestoneOf(me, milestoneId);
  if (!milestone) return refuse.notFound();
  const target: Target = { kind: "milestone", milestone };
  return canWrite(me, target) ?? { me, target };
}

/** Il confermato e il segnale delle bozze del traguardo (`customFields` del traguardo). */
export async function listMilestoneFieldValues(milestoneId: string): Promise<ProjectResult<Values>> {
  const me = await gate("projectSettings.listMilestoneFieldValues");
  const milestone = milestoneOf(me, milestoneId);
  if (!milestone) return refuse.notFound();
  return { ok: true, values: valuesOf(me, { kind: "milestone", milestone }) };
}

export async function listMilestoneFieldDrafts(milestoneId: string): Promise<ProjectResult<{ drafts: CustomFieldDraftView[] }>> {
  const me = await gate("projectSettings.listMilestoneFieldDrafts");
  const milestone = milestoneOf(me, milestoneId);
  if (!milestone) return refuse.notFound();
  return { ok: true, drafts: draftsOf(me, { kind: "milestone", milestone }) };
}

export async function setMilestoneFieldValues(milestoneId: string, values: CustomFieldValueEntry[]): Promise<ProjectResult<Values>> {
  const w = await writableMilestone("projectSettings.setMilestoneFieldValues", milestoneId);
  return "ok" in w ? w : writeValues(w.me, w.target, values);
}

export async function confirmMilestoneFieldDrafts(milestoneId: string, keys?: string[]): Promise<ProjectResult<Values>> {
  const w = await writableMilestone("projectSettings.confirmMilestoneFieldDrafts", milestoneId);
  return "ok" in w ? w : confirmDrafts(w.me, w.target, keys);
}

export async function discardMilestoneFieldDrafts(milestoneId: string, keys?: string[]): Promise<ProjectResult<Values>> {
  const w = await writableMilestone("projectSettings.discardMilestoneFieldDrafts", milestoneId);
  return "ok" in w ? w : discardDrafts(w.me, w.target, keys);
}

/** La storia del traguardo (D5): i cambi dei campi, resi a lettura. */
export async function listMilestoneActivity(milestoneId: string): Promise<ProjectResult<{ entries: MilestoneActivityEntryView[] }>> {
  const me = await gate("projectSettings.listMilestoneActivity");
  const milestone = milestoneOf(me, milestoneId);
  if (!milestone) return refuse.notFound();
  const mask = personMasker(me);
  // Una persona di un campo: il suo id, col segnaposto se chi guarda non la conosce (D6).
  const said = (a: { fieldId: string; fieldType: string }, v: unknown) => {
    const text = describeCustomFieldValue(a.fieldId, v);
    return a.fieldType === "person" ? mask(text) : text;
  };
  const entries = state.milestoneActivity
    .filter((a) => a.milestoneId === milestoneId)
    .map((a) => ({
      id: a.id,
      milestoneId,
      kind: "field_change" as const,
      authorId: a.actorId,
      at: a.at,
      field: "customField",
      fieldLabel: a.fieldLabel,
      fieldType: a.fieldType,
      ...(a.confirmedDraft ? { confirmedDraft: true } : {}),
      from: said(a, a.from),
      to: said(a, a.to),
      viaClaudeCode: false,
      viaApp: null,
    }));
  return { ok: true, entries };
}
