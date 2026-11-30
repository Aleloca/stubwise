import { describe, expect, it } from "vitest";
import { closureEvidenceCode, closureSchema, parseClosureEvidenceCode } from "./closures.js";

/**
 * La prova del backfill come CODICE (1 dic 2026): nel database un codice, mai
 * un testo in una lingua; il server ne ricava tipo e sha, il client traduce.
 */
describe("i codici della prova del backfill", () => {
  it("andata e ritorno per i tre tipi", () => {
    expect(closureEvidenceCode({ kind: "commit", sha: "4f9c2e1" })).toBe("commit:4f9c2e1");
    expect(closureEvidenceCode({ kind: "other_thread" })).toBe("other_thread");
    expect(closureEvidenceCode({ kind: "legacy_note" })).toBe("legacy_note");
    for (const e of [{ kind: "commit", sha: "4f9c2e1" }, { kind: "other_thread" }, { kind: "legacy_note" }] as const) {
      expect(parseClosureEvidenceCode(closureEvidenceCode(e))).toEqual(e);
    }
  });

  it("un codice ignoto o un testo di prima non è una prova nota: null", () => {
    expect(parseClosureEvidenceCode(null)).toBeNull();
    expect(parseClosureEvidenceCode("")).toBeNull();
    expect(parseClosureEvidenceCode("mail di un altro thread")).toBeNull();
    expect(parseClosureEvidenceCode("4f9c2e1")).toBeNull();
    expect(parseClosureEvidenceCode("commit:NON-HEX")).toBeNull();
  });

  it("una risposta senza i campi nuovi parsa: tipo e sha valgono null", () => {
    const parsed = closureSchema.parse({
      id: "6f1c2a4e-1b2c-4d3e-8f90-1a2b3c4d5e6f",
      projectId: "6f1c2a4e-1b2c-4d3e-8f90-1a2b3c4d5e60",
      target: { kind: "task", id: "6f1c2a4e-1b2c-4d3e-8f90-1a2b3c4d5e61", title: "x" },
      reason: { source: "backfill", evidence: "commit:4f9c2e1" },
      state: "suggested",
      createdAt: new Date().toISOString(),
    });
    expect(parsed.reason).toMatchObject({ evidence: "commit:4f9c2e1", evidenceKind: null, evidenceSha: null });
  });
});
