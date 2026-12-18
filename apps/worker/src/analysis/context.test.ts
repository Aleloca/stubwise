import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readable } from "./context.js";

/**
 * Il contesto CHIUSO del lavoro di analisi (sviluppo prodotti, fetta 4b;
 * `docs/invariants/task-analysis.md`, punti 5 e 6): il peggio che una pagina
 * ostile può far uscire è quello che sta qui. Le tabelle lette sono un elenco
 * chiuso; una nuova va decisa, e scritta nell'invariante.
 */
const ALLOWED_TABLES = ["customFieldGroups", "customFields", "customFieldValues", "milestones", "projects", "projectTaskTypes", "tickets"];

describe("il contesto dell'analisi", () => {
  it("legge SOLO le tabelle dell'elenco chiuso", () => {
    const src = readFileSync(new URL("./context.ts", import.meta.url), "utf8");
    const imported = /import \{([^}]*)\} from "@stubwise\/db";/.exec(src)![1]!.split(",").map((s) => s.trim()).filter((s) => s && !s.startsWith("type "));
    expect(imported.sort()).toEqual([...ALLOWED_TABLES].sort());
    // Nessun'altra porta verso il database o verso altri moduli che leggono.
    expect(src).not.toMatch(/\bsql`|from "@stubwise\/notifications"|from "\.\.\/(?!\.\.)/);
  });

  it("persone e aziende escono mascherate, le scelte con l'etichetta, le tabelle cella per cella", () => {
    const OPT = "11111111-1111-4111-8111-111111111111";
    expect(readable({ key: "p", type: "person", config: {} }, "22222222-2222-4222-8222-222222222222")).toBe("(persona)");
    expect(readable({ key: "c", type: "company", config: {} }, "33333333-3333-4333-8333-333333333333")).toBe("(azienda)");
    expect(readable({ key: "s", type: "choice", config: { options: [{ id: OPT, label: "Acciaio", archived: false }] } }, OPT)).toBe("Acciaio");
    const table = readable(
      {
        key: "t",
        type: "table",
        config: {
          columns: [
            { id: "44444444-4444-4444-8444-444444444444", key: "nome", label: "Nome", type: "text", config: {}, archived: false },
            { id: "55555555-5555-4555-8555-555555555555", key: "chi", label: "Chi", type: "person", config: {}, archived: false },
          ],
        },
      },
      [{ id: "r1", cells: { nome: "Marca A", chi: "66666666-6666-4666-8666-666666666666" } }],
    );
    expect(table).toBe("Nome: Marca A; Chi: (persona)");
    expect(table).not.toContain("6666");
    expect(readable({ key: "x", type: "long_text", config: {} }, "a".repeat(5000))!.length).toBeLessThanOrEqual(2001);
    expect(readable({ key: "x", type: "text", config: {} }, null)).toBeNull();
  });
});
