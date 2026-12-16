import { describe, expect, it } from "vitest";
import { canonicalCompanyRoles } from "../company-roles.js";
import { checkCustomFieldValue } from "./custom-field-values.js";
import { checkCustomFieldConfig, type CustomFieldConfig } from "./custom-fields.js";
import { createProjectClientBodySchema, projectClientSchema, updateProjectClientBodySchema } from "./project-clients.js";
import { filterCriteriaSchema, parseCriteria } from "./task-filter.js";
import { taskListQuerySchema } from "./task-view.js";

// Sviluppo prodotti, fetta 3 (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`):
// i ruoli delle aziende (D1, D4), il filtro per ruolo (D6), il tipo di campo
// `company` (D7) e le aziende NUOVE da verificare (D8), anche cella per cella.

const P = "7f1c2a1e-0000-4000-8000-0000000000a1";
const ACME = "7f1c2a1e-0000-4000-8000-00000000ac01";
const BETA = "7f1c2a1e-0000-4000-8000-00000000be02";
const ROW = "7f1c2a1e-0000-4000-8000-00000000a001";
let n = 0;
const newId = () => `7f1c2a1e-0000-4000-8000-0000000${String(++n).padStart(5, "0")}`;

describe("i ruoli delle aziende", () => {
  it("in ordine canonico e senza doppioni; vuoti o con un ruolo ignoto no", () => {
    expect(canonicalCompanyRoles(["partner", "client", "partner"])).toEqual(["client", "partner"]);
    expect(canonicalCompanyRoles(["supplier"])).toEqual(["supplier"]);
    expect(canonicalCompanyRoles([])).toBeNull();
    expect(canonicalCompanyRoles(["vendor"])).toBeNull();
  });

  it("un'azienda di un server di prima (senza `roles`) è un cliente", () => {
    const c = projectClientSchema.parse({ id: ACME, projectId: P, name: "Acme", rootFolderId: BETA, createdAt: "2026-12-15T10:00:00.000Z" });
    expect(c.roles).toEqual(["client"]);
  });

  it("creazione e PATCH: `roles` facoltativo; vuoti o ignoti passano lo schema (li rifiuta il server con `invalid_roles`)", () => {
    expect(createProjectClientBodySchema.parse({ name: "Acme" }).roles).toBeUndefined();
    expect(createProjectClientBodySchema.safeParse({ name: "Acme", roles: [] }).success).toBe(true);
    expect(createProjectClientBodySchema.safeParse({ name: "Acme", roles: ["vendor"] }).success).toBe(true);
    expect(updateProjectClientBodySchema.parse({ roles: ["supplier", "partner"] }).roles).toEqual(["supplier", "partner"]);
  });
});

describe("il filtro per ruolo (D6)", () => {
  it("nei criteri e nella query; un ruolo ignoto si scarta da fuori", () => {
    expect(filterCriteriaSchema.parse({ clientRoles: ["supplier"] }).clientRoles).toEqual(["supplier"]);
    expect(parseCriteria({ clientRoles: ["supplier", "vendor"] })).toEqual({ clientRoles: ["supplier"] });
    expect(taskListQuerySchema.parse({ clientRoles: "supplier,partner" }).clientRoles).toEqual(["supplier", "partner"]);
    expect(taskListQuerySchema.safeParse({ clientRoles: "vendor" }).success).toBe(false);
  });
});

describe("il campo `company`: la definizione (D7)", () => {
  it("solo la chiave `role`; senza, tutte le aziende; `null` la toglie, assente la lascia", () => {
    expect(checkCustomFieldConfig("company", {}, null, newId)).toEqual({ ok: true, config: {} });
    expect(checkCustomFieldConfig("company", { role: "supplier" }, null, newId)).toEqual({ ok: true, config: { role: "supplier" } });
    expect(checkCustomFieldConfig("company", {}, { role: "supplier" }, newId)).toEqual({ ok: true, config: { role: "supplier" } });
    expect(checkCustomFieldConfig("company", { role: null }, { role: "supplier" }, newId)).toEqual({ ok: true, config: {} });
    expect(checkCustomFieldConfig("company", { decimals: 2 }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
    expect(checkCustomFieldConfig("text", { role: "supplier" }, null, newId)).toEqual({ ok: false, reason: "invalid_config" });
  });

  it("anche come colonna di una tabella, col suo ruolo", () => {
    const r = checkCustomFieldConfig("table", { columns: [{ label: "Fornitore", type: "company", config: { role: "supplier" } }] }, null, newId);
    expect(r.ok && r.config.columns![0]).toMatchObject({ type: "company", config: { role: "supplier" } });
  });
});

describe("il campo `company`: i valori (D8)", () => {
  const field = { type: "company" as const, config: { role: "supplier" } as CustomFieldConfig };

  it("un id d'azienda NUOVO va verificato col ruolo del campo; quello che c'era no", () => {
    expect(checkCustomFieldValue(field, ACME, null)).toEqual({ ok: true, value: ACME, personIds: [], companies: [{ id: ACME, role: "supplier" }] });
    expect(checkCustomFieldValue(field, ACME, ACME)).toEqual({ ok: true, value: ACME, personIds: [], companies: [] });
    expect(checkCustomFieldValue({ type: "company", config: {} }, BETA, ACME)).toEqual({ ok: true, value: BETA, personIds: [], companies: [{ id: BETA, role: null }] });
  });

  it("un testo, un numero o un id che non ha la forma no", () => {
    expect(checkCustomFieldValue(field, "Acme", null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(field, 3, null)).toEqual({ ok: false, reason: "invalid_value" });
    expect(checkCustomFieldValue(field, "cl-acme", null, { isCompanyId: (id) => id.startsWith("cl-") })).toMatchObject({ ok: true, companies: [{ id: "cl-acme" }] });
  });

  it("in una tabella, cella per cella, col ruolo della SUA colonna; una già nella colonna no", () => {
    const cfg = checkCustomFieldConfig(
      "table",
      {
        columns: [
          { label: "Fornitore", type: "company", config: { role: "supplier" } },
          { label: "Partner", type: "company", config: { role: "partner" } },
        ],
      },
      null,
      newId,
    );
    if (!cfg.ok) throw new Error(cfg.reason);
    const table = { type: "table" as const, config: cfg.config };
    const r = checkCustomFieldValue(table, [{ cells: { fornitore: ACME, partner: ACME } }, { cells: { fornitore: BETA } }], null, { newId });
    expect(r.ok && r.companies).toEqual([
      { id: ACME, role: "supplier" },
      { id: ACME, role: "partner" },
      { id: BETA, role: "supplier" },
    ]);
    // Una riga nuova con un'azienda già nella colonna: niente da verificare.
    const current = r.ok ? r.value : null;
    const again = checkCustomFieldValue(table, [...(current as { id: string; cells: object }[]), { cells: { fornitore: ACME } }], current, { newId });
    expect(again.ok && again.companies).toEqual([]);
  });

  it("le celle di una colonna ARCHIVIATA restano e non si riverificano (regola della 1e)", () => {
    const first = checkCustomFieldConfig("table", { columns: [{ label: "Nome", type: "text" }, { label: "Fornitore", type: "company" }] }, null, newId);
    if (!first.ok) throw new Error(first.reason);
    const [nome] = first.config.columns!;
    // La colonna «Fornitore» si archivia (omessa).
    const second = checkCustomFieldConfig("table", { columns: [{ id: nome!.id, label: "Nome", type: "text" }] }, first.config, newId);
    if (!second.ok) throw new Error(second.reason);
    const current = [{ id: ROW, cells: { nome: "Alfa", fornitore: ACME } }];
    const r = checkCustomFieldValue({ type: "table", config: second.config }, [{ id: ROW, cells: { nome: "Alfa 2" } }], current);
    expect(r).toEqual({ ok: true, value: [{ id: ROW, cells: { nome: "Alfa 2", fornitore: ACME } }], personIds: [], companies: [] });
  });
});
