import { describe, expect, it } from "vitest";
import { milestoneSchema, milestoneWithCountsSchema } from "./milestone.js";

// Sviluppo prodotti, fetta 1d (D7): `customFields` è additivo. MCP e mobile leggono già i
// traguardi; un server di prima (o un rollback) non lo manda.
const old = {
  id: "8d0f4b8e-6a0f-4a51-9d6e-3f2f8d8f1a01",
  projectId: "8d0f4b8e-6a0f-4a51-9d6e-3f2f8d8f1a02",
  name: "Lancio",
  description: null,
  dueDate: null,
  status: "open",
  closedAt: null,
  createdAt: "2026-12-14T09:00:00.000Z",
};

describe("traguardo: campi personalizzati", () => {
  it("un traguardo senza `customFields` si legge, con l'elenco vuoto", () => {
    expect(milestoneSchema.parse(old).customFields).toEqual([]);
    expect(milestoneWithCountsSchema.parse({ ...old, counts: { total: 0, completed: 0, byStatus: {} } }).customFields).toEqual([]);
  });

  it("con i valori, il segnale della bozza e i suoi default", () => {
    const parsed = milestoneSchema.parse({ ...old, customFields: [{ fieldId: old.id, key: "budget", value: 12000 }] });
    expect(parsed.customFields).toEqual([{ fieldId: old.id, key: "budget", value: 12000, rows: null, updatedAt: null, updatedById: null, draft: null }]);
  });
});
