import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, milestones, tickets, type Db } from "@stubwise/db";
import { type CustomFieldTarget } from "@stubwise/notifications";
import {
  customFieldDraftMetaSchema,
  mapPersonIdsOfValue,
  personIdsOfValue,
  visibleCustomFieldValue,
  wireOf,
  type CustomFieldConfig,
  type CustomFieldType,
  type CustomFieldValue,
  type CustomFieldDraftView,
  type CustomFieldValueView,
} from "@stubwise/shared";
import type { SessionUser } from "../auth/session.js";
import { hiddenFor } from "./people-known.js";

/**
 * I valori dei campi personalizzati (Sviluppo prodotti, fetta 1c–1e; invariante
 * `docs/invariants/custom-fields.md`). Le SCRITTURE stanno in
 * `@stubwise/notifications` (`custom-field-writes.ts`, sviluppo prodotti, fetta 4.1, D7: le usano
 * anche le automazioni del worker) e si ri-esportano qui coi nomi di sempre;
 * qui restano le LETTURE, con le maschere di chi guarda.
 */
export {
  CustomFieldValueError,
  MilestoneGoneError,
  TaskGoneError,
  confirmCustomFieldDrafts,
  confirmFieldDrafts,
  discardCustomFieldDrafts,
  discardFieldDrafts,
  valueErrorMessage,
  writeCustomFieldDrafts,
  writeCustomFieldValues,
  writeFieldDrafts,
  writeFieldValues,
  writeFieldValuesTx,
  type CustomFieldTarget,
  type ValueEntry,
  type ValueErrorCode,
} from "@stubwise/notifications";

type ValueRow = typeof customFieldValues.$inferSelect;
const task = (id: string): CustomFieldTarget => ({ kind: "task", id });

// --- letture -------------------------------------------------------------------------

/** A lotti, per il tetto dei parametri (come `batches` di `task-view.ts`, che importa questo modulo). */
function batches<T>(items: readonly T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Le righe dei campi vivi di ogni bersaglio, nell'ordine di gruppi e campi,
 * con l'id del bersaglio letto dalla JOIN (mai nullo). UNA query per lotto.
 */
async function liveValueRows(db: Db, kind: CustomFieldTarget["kind"], ids: readonly string[], onlyDrafts: boolean) {
  const out: { v: ValueRow; key: string; type: CustomFieldType; config: unknown; ownerId: string }[] = [];
  const drafts = onlyDrafts ? [isNotNull(customFieldValues.draftValue)] : [];
  const live = [isNull(customFields.archivedAt), isNull(customFieldGroups.archivedAt)];
  for (const chunk of batches(ids)) {
    if (kind === "task") {
      out.push(
        ...(await db
          .select({ v: customFieldValues, key: customFields.key, type: customFields.type, config: customFields.config, ownerId: tickets.id })
          .from(customFieldValues)
          .innerJoin(tickets, eq(tickets.id, customFieldValues.ticketId))
          .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
          .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
          .where(
            and(
              inArray(customFieldValues.ticketId, chunk),
              ...live,
              eq(customFieldGroups.appliesTo, "task_type"),
              eq(tickets.type, "task"),
              sql`${customFieldGroups.taskTypeId} = ${tickets.taskTypeId}`,
              ...drafts,
            ),
          )
          .orderBy(asc(customFieldGroups.position), asc(customFields.position))),
      );
    } else {
      out.push(
        ...(await db
          .select({ v: customFieldValues, key: customFields.key, type: customFields.type, config: customFields.config, ownerId: milestones.id })
          .from(customFieldValues)
          .innerJoin(milestones, eq(milestones.id, customFieldValues.milestoneId))
          .innerJoin(customFields, eq(customFields.id, customFieldValues.fieldId))
          .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
          .where(and(inArray(customFieldValues.milestoneId, chunk), ...live, eq(customFieldGroups.appliesTo, "milestone"), ...drafts))
          .orderBy(asc(customFieldGroups.position), asc(customFields.position))),
      );
    }
  }
  return out;
}

/** Chi guarda: i segnaposto delle persone che non conosce (1e, D2). */
export type ValueViewer = Pick<SessionUser, "id" | "instancePermissions">;

/**
 * Il valore come lo vede chi guarda (1e, D2, D4): di una tabella senza le
 * colonne archiviate, e ogni persona (campo o cella) che non conosce col suo
 * segnaposto, dal `HiddenIds` della richiesta (la stessa numerazione delle
 * chiavi mascherate dal hook nella stessa risposta).
 */
async function maskedValues<T extends { type: CustomFieldType; config: unknown }>(db: Db, viewer: ValueViewer, items: readonly T[], valueOf: (item: T) => unknown) {
  const fieldOf = (item: T) => ({ type: item.type, config: (item.config ?? {}) as CustomFieldConfig });
  const visible = items.map((item) => visibleCustomFieldValue(fieldOf(item), valueOf(item)));
  const ids = items.flatMap((item, i) => personIdsOfValue(fieldOf(item), visible[i]));
  if (ids.length === 0) return visible;
  const hidden = await hiddenFor(db, viewer, ids);
  return items.map((item, i) => mapPersonIdsOfValue(fieldOf(item), visible[i], (id) => hidden.person(id)));
}

async function valueViews(db: Db, viewer: ValueViewer, kind: CustomFieldTarget["kind"], ids: readonly string[]): Promise<Map<string, CustomFieldValueView[]>> {
  const result = new Map<string, CustomFieldValueView[]>();
  if (ids.length === 0) return result;
  const rows = await liveValueRows(db, kind, ids, false);
  const values = await maskedValues(db, viewer, rows, (r) => r.v.value ?? null);
  for (const [i, { v, key, ownerId }] of rows.entries()) {
    const view: CustomFieldValueView = {
      fieldId: v.fieldId,
      key,
      // Una tabella in `rows`, il resto in `value` (1e, D4 scelta B).
      ...wireOf(rows[i]!.type, values[i] ?? null),
      updatedAt: v.updatedAt?.toISOString() ?? null,
      updatedById: v.value === null ? null : v.updatedByUserId,
      draft: v.draftAt ? { byId: v.draftByUserId, at: v.draftAt.toISOString() } : null,
    };
    result.set(ownerId, [...(result.get(ownerId) ?? []), view]);
  }
  return result;
}

/** I valori della vista per una pagina di task (D5 della 1c): il confermato e il segnale della bozza. */
export const customFieldValuesFor = (db: Db, viewer: ValueViewer, ticketIds: readonly string[]) => valueViews(db, viewer, "task", ticketIds);
/** Gli stessi per i traguardi (1d, D7): una query per lotto, non una per traguardo. */
export const customFieldValuesForMilestones = (db: Db, viewer: ValueViewer, milestoneIds: readonly string[]) => valueViews(db, viewer, "milestone", milestoneIds);

/** Il contenuto delle bozze di un bersaglio (`…/fields/drafts`): contenuto NON fidato. */
export async function fieldDraftsOf(db: Db, viewer: ValueViewer, target: CustomFieldTarget): Promise<CustomFieldDraftView[]> {
  const rows = await liveValueRows(db, target.kind, [target.id], true);
  const values = await maskedValues(db, viewer, rows, (r) => r.v.draftValue);
  return rows.map(({ v, key, type }, i) => ({
    fieldId: v.fieldId,
    key,
    // Una bozza di tabella: `value` resta `[]` (il campo è obbligatorio da prima), le righe in `rows`.
    ...(type === "table" ? { value: [], rows: wireOf(type, values[i]).rows } : { value: values[i] as CustomFieldValue, rows: null }),
    meta: customFieldDraftMetaSchema.parse(v.draftMeta ?? {}),
    byId: v.draftByUserId,
    at: v.draftAt!.toISOString(),
  }));
}
export const customFieldDraftsOf = (db: Db, viewer: ValueViewer, ticketId: string) => fieldDraftsOf(db, viewer, task(ticketId));
