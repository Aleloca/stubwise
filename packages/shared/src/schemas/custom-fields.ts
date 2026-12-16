import { z } from "zod";
import { PROJECT_COMPANY_ROLES } from "../company-roles.js";

/**
 * Le definizioni dei campi personalizzati di un progetto (Sviluppo prodotti, fetta 1b, 14 dic
 * 2026; piano `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`, invariante
 * `docs/invariants/custom-fields.md`). Un GRUPPO di campi si attacca ai
 * traguardi del progetto o a un tipo di task; i CAMPI stanno in un gruppo. I
 * valori arrivano con la 1c: qui solo le definizioni. L'elenco lo legge ogni
 * membro; le scritture vogliono `project.settings.manage`.
 *
 * Regole che il server tiene e il finto copia:
 * - bersaglio del gruppo, tipo e chiave del campo NON cambiano dopo la
 *   creazione;
 * - la chiave è unica fra i campi vivi dello stesso bersaglio;
 * - gruppi, campi e opzioni si ARCHIVIANO, mai si eliminano, e i loro id non
 *   si riusano (i valori della 1c li citeranno).
 */

/** I tipi della 1b (D1), più `person` e `table` della 1e e `company` della fetta 3 dello sviluppo prodotti. */
export const CUSTOM_FIELD_TYPES = ["text", "long_text", "number", "currency", "date", "boolean", "choice", "multi_choice", "link", "person", "table", "company"] as const;
export const customFieldTypeSchema = z.enum(CUSTOM_FIELD_TYPES);
export type CustomFieldType = z.infer<typeof customFieldTypeSchema>;
/** I tipi di una colonna di tabella (1e, D4): gli stessi tranne `table`. */
export const CUSTOM_COLUMN_TYPES = ["text", "long_text", "number", "currency", "date", "boolean", "choice", "multi_choice", "link", "person", "company"] as const;
export const customColumnTypeSchema = z.enum(CUSTOM_COLUMN_TYPES);
export type CustomColumnType = z.infer<typeof customColumnTypeSchema>;

export const customFieldTargetSchema = z.enum(["milestone", "task_type"]);
export type CustomFieldTarget = z.infer<typeof customFieldTargetSchema>;

/** Le valute ammesse (D10): oggi solo l'euro. */
export const CUSTOM_FIELD_CURRENCIES = ["EUR"] as const;
/** Le opzioni VIVE di una scelta, al più (decisione di 46, review della #216). */
export const MAX_CUSTOM_FIELD_OPTIONS = 200;
/** Le opzioni in tutto, archiviate comprese: gli id non si riusano, il tetto ferma la crescita. */
export const MAX_CUSTOM_FIELD_OPTIONS_TOTAL = 1000;
export const MAX_CUSTOM_FIELD_DECIMALS = 4;
/** Le colonne VIVE di una tabella, al più, e quelle in tutto (archiviate comprese: gli id e le chiavi non si riusano). */
export const MAX_CUSTOM_TABLE_COLUMNS = 20;
export const MAX_CUSTOM_TABLE_COLUMNS_TOTAL = 50;

/** La chiave di un campo: minuscole, cifre e `_`, a partire da una lettera. */
export const customFieldKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const labelSchema = z.string().trim().min(1).max(80);

/** Un'opzione di una scelta: l'id è stabile, l'etichetta si cambia, archiviata resta sui valori che l'hanno. */
export const customFieldOptionSchema = z.object({
  id: z.uuid(),
  label: z.string(),
  archived: z.boolean().default(false),
});
export type CustomFieldOption = z.infer<typeof customFieldOptionSchema>;

/**
 * La configurazione di un campo sul filo: un oggetto con chiavi facoltative,
 * ognuna di un tipo (`options` per le scelte, `decimals` per i numeri,
 * `currency` per le valute). Una chiave nuova (le colonne della tabella, 1e)
 * è un'aggiunta.
 */
const baseConfigShape = {
  options: z.array(customFieldOptionSchema).optional(),
  decimals: z.number().int().min(0).max(MAX_CUSTOM_FIELD_DECIMALS).optional(),
  currency: z.enum(CUSTOM_FIELD_CURRENCIES).optional(),
  /** `company` (Sviluppo prodotti, fetta 3, D7): solo le aziende con questo ruolo; assente = tutte. Si cambia; i valori che c'erano restano. */
  role: z.enum(PROJECT_COMPANY_ROLES).optional(),
};
/** La configurazione di una colonna: le chiavi del suo tipo (niente colonne dentro una colonna). */
export const customColumnConfigSchema = z.object(baseConfigShape);
export type CustomColumnConfig = z.infer<typeof customColumnConfigSchema>;

/**
 * Una colonna di una tabella (1e, D4): come un'opzione, l'id è stabile e
 * un'archiviata resta (le sue celle restano nei valori salvati); tipo e
 * chiave non cambiano, e la chiave non si riusa nemmeno dopo l'archivio.
 */
export const customFieldColumnSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  label: z.string(),
  type: customColumnTypeSchema,
  config: customColumnConfigSchema.default({}),
  archived: z.boolean().default(false),
});
export type CustomFieldColumn = z.infer<typeof customFieldColumnSchema>;

export const customFieldConfigSchema = z.object({
  ...baseConfigShape,
  /** Le colonne di una tabella (1e), nell'ordine; le archiviate in fondo. */
  columns: z.array(customFieldColumnSchema).optional(),
});
export type CustomFieldConfig = z.infer<typeof customFieldConfigSchema>;

export const customFieldSchema = z.object({
  id: z.uuid(),
  groupId: z.uuid(),
  key: z.string(),
  label: z.string(),
  type: customFieldTypeSchema,
  required: z.boolean().default(false),
  config: customFieldConfigSchema.default({}),
  /** L'ordine nel gruppo (crescente). */
  position: z.number().int(),
  archivedAt: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
});
export type CustomField = z.infer<typeof customFieldSchema>;

export const customFieldGroupSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  appliesTo: customFieldTargetSchema,
  /** Il tipo di task, con `appliesTo = task_type`; null per i traguardi. */
  taskTypeId: z.uuid().nullable().default(null),
  /** L'ordine fra i gruppi dello stesso bersaglio (crescente). */
  position: z.number().int(),
  archivedAt: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
  /** I campi del gruppo nell'ordine (gli archiviati solo con `archived=include`). */
  fields: z.array(customFieldSchema).default([]),
});
export type CustomFieldGroup = z.infer<typeof customFieldGroupSchema>;

export const customFieldListSchema = z.object({ groups: z.array(customFieldGroupSchema).default([]) });
export type CustomFieldList = z.infer<typeof customFieldListSchema>;

/** `archived=include`: anche gruppi e campi archiviati. */
export const customFieldListQuerySchema = z.object({ archived: z.literal("include").optional() });

// --- corpi ---------------------------------------------------------------------

export const createCustomFieldGroupBodySchema = z
  .object({
    name: labelSchema,
    appliesTo: customFieldTargetSchema,
    /** Obbligatorio con `appliesTo = task_type`, assente coi traguardi. */
    taskTypeId: z.uuid().optional(),
  })
  .refine((b) => (b.appliesTo === "task_type") === (b.taskTypeId !== undefined), { message: "taskTypeId goes with appliesTo task_type", path: ["taskTypeId"] });
export type CreateCustomFieldGroupInput = z.input<typeof createCustomFieldGroupBodySchema>;

/** Una PATCH: i campi assenti restano. Il bersaglio non cambia (D3). */
export const updateCustomFieldGroupBodySchema = z.object({ name: labelSchema.optional() });
export type UpdateCustomFieldGroupInput = z.input<typeof updateCustomFieldGroupBodySchema>;

/** Il nuovo ordine dei gruppi VIVI di un bersaglio: esattamente quelli. */
export const reorderCustomFieldGroupsBodySchema = z
  .object({
    appliesTo: customFieldTargetSchema,
    taskTypeId: z.uuid().optional(),
    ids: z.array(z.uuid()).max(500),
  })
  .refine((b) => (b.appliesTo === "task_type") === (b.taskTypeId !== undefined), { message: "taskTypeId goes with appliesTo task_type", path: ["taskTypeId"] });
export type ReorderCustomFieldGroupsInput = z.input<typeof reorderCustomFieldGroupsBodySchema>;

/**
 * Le opzioni scritte: quelle che esistono si mandano col loro `id` (anche per
 * rinominarle), quelle nuove senza. Un'opzione esistente omessa si ARCHIVIA,
 * non si perde; un id sconosciuto è 400.
 */
export const customFieldOptionInputSchema = z.object({ id: z.uuid().optional(), label: labelSchema });
const baseConfigInputShape = {
  options: z.array(customFieldOptionInputSchema).max(MAX_CUSTOM_FIELD_OPTIONS).optional(),
  decimals: z.number().int().min(0).max(MAX_CUSTOM_FIELD_DECIMALS).optional(),
  currency: z.enum(CUSTOM_FIELD_CURRENCIES).optional(),
  /** `company`: il ruolo delle aziende ammesse; `null` lo toglie, assente lo lascia com'è. */
  role: z.enum(PROJECT_COMPANY_ROLES).nullable().optional(),
};
/**
 * Le colonne scritte (1e, D4), come le opzioni: le esistenti col loro `id`
 * (tipo uguale, chiave uguale o assente), le nuove senza (la chiave, se
 * manca, dall'etichetta). Un'esistente omessa si ARCHIVIA.
 */
export const customFieldColumnInputSchema = z.object({
  id: z.uuid().optional(),
  key: customFieldKeySchema.optional(),
  label: labelSchema,
  type: customColumnTypeSchema,
  config: z.object(baseConfigInputShape).optional(),
});
export type CustomFieldColumnInput = z.input<typeof customFieldColumnInputSchema>;
export const customFieldConfigInputSchema = z.object({
  ...baseConfigInputShape,
  columns: z.array(customFieldColumnInputSchema).max(MAX_CUSTOM_TABLE_COLUMNS_TOTAL).optional(),
});
export type CustomFieldConfigInput = z.input<typeof customFieldConfigInputSchema>;

export const createCustomFieldBodySchema = z.object({
  groupId: z.uuid(),
  /** Facoltativa: senza, la propone il server dall'etichetta (`customFieldKeyFrom`). Non cambia più. */
  key: customFieldKeySchema.optional(),
  label: labelSchema,
  type: customFieldTypeSchema,
  required: z.boolean().optional(),
  config: customFieldConfigInputSchema.optional(),
});
export type CreateCustomFieldInput = z.input<typeof createCustomFieldBodySchema>;

/** Una PATCH: i campi assenti restano. Tipo, chiave e gruppo non cambiano (D4, D5). */
export const updateCustomFieldBodySchema = z.object({
  label: labelSchema.optional(),
  required: z.boolean().optional(),
  config: customFieldConfigInputSchema.optional(),
});
export type UpdateCustomFieldInput = z.input<typeof updateCustomFieldBodySchema>;

/** Il nuovo ordine dei campi VIVI di un gruppo: esattamente quelli. */
export const reorderCustomFieldsBodySchema = z.object({ groupId: z.uuid(), ids: z.array(z.uuid()).max(500) });
export type ReorderCustomFieldsInput = z.input<typeof reorderCustomFieldsBodySchema>;

// --- regole condivise (server e finto) -----------------------------------------------

/**
 * La chiave proposta da un'etichetta: minuscole senza accenti, `_` al posto
 * del resto, a partire da una lettera (`f_` davanti a una cifra), 63
 * caratteri al più. «Prezzo di vendita (€)» → `prezzo_di_vendita`.
 */
export function customFieldKeyFrom(label: string): string {
  const base = label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!base) return "field";
  const key = /^[a-z]/.test(base) ? base : `f_${base}`;
  return key.slice(0, 63).replace(/_+$/g, "");
}

export type ConfigCheck =
  | { ok: true; config: CustomFieldConfig }
  | { ok: false; reason: "invalid_config" | "unknown_option" };

/**
 * La configurazione di un campo di `type`, dalla scrittura (`input`) e da
 * quella che c'era (`current`, per una PATCH). Ogni tipo prende SOLO le sue
 * chiavi (una chiave di un altro tipo è `invalid_config`). Per le scelte le
 * opzioni esistenti tengono l'id; un'opzione omessa si archivia; un id
 * sconosciuto è `unknown_option`. `newId` dà gli id delle opzioni nuove.
 */
export function checkCustomFieldConfig(
  type: CustomFieldType,
  input: CustomFieldConfigInput | undefined,
  current: CustomFieldConfig | null,
  newId: () => string,
): ConfigCheck {
  const given = input ?? {};
  const keys = Object.keys(given).filter((k) => (given as Record<string, unknown>)[k] !== undefined);
  const allowed: Record<CustomFieldType, string[]> = {
    text: [],
    long_text: [],
    date: [],
    boolean: [],
    link: [],
    number: ["decimals"],
    currency: ["currency"],
    choice: ["options"],
    multi_choice: ["options"],
    person: [],
    table: ["columns"],
    company: ["role"],
  };
  if (keys.some((k) => !allowed[type].includes(k))) return { ok: false, reason: "invalid_config" };
  if (type === "table") return checkColumns(given.columns, current?.columns ?? [], newId);
  if (type === "number") return { ok: true, config: { decimals: given.decimals ?? current?.decimals ?? 0 } };
  if (type === "currency") return { ok: true, config: { currency: given.currency ?? current?.currency ?? "EUR" } };
  if (type === "company") {
    const role = given.role === undefined ? current?.role : (given.role ?? undefined);
    return { ok: true, config: role ? { role } : {} };
  }
  if (type !== "choice" && type !== "multi_choice") return { ok: true, config: {} };
  const before = current?.options ?? [];
  if (given.options === undefined) return { ok: true, config: { options: before } };
  const seen = new Set<string>();
  const live: CustomFieldOption[] = [];
  for (const o of given.options) {
    if (o.id !== undefined) {
      const was = before.find((b) => b.id === o.id);
      // Un'opzione archiviata non torna (niente «riattiva», D7): per l'id è come sconosciuta.
      if (!was || was.archived || seen.has(o.id)) return { ok: false, reason: "unknown_option" };
      seen.add(o.id);
      live.push({ id: o.id, label: o.label.trim(), archived: false });
    } else {
      live.push({ id: newId(), label: o.label.trim(), archived: false });
    }
  }
  // Le etichette delle opzioni vive non si ripetono (senza maiuscole).
  const labels = live.map((o) => o.label.toLowerCase());
  if (new Set(labels).size !== labels.length) return { ok: false, reason: "invalid_config" };
  // Le omesse si archiviano e restano in fondo (le già archiviate nel loro
  // ordine): gli id non si perdono né si riusano.
  const archived = before.filter((b) => !seen.has(b.id)).map((b) => ({ ...b, archived: true }));
  // Al più 200 vive e 1000 in tutto, archiviate comprese (review della #216).
  if (live.length > MAX_CUSTOM_FIELD_OPTIONS || live.length + archived.length > MAX_CUSTOM_FIELD_OPTIONS_TOTAL) return { ok: false, reason: "invalid_config" };
  return { ok: true, config: { options: [...live, ...archived] } };
}

/**
 * Le colonne di una tabella (1e, D4), con le regole delle opzioni: le
 * esistenti tengono id, tipo e chiave; un'omessa si archivia (in fondo);
 * un'archiviata non torna (`unknown_option`); la config di ognuna passa da
 * `checkCustomFieldConfig` del suo tipo. Almeno una viva, al più 20 vive e 50
 * in tutto; etichette vive distinte; chiavi distinte fra TUTTE.
 */
function checkColumns(input: CustomFieldColumnInput[] | undefined, before: CustomFieldColumn[], newId: () => string): ConfigCheck {
  if (input === undefined) return before.some((c) => !c.archived) ? { ok: true, config: { columns: before } } : { ok: false, reason: "invalid_config" };
  const bad: ConfigCheck = { ok: false, reason: "invalid_config" };
  const seen = new Set<string>();
  const taken = new Set(before.map((c) => c.key));
  const live: CustomFieldColumn[] = [];
  for (const c of input) {
    if ((c.type as string) === "table") return bad;
    const was = c.id !== undefined ? before.find((b) => b.id === c.id) : undefined;
    if (c.id !== undefined) {
      if (!was || was.archived || seen.has(c.id)) return { ok: false, reason: "unknown_option" };
      if (was.type !== c.type || (c.key !== undefined && c.key !== was.key)) return bad;
      seen.add(c.id);
    }
    const cfg = checkCustomFieldConfig(c.type, c.config, was?.config ?? null, newId);
    if (!cfg.ok) return cfg;
    let key = was?.key;
    if (!key) {
      if (c.key !== undefined) {
        if (taken.has(c.key)) return bad;
        key = c.key;
      } else {
        const base = customFieldKeyFrom(c.label);
        key = base;
        for (let i = 2; taken.has(key); i++) key = `${base.slice(0, 60)}_${i}`;
      }
      taken.add(key);
    }
    live.push({ id: was?.id ?? newId(), key, label: c.label.trim(), type: c.type, config: cfg.config, archived: false });
  }
  const labels = live.map((c) => c.label.toLowerCase());
  if (live.length === 0 || new Set(labels).size !== labels.length) return bad;
  const archived = before.filter((b) => !seen.has(b.id)).map((b) => ({ ...b, archived: true }));
  if (live.length > MAX_CUSTOM_TABLE_COLUMNS || live.length + archived.length > MAX_CUSTOM_TABLE_COLUMNS_TOTAL) return bad;
  return { ok: true, config: { columns: [...live, ...archived] } };
}
