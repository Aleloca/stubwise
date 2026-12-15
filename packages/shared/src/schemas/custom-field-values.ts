import { z } from "zod";
import { personRefSchema } from "./person-ref.js";
import { customFieldKeySchema, type CustomFieldConfig, type CustomFieldType } from "./custom-fields.js";

/**
 * I valori dei campi personalizzati sulle task (Wilco 1c, 14 dic 2026; piano
 * `docs/plans/2026-12-14-wilco-1c-valori-plan.md`, invariante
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

/** Un valore sul filo: testo, numero, sì/no, elenco di id (scelta multipla). */
export const customFieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
export type CustomFieldValue = z.infer<typeof customFieldValueSchema>;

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
});
export type CustomFieldDraftMeta = z.infer<typeof customFieldDraftMetaSchema>;

/** Le stesse fonti in INGRESSO (chi scrive una bozza, 4b): al più 20 link `http(s)`, titoli e nota limitati. */
export const customFieldDraftMetaInputSchema = z.object({
  sources: z.array(z.object({ url: httpUrl(MAX_CUSTOM_LINK), title: z.string().max(300).optional() })).max(20).default([]),
  estimate: z.boolean().default(false),
  note: z.string().max(2000).nullable().default(null),
});

/** Il valore di un campo nella vista della task: il CONFERMATO e il segnale della bozza. */
export const customFieldValueViewSchema = z.object({
  fieldId: z.uuid(),
  key: z.string(),
  /** Il confermato; null se c'è solo la bozza. */
  value: customFieldValueSchema.nullable().default(null),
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
  value: customFieldValueSchema,
  meta: customFieldDraftMetaSchema,
  byId: personRefSchema.nullable().default(null),
  at: z.iso.datetime(),
});
export type CustomFieldDraftView = z.infer<typeof customFieldDraftViewSchema>;
export const customFieldDraftsViewSchema = z.object({ drafts: z.array(customFieldDraftViewSchema).default([]) });
export type CustomFieldDraftsView = z.infer<typeof customFieldDraftsViewSchema>;

const distinctKeys = (keys: string[]) => new Set(keys).size === keys.length;

/** `PATCH /api/tasks/:ticketId/fields` (D3): per chiave, solo le mandate; `null` toglie. Tutto o niente. */
export const setCustomFieldValuesBodySchema = z.object({
  values: z
    .array(z.object({ key: customFieldKeySchema, value: customFieldValueSchema.nullable() }))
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

export type ValueCheck = { ok: true; value: CustomFieldValue | null } | { ok: false; reason: "invalid_value" | "unknown_option" };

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
): ValueCheck {
  const bad: ValueCheck = { ok: false, reason: "invalid_value" };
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
  }
}
