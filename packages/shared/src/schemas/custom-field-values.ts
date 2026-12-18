import { z } from "zod";
import { personRefSchema } from "./person-ref.js";
import { customFieldKeySchema, type CustomFieldColumn, type CustomFieldConfig, type CustomFieldType } from "./custom-fields.js";
import type { ProjectCompanyRole } from "../company-roles.js";

/**
 * I valori dei campi personalizzati sulle task (Sviluppo prodotti, fetta 1c, 14 dic 2026; piano
 * `docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`, invariante
 * `docs/invariants/custom-fields.md`). Una task ha i campi VIVI dei gruppi VIVI
 * del suo tipo di progetto; ogni campo ha un valore CONFERMATO e, accanto, una
 * BOZZA che non lo sostituisce finché qualcuno non la conferma (D1).
 *
 * La vista della task porta solo il confermato e il SEGNALE della bozza; il
 * contenuto della bozza (valore e fonti, pensato per il web della 4b) si legge
 * da una rotta a sé, l'unica marcata «contenuto non fidato».
 */

export const MAX_CUSTOM_TEXT = 500;
export const MAX_CUSTOM_LONG_TEXT = 10_000;
export const MAX_CUSTOM_LINK = 2048;
export const MAX_CUSTOM_NUMBER = 1e15;
export const MAX_CUSTOM_MULTI = 200;
/** Le voci di una patch, al più. */
export const MAX_CUSTOM_VALUES_PATCH = 100;
/** Le righe di una tabella e la sua misura in JSON, al più (1e, D4). */
export const MAX_CUSTOM_TABLE_ROWS = 500;
export const MAX_CUSTOM_TABLE_BYTES = 256 * 1024;

/** Il valore di una cella: quelli dei tipi semplici (una persona è il suo id, o un segnaposto in lettura). */
export const customFieldCellValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type CustomFieldCellValue = z.infer<typeof customFieldCellValueSchema>;
/** Una riga di una tabella (1e, D4): l'id lo dà il server; le celle per chiave di colonna. */
export const customFieldTableRowSchema = z.object({ id: z.string(), cells: z.record(z.string(), customFieldCellValueSchema.nullable()) });
export type CustomFieldTableRow = z.infer<typeof customFieldTableRowSchema>;

/** Una riga in INGRESSO: una nuova senza `id` (lo dà il server). */
export const customFieldTableRowInputSchema = z.object({ id: z.string().optional(), cells: z.record(z.string(), customFieldCellValueSchema.nullable()).default({}) });
export type CustomFieldTableRowInput = z.input<typeof customFieldTableRowInputSchema>;

/**
 * Un valore sul filo: testo, numero, sì/no, elenco di id (scelta multipla).
 * Le righe di una TABELLA non stanno qui ma in `rows`, accanto (1e, D4 scelta
 * B di 46): così il cambio è additivo per chi legge già `value`.
 */
export const customFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type CustomFieldValue = z.infer<typeof customFieldValueSchema>;
/** Quello che si salva (jsonb) e si controlla: un valore, o le righe di una tabella. */
export type StoredCustomFieldValue = CustomFieldValue | CustomFieldTableRow[];

const httpUrl = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => isHttpUrl(v), { message: "http or https URL" });

/**
 * Le fonti e il «perché» di una bozza (D6): link, stima sì/no, nota col
 * ragionamento. Nella RISPOSTA senza limiti né controlli (`readerSchema` non
 * attraversa un array con i suoi controlli, e un lettore non rifiuta ciò che
 * il server ha già accettato); i limiti stanno nell'INGRESSO, sotto.
 */
export const customFieldDraftMetaSchema = z.object({
  sources: z.array(z.object({ url: z.string(), title: z.string().optional() })).default([]),
  estimate: z.boolean().default(false),
  note: z.string().nullable().default(null),
  /**
   * Da dove vengono le fonti (sviluppo prodotti, fetta 4b, P6): il web pubblico
   * in v1. Una stringa aperta nella RISPOSTA (un fornitore nuovo da un server
   * più nuovo si legge); assente su una bozza di prima = null.
   */
  provider: z.string().nullable().default(null),
});
export type CustomFieldDraftMeta = z.infer<typeof customFieldDraftMetaSchema>;

/** Le stesse fonti in INGRESSO (chi scrive una bozza, 4b): al più 20 link `http(s)`, titoli e nota limitati. */
export const customFieldDraftMetaInputSchema = z.object({
  sources: z.array(z.object({ url: httpUrl(MAX_CUSTOM_LINK), title: z.string().max(300).optional() })).max(20).default([]),
  estimate: z.boolean().default(false),
  note: z.string().max(2000).nullable().default(null),
  provider: z.enum(["web"]).optional(),
});

/** Il valore di un campo nella vista della task: il CONFERMATO e il segnale della bozza. */
export const customFieldValueViewSchema = z.object({
  fieldId: z.uuid(),
  key: z.string(),
  /** Il confermato; null se c'è solo la bozza, e sempre per una tabella (sta in `rows`). */
  value: customFieldValueSchema.nullable().default(null),
  /** Le righe confermate di una tabella (1e); null per gli altri tipi e per una tabella senza righe. */
  rows: z.array(customFieldTableRowSchema).nullable().default(null),
  updatedAt: z.iso.datetime().nullable().default(null),
  updatedById: personRefSchema.nullable().default(null),
  /** C'è una bozza da confermare (chi e quando); il contenuto sta in `…/fields/drafts`. */
  draft: z.object({ byId: personRefSchema.nullable(), at: z.iso.datetime() }).nullable().default(null),
});
export type CustomFieldValueView = z.infer<typeof customFieldValueViewSchema>;

/** Il contenuto delle bozze di una task (`GET /api/tasks/:ticketId/fields/drafts`): contenuto NON fidato. */
export const customFieldDraftViewSchema = z.object({
  fieldId: z.uuid(),
  key: z.string(),
  /** La bozza; per una tabella `[]` (le righe stanno in `rows`: il campo resta quello di prima). */
  value: customFieldValueSchema,
  /** Le righe della bozza di una tabella (1e); null per gli altri tipi. */
  rows: z.array(customFieldTableRowSchema).nullable().default(null),
  meta: customFieldDraftMetaSchema,
  byId: personRefSchema.nullable().default(null),
  at: z.iso.datetime(),
});
export type CustomFieldDraftView = z.infer<typeof customFieldDraftViewSchema>;
export const customFieldDraftsViewSchema = z.object({ drafts: z.array(customFieldDraftViewSchema).default([]) });
export type CustomFieldDraftsView = z.infer<typeof customFieldDraftsViewSchema>;

const distinctKeys = (keys: string[]) => new Set(keys).size === keys.length;

/**
 * Una voce di scrittura (1e, D4 scelta B di 46): `value` per i tipi semplici,
 * `rows` per una tabella; ESATTAMENTE uno dei due (`null` toglie). Quale va
 * con quale campo lo controlla chi scrive (`invalid_value`).
 */
export const customFieldValueEntrySchema = z
  .object({
    key: customFieldKeySchema,
    value: customFieldValueSchema.nullable().optional(),
    rows: z.array(customFieldTableRowInputSchema).nullable().optional(),
  })
  .refine((e) => (e.value !== undefined) !== (e.rows !== undefined), { message: "exactly one of value and rows" });
export type CustomFieldValueEntry = z.input<typeof customFieldValueEntrySchema>;

/** `PATCH /api/tasks/:ticketId/fields` (D3): per chiave, solo le mandate; `null` toglie. Tutto o niente. */
export const setCustomFieldValuesBodySchema = z.object({
  values: z
    .array(customFieldValueEntrySchema)
    .min(1)
    .max(MAX_CUSTOM_VALUES_PATCH)
    .refine((v) => distinctKeys(v.map((e) => e.key)), { message: "keys must be distinct" }),
});
export type SetCustomFieldValuesInput = z.input<typeof setCustomFieldValuesBodySchema>;

/** Conferma e scarto delle bozze (D6): le chiavi, o tutte senza. */
export const customFieldDraftKeysBodySchema = z.object({
  keys: z
    .array(customFieldKeySchema)
    .min(1)
    .max(MAX_CUSTOM_VALUES_PATCH)
    .refine(distinctKeys, { message: "keys must be distinct" })
    .optional(),
});
export type CustomFieldDraftKeysInput = z.input<typeof customFieldDraftKeysBodySchema>;

// --- la regola condivisa (server e finto) -------------------------------------------

export function isHttpUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** I decimali di un numero scritto, dalla sua forma più corta (`0.1 + 0.2` ne ha 17). */
export function decimalsOf(n: number): number {
  const s = String(n);
  if (s.includes("e")) {
    const [mant, exp] = s.split("e");
    const frac = mant!.split(".")[1]?.length ?? 0;
    return Math.max(0, frac - Number(exp));
  }
  return s.split(".")[1]?.length ?? 0;
}

/**
 * Un numero scritto da una persona (review della #217, K2 e N1), col punto o
 * la virgola come separatore dei decimali: «1,5», «1.5», «12.500,50»,
 * «12,500.50», «12 500,5». Le migliaia si separano SOLO a gruppi di 3 cifre:
 * - un separatore usato una volta sola è dei decimali («1.234» è 1,234);
 * - un separatore ripetuto, o gli spazi, separano le migliaia: «1.234.567»;
 * - con entrambi i segni, l'ULTIMO (una volta sola) è dei decimali e l'altro
 *   separa le migliaia.
 * Gruppi non da 3 («1,2,3», «1.5.2026», «1 2 3») non sono un numero. `null`
 * se non è un numero (il campo vuoto lo decide chi chiama: vuol dire togliere).
 */
export function parseDecimalInput(text: string): number | null {
  const trimmed = text.trim();
  const sign = /^[-+]/.test(trimmed) ? trimmed[0] : "";
  const body = sign ? trimmed.slice(1) : trimmed;
  const groups = (sep: string) => new RegExp(`^\\d{1,3}(?:${sep === " " ? " " : `\\${sep}`}\\d{3})+`);
  let normalized: string | null = null;
  if (/\s/.test(body)) {
    // Gli spazi separano le migliaia (a gruppi di 3), poi al più un separatore dei decimali.
    const m = body.match(/^(\d{1,3}(?: \d{3})+)(?:[.,](\d+))?$/);
    if (m) normalized = m[1]!.replace(/ /g, "") + (m[2] ? `.${m[2]}` : "");
  } else {
    const dots = body.split(".").length - 1;
    const commas = body.split(",").length - 1;
    if (dots === 0 && commas === 0) {
      if (/^\d+$/.test(body)) normalized = body;
    } else if (dots > 0 && commas > 0) {
      const decimal = body.lastIndexOf(".") > body.lastIndexOf(",") ? "." : ",";
      const thousands = decimal === "." ? "," : ".";
      const [int, frac, extra] = body.split(decimal);
      if (extra === undefined && frac !== undefined && /^\d+$/.test(frac) && new RegExp(`${groups(thousands).source}$`).test(int!)) {
        normalized = `${int!.split(thousands).join("")}.${frac}`;
      }
    } else {
      const sep = dots > 0 ? "." : ",";
      if (dots + commas === 1) {
        if (/^\d*[.,]\d+$/.test(body)) normalized = body.replace(sep, ".");
      } else if (new RegExp(`${groups(sep).source}$`).test(body)) {
        normalized = body.split(sep).join("");
      }
    }
  }
  if (normalized === null) return null;
  const n = Number(`${sign}${normalized}`);
  return Number.isFinite(n) ? n : null;
}

function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * L'esito del controllo: il valore normalizzato e le persone NUOVE (non già
 * nel valore di prima) che chi scrive deve far verificare (1e, D1: la regola
 * vuole il database, sta nel server e nel finto).
 */
export type ValueCheck =
  | { ok: true; value: StoredCustomFieldValue | null; personIds: string[]; companies: CompanyToCheck[] }
  | { ok: false; reason: "invalid_value" | "unknown_option" };

/**
 * Un'azienda NUOVA in un valore (Sviluppo prodotti, fetta 3, D8), da far verificare a chi scrive:
 * viva, dello stesso progetto della task o del traguardo, e col `role` del
 * campo o della colonna (null = qualunque). Come le persone, quella che il
 * valore aveva già non si riverifica; le celle delle colonne archiviate
 * restano e non passano di qui.
 */
export type CompanyToCheck = { id: string; role: ProjectCompanyRole | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const randomId = () => globalThis.crypto.randomUUID();

/**
 * Un valore per un campo (D2), dalla scrittura (`value`) e da quello che c'era
 * (`current`, il confermato: un'opzione archiviata che ha già resta). Ritorna
 * il valore NORMALIZZATO (testo senza spazi in testa e coda) oppure `null`,
 * che vuol dire togliere: anche un testo vuoto o una scelta multipla vuota.
 */
export function checkCustomFieldValue(
  field: { type: CustomFieldType; config: CustomFieldConfig },
  value: unknown,
  current: unknown,
  opts: {
    newId?: () => string;
    isPersonId?: (id: string) => boolean;
    /** La forma di un id di azienda (Sviluppo prodotti, fetta 3): un uuid; il finto del desktop passa la sua. */
    isCompanyId?: (id: string) => boolean;
    /**
     * Da quale valore riprendere, per id di riga, le celle delle colonne
     * ARCHIVIATE di una tabella (review della #219, S1): di default `current`
     * (una scrittura); `null` per una bozza (non le porta: le riprende la
     * conferma dal confermato).
     */
    archivedFrom?: unknown;
  } = {},
): ValueCheck {
  // Un id di persona: un uuid (un segnaposto `hidden-…` no, D3); il finto del desktop passa i suoi id.
  const r = checkScalarOrTable(field, value, current, {
    newId: opts.newId ?? randomId,
    isPersonId: opts.isPersonId ?? ((id) => UUID_RE.test(id)),
    isCompanyId: opts.isCompanyId ?? ((id) => UUID_RE.test(id)),
    archivedFrom: "archivedFrom" in opts ? opts.archivedFrom : current,
  });
  return r.ok ? { ...r, personIds: r.personIds ?? [], companies: r.companies ?? [] } : r;
}

type Inner =
  | { ok: true; value: StoredCustomFieldValue | null; personIds?: string[]; companies?: CompanyToCheck[] }
  | { ok: false; reason: "invalid_value" | "unknown_option" };

type Ctx = { newId: () => string; isPersonId: (id: string) => boolean; isCompanyId: (id: string) => boolean; archivedFrom: unknown };

function checkScalarOrTable(field: { type: CustomFieldType; config: CustomFieldConfig }, value: unknown, current: unknown, ctx: Ctx): Inner {
  const bad: Inner = { ok: false, reason: "invalid_value" };
  if (value === null) return { ok: true, value: null };
  const optionOk = (id: string, had: readonly unknown[]) => {
    const o = (field.config.options ?? []).find((x) => x.id === id);
    return o !== undefined && (!o.archived || had.includes(id));
  };
  switch (field.type) {
    case "text":
    case "long_text": {
      if (typeof value !== "string") return bad;
      const v = value.trim();
      if (v === "") return { ok: true, value: null };
      return v.length <= (field.type === "text" ? MAX_CUSTOM_TEXT : MAX_CUSTOM_LONG_TEXT) ? { ok: true, value: v } : bad;
    }
    case "number":
    case "currency": {
      if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_CUSTOM_NUMBER) return bad;
      const max = field.type === "currency" ? 2 : (field.config.decimals ?? 0);
      return decimalsOf(value) <= max ? { ok: true, value } : bad;
    }
    case "date":
      return typeof value === "string" && isIsoDate(value) ? { ok: true, value } : bad;
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : bad;
    case "link":
      return typeof value === "string" && value.length <= MAX_CUSTOM_LINK && isHttpUrl(value) ? { ok: true, value } : bad;
    case "choice":
      if (typeof value !== "string") return bad;
      return optionOk(value, [current]) ? { ok: true, value } : { ok: false, reason: "unknown_option" };
    case "multi_choice": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) return bad;
      const ids = value as string[];
      if (ids.length === 0) return { ok: true, value: null };
      if (ids.length > MAX_CUSTOM_MULTI || !distinctKeys(ids)) return bad;
      const had = Array.isArray(current) ? current : [];
      return ids.every((id) => optionOk(id, had)) ? { ok: true, value: ids } : { ok: false, reason: "unknown_option" };
    }
    case "person":
      // Un uuid; un segnaposto `hidden-…` non lo è (D3). Il valore di prima non si riverifica (D1).
      if (typeof value !== "string" || value.startsWith("hidden-") || !ctx.isPersonId(value)) return bad;
      return { ok: true, value, personIds: value === current ? [] : [value] };
    case "company":
      // L'id dell'azienda (Sviluppo prodotti, fetta 3, D7); quella che c'era non si riverifica (D8).
      if (typeof value !== "string" || !ctx.isCompanyId(value)) return bad;
      return { ok: true, value, companies: value === current ? [] : [{ id: value, role: field.config.role ?? null }] };
    case "table":
      return checkTable(field.config.columns ?? [], value, current, ctx);
  }
}

const cellsOf = (row: unknown): Record<string, unknown> =>
  row && typeof row === "object" && (row as { cells?: unknown }).cells && typeof (row as { cells: unknown }).cells === "object"
    ? ((row as { cells: Record<string, unknown> }).cells)
    : {};

/** Le righe di un valore salvato (una tabella), o nessuna. */
function rowsOf(v: unknown): { id: string; cells: Record<string, unknown> }[] {
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is { id: string; cells: Record<string, unknown> } => !!r && typeof r === "object" && typeof (r as { id?: unknown }).id === "string").map((r) => ({ id: r.id, cells: cellsOf(r) }));
}

/**
 * Una tabella (1e, D4): righe nell'ordine mandato; una riga col suo `id` lo
 * tiene (un id che il valore non ha, o ripetuto, è `invalid_value`), una senza
 * ne prende uno nuovo. Ogni cella passa il controllo del tipo della colonna
 * VIVA, con la cella di prima della stessa riga come `current`; una chiave di
 * colonna archiviata o sconosciuta è `invalid_value`, e le celle delle
 * archiviate restano dal valore di prima. Nessuna riga = togliere.
 */
function checkTable(columns: CustomFieldColumn[], value: unknown, current: unknown, ctx: Ctx): Inner {
  const bad: Inner = { ok: false, reason: "invalid_value" };
  if (!Array.isArray(value)) return bad;
  if (value.length === 0) return { ok: true, value: null };
  if (value.length > MAX_CUSTOM_TABLE_ROWS) return bad;
  const live = new Map(columns.filter((c) => !c.archived).map((c) => [c.key, c]));
  const archivedKeys = new Set(columns.filter((c) => c.archived).map((c) => c.key));
  const before = new Map(rowsOf(current).map((r) => [r.id, r]));
  const archivedOf = new Map(rowsOf(ctx.archivedFrom).map((r) => [r.id, r.cells]));
  // Le persone già nella colonna (in qualunque riga) non si riverificano (D1, S3 della review della #219).
  const hadPeople = new Map<string, Set<string>>();
  for (const r of before.values()) for (const [k, v] of Object.entries(r.cells)) if (typeof v === "string") hadPeople.set(k, (hadPeople.get(k) ?? new Set()).add(v));
  const seen = new Set<string>();
  const people = new Set<string>();
  // Le aziende NUOVE cella per cella (Sviluppo prodotti, fetta 3, D8): ognuna col ruolo della sua colonna; una già nella colonna no.
  const companies = new Map<string, CompanyToCheck>();
  const rows: CustomFieldTableRow[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad;
    const { id, cells } = raw as { id?: unknown; cells?: unknown };
    if (cells !== undefined && (cells === null || typeof cells !== "object" || Array.isArray(cells))) return bad;
    let rowId: string;
    if (id === undefined) rowId = ctx.newId();
    else {
      if (typeof id !== "string" || !before.has(id) || seen.has(id)) return bad;
      rowId = id;
    }
    seen.add(rowId);
    const prev = before.get(rowId)?.cells ?? {};
    const out: Record<string, CustomFieldCellValue | null> = {};
    for (const [k, v] of Object.entries((cells ?? {}) as Record<string, unknown>)) {
      const col = live.get(k);
      if (!col) return bad;
      const r = checkScalarOrTable({ type: col.type, config: col.config }, v === undefined ? null : v, prev[k] ?? null, ctx);
      if (!r.ok) return r;
      if (r.value === null) continue;
      out[k] = r.value as CustomFieldCellValue;
      if (col.type === "person" && !hadPeople.get(k)?.has(r.value as string)) people.add(r.value as string);
      if (col.type === "company" && !hadPeople.get(k)?.has(r.value as string)) {
        const role = col.config.role ?? null;
        companies.set(`${r.value as string}|${role ?? ""}`, { id: r.value as string, role });
      }
    }
    const kept = archivedOf.get(rowId) ?? {};
    for (const k of archivedKeys) if (kept[k] !== undefined && kept[k] !== null) out[k] = kept[k] as CustomFieldCellValue;
    rows.push({ id: rowId, cells: out });
  }
  // In byte UTF-8, non in caratteri (review della #219, S5); `TextEncoder` c'è nel server e nel browser.
  if (new TextEncoder().encode(JSON.stringify(rows)).length > MAX_CUSTOM_TABLE_BYTES) return bad;
  return { ok: true, value: rows, personIds: [...people], companies: [...companies.values()] };
}

/**
 * Il valore come lo vede chi legge (1e, D4): di una tabella, senza le celle
 * delle colonne archiviate (restano salvate). Gli altri tipi così come sono.
 */
export function visibleCustomFieldValue(field: { type: CustomFieldType; config: CustomFieldConfig }, value: unknown): unknown {
  if (field.type !== "table" || !Array.isArray(value)) return value;
  const live = new Set((field.config.columns ?? []).filter((c) => !c.archived).map((c) => c.key));
  return rowsOf(value).map((r) => ({ id: r.id, cells: Object.fromEntries(Object.entries(r.cells).filter(([k]) => live.has(k))) }));
}

/** Gli id di persona di un valore (un campo persona, le celle persona di una tabella): quelli da mascherare. */
export function personIdsOfValue(field: { type: CustomFieldType; config: CustomFieldConfig }, value: unknown): string[] {
  if (field.type === "person") return typeof value === "string" ? [value] : [];
  if (field.type !== "table") return [];
  const keys = new Set((field.config.columns ?? []).filter((c) => c.type === "person").map((c) => c.key));
  return rowsOf(value).flatMap((r) => Object.entries(r.cells).filter(([k, v]) => keys.has(k) && typeof v === "string").map(([, v]) => v as string));
}

/** Lo stesso valore con gli id di persona passati da `map` (il segnaposto di chi guarda, D2). */
export function mapPersonIdsOfValue<T>(field: { type: CustomFieldType; config: CustomFieldConfig }, value: T, map: (id: string) => string): T {
  if (field.type === "person") return (typeof value === "string" ? map(value) : value) as T;
  if (field.type !== "table" || !Array.isArray(value)) return value;
  const keys = new Set((field.config.columns ?? []).filter((c) => c.type === "person").map((c) => c.key));
  return rowsOf(value).map((r) => ({
    id: r.id,
    cells: Object.fromEntries(Object.entries(r.cells).map(([k, v]) => [k, keys.has(k) && typeof v === "string" ? map(v) : v])),
  })) as T;
}

/**
 * Cosa scrive la storia di un cambio (1e, D6): di una tabella i conteggi
 * delle righe (i valori pesano fino a 256 KB per lato), degli altri tipi i
 * valori.
 */
export function customFieldChangeValues(type: CustomFieldType, from: unknown, to: unknown): { from: unknown; to: unknown } | { fromRows: number; toRows: number } {
  if (type === "table") return { fromRows: rowsOf(from).length, toRows: rowsOf(to).length };
  return { from: from ?? null, to: to ?? null };
}

/**
 * Il contenuto di una voce per il suo campo (1e, D4 scelta B): le righe per
 * una tabella, il valore per gli altri; quello sbagliato è `null` = non va
 * (`invalid_value`). `undefined` vuol dire «assente».
 */
export function entryContent(type: CustomFieldType, entry: { value?: unknown; rows?: unknown }): { ok: true; content: unknown } | { ok: false } {
  const given = type === "table" ? entry.rows : entry.value;
  const other = type === "table" ? entry.value : entry.rows;
  if (given === undefined || other !== undefined) return { ok: false };
  return { ok: true, content: given };
}

/** Il valore salvato messo sul filo (1e, D4 scelta B): `value` per i tipi semplici, `rows` per una tabella. */
export function wireOf(type: CustomFieldType, stored: unknown): { value: CustomFieldValue | null; rows: CustomFieldTableRow[] | null } {
  if (type === "table") return { value: null, rows: Array.isArray(stored) && stored.length > 0 ? (stored as CustomFieldTableRow[]) : null };
  return { value: (stored ?? null) as CustomFieldValue | null, rows: null };
}
