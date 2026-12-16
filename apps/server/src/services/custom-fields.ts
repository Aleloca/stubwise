import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, max, sql } from "drizzle-orm";
import { customFieldGroups, customFields, projects, projectTaskTypes, type Db } from "@stubwise/db";
import {
  checkCustomFieldConfig,
  customFieldKeyFrom,
  type CreateCustomFieldGroupInput,
  type CreateCustomFieldInput,
  type CustomField,
  type CustomFieldConfig,
  type CustomFieldGroup,
  type CustomFieldTarget,
  type ReorderCustomFieldGroupsInput,
  type ReorderCustomFieldsInput,
  type UpdateCustomFieldGroupInput,
  type UpdateCustomFieldInput,
} from "@stubwise/shared";
import { isUniqueViolation } from "../routes/shared.js";
import { recordChange, type ChangeInput } from "./change-log.js";
import { projectObject } from "./project-settings-log.js";

/**
 * Le definizioni dei campi personalizzati di un progetto (Sviluppo prodotti, fetta 1b, 14 dic
 * 2026; invariante `docs/invariants/custom-fields.md`).
 * - Leggere: ogni membro. Scrivere: `project.settings.manage` (lo controlla la
 *   rotta). Un gruppo o un campo di un altro progetto nell'URL è 404.
 * - Il bersaglio di un gruppo (traguardi o un tipo di task), il tipo e la
 *   chiave di un campo NON cambiano dopo la creazione.
 * - La chiave è unica fra i campi VIVI dello stesso BERSAGLIO, e il nome di un
 *   gruppo fra i gruppi vivi dello stesso bersaglio. La chiave non ha un
 *   indice (il bersaglio sta sul gruppo): la tiene `lockTarget`, un lock per
 *   bersaglio preso PRIMA del controllo. **Il lock È il vincolo**: chi lo
 *   toglie lascia passare due chiavi uguali.
 * - Gruppi, campi e opzioni si archiviano, mai si eliminano, e i loro id non
 *   si riusano: i valori della 1c li citeranno.
 * - Ogni scrittura lascia la sua voce nel registro, nella stessa transazione.
 * - **L'ordine dei lock è G → A → F**: la riga del gruppo (FOR SHARE o FOR
 *   UPDATE), poi il lock advisory del bersaglio (`lockTarget`), poi le righe
 *   dei campi. Chi lo inverte va in deadlock contro le altre scritture.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Actor = { id: string; email: string; isAgent?: boolean };
type GroupRow = typeof customFieldGroups.$inferSelect;
type FieldRow = typeof customFields.$inferSelect;
type Target = { appliesTo: CustomFieldTarget; taskTypeId: string | null };

export class CustomFieldError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const notFound = () => new CustomFieldError(404, "not_found", "Not found");
const groupArchived = () => new CustomFieldError(400, "group_archived", "This group of fields is archived");
const fieldArchived = () => new CustomFieldError(400, "field_archived", "This field is archived");

const actorOf = (actor: Actor): ChangeInput["actor"] => ({ id: actor.id, email: actor.email, ...(actor.isAgent ? { isAgent: true } : {}) });
const groupObject = (g: Pick<GroupRow, "id" | "name">) => ({ type: "custom_field_group", id: g.id, label: g.name });
const fieldObject = (f: Pick<FieldRow, "id" | "label">) => ({ type: "custom_field", id: f.id, label: f.label });

/**
 * Il lock del bersaglio, nella transazione: lo prendono TUTTE le scritture che
 * controllano un'unicità per bersaglio (nome del gruppo, chiave del campo)
 * prima del controllo. È ciò che tiene la chiave unica.
 */
async function lockTarget(tx: Tx, projectId: string, target: Target): Promise<void> {
  const key = `stubwise-fields:${projectId}:${target.appliesTo}:${target.taskTypeId ?? ""}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

const targetOf = (g: Pick<GroupRow, "appliesTo" | "taskTypeId">): Target => ({ appliesTo: g.appliesTo, taskTypeId: g.taskTypeId });
const sameTarget = (t: Target) =>
  and(eq(customFieldGroups.appliesTo, t.appliesTo), t.taskTypeId ? eq(customFieldGroups.taskTypeId, t.taskTypeId) : isNull(customFieldGroups.taskTypeId));

async function groupOfProject(db: Db | Tx, projectId: string, groupId: string): Promise<GroupRow> {
  const [g] = await db.select().from(customFieldGroups).where(and(eq(customFieldGroups.id, groupId), eq(customFieldGroups.projectId, projectId)));
  if (!g) throw notFound();
  return g;
}

async function fieldOfProject(db: Db | Tx, projectId: string, fieldId: string): Promise<FieldRow> {
  const [f] = await db.select().from(customFields).where(and(eq(customFields.id, fieldId), eq(customFields.projectId, projectId)));
  if (!f) throw notFound();
  return f;
}

function fieldView(f: FieldRow): CustomField {
  return {
    id: f.id,
    groupId: f.groupId,
    key: f.key,
    label: f.label,
    type: f.type,
    required: f.required,
    config: f.config as CustomFieldConfig,
    position: f.position,
    archivedAt: f.archivedAt?.toISOString() ?? null,
    createdAt: f.createdAt.toISOString(),
  };
}

function groupView(g: GroupRow, fields: FieldRow[]): CustomFieldGroup {
  return {
    id: g.id,
    projectId: g.projectId,
    name: g.name,
    appliesTo: g.appliesTo,
    taskTypeId: g.taskTypeId,
    position: g.position,
    archivedAt: g.archivedAt?.toISOString() ?? null,
    createdAt: g.createdAt.toISOString(),
    fields: fields.filter((f) => f.groupId === g.id).map(fieldView),
  };
}

/**
 * Gruppi e campi del progetto in UNA lettura, nell'ordine: prima i gruppi dei
 * traguardi, poi quelli dei tipi nell'ordine dei tipi; dentro un bersaglio
 * per posizione, e i campi per posizione. Con `includeArchived` anche gli
 * archiviati (gruppi e campi).
 */
export async function listCustomFields(db: Db, projectId: string, opts: { includeArchived: boolean }): Promise<{ groups: CustomFieldGroup[] }> {
  const groups = await db
    .select({ g: customFieldGroups })
    .from(customFieldGroups)
    .leftJoin(projectTaskTypes, eq(projectTaskTypes.id, customFieldGroups.taskTypeId))
    .where(and(eq(customFieldGroups.projectId, projectId), opts.includeArchived ? undefined : isNull(customFieldGroups.archivedAt)))
    .orderBy(
      sql`case when ${customFieldGroups.appliesTo} = 'milestone' then 0 else 1 end`,
      asc(projectTaskTypes.position),
      asc(customFieldGroups.taskTypeId),
      asc(customFieldGroups.position),
      asc(customFieldGroups.createdAt),
      asc(customFieldGroups.id),
    );
  const fields = await db
    .select()
    .from(customFields)
    .where(and(eq(customFields.projectId, projectId), opts.includeArchived ? undefined : isNull(customFields.archivedAt)))
    .orderBy(asc(customFields.position), asc(customFields.createdAt), asc(customFields.id));
  return { groups: groups.map((r) => groupView(r.g, fields)) };
}

async function groupNameInUse(tx: Tx, projectId: string, target: Target, name: string, exceptId?: string): Promise<boolean> {
  const [hit] = await tx
    .select({ id: customFieldGroups.id })
    .from(customFieldGroups)
    .where(
      and(
        eq(customFieldGroups.projectId, projectId),
        sameTarget(target),
        isNull(customFieldGroups.archivedAt),
        sql`lower(${customFieldGroups.name}) = lower(${name})`,
        exceptId ? sql`${customFieldGroups.id} <> ${exceptId}` : undefined,
      ),
    )
    .limit(1);
  return Boolean(hit);
}

/** Le chiavi dei campi VIVI di un bersaglio (archiviare un gruppo archivia anche i suoi campi, e ne libera le chiavi). */
async function liveKeysOfTarget(tx: Tx, projectId: string, target: Target): Promise<Set<string>> {
  const rows = await tx
    .select({ key: customFields.key })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(and(eq(customFields.projectId, projectId), isNull(customFields.archivedAt), sameTarget(target)));
  return new Set(rows.map((r) => r.key));
}

export async function createCustomFieldGroup(db: Db, actor: Actor, projectId: string, body: CreateCustomFieldGroupInput): Promise<CustomFieldGroup> {
  const name = body.name.trim();
  const target: Target = { appliesTo: body.appliesTo, taskTypeId: body.taskTypeId ?? null };
  const row = await db.transaction(async (tx) => {
    if (target.taskTypeId) {
      // Il tipo: dello stesso progetto (altrimenti come uno che non c'è) e vivo (D8), bloccato in condivisione.
      const [tt] = await tx
        .select({ archivedAt: projectTaskTypes.archivedAt })
        .from(projectTaskTypes)
        .where(and(eq(projectTaskTypes.id, target.taskTypeId), eq(projectTaskTypes.projectId, projectId)))
        .for("share");
      if (!tt) throw new CustomFieldError(400, "invalid_task_type", "Choose a task type of this project");
      if (tt.archivedAt) throw new CustomFieldError(400, "task_type_archived", "This task type is archived");
    }
    await lockTarget(tx, projectId, target);
    if (await groupNameInUse(tx, projectId, target, name)) throw new CustomFieldError(409, "name_taken", "A group with this name already exists here");
    const [{ last }] = (await tx
      .select({ last: max(customFieldGroups.position) })
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.projectId, projectId), sameTarget(target)))) as [{ last: number | null }];
    let created: GroupRow;
    try {
      [created] = (await tx
        .insert(customFieldGroups)
        .values({ projectId, name, appliesTo: target.appliesTo, taskTypeId: target.taskTypeId, position: (last ?? 0) + 1, createdByUserId: actor.id })
        .returning()) as [GroupRow];
    } catch (error) {
      if (isUniqueViolation(error)) throw new CustomFieldError(409, "name_taken", "A group with this name already exists here");
      throw error;
    }
    await recordChange(tx, { type: "project.field_group_created", actor: actorOf(actor), projectId, data: { object: groupObject(created) } });
    return created;
  });
  return groupView(row, []);
}

async function fieldsOf(db: Db | Tx, groupId: string): Promise<FieldRow[]> {
  return db.select().from(customFields).where(and(eq(customFields.groupId, groupId), isNull(customFields.archivedAt))).orderBy(asc(customFields.position), asc(customFields.id));
}

/** Rinomina (oggi l'unico campo). Il bersaglio non cambia; un archiviato non si tocca. */
export async function updateCustomFieldGroup(db: Db, actor: Actor, projectId: string, groupId: string, body: UpdateCustomFieldGroupInput): Promise<CustomFieldGroup> {
  const name = body.name?.trim();
  const row = await db.transaction(async (tx) => {
    // L'ordine dei lock è G → A → F (review della #216): prima la riga del
    // gruppo, POI il lock del bersaglio. Al contrario, contro una creazione o
    // un'archiviazione (che prendono G e poi A) si andrebbe in deadlock.
    const [current] = await tx
      .select()
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.id, groupId), eq(customFieldGroups.projectId, projectId)))
      .for("update");
    if (!current) throw notFound();
    if (current.archivedAt) throw groupArchived();
    if (name === undefined || name === current.name) return current;
    await lockTarget(tx, projectId, targetOf(current));
    if (await groupNameInUse(tx, projectId, targetOf(current), name, groupId)) throw new CustomFieldError(409, "name_taken", "A group with this name already exists here");
    const [updated] = (await tx.update(customFieldGroups).set({ name, updatedAt: new Date() }).where(eq(customFieldGroups.id, groupId)).returning()) as [GroupRow];
    await recordChange(tx, { type: "project.field_group_updated", actor: actorOf(actor), projectId, data: { object: groupObject(updated), before: current.name, after: name } });
    return updated;
  });
  return groupView(row, await fieldsOf(db, groupId));
}

/**
 * Archivia il gruppo e, nella STESSA transazione e sotto il lock del
 * bersaglio, tutti i suoi campi vivi (decisione di 46, review della #216):
 * le loro chiavi tornano libere per il bersaglio. La riga del gruppo si
 * blocca (`FOR UPDATE`) prima, così un campo che nasce nello stesso momento
 * (che legge il gruppo `FOR SHARE`) aspetta e lo trova archiviato.
 */
export async function archiveCustomFieldGroup(db: Db, actor: Actor, projectId: string, groupId: string): Promise<CustomFieldGroup> {
  await groupOfProject(db, projectId, groupId);
  const { row, fields } = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.id, groupId), eq(customFieldGroups.projectId, projectId)))
      .for("update");
    if (!locked) throw notFound();
    if (locked.archivedAt) throw groupArchived();
    await lockTarget(tx, projectId, targetOf(locked));
    // Le righe dei campi in ordine di id PRIMA dell'UPDATE (review della #217, B1): l'ordine
    // canonico fra le righe F, lo stesso dei valori e del riordino. Senza, l'UPDATE le prende
    // nell'ordine di scansione e va in deadlock contro chi ne tiene un'altra.
    await tx
      .select({ id: customFields.id })
      .from(customFields)
      .where(and(eq(customFields.groupId, groupId), isNull(customFields.archivedAt)))
      .orderBy(asc(customFields.id))
      .for("update");
    const at = new Date();
    const [updated] = (await tx.update(customFieldGroups).set({ archivedAt: at, updatedAt: at }).where(eq(customFieldGroups.id, groupId)).returning()) as [GroupRow];
    const archivedFields = await tx
      .update(customFields)
      .set({ archivedAt: at, updatedAt: at })
      .where(and(eq(customFields.groupId, groupId), isNull(customFields.archivedAt)))
      .returning();
    await recordChange(tx, { type: "project.field_group_archived", actor: actorOf(actor), projectId, data: { object: groupObject(updated), params: { fields: String(archivedFields.length) } } });
    return { row: updated, fields: archivedFields };
  });
  return groupView(row, fields.sort((a, b) => a.position - b.position));
}

/** Il nuovo ordine dei gruppi VIVI di un bersaglio: esattamente quelli (400 `invalid_order`). */
export async function reorderCustomFieldGroups(db: Db, actor: Actor, projectId: string, body: ReorderCustomFieldGroupsInput): Promise<{ groups: CustomFieldGroup[] }> {
  const target: Target = { appliesTo: body.appliesTo, taskTypeId: body.taskTypeId ?? null };
  await db.transaction(async (tx) => {
    const live = await tx
      .select({ id: customFieldGroups.id })
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.projectId, projectId), sameTarget(target), isNull(customFieldGroups.archivedAt)))
      .orderBy(asc(customFieldGroups.position), asc(customFieldGroups.id))
      .for("update");
    if (!sameSet(live.map((l) => l.id), body.ids)) throw invalidOrder();
    if (live.every((l, i) => l.id === body.ids[i])) return;
    for (const [i, id] of body.ids.entries()) await tx.update(customFieldGroups).set({ position: i + 1, updatedAt: new Date() }).where(eq(customFieldGroups.id, id));
    const [project] = await tx.select({ id: projects.id, code: projects.code }).from(projects).where(eq(projects.id, projectId));
    await recordChange(tx, { type: "project.field_groups_reordered", actor: actorOf(actor), projectId, data: { object: projectObject(project!) } });
  });
  return listCustomFields(db, projectId, { includeArchived: false });
}

const sameSet = (live: string[], ids: string[]) => new Set(ids).size === ids.length && ids.length === live.length && live.every((id) => ids.includes(id));
const invalidOrder = () => new CustomFieldError(400, "invalid_order", "The order must list every active item here, once");

function configOrThrow(type: FieldRow["type"], input: CreateCustomFieldInput["config"], current: CustomFieldConfig | null): CustomFieldConfig {
  const checked = checkCustomFieldConfig(type, input, current, randomUUID);
  if (!checked.ok) {
    throw checked.reason === "unknown_option"
      ? new CustomFieldError(400, "unknown_option", "An option is not one of this field's active options")
      : new CustomFieldError(400, "invalid_config", "This configuration does not fit the type of the field");
  }
  return checked.config;
}

export async function createCustomField(db: Db, actor: Actor, projectId: string, body: CreateCustomFieldInput): Promise<CustomField> {
  const label = body.label.trim();
  const config = configOrThrow(body.type, body.config, null);
  const row = await db.transaction(async (tx) => {
    // Il gruppo bloccato in condivisione (review della #216): un'archiviazione
    // concorrente (FOR UPDATE) aspetta, e un campo non nasce vivo in un gruppo
    // che si sta archiviando.
    const [group] = await tx
      .select()
      .from(customFieldGroups)
      .where(and(eq(customFieldGroups.id, body.groupId), eq(customFieldGroups.projectId, projectId)))
      .for("share");
    if (!group) throw new CustomFieldError(400, "invalid_group", "Choose a group of this project");
    if (group.archivedAt) throw groupArchived();
    // Il lock PRIMA di leggere le chiavi: è lui il vincolo d'unicità (D4).
    await lockTarget(tx, projectId, targetOf(group));
    const taken = await liveKeysOfTarget(tx, projectId, targetOf(group));
    let key: string;
    if (body.key !== undefined) {
      if (taken.has(body.key)) throw new CustomFieldError(409, "key_taken", "Another field here already uses this key");
      key = body.key;
    } else {
      // Proposta dall'etichetta; se è presa, `_2`, `_3`…
      const base = customFieldKeyFrom(label);
      key = base;
      for (let i = 2; taken.has(key); i++) key = `${base.slice(0, 60)}_${i}`;
    }
    const [{ last }] = (await tx.select({ last: max(customFields.position) }).from(customFields).where(eq(customFields.groupId, group.id))) as [{ last: number | null }];
    const [created] = (await tx
      .insert(customFields)
      .values({ projectId, groupId: group.id, key, label, type: body.type, required: body.required ?? false, config, position: (last ?? 0) + 1, createdByUserId: actor.id })
      .returning()) as [FieldRow];
    await recordChange(tx, { type: "project.field_created", actor: actorOf(actor), projectId, data: { object: fieldObject(created), params: { group: group.name } } });
    return created;
  });
  return fieldView(row);
}

/** Etichetta, obbligatorio e configurazione. Tipo, chiave e gruppo non cambiano (D4, D5); un archiviato non si tocca. */
export async function updateCustomField(db: Db, actor: Actor, projectId: string, fieldId: string, body: UpdateCustomFieldInput): Promise<CustomField> {
  await fieldOfProject(db, projectId, fieldId);
  const row = await db.transaction(async (tx) => {
    // La riga del campo si rilegge BLOCCATA, e config e diff si calcolano qui
    // (review della #216): due PATCH insieme non si sovrascrivono, e nessun id
    // di opzione si perde (né vivo né archiviato).
    const [current] = await tx
      .select()
      .from(customFields)
      .where(and(eq(customFields.id, fieldId), eq(customFields.projectId, projectId)))
      .for("update");
    if (!current) throw notFound();
    if (current.archivedAt) throw fieldArchived();
    const updates: Partial<FieldRow> = {};
    const label = body.label?.trim();
    if (label !== undefined && label !== current.label) updates.label = label;
    if (body.required !== undefined && body.required !== current.required) updates.required = body.required;
    if (body.config !== undefined) {
      const config = configOrThrow(current.type, body.config, current.config as CustomFieldConfig);
      if (JSON.stringify(config) !== JSON.stringify(current.config)) updates.config = config;
    }
    if (Object.keys(updates).length === 0) return current;
    const [updated] = (await tx
      .update(customFields)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(customFields.id, fieldId))
      .returning()) as [FieldRow];
    await recordChange(tx, {
      type: "project.field_updated",
      actor: actorOf(actor),
      projectId,
      data: {
        object: fieldObject(updated),
        before: updates.label !== undefined ? current.label : null,
        after: updates.label !== undefined ? updated.label : null,
        params: { changed: Object.keys(updates).sort().join(",") },
      },
    });
    return updated;
  });
  return fieldView(row);
}

/** Archivia il campo: sparisce dalle definizioni vive e libera la sua chiave; l'id non si riusa. */
export async function archiveCustomField(db: Db, actor: Actor, projectId: string, fieldId: string): Promise<CustomField> {
  await fieldOfProject(db, projectId, fieldId);
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(customFields)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(customFields.id, fieldId), isNull(customFields.archivedAt)))
      .returning();
    if (!updated) throw fieldArchived();
    await recordChange(tx, { type: "project.field_archived", actor: actorOf(actor), projectId, data: { object: fieldObject(updated) } });
    return updated;
  });
  return fieldView(row);
}

/** Il nuovo ordine dei campi VIVI di un gruppo: esattamente quelli (400 `invalid_order`). */
export async function reorderCustomFields(db: Db, actor: Actor, projectId: string, body: ReorderCustomFieldsInput): Promise<CustomFieldGroup> {
  const group = await groupOfProject(db, projectId, body.groupId);
  await db.transaction(async (tx) => {
    // Bloccate in ordine di id (l'ordine canonico fra le righe F, review della #217, B1), poi
    // messe nell'ordine di adesso per il confronto.
    const live = (
      await tx
        .select({ id: customFields.id, position: customFields.position })
        .from(customFields)
        .where(and(eq(customFields.groupId, group.id), isNull(customFields.archivedAt)))
        .orderBy(asc(customFields.id))
        .for("update")
    ).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    if (!sameSet(live.map((l) => l.id), body.ids)) throw invalidOrder();
    if (live.every((l, i) => l.id === body.ids[i])) return;
    for (const [i, id] of body.ids.entries()) await tx.update(customFields).set({ position: i + 1, updatedAt: new Date() }).where(eq(customFields.id, id));
    await recordChange(tx, { type: "project.fields_reordered", actor: actorOf(actor), projectId, data: { object: groupObject(group) } });
  });
  return groupView(group, await fieldsOf(db, group.id));
}
