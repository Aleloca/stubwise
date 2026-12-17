import { describe, expect, it } from "vitest";
import { AUTOMATION_W42_AVAILABILITY } from "./availability.js";
import { CLAUDE_AUTOMATION_EXAMPLE, claudeAutomationGuide } from "./claudeGuide.js";
import { STUBWISE_TRIGGER_FIELDS } from "./triggerFields.js";
import { validateFlow } from "./validate.js";

describe("la guida ai flussi per Claude (area 10, F2)", () => {
  it("l'esempio è un flusso che il motore accetta, con la build dell'app", () => {
    expect(validateFlow(CLAUDE_AUTOMATION_EXAMPLE, { sources: [], canApprove: () => true, available: AUTOMATION_W42_AVAILABILITY })).toEqual([]);
  });

  it("gli eventi e i loro campi vengono dal motore (ogni campo di request_created c'è)", () => {
    const guide = claudeAutomationGuide();
    for (const f of STUBWISE_TRIGGER_FIELDS.request_created) expect(guide).toContain(f.key);
    expect(guide).toContain('"event":"request_created"');
    expect(guide).toContain("list_departments");
  });

  it("Sviluppo prodotti, fetta 4.1: «traguardo creato» coi suoi campi e i campi facoltativi di createTask", () => {
    const guide = claudeAutomationGuide();
    expect(guide).toContain("milestone_created: traguardo.nome");
    expect(guide).toContain("traguardo.data (date)");
    expect(guide).toContain("blockedByKeys");
    expect(guide).toContain('dueDate as { from: "<date field>" | "now", days }');
  });

  it("Sviluppo prodotti, fetta 4.2: i quattro passi nuovi, e il registro mai scritto da Claude", () => {
    const guide = claudeAutomationGuide();
    for (const kind of ["findTask", "askDecision", "recordDecision", "updateTask"]) expect(guide).toContain(`kind: "${kind}"`);
    expect(guide).toContain("decisione.risposta");
    expect(guide).toContain("never written by AI");
  });
});
