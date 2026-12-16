import { describe, expect, it } from "vitest";
import {
  checkCustomFieldConfig,
  createCustomFieldBodySchema,
  createCustomFieldGroupBodySchema,
  customFieldGroupSchema,
  customFieldKeyFrom,
  customFieldListSchema,
  customFieldSchema,
  reorderCustomFieldGroupsBodySchema,
  updateCustomFieldBodySchema,
} from "./custom-fields.js";

// Le definizioni dei campi personalizzati (Sviluppo prodotti, fetta 1b, 14 dic 2026): schemi,
// chiave proposta dall'etichetta, regole della configurazione.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const G = "7f1c2a1e-0000-4000-8000-0000000000c1";
const F = "7f1c2a1e-0000-4000-8000-0000000000c2";
const O1 = "7f1c2a1e-0000-4000-8000-0000000000d1";
const O2 = "7f1c2a1e-0000-4000-8000-0000000000d2";
const NOW = "2026-12-14T10:00:00.000Z";
let n = 0;
const newId = () => `7f1c2a1e-0000-4000-8000-00000000${String(++n).padStart(4, "0")}`;

describe("schemi dei campi personalizzati", () => {
  it("una vista di server di prima (senza campi facoltativi) si legge coi default", () => {
    expect(customFieldSchema.parse({ id: F, groupId: G, key: "k", label: "K", type: "text", position: 1, createdAt: NOW })).toMatchObject({
      required: false,
      config: {},
      archivedAt: null,
    });
    expect(customFieldGroupSchema.parse({ id: G, projectId: P, name: "Budget", appliesTo: "milestone", position: 1, createdAt: NOW })).toMatchObject({
      taskTypeId: null,
      fields: [],
    });
    expect(customFieldListSchema.parse({}).groups).toEqual([]);
  });

  it("il gruppo: taskTypeId va con task_type e solo con quello", () => {
    expect(createCustomFieldGroupBodySchema.safeParse({ name: "Budget", appliesTo: "task_type", taskTypeId: G }).success).toBe(true);
    expect(createCustomFieldGroupBodySchema.safeParse({ name: "Budget", appliesTo: "task_type" }).success).toBe(false);
    expect(createCustomFieldGroupBodySchema.safeParse({ name: "Prodotto", appliesTo: "milestone", taskTypeId: G }).success).toBe(false);
    expect(createCustomFieldGroupBodySchema.safeParse({ name: "  ", appliesTo: "milestone" }).success).toBe(false);
    expect(reorderCustomFieldGroupsBodySchema.safeParse({ appliesTo: "milestone", ids: [G] }).success).toBe(true);
  });

  it("il campo: i tipi ammessi (anche `company` dalla fetta 3 dello sviluppo prodotti), chiave nel formato; la PATCH non porta tipo né chiave", () => {
    expect(createCustomFieldBodySchema.safeParse({ groupId: G, label: "Prezzo", type: "currency" }).success).toBe(true);
    expect(createCustomFieldBodySchema.safeParse({ groupId: G, label: "Azienda", type: "company" }).success).toBe(true);
    expect(createCustomFieldBodySchema.safeParse({ groupId: G, label: "Azienda", type: "vendor" }).success).toBe(false);
    expect(createCustomFieldBodySchema.safeParse({ groupId: G, label: "X", type: "text", key: "Prezzo" }).success).toBe(false);
    expect(updateCustomFieldBodySchema.parse({ type: "number", key: "x" } as never)).toEqual({});
  });

  it("la chiave proposta dall'etichetta", () => {
    expect(customFieldKeyFrom("Prezzo di vendita (€)")).toBe("prezzo_di_vendita");
    expect(customFieldKeyFrom("Città / Più")).toBe("citta_piu");
    expect(customFieldKeyFrom("12 mesi")).toBe("f_12_mesi");
    expect(customFieldKeyFrom("€€€")).toBe("field");
    expect(customFieldKeyFrom("a".repeat(100))).toHaveLength(63);
  });
});

describe("checkCustomFieldConfig", () => {
  it("ogni tipo prende solo le sue chiavi, coi default", () => {
    expect(checkCustomFieldConfig("text", undefined, null, newId)).toEqual({ ok: true, config: {} });
    expect(checkCustomFieldConfig("text", { decimals: 2 }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    expect(checkCustomFieldConfig("number", {}, null, newId)).toEqual({ ok: true, config: { decimals: 0 } });
    expect(checkCustomFieldConfig("number", { decimals: 2 }, null, newId)).toEqual({ ok: true, config: { decimals: 2 } });
    expect(checkCustomFieldConfig("currency", {}, null, newId)).toEqual({ ok: true, config: { currency: "EUR" } });
    expect(checkCustomFieldConfig("currency", { options: [] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
  });

  it("le opzioni: le nuove prendono un id, le esistenti lo tengono, le omesse si archiviano; un id sconosciuto o archiviato è unknown_option", () => {
    const created = checkCustomFieldConfig("choice", { options: [{ label: "Procedere" }, { label: "Fermarsi" }] }, null, () => [O1, O2][n++ % 2]!);
    expect(created.ok && created.config.options!.map((o) => o.label)).toEqual(["Procedere", "Fermarsi"]);
    const current = { options: [{ id: O1, label: "Procedere", archived: false }, { id: O2, label: "Fermarsi", archived: false }] };
    const renamed = checkCustomFieldConfig("choice", { options: [{ id: O2, label: "Stop" }] }, current, newId);
    expect(renamed).toEqual({ ok: true, config: { options: [{ id: O2, label: "Stop", archived: false }, { id: O1, label: "Procedere", archived: true }] } });
    expect(checkCustomFieldConfig("choice", { options: [{ id: F, label: "X" }] }, current, newId)).toEqual({ ok: false, reason: "unknown_option" });
    const withArchived = { options: [{ id: O1, label: "Procedere", archived: true }] };
    expect(checkCustomFieldConfig("choice", { options: [{ id: O1, label: "Procedere" }] }, withArchived, newId)).toEqual({ ok: false, reason: "unknown_option" });
    expect(checkCustomFieldConfig("multi_choice", { options: [{ label: "A" }, { label: "a" }] }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    // Senza `options` nella PATCH restano quelle di prima.
    expect(checkCustomFieldConfig("choice", {}, current, newId)).toEqual({ ok: true, config: current });
  });

  it("il tetto: 200 opzioni vive, 1000 in tutto con le archiviate (review della #216)", () => {
    const archived = Array.from({ length: 800 }, (_, i) => ({ id: `7f1c2a1e-0000-4000-8000-${String(i).padStart(12, "0")}`, label: `A${i}`, archived: true }));
    const live = (k: number) => Array.from({ length: k }, (_, i) => ({ label: `L${i}` }));
    expect(checkCustomFieldConfig("choice", { options: live(200) }, { options: archived }, newId).ok).toBe(true);
    expect(checkCustomFieldConfig("choice", { options: live(201) }, { options: [] }, newId)).toEqual({ ok: false, reason: "invalid_config" });
    expect(checkCustomFieldConfig("choice", { options: live(200) }, { options: [...archived, { id: "7f1c2a1e-0000-4000-8000-999999999999", label: "X", archived: true }] }, newId)).toEqual({
      ok: false,
      reason: "invalid_config",
    });
  });
});
