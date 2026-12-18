import { describe, expect, it } from "vitest";
import {
  checkCustomFieldValue,
  customFieldDraftMetaInputSchema,
  customFieldDraftMetaSchema,
  customFieldDraftsViewSchema,
  customFieldValueViewSchema,
  parseDecimalInput,
  setCustomFieldValuesBodySchema,
} from "./custom-field-values.js";
import type { CustomFieldConfig, CustomFieldType } from "./custom-fields.js";

// I valori dei campi personalizzati (Sviluppo prodotti, fetta 1c, 14 dic 2026): la regola UNICA
// per server e finto (D2) e gli schemi sul filo.

const LIVE = "7f1c2a1e-0000-4000-8000-0000000000d1";
const OLD = "7f1c2a1e-0000-4000-8000-0000000000d2";
const OTHER = "7f1c2a1e-0000-4000-8000-0000000000d3";
const options: CustomFieldConfig = {
  options: [
    { id: LIVE, label: "Social", archived: false },
    { id: OLD, label: "TV", archived: true },
  ],
};
const check = (type: CustomFieldType, value: unknown, config: CustomFieldConfig = {}, current: unknown = null) =>
  checkCustomFieldValue({ type, config }, value, current);
const ok = (value: unknown) => ({ ok: true, value, personIds: [], companies: [] });
const bad = { ok: false, reason: "invalid_value" };

describe("checkCustomFieldValue", () => {
  it("null toglie il valore, per ogni tipo", () => {
    expect(check("choice", null, options)).toEqual(ok(null));
    expect(check("number", null)).toEqual(ok(null));
  });

  it("testo: spazi tolti, vuoto = togliere, 500 e 10 000 al più", () => {
    expect(check("text", "  Ciao  ")).toEqual(ok("Ciao"));
    expect(check("text", "   ")).toEqual(ok(null));
    expect(check("text", "x".repeat(500))).toEqual(ok("x".repeat(500)));
    expect(check("text", "x".repeat(501))).toEqual(bad);
    expect(check("long_text", "x".repeat(10_000))).toEqual(ok("x".repeat(10_000)));
    expect(check("long_text", "x".repeat(10_001))).toEqual(bad);
    expect(check("text", 3)).toEqual(bad);
  });

  it("numero: finito, entro 1e15, al più i decimali del campo", () => {
    expect(check("number", 12, { decimals: 0 })).toEqual(ok(12));
    expect(check("number", 1.5, { decimals: 0 })).toEqual(bad);
    expect(check("number", 1.25, { decimals: 2 })).toEqual(ok(1.25));
    expect(check("number", 1.255, { decimals: 2 })).toEqual(bad);
    expect(check("number", 1e16, { decimals: 0 })).toEqual(bad);
    expect(check("number", Number.NaN)).toEqual(bad);
    expect(check("number", "12")).toEqual(bad);
  });

  it("valuta: al più 2 decimali", () => {
    expect(check("currency", 1234.5, { currency: "EUR" })).toEqual(ok(1234.5));
    expect(check("currency", 0.1 + 0.2, { currency: "EUR" })).toEqual(bad);
    expect(check("currency", 9.999, { currency: "EUR" })).toEqual(bad);
  });

  it("data: YYYY-MM-DD che esiste", () => {
    expect(check("date", "2026-02-28")).toEqual(ok("2026-02-28"));
    expect(check("date", "2026-02-30")).toEqual(bad);
    expect(check("date", "2026-12-14T10:00:00Z")).toEqual(bad);
  });

  it("sì/no", () => {
    expect(check("boolean", false)).toEqual(ok(false));
    expect(check("boolean", "true")).toEqual(bad);
  });

  it("scelta: l'id di un'opzione viva; un'archiviata solo se il valore attuale la ha già", () => {
    expect(check("choice", LIVE, options)).toEqual(ok(LIVE));
    expect(check("choice", OTHER, options)).toEqual({ ok: false, reason: "unknown_option" });
    expect(check("choice", OLD, options)).toEqual({ ok: false, reason: "unknown_option" });
    expect(check("choice", OLD, options, OLD)).toEqual(ok(OLD));
    expect(check("choice", "Social", options)).toEqual({ ok: false, reason: "unknown_option" });
  });

  it("scelta multipla: id distinti; le archiviate già presenti restano; vuota = togliere", () => {
    expect(check("multi_choice", [LIVE], options)).toEqual(ok([LIVE]));
    expect(check("multi_choice", [LIVE, OLD], options, [OLD])).toEqual(ok([LIVE, OLD]));
    expect(check("multi_choice", [LIVE, OLD], options, [LIVE])).toEqual({ ok: false, reason: "unknown_option" });
    expect(check("multi_choice", [LIVE, LIVE], options)).toEqual(bad);
    expect(check("multi_choice", [], options)).toEqual(ok(null));
    expect(check("multi_choice", LIVE, options)).toEqual(bad);
  });

  it("link: http o https, 2048 al più", () => {
    expect(check("link", "https://example.com/a?b=1")).toEqual(ok("https://example.com/a?b=1"));
    expect(check("link", "javascript:alert(1)")).toEqual(bad);
    expect(check("link", "ftp://example.com")).toEqual(bad);
    expect(check("link", `https://example.com/${"a".repeat(2048)}`)).toEqual(bad);
  });
});

describe("schemi dei valori", () => {
  it("la patch: 1–100 voci, chiavi distinte", () => {
    expect(setCustomFieldValuesBodySchema.safeParse({ values: [{ key: "budget", value: 3 }] }).success).toBe(true);
    expect(setCustomFieldValuesBodySchema.safeParse({ values: [] }).success).toBe(false);
    expect(setCustomFieldValuesBodySchema.safeParse({ values: [{ key: "a", value: 1 }, { key: "a", value: 2 }] }).success).toBe(false);
    expect(setCustomFieldValuesBodySchema.safeParse({ values: [{ key: "A", value: 1 }] }).success).toBe(false);
  });

  it("una vista di un server di prima si legge coi default; la bozza ha le sue fonti", () => {
    const F = "7f1c2a1e-0000-4000-8000-0000000000c2";
    expect(customFieldValueViewSchema.parse({ fieldId: F, key: "budget", value: 3 })).toMatchObject({ updatedAt: null, updatedById: null, draft: null });
    expect(customFieldDraftMetaSchema.parse({})).toEqual({ sources: [], estimate: false, note: null, provider: null });
    expect(customFieldDraftMetaInputSchema.safeParse({ sources: [{ url: "javascript:x" }] }).success).toBe(false);
    expect(customFieldDraftMetaInputSchema.safeParse({ sources: Array.from({ length: 21 }, () => ({ url: "https://a.example" })) }).success).toBe(false);
    expect(customFieldDraftsViewSchema.parse({})).toEqual({ drafts: [] });
  });
});

describe("parseDecimalInput (review della #217, K2)", () => {
  it("punto o virgola per i decimali; con entrambi l'ultimo è dei decimali; ripetuto separa le migliaia", () => {
    expect(parseDecimalInput("1,5")).toBe(1.5);
    expect(parseDecimalInput("1.5")).toBe(1.5);
    expect(parseDecimalInput("12.500,50")).toBe(12500.5);
    expect(parseDecimalInput("12,500.50")).toBe(12500.5);
    expect(parseDecimalInput("1.234.567")).toBe(1234567);
    expect(parseDecimalInput(" -3 ")).toBe(-3);
    expect(parseDecimalInput("1 200,5")).toBe(1200.5);
    expect(parseDecimalInput("1.234")).toBe(1.234);
    expect(parseDecimalInput("1,234,567.25")).toBe(1234567.25);
    expect(parseDecimalInput("1 234 567")).toBe(1234567);
    expect(parseDecimalInput(",5")).toBe(0.5);
    expect(parseDecimalInput("-12.500,50")).toBe(-12500.5);
  });

  it("non è un numero: null (chi chiama non lo manda)", () => {
    expect(parseDecimalInput("abc")).toBeNull();
    expect(parseDecimalInput("1,2,3.4,5")).toBeNull();
    expect(parseDecimalInput("12e3")).toBeNull();
    // N1: le migliaia solo a gruppi di 3.
    expect(parseDecimalInput("1,2,3")).toBeNull();
    expect(parseDecimalInput("1.5.2026")).toBeNull();
    expect(parseDecimalInput("1 2 3")).toBeNull();
    expect(parseDecimalInput("12.50,5")).toBeNull();
    expect(parseDecimalInput("1,234.5.6")).toBeNull();
    expect(parseDecimalInput("")).toBeNull();
  });
});
