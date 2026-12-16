import { describe, expect, it } from "vitest";
import { checkCustomFieldConfig, createCustomFieldBodySchema, customFieldSchema, type CustomFieldConfig } from "./custom-fields.js";
import {
  checkCustomFieldValue,
  customFieldChangeValues,
  customFieldValueViewSchema,
  setCustomFieldValuesBodySchema,
  visibleCustomFieldValue,
  entryContent,
  wireOf,
  MAX_CUSTOM_TABLE_ROWS,
} from "./custom-field-values.js";

// Sviluppo prodotti, fetta 1e (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md`):
// i tipi «persona» e «tabella». Persona: un uuid (mai un segnaposto `hidden-…`, D3),
// le persone NUOVE da verificare (D1) le dice il controllo. Tabella (D4): colonne
// come le opzioni, righe con un id dato dal server, celle col controllo del loro tipo.

const F = "7f1c2a1e-0000-4000-8000-0000000000c2";
const A = "7f1c2a1e-0000-4000-8000-00000000aaaa";
const B = "7f1c2a1e-0000-4000-8000-00000000bbbb";
const NOW = "2026-12-15T10:00:00.000Z";
let n = 0;
const newId = () => `7f1c2a1e-0000-4000-8000-0000000${String(++n).padStart(5, "0")}`;

const tableConfig = (): CustomFieldConfig => {
  const r = checkCustomFieldConfig(
    "table",
    {
      columns: [
        { label: "Nome", type: "text" },
        { label: "Prezzo", type: "currency" },
        { label: "Chi", type: "person" },
        { label: "Formato", type: "choice", config: { options: [{ label: "Grande" }, { label: "Piccolo" }] } },
      ],
    },
    null,
    newId,
  );
  if (!r.ok) throw new Error(r.reason);
  return r.config;
};

describe("le definizioni", () => {
  it("persona e tabella sono tipi; una tabella dentro una colonna no", () => {
    expect(createCustomFieldBodySchema.safeParse({ groupId: F, label: "Chi", type: "person" }).success).toBe(true);
    expect(createCustomFieldBodySchema.safeParse({ groupId: F, label: "Fogli", type: "table", config: { columns: [{ label: "A", type: "text" }] } }).success).toBe(true);
    expect(checkCustomFieldConfig("table", { columns: [{ label: "A", type: "table" as never }] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    expect(customFieldSchema.parse({ id: F, groupId: F, key: "k", label: "K", type: "person", position: 1, createdAt: NOW }).config).toEqual({});
  });

  it("una tabella vuole almeno una colonna; persona non ha config", () => {
    expect(checkCustomFieldConfig("table", undefined, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    expect(checkCustomFieldConfig("person", {}, null, newId)).toEqual({ ok: true, config: {} });
    expect(checkCustomFieldConfig("person", { columns: [{ label: "A", type: "text" }] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    expect(checkCustomFieldConfig("text", { columns: [{ label: "A", type: "text" }] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
  });

  it("le colonne: chiave dall'etichetta, id stabili, la config del loro tipo", () => {
    const c = tableConfig();
    expect(c.columns!.map((x) => [x.key, x.type, x.archived])).toEqual([
      ["nome", "text", false],
      ["prezzo", "currency", false],
      ["chi", "person", false],
      ["formato", "choice", false],
    ]);
    expect(c.columns![1]!.config).toEqual({ currency: "EUR" });
    expect(c.columns![3]!.config.options!.map((o) => o.label)).toEqual(["Grande", "Piccolo"]);
    // La config di un altro tipo su una colonna: no.
    expect(checkCustomFieldConfig("table", { columns: [{ label: "A", type: "text", config: { decimals: 2 } }] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
  });

  it("una colonna omessa si archivia; tipo e chiave non cambiano; la chiave non si riusa", () => {
    const before = tableConfig();
    const [nome, prezzo] = before.columns!;
    const r = checkCustomFieldConfig("table", { columns: [{ id: prezzo!.id, label: "Prezzo €", type: "currency" }, { id: nome!.id, label: "Nome", type: "text" }] }, before, newId);
    expect(r.ok).toBe(true);
    const cols = (r as { config: CustomFieldConfig }).config.columns!;
    expect(cols.map((x) => [x.key, x.label, x.archived])).toEqual([
      ["prezzo", "Prezzo €", false],
      ["nome", "Nome", false],
      ["chi", "Chi", true],
      ["formato", "Formato", true],
    ]);
    // Il tipo di una colonna esistente non cambia.
    expect(checkCustomFieldConfig("table", { columns: [{ id: nome!.id, label: "Nome", type: "number" }] }, before, newId)).toEqual({ ok: false, reason: "invalid_config" });
    // La chiave non cambia.
    expect(checkCustomFieldConfig("table", { columns: [{ id: nome!.id, key: "altro", label: "Nome", type: "text" }] }, before, newId)).toEqual({ ok: false, reason: "invalid_config" });
    // Una colonna nuova con la chiave di un'archiviata: no (non si riusa); senza chiave ne prende una libera.
    const archived = (r as { config: CustomFieldConfig }).config;
    expect(checkCustomFieldConfig("table", { columns: [{ id: nome!.id, label: "Nome", type: "text" }, { key: "chi", label: "Chi 2", type: "text" }] }, archived, newId)).toEqual({ ok: false, reason: "invalid_config" });
    const again = checkCustomFieldConfig("table", { columns: [{ id: nome!.id, label: "Nome", type: "text" }, { label: "Chi", type: "text" }] }, archived, newId);
    expect(again.ok && again.config.columns!.find((x) => !x.archived && x.label === "Chi")!.key).toBe("chi_2");
    // Un'archiviata non torna, un id sconosciuto no.
    expect(checkCustomFieldConfig("table", { columns: [{ id: archived.columns![2]!.id, label: "Chi", type: "person" }] }, archived, newId)).toEqual({ ok: false, reason: "unknown_option" });
    expect(checkCustomFieldConfig("table", { columns: [{ id: A, label: "X", type: "text" }] }, archived, newId)).toEqual({ ok: false, reason: "unknown_option" });
  });

  it("le opzioni di una colonna di scelta seguono le regole delle opzioni", () => {
    const before = tableConfig();
    const formato = before.columns![3]!;
    const r = checkCustomFieldConfig("table", { columns: [{ id: formato.id, label: "Formato", type: "choice", config: { options: [{ id: formato.config.options![1]!.id, label: "Piccolo" }] } }] }, before, newId);
    expect(r.ok && r.config.columns!.find((x) => x.id === formato.id)!.config.options!.map((o) => [o.label, o.archived])).toEqual([
      ["Piccolo", false],
      ["Grande", true],
    ]);
  });

  it("etichette vive distinte; 20 colonne vive e 50 in tutto al più", () => {
    expect(checkCustomFieldConfig("table", { columns: [{ label: "A", type: "text" }, { label: "a", type: "number" }] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    const many = (k: number) => Array.from({ length: k }, (_, i) => ({ label: `C${i}`, type: "text" as const }));
    expect(checkCustomFieldConfig("table", { columns: many(20) }, null, newId).ok).toBe(true);
    expect(checkCustomFieldConfig("table", { columns: many(21) }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    // 20 vive + 31 archiviate = 51: no.
    let cfg = (checkCustomFieldConfig("table", { columns: many(20) }, null, newId) as { config: CustomFieldConfig }).config;
    cfg = (checkCustomFieldConfig("table", { columns: [{ label: "X0", type: "text" }] }, cfg, newId) as { config: CustomFieldConfig }).config;
    cfg = (checkCustomFieldConfig("table", { columns: many(20).map((c) => ({ ...c, label: `Y${c.label}` })) }, cfg, newId) as { config: CustomFieldConfig }).config;
    expect(cfg.columns!.length).toBe(41);
    expect(checkCustomFieldConfig("table", { columns: many(10).map((c) => ({ ...c, label: `Z${c.label}` })) }, cfg, newId)).toEqual({ ok: false, reason: "invalid_config" });
  });
});

describe("i valori: persona", () => {
  const person = { type: "person" as const, config: {} };
  it("un uuid; un segnaposto o un testo no; le persone nuove da verificare", () => {
    expect(checkCustomFieldValue(person, A, null)).toEqual({ ok: true, value: A, personIds: [A], companies: [] });
    // Il valore che c'era non si riverifica (D1: resta valido).
    expect(checkCustomFieldValue(person, A, A)).toEqual({ ok: true, value: A, personIds: [], companies: [] });
    expect(checkCustomFieldValue(person, "hidden-1", null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(person, "Laura", null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(person, [A], null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(person, null, A)).toEqual({ ok: true, value: null, personIds: [], companies: [] });
  });
});

describe("i valori: tabella", () => {
  const field = () => ({ type: "table" as const, config: tableConfig() });

  it("righe nuove con un id dal server, celle controllate e normalizzate, vuote tolte", () => {
    const f = field();
    const formato = f.config.columns![3]!.config.options![0]!.id;
    const r = checkCustomFieldValue(f, [{ cells: { nome: "  Alfa ", prezzo: 12.5, chi: A, formato } }, { cells: { nome: "", prezzo: null } }], null, { newId });
    expect(r.ok).toBe(true);
    const rows = (r as { value: { id: string; cells: Record<string, unknown> }[] }).value;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.id).toMatch(/^7f1c2a1e-/);
    expect(rows[0]!.cells).toEqual({ nome: "Alfa", prezzo: 12.5, chi: A, formato });
    expect(rows[1]!.cells).toEqual({});
    expect((r as { personIds: string[] }).personIds).toEqual([A]);
  });

  it("nessuna riga = togliere; una cella sbagliata, una colonna sconosciuta o un segnaposto: invalid", () => {
    const f = field();
    expect(checkCustomFieldValue(f, [], null)).toEqual({ ok: true, value: null, personIds: [], companies: [] });
    expect(checkCustomFieldValue(f, [{ cells: { prezzo: 1.234 } }], null).ok).toBe(false);
    expect(checkCustomFieldValue(f, [{ cells: { boh: "x" } }], null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(f, [{ cells: { chi: "hidden-2" } }], null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(f, [{ cells: { formato: A } }], null)).toEqual({ ok: false, reason: "unknown_option" });
    expect(checkCustomFieldValue(f, "x", null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(f, [{ id: A, cells: {} }, { id: A, cells: {} }], [{ id: A, cells: {} }])).toEqual({ ok: false, reason: "invalid_value" });
  });

  it("una riga mandata col suo id lo tiene; un id che il valore non ha no; l'ordine è quello mandato", () => {
    const f = field();
    const current = [
      { id: A, cells: { nome: "Alfa", chi: B } },
      { id: B, cells: { nome: "Beta" } },
    ];
    const r = checkCustomFieldValue(f, [{ id: B, cells: { nome: "Beta" } }, { id: A, cells: { nome: "Alfa", chi: B } }], current, { newId });
    expect(r).toEqual({ ok: true, value: [current[1], current[0]], personIds: [], companies: [] });
    expect(checkCustomFieldValue(f, [{ id: newId(), cells: {} }], current)).toEqual({ ok: false, reason: "invalid_value" });
  });

  it("una persona già nella colonna non si riverifica; una nuova sì", () => {
    const f = field();
    const current = [{ id: A, cells: { chi: B } }];
    const r = checkCustomFieldValue(f, [{ id: A, cells: { chi: B } }, { cells: { chi: B } }, { cells: { chi: A } }], current, { newId });
    expect(r.ok && r.personIds).toEqual([A]);
  });

  it("le celle di una colonna archiviata restano per id di riga, e non si scrivono", () => {
    const before = tableConfig();
    const [nome] = before.columns!;
    const after = checkCustomFieldConfig("table", { columns: [{ id: nome!.id, label: "Nome", type: "text" }] }, before, newId);
    const f = { type: "table" as const, config: (after as { config: CustomFieldConfig }).config };
    const current = [{ id: A, cells: { nome: "Alfa", prezzo: 3 } }];
    expect(checkCustomFieldValue(f, [{ id: A, cells: { nome: "Alfa 2" } }], current)).toEqual({ ok: true, value: [{ id: A, cells: { nome: "Alfa 2", prezzo: 3 } }], personIds: [], companies: [] });
    expect(checkCustomFieldValue(f, [{ id: A, cells: { nome: "Alfa", prezzo: 4 } }], current)).toEqual({ ok: false, reason: "invalid_value" });
    // La vista non le mostra.
    expect(visibleCustomFieldValue(f, current)).toEqual([{ id: A, cells: { nome: "Alfa" } }]);
  });

  it("review della #219, S1: con `archivedFrom: null` (una bozza) le celle archiviate non si copiano", () => {
    const before = tableConfig();
    const [nome] = before.columns!;
    const after = checkCustomFieldConfig("table", { columns: [{ id: nome!.id, label: "Nome", type: "text" }] }, before, newId);
    const f = { type: "table" as const, config: (after as { config: CustomFieldConfig }).config };
    const current = [{ id: A, cells: { nome: "Alfa", prezzo: 3 } }];
    expect(checkCustomFieldValue(f, [{ id: A, cells: { nome: "Alfa 2" } }], current, { archivedFrom: null })).toEqual({ ok: true, value: [{ id: A, cells: { nome: "Alfa 2" } }], personIds: [], companies: [] });
    // Alla conferma si riprendono da un altro valore (il confermato), per id di riga.
    expect(checkCustomFieldValue(f, [{ id: A, cells: { nome: "Alfa 2" } }], [{ id: A, cells: {} }], { archivedFrom: current })).toEqual({
      ok: true,
      value: [{ id: A, cells: { nome: "Alfa 2", prezzo: 3 } }],
      personIds: [],
      companies: [],
    });
  });

  it("review della #219, S5: i 256 KB si contano in byte UTF-8, non in caratteri", () => {
    const f = field();
    // 500 × 300 «é» = 150 000 caratteri ma 300 000 byte.
    const rows = Array.from({ length: MAX_CUSTOM_TABLE_ROWS }, () => ({ cells: { nome: "é".repeat(300) } }));
    expect(checkCustomFieldValue(f, rows, null, { newId })).toEqual({ ok: false, reason: "invalid_value" });
  });

  it("500 righe e 256 KB al più", () => {
    const f = field();
    const rows = (k: number, text = "x") => Array.from({ length: k }, () => ({ cells: { nome: text } }));
    expect(checkCustomFieldValue(f, rows(MAX_CUSTOM_TABLE_ROWS), null, { newId }).ok).toBe(true);
    expect(checkCustomFieldValue(f, rows(MAX_CUSTOM_TABLE_ROWS + 1), null, { newId })).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(f, rows(MAX_CUSTOM_TABLE_ROWS, "x".repeat(500)), null, { newId })).toEqual({ ok: false, reason: "invalid_value" });
  });
});

describe("sul filo e nella storia", () => {
  it("la vista legge le righe in `rows`; una vista di prima (senza) le ha null", () => {
    const v = customFieldValueViewSchema.parse({ fieldId: F, key: "t", rows: [{ id: A, cells: { nome: "Alfa", prezzo: 2, tag: ["x"], vuota: null } }] });
    expect([v.value, v.rows]).toEqual([null, [{ id: A, cells: { nome: "Alfa", prezzo: 2, tag: ["x"], vuota: null } }]]);
    expect(customFieldValueViewSchema.parse({ fieldId: F, key: "t" }).rows).toBeNull();
  });

  it("la patch: esattamente uno fra value e rows; le righe nuove senza id", () => {
    const ok = (e: object) => setCustomFieldValuesBodySchema.safeParse({ values: [{ key: "t", ...e }] }).success;
    expect(ok({ rows: [{ cells: { nome: "Alfa" } }] })).toBe(true);
    expect(ok({ rows: null })).toBe(true);
    expect(ok({ value: null })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ value: "x", rows: [] })).toBe(false);
    // Le righe non sono un valore.
    expect(ok({ value: [{ cells: {} }] })).toBe(false);
  });

  it("entryContent: le righe per una tabella, il valore per gli altri", () => {
    expect(entryContent("table", { rows: [] })).toEqual({ ok: true, content: [] });
    expect(entryContent("table", { value: null })).toEqual({ ok: false });
    expect(entryContent("text", { rows: null })).toEqual({ ok: false });
    expect(entryContent("text", { value: "x" })).toEqual({ ok: true, content: "x" });
    expect(wireOf("table", [{ id: A, cells: {} }])).toEqual({ value: null, rows: [{ id: A, cells: {} }] });
    expect(wireOf("table", null)).toEqual({ value: null, rows: null });
    expect(wireOf("person", A)).toEqual({ value: A, rows: null });
  });

  it("la storia di una tabella porta i conteggi, non le righe (D6); gli altri tipi i valori", () => {
    expect(customFieldChangeValues("table", null, [{ id: A, cells: {} }])).toEqual({ fromRows: 0, toRows: 1 });
    expect(customFieldChangeValues("person", A, null)).toEqual({ from: A, to: null });
  });
});
