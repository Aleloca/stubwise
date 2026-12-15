import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, milestoneEvents, milestones, projectAccess, projectClients, ticketEvents, tickets, users, type Db } from "@stubwise/db";
import { userIdsWithPermission } from "@stubwise/notifications";
import {
  checkCustomFieldValue,
  customFieldChangeValues,
  customFieldDraftMetaInputSchema,
  customFieldDraftMetaSchema,
  entryContent,
  mapPersonIdsOfValue,
  personIdsOfValue,
  visibleCustomFieldValue,
  wireOf,
  type CompanyToCheck,
  type CustomFieldConfig,
  type CustomFieldType,
  type CustomFieldDraftMeta,
  type CustomFieldDraftView,
  type CustomFieldValue,
  type CustomFieldValueView,
  type StoredCustomFieldValue,
} from "@stubwise/shared";
import type { SessionUser } from "../auth/session.js";
import { hiddenFor } from "./people-known.js";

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
 *
 * **Traguardi (Wilco 1d, 15 dic 2026, piano
 * `docs/plans/2026-12-14-wilco-1d-traguardi-plan.md`).** Le stesse regole su un
 * BERSAGLIO (`CustomFieldTarget`): un traguardo ha i campi vivi dei gruppi
 * vivi `applies_to = 'milestone'` del suo progetto (D2). Ordine dei lock
 * M → F (D4): la riga del traguardo `FOR NO KEY UPDATE`, che non ferma la FK
 * di una task che lo nomina (`FOR KEY SHARE`), poi F per id. La storia va in
 * `milestone_events` (D5); nessun webhook (D6, i trigger della 0268 guardano
 * solo le task).
 *
 * **Persona e tabella (Wilco 1e, 15 dic 2026, piano
 * `docs/plans/2026-12-14-wilco-1e-tabella-persona-plan.md`).** Una persona in
 * un campo (o in una cella) è una persona ATTIVA con accesso al progetto, mai
 * Claude né una chiave (D1); quella che il valore ha già resta valida. Le viste
 * mascherano gli id col segnaposto di chi guarda (D2), e la storia di una
 * tabella porta i conteggi delle righe, non le righe (D6).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type FieldRow = typeof customFields.$inferSelect;
type ValueRow = typeof customFieldValues.$inferSelect;

/** Di chi sono i valori: una task o un traguardo (Wilco 1d, D3). */
export type CustomFieldTarget = { kind: "task"; id: string } | { kind: "milestone"; id: string };

export type ValueErrorCode = "unknown_field" | "field_archived" | "invalid_value" | "unknown_option" | "no_draft" | "person_not_allowed";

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
/** Il traguardo non c'è più (eliminato fra il controllo d'accesso e la transazione): 404 (1d, D3). */
export class MilestoneGoneError extends Error {}

const MESSAGES: Record<ValueErrorCode, string> = {
  unknown_field: "There is no field with this key here",
  field_archived: "This field is archived",
  invalid_value: "This value doesn't fit the field",
  unknown_option: "Choose an active option of this field",
  no_draft: "This field has no draft to confirm",
  person_not_allowed: "Choose an active person of this project",
};
/** Il messaggio dell'errore, con la chiave (lo schema degli errori ha solo `code` e `message`). */
export const valueErrorMessage = (e: CustomFieldValueError) => `${MESSAGES[e.code]}: ${e.key}`;

/**
 * Il bersaglio bloccato: progetto e la condizione sui GRUPPI che dice quali
 * campi ha (null = nessuno: una task senza tipo di progetto).
 */
type Locked = { target: CustomFieldTarget; projectId: string; groups: SQL | null; lockedAt: string };

/**
 * L'istante DOPO il lock (review della #218, R1): `clock_timestamp()`, non `now()` (l'inizio
 * della transazione, prima dell'attesa). Due scritture concorrenti sullo stesso bersaglio hanno
 * così le voci della storia nell'ordine in cui hanno preso il lock. In testo, coi microsecondi.
 */
async function lockedAt(tx: Tx): Promise<string> {
  const [row] = await tx.execute<{ at: string }>(sql`select clock_timestamp()::text as at`);
  return row!.at;
}

/**
 * T (la task `FOR UPDATE`: il tipo che decide i campi non cambia finché la
 * transazione non chiude) oppure M (il traguardo `FOR NO KEY UPDATE`, D4).
 */
async function lockTarget(tx: Tx, target: CustomFieldTarget): Promise<Locked> {
  if (target.kind === "milestone") {
    const [m] = await tx.select({ projectId: milestones.projectId }).from(milestones).where(eq(milestones.id, target.id)).for("no key update");
    if (!m) throw new MilestoneGoneError(target.id);
    return { target, projectId: m.projectId, groups: eq(customFieldGroups.appliesTo, "milestone"), lockedAt: await lockedAt(tx) };
  }
  const [t] = await tx
    .select({ projectId: tickets.projectId, type: tickets.type, taskTypeId: tickets.taskTypeId })
    .from(tickets)
    .where(eq(tickets.id, target.id))
    .for("update");
  if (!t) throw new TaskGoneError(target.id);
  const groups = t.type === "task" && t.taskTypeId ? and(eq(customFieldGroups.appliesTo, "task_type"), eq(customFieldGroups.taskTypeId, t.taskTypeId))! : null;
  return { target, projectId: t.projectId, groups, lockedAt: await lockedAt(tx) };
}

/** La colonna della tabella dei valori che nomina il bersaglio. */
const ownerColumn = (target: CustomFieldTarget) => (target.kind === "task" ? customFieldValues.ticketId : customFieldValues.milestoneId);
const ownerOf = (target: CustomFieldTarget) => (target.kind === "task" ? { ticketId: target.id } : { milestoneId: target.id });

/**
 * I campi del bersaglio per quelle chiavi, bloccati in condivisione (F):
 * un'archiviazione o una PATCH delle opzioni aspetta il commit, e chi arriva
 * dopo di lei vede la riga nuova. Per chiave il campo VIVO se c'è, altrimenti
 * l'archiviato (→ `field_archived`); nessuno → `unknown_field`.
 */
async function fieldsForKeys(tx: Tx, locked: Locked, keys: readonly string[]): Promise<Map<string, FieldRow>> {
  if (!locked.groups || keys.length === 0) return new Map();
  const rows = await tx
    .select({ f: customFields })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(and(eq(customFields.projectId, locked.projectId), locked.groups, inArray(customFields.key, [...keys])))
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

async function rowsOf(tx: Tx, target: CustomFieldTarget, fieldIds: readonly string[]): Promise<Map<string, ValueRow>> {
  if (fieldIds.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(customFieldValues)
    .where(and(eq(ownerColumn(target), target.id), inArray(customFieldValues.fieldId, [...fieldIds])));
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
    // Una tabella: i conteggi delle righe, non le righe (1e, D6).
    ...customFieldChangeValues(field.type, from, to),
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
  locked: Locked,
  field: FieldRow,
  row: ValueRow | undefined,
  value: StoredCustomFieldValue | null,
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
    await tx.insert(customFieldValues).values({ projectId: locked.projectId, ...ownerOf(locked.target), fieldId: field.id, value, updatedByUserId: actorId, updatedAt: new Date() });
  }
  return changed ? changeEvent(field, row?.value, value, confirmedDraft) : null;
}

/** La storia del bersaglio: `ticket_events` per una task, `milestone_events` per un traguardo (D5). */
async function recordEvents(tx: Tx, locked: Locked, actorId: string, events: (ReturnType<typeof changeEvent> | null)[]) {
  const real = events.filter((e): e is ReturnType<typeof changeEvent> => e !== null);
  if (real.length === 0) return;
  const { target } = locked;
  // Un ORDINALE esplicito (review della #218, B2): lo spareggio delle storie è l'uuid (casuale).
  // La voce i-esima nasce i millisecondi dopo l'istante preso DOPO il lock (R1) — millisecondi,
  // non microsecondi: le storie si ordinano a lettura su `Date`, che ha i ms.
  const at = (i: number) => sql`${locked.lockedAt}::timestamptz + ${i} * interval '1 millisecond'`;
  if (target.kind === "task") await tx.insert(ticketEvents).values(real.map((e, i) => ({ ...e, ticketId: target.id, actorId, createdAt: at(i) })));
  else await tx.insert(milestoneEvents).values(real.map((e, i) => ({ ...e, milestoneId: target.id, projectId: locked.projectId, actorId, createdAt: at(i) })));
}

type Checked = { key: string; value: StoredCustomFieldValue | null; personIds: string[]; companies: CompanyToCheck[] };

/** Una voce di scrittura: `value` per i tipi semplici, `rows` per una tabella (1e, D4 scelta B di 46). */
export type ValueEntry = { key: string; value?: CustomFieldValue | null; rows?: readonly { id?: string; cells?: Record<string, unknown> }[] | null };

/** Il contenuto della voce per il suo campo: quello sbagliato (righe su un testo, un valore su una tabella) è `invalid_value`. */
function contentOf(field: FieldRow, entry: ValueEntry): unknown {
  const r = entryContent(field.type, entry);
  if (!r.ok) throw new CustomFieldValueError("invalid_value", entry.key);
  return r.content;
}

const check = (field: FieldRow, value: unknown, current: unknown, key: string, opts: { archivedFrom?: unknown } = {}): Checked => {
  const r = checkCustomFieldValue({ type: field.type, config: field.config as CustomFieldConfig }, value, current, opts);
  if (!r.ok) throw new CustomFieldValueError(r.reason, key);
  return { key, value: r.value, personIds: r.personIds, companies: r.companies };
};

/**
 * Le aziende NUOVE dei valori (Wilco 3, D8), in UNA query: vive, dello STESSO
 * progetto della task o del traguardo, col ruolo del campo o della colonna
 * (cella per cella). Lette `FOR SHARE`: un'archiviazione o un cambio di ruoli
 * concorrente aspetta la fine di questa scrittura (come i tipi di task, review
 * della #215). La prima che non passa: `invalid_value` sulla sua chiave. Le
 * aziende che il valore aveva già non arrivano qui (non si riverificano).
 */
async function verifyCompanies(tx: Tx, projectId: string, checked: readonly Checked[]): Promise<void> {
  const ids = [...new Set(checked.flatMap((c) => c.companies.map((x) => x.id)))];
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: projectClients.id, roles: projectClients.roles })
    .from(projectClients)
    .where(and(inArray(projectClients.id, ids), eq(projectClients.projectId, projectId), isNull(projectClients.archivedAt)))
    .for("share");
  const roles = new Map(rows.map((r) => [r.id, r.roles as readonly string[]]));
  const bad = checked.find((c) => c.companies.some((x) => !roles.has(x.id) || (x.role !== null && !roles.get(x.id)!.includes(x.role))));
  if (bad) throw new CustomFieldValueError("invalid_value", bad.key);
}

/**
 * Le persone NUOVE dei valori (1e, D1), in UNA query: attive, non Claude né
 * una chiave (`is_agent`, `is_api_key`), con accesso al progetto (le righe
 * `api_key` della vista non contano) o full admin (membri impliciti di ogni
 * progetto). La prima che non lo è: `person_not_allowed` sulla sua chiave.
 */
async function verifyPeople(tx: Tx, projectId: string, checked: readonly Checked[]): Promise<void> {
  const ids = [...new Set(checked.flatMap((c) => c.personIds))];
  if (ids.length === 0) return;
  const admins = (await userIdsWithPermission(tx, null, null)).filter((id) => ids.includes(id));
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(users.id, ids),
        eq(users.isAgent, false),
        eq(users.isApiKey, false),
        isNull(users.deactivatedAt),
        or(
          admins.length ? inArray(users.id, admins) : sql`false`,
          sql`exists (select 1 from ${projectAccess} pa where pa.user_id = ${users.id} and pa.project_id = ${projectId} and pa.source <> 'api_key')`,
        ),
      ),
    );
  const ok = new Set(rows.map((r) => r.id));
  const bad = checked.find((c) => c.personIds.some((id) => !ok.has(id)));
  if (bad) throw new CustomFieldValueError("person_not_allowed", bad.key);
}

/**
 * `PATCH …/fields` (D3 della 1c): per chiave, tutto o niente. Un campo
 * scritto a mano perde la sua bozza (ha deciso la persona).
 */
export async function writeFieldValues(
  db: Db,
  actorId: string,
  target: CustomFieldTarget,
  values: readonly ValueEntry[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const locked = await lockTarget(tx, target);
    const byKey = await fieldsForKeys(tx, locked, values.map((v) => v.key));
    const fields = values.map((v) => fieldFor(byKey, v.key));
    const rows = await rowsOf(tx, target, fields.map((f) => f.id));
    const checked = values.map((v, i) => check(fields[i]!, contentOf(fields[i]!, v), rows.get(fields[i]!.id)?.value ?? null, v.key));
    await verifyPeople(tx, locked.projectId, checked);
    await verifyCompanies(tx, locked.projectId, checked);
    const events = [];
    for (const [i, field] of fields.entries()) events.push(await setConfirmed(tx, locked, field, rows.get(field.id), checked[i]!.value, actorId));
    await recordEvents(tx, locked, actorId, events);
  });
}

/**
 * Le bozze (D6 della 1c): le scrive il lavoro di Claude della 4b, non una
 * rotta. Non toccano il confermato, né la storia, né il webhook. Un valore
 * vuoto non è una bozza (`invalid_value`).
 */
export async function writeFieldDrafts(
  db: Db,
  actorId: string | null,
  target: CustomFieldTarget,
  drafts: readonly (ValueEntry & { meta?: Partial<CustomFieldDraftMeta> })[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const locked = await lockTarget(tx, target);
    const byKey = await fieldsForKeys(tx, locked, drafts.map((d) => d.key));
    const fields = drafts.map((d) => fieldFor(byKey, d.key));
    const rows = await rowsOf(tx, target, fields.map((f) => f.id));
    const checked = drafts.map((d, i) => {
      // Una bozza di tabella si controlla sul CONFERMATO (gli id delle righe sono i suoi).
      // Le celle delle colonne archiviate non entrano nella bozza (review della #219, S1): le riprende la conferma.
      const c = check(fields[i]!, contentOf(fields[i]!, d), rows.get(fields[i]!.id)?.value ?? null, d.key, { archivedFrom: null });
      if (c.value === null) throw new CustomFieldValueError("invalid_value", d.key);
      const meta = customFieldDraftMetaInputSchema.safeParse(d.meta ?? {});
      if (!meta.success) throw new CustomFieldValueError("invalid_value", d.key);
      return { ...c, meta: meta.data };
    });
    await verifyPeople(tx, locked.projectId, checked);
    await verifyCompanies(tx, locked.projectId, checked);
    const now = new Date();
    for (const [i, field] of fields.entries()) {
      const draft = { draftValue: checked[i]!.value, draftMeta: checked[i]!.meta, draftByUserId: actorId, draftAt: now };
      const row = rows.get(field.id);
      if (row) await tx.update(customFieldValues).set(draft).where(eq(customFieldValues.id, row.id));
      else await tx.insert(customFieldValues).values({ projectId: locked.projectId, ...ownerOf(target), fieldId: field.id, ...draft });
    }
  });
}

/** Le righe con una bozza dei campi vivi del bersaglio, per chiave (tutte senza chiavi). */
async function draftsFor(tx: Tx, locked: Locked, keys: readonly string[] | undefined) {
  const live = await liveFieldsOf(tx, locked);
  const wanted = keys ?? [...live.keys()];
  const byKey = await fieldsForKeys(tx, locked, wanted);
  const fields = keys ? keys.map((k) => fieldFor(byKey, k)) : wanted.map((k) => byKey.get(k)).filter((f): f is FieldRow => !!f && f.archivedAt === null);
  const rows = await rowsOf(tx, locked.target, fields.map((f) => f.id));
  const withDraft = fields.filter((f) => rows.get(f.id)?.draftValue != null);
  if (keys) {
    const missing = fields.find((f) => rows.get(f.id)?.draftValue == null);
    if (missing) throw new CustomFieldValueError("no_draft", missing.key);
  }
  return { fields: withDraft, rows };
}

/** Le chiavi dei campi VIVI del bersaglio (senza lock: servono a sapere quali bloccare). */
async function liveFieldsOf(tx: Tx, locked: Locked): Promise<Map<string, string>> {
  if (!locked.groups) return new Map();
  const rows = await tx
    .select({ id: customFields.id, key: customFields.key })
    .from(customFields)
    .innerJoin(customFieldGroups, eq(customFieldGroups.id, customFields.groupId))
    .where(and(eq(customFields.projectId, locked.projectId), locked.groups, isNull(customFields.archivedAt), isNull(customFieldGroups.archivedAt)));
  return new Map(rows.map((r) => [r.key, r.id]));
}

/**
 * Il «valore di prima» per controllare una bozza alla conferma: per una
 * tabella, le righe del confermato più quelle nuove della bozza (i loro id li
 * ha dati il server alla bozza, 1e, D5) con le celle VUOTE (review della
 * #219, S2): una riga che il confermato non ha non ha un «prima», e la
 * conferma la rivalida tutta (un'opzione archiviata nel frattempo non passa).
 * Per gli altri tipi il confermato.
 */
function draftBase(field: FieldRow, row: ValueRow): unknown {
  if (field.type !== "table" || !Array.isArray(row.draftValue)) return row.value;
  const confirmed = Array.isArray(row.value) ? (row.value as { id: string }[]) : [];
  const known = new Set(confirmed.map((r) => r.id));
  return [...confirmed, ...(row.draftValue as { id: string }[]).filter((r) => !known.has(r.id)).map((r) => ({ id: r.id, cells: {} }))];
}

/**
 * Conferma le bozze (D6 della 1c): ognuna diventa il confermato, RIVALIDATA
 * adesso (un'opzione archiviata nel frattempo è `unknown_option`), tutto o
 * niente. Senza chiavi, tutte le bozze dei campi vivi del bersaglio.
 */
export async function confirmFieldDrafts(db: Db, actorId: string, target: CustomFieldTarget, keys?: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const locked = await lockTarget(tx, target);
    const { fields, rows } = await draftsFor(tx, locked, keys);
    const checked = fields.map((f) => {
      const row = rows.get(f.id)!;
      // Le celle archiviate si riprendono dal CONFERMATO per id di riga (S1); le persone già
      // presenti sono quelle che il confermato ha nella stessa colonna (S3): `draftBase` dà vuote le righe nuove.
      // Una bozza scritta prima che una colonna si archiviasse ne porta ancora le celle: si tolgono qui.
      const draft = visibleCustomFieldValue({ type: f.type, config: f.config as CustomFieldConfig }, row.draftValue);
      const c = check(f, draft, draftBase(f, row), f.key, { archivedFrom: row.value });
      if (c.value === null) throw new CustomFieldValueError("invalid_value", f.key);
      return c;
    });
    // Le persone della bozza si riverificano ADESSO (D1, D5).
    await verifyPeople(tx, locked.projectId, checked);
    await verifyCompanies(tx, locked.projectId, checked);
    const events = [];
    for (const [i, field] of fields.entries()) events.push(await setConfirmed(tx, locked, field, rows.get(field.id), checked[i]!.value, actorId, true));
    await recordEvents(tx, locked, actorId, events);
  });
}

/** Scarta le bozze (D6 della 1c): il confermato resta, la riga se ne va se non ne ha. */
export async function discardFieldDrafts(db: Db, target: CustomFieldTarget, keys?: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const locked = await lockTarget(tx, target);
    const { fields, rows } = await draftsFor(tx, locked, keys);
    for (const field of fields) {
      const row = rows.get(field.id)!;
      if (row.value === null) await tx.delete(customFieldValues).where(eq(customFieldValues.id, row.id));
      else await tx.update(customFieldValues).set(NO_DRAFT).where(eq(customFieldValues.id, row.id));
    }
  });
}

// I nomi della 1c, sulle task (le rotte delle task e la 4b li usano così).
const task = (id: string): CustomFieldTarget => ({ kind: "task", id });
export const writeCustomFieldValues = (db: Db, actorId: string, ticketId: string, values: Parameters<typeof writeFieldValues>[3]) =>
  writeFieldValues(db, actorId, task(ticketId), values);
export const writeCustomFieldDrafts = (db: Db, actorId: string | null, ticketId: string, drafts: Parameters<typeof writeFieldDrafts>[3]) =>
  writeFieldDrafts(db, actorId, task(ticketId), drafts);
export const confirmCustomFieldDrafts = (db: Db, actorId: string, ticketId: string, keys?: readonly string[]) => confirmFieldDrafts(db, actorId, task(ticketId), keys);
export const discardCustomFieldDrafts = (db: Db, ticketId: string, keys?: readonly string[]) => discardFieldDrafts(db, task(ticketId), keys);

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
