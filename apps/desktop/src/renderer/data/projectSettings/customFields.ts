import {
  checkCustomFieldConfig,
  customFieldKeyFrom,
  type CreateCustomFieldInput,
  type CustomFieldConfigInput,
  type CustomFieldTarget,
  type ReorderCustomFieldGroupsInput,
  type ReorderCustomFieldsInput,
} from "@stubwise/shared";
import { recordChange } from "../changelog/index";
import type { CustomField, CustomFieldConfig, CustomFieldGroup, CustomFieldGroupRecord, CustomFieldRecord } from "../model";
import { copy, gate, newId, now, state } from "../store";
import { writer } from "../writer";
import { managedProject, projectObject, refuse } from "./common";
import { openProject } from "./reads";
import type { ProjectRefusal, ProjectResult } from "./types";

// I campi personalizzati nel finto (Sviluppo prodotti, fetta 1b, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`). Le regole del server
// (`apps/server/src/services/custom-fields.ts`), con le stesse funzioni di
// `@stubwise/shared` per la chiave proposta e la configurazione:
// - leggere: ogni membro; scrivere: `project.settings.manage`;
// - bersaglio del gruppo, tipo, chiave e gruppo del campo non cambiano;
// - nome del gruppo unico fra i vivi del bersaglio; chiave unica fra i campi
//   vivi del bersaglio (`key_taken`; quella proposta prende `_2`, `_3`…);
// - niente gruppo su un tipo archiviato o di un altro progetto;
// - si archivia, non si elimina, e niente «riattiva»; le opzioni omesse si
//   archiviano, un id sconosciuto è `unknown_option`;
// - archiviare un gruppo archivia anche i suoi campi vivi, e ne libera le
//   chiavi (review della #216).

type Target = { appliesTo: CustomFieldTarget; taskTypeId: string | null };
const NAME_MAX = 80;

const groupObject = (g: { id: string; name: string }) => ({ type: "custom_field_group", id: g.id, label: g.name });
const fieldObject = (f: { id: string; label: string }) => ({ type: "custom_field", id: f.id, label: f.label });

function fieldView(f: CustomFieldRecord): CustomField {
  const { projectId: _p, createdById: _by, ...rest } = copy(f);
  void _p;
  void _by;
  return rest;
}

function groupView(g: CustomFieldGroupRecord, includeArchived = false): CustomFieldGroup {
  const { createdById: _by, ...rest } = copy(g);
  void _by;
  const fields = state.customFields
    .filter((f) => f.groupId === g.id && (includeArchived || f.archivedAt === null))
    .sort(byPosition)
    .map(fieldView);
  return { ...rest, fields };
}

const byPosition = (a: { position: number; createdAt: string; id: string }, b: { position: number; createdAt: string; id: string }) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

const sameTarget = (g: CustomFieldGroupRecord, t: Target) => g.appliesTo === t.appliesTo && (g.taskTypeId ?? null) === t.taskTypeId;
const targetOf = (g: CustomFieldGroupRecord): Target => ({ appliesTo: g.appliesTo, taskTypeId: g.taskTypeId ?? null });

function cleanName(raw: string): string | null {
  const name = raw.trim();
  return name.length === 0 || name.length > NAME_MAX ? null : name;
}

const groupNameInUse = (projectId: string, t: Target, name: string, except?: string) =>
  state.customFieldGroups.some(
    (g) => g.projectId === projectId && sameTarget(g, t) && g.archivedAt === null && g.id !== except && g.name.toLowerCase() === name.toLowerCase(),
  );

/** Le chiavi dei campi VIVI di un bersaglio (in tutti i suoi gruppi). */
function liveKeysOf(projectId: string, t: Target): Set<string> {
  const groups = new Set(state.customFieldGroups.filter((g) => g.projectId === projectId && sameTarget(g, t)).map((g) => g.id));
  return new Set(state.customFields.filter((f) => groups.has(f.groupId) && f.archivedAt === null).map((f) => f.key));
}

/** L'ordine del server: prima i traguardi, poi i tipi nel loro ordine, poi per posizione. */
function groupOrder(a: CustomFieldGroupRecord, b: CustomFieldGroupRecord): number {
  const rank = (g: CustomFieldGroupRecord) =>
    g.appliesTo === "milestone" ? -1 : (state.projectTaskTypes.find((t) => t.id === g.taskTypeId)?.position ?? Number.MAX_SAFE_INTEGER);
  return rank(a) - rank(b) || (a.taskTypeId ?? "").localeCompare(b.taskTypeId ?? "") || byPosition(a, b);
}

function managedGroup(me: string, projectId: string, groupId: string): { group: CustomFieldGroupRecord } | { refusal: ProjectRefusal } {
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed;
  const group = state.customFieldGroups.find((g) => g.id === groupId && g.projectId === projectId);
  return group ? { group } : { refusal: refuse.notFound() };
}

function managedField(me: string, projectId: string, fieldId: string): { field: CustomFieldRecord } | { refusal: ProjectRefusal } {
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed;
  const field = state.customFields.find((f) => f.id === fieldId && f.projectId === projectId);
  return field ? { field } : { refusal: refuse.notFound() };
}

const sameSet = (live: string[], ids: string[]) => new Set(ids).size === ids.length && ids.length === live.length && live.every((id) => ids.includes(id));

// --- leggere -------------------------------------------------------------------

/** Gruppi e campi del progetto (i vivi; gli archiviati con `includeArchived`), nell'ordine del server. */
export async function listCustomFields(
  projectId: string,
  { includeArchived = false }: { includeArchived?: boolean } = {},
): Promise<ProjectResult<{ groups: CustomFieldGroup[] }>> {
  const me = await gate("projectSettings.listCustomFields");
  if (!openProject(me, projectId)) return refuse.notFound();
  const groups = state.customFieldGroups
    .filter((g) => g.projectId === projectId && (includeArchived || g.archivedAt === null))
    .sort(groupOrder)
    .map((g) => groupView(g, includeArchived));
  return { ok: true, groups };
}

// --- gruppi ----------------------------------------------------------------------

export async function createCustomFieldGroup(
  projectId: string,
  input: { name: string; appliesTo: CustomFieldTarget; taskTypeId?: string },
): Promise<ProjectResult<{ group: CustomFieldGroup }>> {
  const me = await writer("projectSettings.createCustomFieldGroup");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const name = cleanName(input.name);
  if (!name) return refuse.invalid("name");
  const target: Target = { appliesTo: input.appliesTo, taskTypeId: input.taskTypeId ?? null };
  if ((target.appliesTo === "task_type") !== (target.taskTypeId !== null)) return refuse.invalid("invalid_task_type");
  if (target.taskTypeId) {
    const tt = state.projectTaskTypes.find((t) => t.id === target.taskTypeId && t.projectId === projectId);
    if (!tt) return refuse.invalid("invalid_task_type");
    if (tt.archivedAt !== null) return refuse.invalid("task_type_archived");
  }
  if (groupNameInUse(projectId, target, name)) return refuse.invalid("name_taken");
  const last = Math.max(0, ...state.customFieldGroups.filter((g) => g.projectId === projectId && sameTarget(g, target)).map((g) => g.position));
  const group: CustomFieldGroupRecord = {
    id: newId("cfg"),
    projectId,
    name,
    appliesTo: target.appliesTo,
    taskTypeId: target.taskTypeId,
    position: last + 1,
    archivedAt: null,
    createdAt: now(),
    createdById: me,
  };
  state.customFieldGroups.push(group);
  recordChange({ kind: "project.field_group_created", actorId: me, projectId, object: groupObject(group) });
  return { ok: true, group: groupView(group) };
}

/** Rinomina (il bersaglio non cambia). Lo stesso nome non è un cambio. */
export async function updateCustomFieldGroup(
  projectId: string,
  groupId: string,
  patch: { name?: string },
): Promise<ProjectResult<{ group: CustomFieldGroup }>> {
  const me = await writer("projectSettings.updateCustomFieldGroup");
  const got = managedGroup(me, projectId, groupId);
  if ("refusal" in got) return got.refusal;
  const { group } = got;
  if (group.archivedAt !== null) return refuse.invalid("group_archived");
  const name = patch.name === undefined ? undefined : cleanName(patch.name);
  if (name === null) return refuse.invalid("name");
  if (name === undefined || name === group.name) return { ok: true, group: groupView(group) };
  if (groupNameInUse(projectId, targetOf(group), name, group.id)) return refuse.invalid("name_taken");
  const before = group.name;
  group.name = name;
  recordChange({ kind: "project.field_group_updated", actorId: me, projectId, object: groupObject(group), before, after: name });
  return { ok: true, group: groupView(group) };
}

export async function archiveCustomFieldGroup(projectId: string, groupId: string): Promise<ProjectResult<{ group: CustomFieldGroup }>> {
  const me = await writer("projectSettings.archiveCustomFieldGroup");
  const got = managedGroup(me, projectId, groupId);
  if ("refusal" in got) return got.refusal;
  const { group } = got;
  if (group.archivedAt !== null) return refuse.invalid("group_archived");
  // Il gruppo e, insieme, i suoi campi vivi (review della #216): le loro chiavi tornano libere.
  const at = now();
  group.archivedAt = at;
  const fields = state.customFields.filter((f) => f.groupId === group.id && f.archivedAt === null);
  for (const f of fields) f.archivedAt = at;
  recordChange({ kind: "project.field_group_archived", actorId: me, projectId, object: groupObject(group), params: { fields: String(fields.length) } });
  // Come il server: nella risposta i campi appena archiviati, non quelli che lo erano già.
  return { ok: true, group: { ...groupView(group), fields: fields.sort(byPosition).map(fieldView) } };
}

export async function reorderCustomFieldGroups(
  projectId: string,
  input: ReorderCustomFieldGroupsInput,
): Promise<ProjectResult<{ groups: CustomFieldGroup[] }>> {
  const me = await writer("projectSettings.reorderCustomFieldGroups");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const target: Target = { appliesTo: input.appliesTo, taskTypeId: input.taskTypeId ?? null };
  const live = state.customFieldGroups.filter((g) => g.projectId === projectId && sameTarget(g, target) && g.archivedAt === null).sort(byPosition);
  if (!sameSet(live.map((g) => g.id), input.ids)) return refuse.invalid("invalid_order");
  if (!live.every((g, i) => g.id === input.ids[i])) {
    input.ids.forEach((id, i) => {
      state.customFieldGroups.find((g) => g.id === id)!.position = i + 1;
    });
    recordChange({ kind: "project.field_groups_reordered", actorId: me, projectId, object: projectObject(managed.project) });
  }
  const list = await listCustomFields(projectId);
  return list.ok ? { ok: true, groups: list.groups } : list;
}

// --- campi -----------------------------------------------------------------------

function configOf(type: CustomField["type"], input: CustomFieldConfigInput | undefined, current: CustomFieldConfig | null): CustomFieldConfig | ProjectRefusal {
  const checked = checkCustomFieldConfig(type, input, current, () => newId("cfo"));
  return checked.ok ? checked.config : refuse.invalid(checked.reason);
}
const isRefusal = (x: object): x is ProjectRefusal => "ok" in x && x.ok === false;

export async function createCustomField(projectId: string, input: CreateCustomFieldInput): Promise<ProjectResult<{ field: CustomField }>> {
  const me = await writer("projectSettings.createCustomField");
  const managed = managedProject(me, projectId);
  if ("refusal" in managed) return managed.refusal;
  const label = cleanName(input.label);
  if (!label) return refuse.invalid("name");
  const group = state.customFieldGroups.find((g) => g.id === input.groupId && g.projectId === projectId);
  if (!group) return refuse.invalid("invalid_group");
  if (group.archivedAt !== null) return refuse.invalid("group_archived");
  const config = configOf(input.type, input.config, null);
  if (isRefusal(config)) return config;
  const taken = liveKeysOf(projectId, targetOf(group));
  let key: string;
  if (input.key !== undefined) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(input.key)) return refuse.invalid("key");
    if (taken.has(input.key)) return refuse.invalid("key_taken");
    key = input.key;
  } else {
    const base = customFieldKeyFrom(label);
    key = base;
    for (let i = 2; taken.has(key); i++) key = `${base.slice(0, 60)}_${i}`;
  }
  const last = Math.max(0, ...state.customFields.filter((f) => f.groupId === group.id).map((f) => f.position));
  const field: CustomFieldRecord = {
    id: newId("cf"),
    projectId,
    groupId: group.id,
    key,
    label,
    type: input.type,
    required: input.required ?? false,
    config,
    position: last + 1,
    archivedAt: null,
    createdAt: now(),
    createdById: me,
  };
  state.customFields.push(field);
  recordChange({ kind: "project.field_created", actorId: me, projectId, object: fieldObject(field), params: { group: group.name } });
  return { ok: true, field: fieldView(field) };
}

/** Etichetta, obbligatorio e configurazione; tipo, chiave e gruppo restano. */
export async function updateCustomField(
  projectId: string,
  fieldId: string,
  patch: { label?: string; required?: boolean; config?: CustomFieldConfigInput },
): Promise<ProjectResult<{ field: CustomField }>> {
  const me = await writer("projectSettings.updateCustomField");
  const got = managedField(me, projectId, fieldId);
  if ("refusal" in got) return got.refusal;
  const { field } = got;
  if (field.archivedAt !== null) return refuse.invalid("field_archived");
  const label = patch.label === undefined ? undefined : cleanName(patch.label);
  if (label === null) return refuse.invalid("name");
  const changed: string[] = [];
  const next: Partial<CustomFieldRecord> = {};
  if (label !== undefined && label !== field.label) {
    next.label = label;
    changed.push("label");
  }
  if (patch.required !== undefined && patch.required !== field.required) {
    next.required = patch.required;
    changed.push("required");
  }
  if (patch.config !== undefined) {
    const config = configOf(field.type, patch.config, field.config);
    if (isRefusal(config)) return config;
    if (JSON.stringify(config) !== JSON.stringify(field.config)) {
      next.config = config;
      changed.push("config");
    }
  }
  if (changed.length === 0) return { ok: true, field: fieldView(field) };
  const before = field.label;
  Object.assign(field, next);
  recordChange({
    kind: "project.field_updated",
    actorId: me,
    projectId,
    object: fieldObject(field),
    before: next.label !== undefined ? before : null,
    after: next.label !== undefined ? field.label : null,
    params: { changed: changed.sort().join(",") },
  });
  return { ok: true, field: fieldView(field) };
}

export async function archiveCustomField(projectId: string, fieldId: string): Promise<ProjectResult<{ field: CustomField }>> {
  const me = await writer("projectSettings.archiveCustomField");
  const got = managedField(me, projectId, fieldId);
  if ("refusal" in got) return got.refusal;
  const { field } = got;
  if (field.archivedAt !== null) return refuse.invalid("field_archived");
  field.archivedAt = now();
  recordChange({ kind: "project.field_archived", actorId: me, projectId, object: fieldObject(field) });
  return { ok: true, field: fieldView(field) };
}

export async function reorderCustomFields(projectId: string, input: ReorderCustomFieldsInput): Promise<ProjectResult<{ group: CustomFieldGroup }>> {
  const me = await writer("projectSettings.reorderCustomFields");
  const got = managedGroup(me, projectId, input.groupId);
  if ("refusal" in got) return got.refusal;
  const { group } = got;
  const live = state.customFields.filter((f) => f.groupId === group.id && f.archivedAt === null).sort(byPosition);
  if (!sameSet(live.map((f) => f.id), input.ids)) return refuse.invalid("invalid_order");
  if (!live.every((f, i) => f.id === input.ids[i])) {
    input.ids.forEach((id, i) => {
      state.customFields.find((f) => f.id === id)!.position = i + 1;
    });
    recordChange({ kind: "project.fields_reordered", actorId: me, projectId, object: groupObject(group) });
  }
  return { ok: true, group: groupView(group) };
}
