import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, ticketEvents, tickets, type Db } from "@stubwise/db";
import {
  checkCustomFieldValue,
  customFieldDraftMetaInputSchema,
  customFieldDraftMetaSchema,
  type CustomFieldConfig,
  type CustomFieldDraftMeta,
  type CustomFieldDraftView,
  type CustomFieldValue,
  type CustomFieldValueView,
} from "@stubwise/shared";

/**
 * I valori dei campi personalizzati sulle task (Wilco 1c, 14 dic 2026; piano
 * `docs/plans/2026-12-14-wilco-1c-valori-plan.md`, invariante
 * `docs/invariants/custom-fields.md`).
 *
 * - Una task ha i campi VIVI dei gruppi del suo tipo di progetto (D4). Un
 *   valore di un campo che la task non ha più (tipo cambiato, campo
 *   archiviato) resta nel DB e non si mostra.
 * - Ogni riga ha il valore CONFERMATO e la BOZZA (D1): una bozza non
 *   sostituisce il confermato finché qualcuno non la conferma. Scrivere un
 *   campo a mano scarta la sua bozza (D3).
 * - **Ordine dei lock T → F** (D10): prima la riga della task `FOR UPDATE`
 *   (il tipo non cambia sotto, due scritture sulla stessa task in fila), poi
 *   le righe dei campi `FOR SHARE`. Nessuna scrittura delle definizioni
 *   prende T, nessuna scrittura dei valori prende il gruppo né il lock del
 *   bersaglio: con il G → A → F della 1b non c'è ciclo.
 * - La storia (D8) registra solo i cambi del CONFERMATO
 *   (`custom_field_changed`); il webhook esce dal trigger della 0267, anche
 *   lui solo sul confermato (D11).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type FieldRow = typeof customFields.$inferSelect;
type ValueRow = typeof customFieldValues.$inferSelect;

export type ValueErrorCode = "unknown_field" | "field_archived" | "invalid_value" | "unknown_option" | "no_draft";

export class CustomFieldValueError extends Error {
  constructor(
    readonly code: ValueErrorCode,
    readonly key: string,
  ) {
    super(`${code}: ${key}`);
  }
}

/** La task non c'è più (eliminata fra il controllo d'accesso e la transazione): 404 (review della #217, B4). */
export class TaskGoneError extends Error {}

const MESSAGES: Record<ValueErrorCode, string> = {
  unknown_field: "This task has no field with this key",
  field_archived: "This field is archived",
  invalid_value: "This value doesn't fit the field",
  unknown_option: "Choose an active option of this field",
  no_draft: "This field has no draft to confirm",
};
/** Il messaggio dell'errore, con la chiave (lo schema degli errori ha solo `code` e `message`). */
export const valueErrorMessage = (e: CustomFieldValueError) => `${MESSAGES[e.code]}: ${e.key}`;

type TaskRow = { id: string; projectId: string; type: string; taskTypeId: string | null };

/** La task bloccata (T): il tipo che decide i campi non cambia finché la transazione non chiude. */
async function lockTask(tx: Tx, ticketId: string): Promise<TaskRow> {
  const [t] = await tx
    .select({ id: tickets.id, projectId: tickets.projectId, type: tickets.type, taskTypeId: tickets.taskTypeId })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
    .for("update");
  if (!t) throw new TaskGoneError(ticketId);
  return t;
}

/**
 * I campi del tipo della task per quelle chiavi, bloccati in condivisione
 * (F): un'archiviazione o una PATCH delle opzioni aspetta il commit, e chi
 * arriva dopo di lei vede la riga nuova. Per chiave il campo VIVO se c'è,
 * altrimenti l'archiviato (→ `field_archived`); nessuno → `unknown_field`.
 */
async function fieldsForKeys(tx: Tx, task: TaskRow, keys: readonly string[]): Promise<Map<string, FieldRow>> {
  if (task.type !== "task" || !task.taskTypeId || keys.length === 0) return new Map();
  const rows = await tx
    .select({ f: customFields })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(
      and(
        eq(customFields.projectId, task.projectId),
        eq(customFieldGroups.appliesTo, "task_type"),
        eq(customFieldGroups.taskTypeId, task.taskTypeId),
        inArray(customFields.key, [...keys]),
      ),
    )
    // L'ordine canonico fra le righe F è l'id (review della #217, B1): lo stesso del riordino e
    // dell'archivio del gruppo. Un altro ordine va in deadlock contro di loro.
    .orderBy(asc(customFields.id))
    .for("share", { of: customFields });
  const byKey = new Map<string, FieldRow>();
  for (const { f } of rows) {
    const had = byKey.get(f.key);
    if (!had || (had.archivedAt !== null && f.archivedAt === null)) byKey.set(f.key, f);
  }
  return byKey;
}

function fieldFor(byKey: Map<string, FieldRow>, key: string): FieldRow {
  const f = byKey.get(key);
  if (!f) throw new CustomFieldValueError("unknown_field", key);
  if (f.archivedAt) throw new CustomFieldValueError("field_archived", key);
  return f;
}

async function rowsOf(tx: Tx, ticketId: string, fieldIds: readonly string[]): Promise<Map<string, ValueRow>> {
  if (fieldIds.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(customFieldValues)
    .where(and(eq(customFieldValues.ticketId, ticketId), inArray(customFieldValues.fieldId, [...fieldIds])));
  return new Map(rows.map((r) => [r.fieldId, r]));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const changeEvent = (field: FieldRow, from: unknown, to: unknown, confirmedDraft = false) => ({
  kind: "custom_field_changed" as const,
  payload: {
    fieldId: field.id,
    key: field.key,
    label: field.label,
    type: field.type,
    from: from ?? null,
    to: to ?? null,
    ...(confirmedDraft ? { confirmedDraft: true } : {}),
  },
});

const NO_DRAFT = { draftValue: null, draftMeta: null, draftByUserId: null, draftAt: null };

/**
 * Il confermato di un campo diventa `value` (null = toglierlo), la sua bozza
 * se ne va. Restituisce l'evento della storia se il confermato è cambiato.
 */
async function setConfirmed(
  tx: Tx,
  task: TaskRow,
  field: FieldRow,
  row: ValueRow | undefined,
  value: CustomFieldValue | null,
  actorId: string,
  confirmedDraft = false,
) {
  const changed = !same(row?.value, value);
  if (value === null) {
    if (row) await tx.delete(customFieldValues).where(eq(customFieldValues.id, row.id));
  } else if (row) {
    await tx
      .update(customFieldValues)
      .set({ ...NO_DRAFT, ...(changed ? { value, updatedByUserId: actorId, updatedAt: new Date() } : {}) })
      .where(eq(customFieldValues.id, row.id));
  } else {
    await tx.insert(customFieldValues).values({ projectId: task.projectId, ticketId: task.id, fieldId: field.id, value, updatedByUserId: actorId, updatedAt: new Date() });
  }
  return changed ? changeEvent(field, row?.value, value, confirmedDraft) : null;
}

async function recordEvents(tx: Tx, ticketId: string, actorId: string, events: (ReturnType<typeof changeEvent> | null)[]) {
  const real = events.filter((e): e is ReturnType<typeof changeEvent> => e !== null);
  if (real.length > 0) await tx.insert(ticketEvents).values(real.map((e) => ({ ...e, ticketId, actorId })));
}

const check = (field: FieldRow, value: unknown, current: unknown, key: string): CustomFieldValue | null => {
  const r = checkCustomFieldValue({ type: field.type, config: field.config as CustomFieldConfig }, value, current);
  if (!r.ok) throw new CustomFieldValueError(r.reason, key);
  return r.value;
};

/**
 * `PATCH /api/tasks/:ticketId/fields` (D3): per chiave, tutto o niente. Un
 * campo scritto a mano perde la sua bozza (ha deciso la persona).
 */
export async function writeCustomFieldValues(
  db: Db,
  actorId: string,
  ticketId: string,
  values: readonly { key: string; value: CustomFieldValue | null }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const task = await lockTask(tx, ticketId);
    const byKey = await fieldsForKeys(tx, task, values.map((v) => v.key));
    const fields = values.map((v) => fieldFor(byKey, v.key));
    const rows = await rowsOf(tx, ticketId, fields.map((f) => f.id));
    const checked = values.map((v, i) => check(fields[i]!, v.value, rows.get(fields[i]!.id)?.value ?? null, v.key));
    const events = [];
    for (const [i, field] of fields.entries()) events.push(await setConfirmed(tx, task, field, rows.get(field.id), checked[i]!, actorId));
    await recordEvents(tx, ticketId, actorId, events);
  });
}

/**
 * Le bozze di una task (D6): le scrive il lavoro di Claude della 4b, non una
 * rotta. Non toccano il confermato, né la storia, né il webhook. Un valore
 * vuoto non è una bozza (`invalid_value`).
 */
export async function writeCustomFieldDrafts(
  db: Db,
  actorId: string | null,
  ticketId: string,
  drafts: readonly { key: string; value: CustomFieldValue; meta?: Partial<CustomFieldDraftMeta> }[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const task = await lockTask(tx, ticketId);
    const byKey = await fieldsForKeys(tx, task, drafts.map((d) => d.key));
    const fields = drafts.map((d) => fieldFor(byKey, d.key));
    const rows = await rowsOf(tx, ticketId, fields.map((f) => f.id));
    const checked = drafts.map((d, i) => {
      const v = check(fields[i]!, d.value, rows.get(fields[i]!.id)?.value ?? null, d.key);
      if (v === null) throw new CustomFieldValueError("invalid_value", d.key);
      const meta = customFieldDraftMetaInputSchema.safeParse(d.meta ?? {});
      if (!meta.success) throw new CustomFieldValueError("invalid_value", d.key);
      return { value: v, meta: meta.data };
    });
    const now = new Date();
    for (const [i, field] of fields.entries()) {
      const draft = { draftValue: checked[i]!.value, draftMeta: checked[i]!.meta, draftByUserId: actorId, draftAt: now };
      const row = rows.get(field.id);
      if (row) await tx.update(customFieldValues).set(draft).where(eq(customFieldValues.id, row.id));
      else await tx.insert(customFieldValues).values({ projectId: task.projectId, ticketId, fieldId: field.id, ...draft });
    }
  });
}

/** Le righe con una bozza dei campi vivi della task, per chiave (tutte senza chiavi). */
async function draftsFor(tx: Tx, task: TaskRow, keys: readonly string[] | undefined) {
  const live = await liveFieldsOf(tx, task);
  const wanted = keys ?? [...live.keys()];
  const byKey = await fieldsForKeys(tx, task, wanted);
  const fields = keys ? keys.map((k) => fieldFor(byKey, k)) : wanted.map((k) => byKey.get(k)).filter((f): f is FieldRow => !!f && f.archivedAt === null);
  const rows = await rowsOf(tx, task.id, fields.map((f) => f.id));
  const withDraft = fields.filter((f) => rows.get(f.id)?.draftValue != null);
  if (keys) {
    const missing = fields.find((f) => rows.get(f.id)?.draftValue == null);
    if (missing) throw new CustomFieldValueError("no_draft", missing.key);
  }
  return { fields: withDraft, rows };
}

/** Le chiavi dei campi VIVI del tipo della task (senza lock: servono a sapere quali bloccare). */
async function liveFieldsOf(tx: Tx, task: TaskRow): Promise<Map<string, string>> {
  if (task.type !== "task" || !task.taskTypeId) return new Map();
  const rows = await tx
    .select({ id: customFields.id, key: customFields.key })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(
      and(
        eq(customFields.projectId, task.projectId),
        eq(customFieldGroups.appliesTo, "task_type"),
        eq(customFieldGroups.taskTypeId, task.taskTypeId),
        isNull(customFields.archivedAt),
        isNull(customFieldGroups.archivedAt),
      ),
    );
  return new Map(rows.map((r) => [r.key, r.id]));
}

/**
 * Conferma le bozze (D6): ognuna diventa il confermato, RIVALIDATA adesso
 * (un'opzione archiviata nel frattempo è `unknown_option`), tutto o niente.
 * Senza chiavi, tutte le bozze dei campi vivi della task.
 */
export async function confirmCustomFieldDrafts(db: Db, actorId: string, ticketId: string, keys?: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const task = await lockTask(tx, ticketId);
    const { fields, rows } = await draftsFor(tx, task, keys);
    const checked = fields.map((f) => {
      const row = rows.get(f.id)!;
      const v = check(f, row.draftValue, row.value, f.key);
      if (v === null) throw new CustomFieldValueError("invalid_value", f.key);
      return v;
    });
    const events = [];
    for (const [i, field] of fields.entries()) events.push(await setConfirmed(tx, task, field, rows.get(field.id), checked[i]!, actorId, true));
    await recordEvents(tx, ticketId, actorId, events);
  });
}

/** Scarta le bozze (D6): il confermato resta, la riga se ne va se non ne ha. */
export async function discardCustomFieldDrafts(db: Db, ticketId: string, keys?: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const task = await lockTask(tx, ticketId);
    const { fields, rows } = await draftsFor(tx, task, keys);
    for (const field of fields) {
      const row = rows.get(field.id)!;
      if (row.value === null) await tx.delete(customFieldValues).where(eq(customFieldValues.id, row.id));
      else await tx.update(customFieldValues).set(NO_DRAFT).where(eq(customFieldValues.id, row.id));
    }
  });
}

// --- letture -------------------------------------------------------------------------

/** A lotti, per il tetto dei parametri (come `batches` di `task-view.ts`, che importa questo modulo). */
function batches<T>(items: readonly T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Le righe dei campi vivi del tipo di ogni task, nell'ordine di gruppi e campi. UNA query per lotto. */
async function liveValueRows(db: Db, ticketIds: readonly string[], onlyDrafts: boolean) {
  const out = [];
  for (const chunk of batches(ticketIds)) {
    out.push(
      ...(await db
        .select({ v: customFieldValues, key: customFields.key })
        .from(customFieldValues)
        .innerJoin(tickets, eq(tickets.id, customFieldValues.ticketId))
        .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
        .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
        .where(
          and(
            inArray(customFieldValues.ticketId, chunk),
            isNull(customFields.archivedAt),
            isNull(customFieldGroups.archivedAt),
            eq(customFieldGroups.appliesTo, "task_type"),
            eq(tickets.type, "task"),
            sql`${customFieldGroups.taskTypeId} = ${tickets.taskTypeId}`,
            ...(onlyDrafts ? [isNotNull(customFieldValues.draftValue)] : []),
          ),
        )
        .orderBy(asc(customFieldGroups.position), asc(customFields.position))),
    );
  }
  return out;
}

/** I valori della vista per una pagina di task (D5): il confermato e il segnale della bozza. */
export async function customFieldValuesFor(db: Db, ticketIds: readonly string[]): Promise<Map<string, CustomFieldValueView[]>> {
  const result = new Map<string, CustomFieldValueView[]>();
  if (ticketIds.length === 0) return result;
  for (const { v, key } of await liveValueRows(db, ticketIds, false)) {
    const view: CustomFieldValueView = {
      fieldId: v.fieldId,
      key,
      value: (v.value ?? null) as CustomFieldValue | null,
      updatedAt: v.updatedAt?.toISOString() ?? null,
      updatedById: v.value === null ? null : v.updatedByUserId,
      draft: v.draftAt ? { byId: v.draftByUserId, at: v.draftAt.toISOString() } : null,
    };
    result.set(v.ticketId, [...(result.get(v.ticketId) ?? []), view]);
  }
  return result;
}

/** Il contenuto delle bozze di una task (`…/fields/drafts`): contenuto NON fidato. */
export async function customFieldDraftsOf(db: Db, ticketId: string): Promise<CustomFieldDraftView[]> {
  return (await liveValueRows(db, [ticketId], true)).map(({ v, key }) => ({
    fieldId: v.fieldId,
    key,
    value: v.draftValue as CustomFieldValue,
    meta: customFieldDraftMetaSchema.parse(v.draftMeta ?? {}),
    byId: v.draftByUserId,
    at: v.draftAt!.toISOString(),
  }));
}
