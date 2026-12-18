import { describe, expect, it } from "vitest";
import type { AnalysisContext } from "./context.js";
import { buildAnalysisPrompt } from "./prompt.js";

/** Il prompt del lavoro di analisi (sviluppo prodotti, fetta 4b). */
const ctx: AnalysisContext = {
  ticketId: "t",
  projectId: "p",
  taskTypeId: "tt",
  milestoneId: null,
  code: "PRJ-1",
  title: "Analisi",
  description: "Borracce",
  projectName: "Progetto",
  typeName: "Analisi di mercato",
  instructions: "Tre concorrenti",
  fields: [
    {
      key: "concorrenti",
      label: "Concorrenti",
      type: "table",
      config: { columns: [{ id: "c1", key: "nome", label: "Nome", type: "text", config: {}, archived: false }] },
      confirmed: "Nome: Marca A",
    },
    { key: "responsabile", label: "Responsabile", type: "person", config: {}, confirmed: null },
  ],
  milestoneValues: [],
};

describe("buildAnalysisPrompt", () => {
  it("review A6: per una tabella chiede la tabella COMPLETA (le righe confermate che tiene più le nuove)", () => {
    const prompt = buildAnalysisPrompt(ctx, "it", "n0nce");
    expect(prompt).toMatch(/COMPLETE table — the confirmed rows you keep plus the new ones/);
    expect(prompt).toContain("confirmed value (already decided by a person");
  });

  it("i dati e le istruzioni stanno nei blocchi col nonce; persone e aziende non sono fra i campi", () => {
    const prompt = buildAnalysisPrompt(ctx, "it", "n0nce");
    expect(prompt).toContain("<<task-data-n0nce>>");
    expect(prompt).toContain("<<end-project-instructions-n0nce>>");
    expect(prompt).toContain("Not for you: responsabile");
    expect(prompt).not.toMatch(/- key: responsabile/);
  });
});
