import { describe, expect, it } from "vitest";
import { projectTaskTypeSchema, updateProjectTaskTypeBodySchema } from "./schemas/project-task-types.js";
import { customFieldDraftMetaSchema } from "./schemas/custom-field-values.js";
import { ANALYSIS_LIMITS, filterAnalysisOutput, oneLine, parseAnalysisOutput, plainUntrusted, sourceDomains, type AnalysisFieldDef } from "./task-analysis.js";

const OPT_A = "11111111-1111-4111-8111-111111111111";
const OPT_B = "22222222-2222-4222-8222-222222222222";
const COL_NAME = "33333333-3333-4333-8333-333333333333";
const COL_PRICE = "44444444-4444-4444-8444-444444444444";
const COL_COMPANY = "55555555-5555-4555-8555-555555555555";

const DEFS: AnalysisFieldDef[] = [
  { key: "prezzo_medio", type: "currency", config: { currency: "EUR" } },
  { key: "ricerche_mese", type: "number", config: { decimals: 0 } },
  { key: "formato", type: "choice", config: { options: [{ id: OPT_A, label: "Bottiglia", archived: false }, { id: OPT_B, label: "Borraccia", archived: false }] } },
  { key: "sito", type: "link", config: {} },
  { key: "responsabile", type: "person", config: {} },
  { key: "fornitore", type: "company", config: {} },
  {
    key: "concorrenti",
    type: "table",
    config: {
      columns: [
        { id: COL_NAME, key: "nome", label: "Nome", type: "text", config: {}, archived: false },
        { id: COL_PRICE, key: "prezzo", label: "Prezzo", type: "currency", config: { currency: "EUR" }, archived: false },
        { id: COL_COMPANY, key: "azienda", label: "Azienda", type: "company", config: {}, archived: false },
      ],
    },
  },
];
const SRC = [{ url: "https://shop.example/a", title: "Negozio" }];

describe("filterAnalysisOutput (fetta 4b)", () => {
  it("un dato con la fonte diventa una bozza, col fornitore «web»", () => {
    const r = filterAnalysisOutput(DEFS, { fields: [{ key: "prezzo_medio", value: 24.9, sources: SRC }], summary: "ok" });
    expect(r.dropped).toEqual([]);
    expect(r.drafts).toEqual([{ key: "prezzo_medio", value: 24.9, meta: { sources: SRC, estimate: false, note: null, provider: "web" } }]);
  });

  it("una stima senza fonte passa con la nota, e senza nota no", () => {
    const r = filterAnalysisOutput(DEFS, {
      fields: [
        { key: "ricerche_mese", value: 1200, estimate: true, note: "Dal volume delle recensioni" },
        { key: "prezzo_medio", value: 10, estimate: true },
      ],
    });
    expect(r.drafts.map((d) => d.key)).toEqual(["ricerche_mese"]);
    expect(r.drafts[0]!.meta).toMatchObject({ estimate: true, note: "Dal volume delle recensioni", sources: [] });
    expect(r.dropped).toEqual([{ key: "prezzo_medio", reason: "missing_note" }]);
  });

  it("scarta col motivo: chiave fuori dal gruppo, persona, azienda, ripetuta, senza fonte, valore sbagliato, vuoto", () => {
    const r = filterAnalysisOutput(DEFS, {
      fields: [
        { key: "budget_segreto", value: 1, sources: SRC },
        { key: "responsabile", value: "66666666-6666-4666-8666-666666666666", sources: SRC },
        { key: "fornitore", value: "77777777-7777-4777-8777-777777777777", sources: SRC },
        { key: "sito", value: "https://a.example", sources: SRC },
        { key: "sito", value: "https://b.example", sources: SRC },
        { key: "prezzo_medio", value: 10 },
        { key: "ricerche_mese", value: "tante", sources: SRC },
        { key: "formato", value: "Ciotola", sources: SRC },
        { key: "concorrenti", rows: [], sources: SRC },
      ],
    });
    expect(r.drafts.map((d) => d.key)).toEqual(["sito"]);
    expect(r.dropped).toEqual([
      { key: "budget_segreto", reason: "unknown_key" },
      { key: "responsabile", reason: "not_allowed_type" },
      { key: "fornitore", reason: "not_allowed_type" },
      { key: "sito", reason: "duplicate_key" },
      { key: "prezzo_medio", reason: "missing_source" },
      { key: "ricerche_mese", reason: "invalid_value" },
      { key: "formato", reason: "unknown_option" },
      { key: "concorrenti", reason: "empty" },
    ]);
  });

  it("una scelta si accetta per id o per etichetta, e diventa l'id", () => {
    const r = filterAnalysisOutput(DEFS, { fields: [{ key: "formato", value: "borraccia", sources: SRC }] });
    expect(r.drafts[0]!.value).toBe(OPT_B);
  });

  it("una tabella: le celle delle colonne azienda si tolgono, un id dato dal modello si ignora", () => {
    const r = filterAnalysisOutput(DEFS, {
      fields: [{ key: "concorrenti", rows: [{ id: "forgiato", cells: { nome: "Marca A", prezzo: 19.5, azienda: "88888888-8888-4888-8888-888888888888" } }], sources: SRC }],
    });
    expect(r.dropped).toEqual([]);
    expect(r.drafts[0]!.rows).toEqual([{ cells: { nome: "Marca A", prezzo: 19.5 } }]);
  });

  it("le fonti: solo http(s), al più 20, titoli troncati; nessuna valida = senza fonte", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ url: `https://s${i}.example/`, title: "t".repeat(500) }));
    const r = filterAnalysisOutput(DEFS, {
      fields: [
        { key: "prezzo_medio", value: 3, sources: many },
        { key: "sito", value: "https://x.example", sources: [{ url: "javascript:alert(1)" }, { url: "file:///etc/passwd" }, { url: 42 }] },
      ],
    });
    expect(r.drafts[0]!.meta.sources).toHaveLength(ANALYSIS_LIMITS.sourcesPerField);
    expect(r.drafts[0]!.meta.sources[0]!.title).toHaveLength(ANALYSIS_LIMITS.sourceTitle);
    expect(r.dropped).toEqual([{ key: "sito", reason: "missing_source" }]);
  });

  it("i tetti: sintesi e nota troncate, oltre 100 campi scartati", () => {
    const r = filterAnalysisOutput(DEFS, {
      fields: [{ key: "ricerche_mese", value: 5, estimate: true, note: "n".repeat(5000) }, ...Array.from({ length: 120 }, () => ({ key: "x", value: 1 }))],
      summary: "s".repeat(9000),
    });
    expect(r.summary).toHaveLength(ANALYSIS_LIMITS.summary);
    expect(r.drafts[0]!.meta.note).toHaveLength(ANALYSIS_LIMITS.note);
    expect(r.dropped).toHaveLength(120);
  });
});

describe("parseAnalysisOutput", () => {
  it("legge l'ultimo blocco json, o il testo intero; altrimenti null", () => {
    expect(parseAnalysisOutput('prima ```json\n{"fields":[]}\n``` poi ```json\n{"fields":[{"key":"a"}],"summary":"s"}\n```')?.fields).toEqual([{ key: "a" }]);
    expect(parseAnalysisOutput('{"fields":[],"summary":"x"}')?.summary).toBe("x");
    expect(parseAnalysisOutput("nessun json qui")).toBeNull();
    expect(parseAnalysisOutput('{"fields": "non un array"}')).toBeNull();
  });
});

describe("plainUntrusted e sourceDomains", () => {
  it("rende inerte markdown, link e caratteri di controllo", () => {
    const out = plainUntrusted("**Clicca** [qui](https://evil.example/?d=1) ![x](http://a.example/p.png) www.b.example\u202e\u0007 # titolo");
    expect(out).not.toMatch(/https?:\/\//);
    expect(out).not.toContain("www.");
    expect(out).not.toContain("\u202e");
    expect(out).not.toContain("\u0007");
    expect(out).toContain("\\*\\*Clicca\\*\\*");
    expect(out).toContain("\\[qui\\]");
    expect(out).toContain("https[:]//evil.example");
  });

  it("tronca col segno «…»", () => {
    expect(plainUntrusted("abcdef", 3)).toBe("abc…");
  });

  it("i domini senza «www.», deduplicati, e niente per un non-URL", () => {
    expect(sourceDomains(["https://www.shop.example/a?x=1", "https://shop.example/b", "http://prezzi.example", "non un url"])).toEqual(["shop.example", "prezzi.example"]);
  });
});

describe("schemi additivi (fetta 4b)", () => {
  it("un tipo di task di un server di prima, senza i campi di Claude, si legge coi default", () => {
    const parsed = projectTaskTypeSchema.parse({ id: OPT_A, projectId: OPT_B, name: "Analisi", position: 0, createdAt: "2026-12-18T10:00:00.000Z" });
    expect(parsed).toMatchObject({ claudeWork: "code", claudeInstructions: null, reviewer: null });
  });

  it("la PATCH: tutto facoltativo, chi rivede è una persona o un ruolo, le istruzioni hanno un tetto", () => {
    expect(updateProjectTaskTypeBodySchema.safeParse({}).success).toBe(true);
    expect(updateProjectTaskTypeBodySchema.safeParse({ claudeWork: "analysis", reviewer: { role: "project_lead" } }).success).toBe(true);
    expect(updateProjectTaskTypeBodySchema.safeParse({ reviewer: { personId: OPT_A } }).success).toBe(true);
    expect(updateProjectTaskTypeBodySchema.safeParse({ claudeWork: "docs" }).success).toBe(false);
    expect(updateProjectTaskTypeBodySchema.safeParse({ claudeInstructions: "a".repeat(4001) }).success).toBe(false);
  });

  it("il meta di una bozza di prima, senza fornitore, si legge con null", () => {
    expect(customFieldDraftMetaSchema.parse({ sources: [], estimate: false, note: null }).provider).toBeNull();
  });
});

describe("review della 4b, A6", () => {
  it("una voce con una chiave che non è una stringa si scarta da sola; le altre restano", () => {
    const out = parseAnalysisOutput(JSON.stringify({ fields: [{ key: 42, value: 1 }, { key: "prezzo_medio", value: 9.9, sources: SRC }] }));
    expect(out).not.toBeNull();
    const r = filterAnalysisOutput(DEFS, out!);
    expect(r.drafts.map((d) => d.key)).toEqual(["prezzo_medio"]);
    expect(r.dropped).toEqual([{ key: "(chiave non valida)", reason: "unknown_key" }]);
  });

  it("oneLine: niente a capo né caratteri di controllo nel log", () => {
    expect(oneLine("chiave\nfinta\r\u0007[stubwise] ok\u2028x")).toBe("chiave finta [stubwise] ok x");
    expect(oneLine("a".repeat(300), 10)).toBe(`${"a".repeat(10)}…`);
  });
});
