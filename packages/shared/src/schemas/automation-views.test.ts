import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { Automation, AutomationRun } from "../automations/types.js";
import type {
  AutomationDetail,
  AutomationOrigin,
  AutomationRow,
  AutomationRunDetail,
  AutomationRunRow,
  AutomationTestClaudeResult,
  AutomationTestEstimate,
  ProjectAutomationsView,
  SimulationClientProject,
  SimulationExamplesView,
} from "../automations/views.js";
import type { FlowIssue } from "../automations/validate.js";
import {
  automationDetailSchema,
  automationOriginSchema,
  automationRowSchema,
  automationRunDetailSchema,
  automationRunListSchema,
  automationRunRowSchema,
  automationRunSchema,
  automationSchema,
  automationTestClaudeResponseSchema,
  automationTestEstimateSchema,
  flowIssueSchema,
  projectAutomationsViewSchema,
  simulationClientProjectSchema,
  simulationExamplesViewSchema,
} from "./automation-views.js";

// Fetta 2 di «API pubbliche», Task 5: gli schemi delle Automations sono la
// STESSA forma dei tipi che il server restituisce (tsc: un campo dimenticato
// sparirebbe dalla risposta). Le parti del motore sono opache.

/**
 * Come il server le SERVE: la maschera delle persone può rendere null il nome
 * di chi ha messo in pausa la coda (`aiWaiting.byName`, review della #195, A).
 */
type ServedAiBlock = { reason: "monthly_budget" } | { reason: "queue_paused"; byId: string; byName: string | null; since: string };
type Simplify<T> = { [K in keyof T]: T[K] };
type Served<T> = Simplify<Omit<T, "aiWaiting"> & { aiWaiting?: ServedAiBlock | null }>;

describe("schemi delle Automations ≡ i tipi del servizio", () => {
  it("automazione, riga, dettaglio, esecuzione, problemi del flusso", () => {
    expectTypeOf<z.output<typeof automationSchema>>().toEqualTypeOf<Automation>();
    expectTypeOf<z.output<typeof automationRowSchema>>().toEqualTypeOf<AutomationRow>();
    expectTypeOf<z.output<typeof automationDetailSchema>>().toEqualTypeOf<Simplify<Omit<AutomationDetail, "runs"> & { runs: Served<AutomationRunRow>[] }>>();
    expectTypeOf<z.output<typeof automationRunSchema>>().toEqualTypeOf<Served<AutomationRun>>();
    expectTypeOf<z.output<typeof automationRunRowSchema>>().toEqualTypeOf<Served<AutomationRunRow>>();
    expectTypeOf<z.output<typeof flowIssueSchema>>().toEqualTypeOf<FlowIssue>();
  });

  it("Task 6: il dettaglio e l'elenco delle esecuzioni", () => {
    expectTypeOf<z.output<typeof automationRunDetailSchema>>().toEqualTypeOf<Served<AutomationRunDetail>>();
    expectTypeOf<z.output<typeof automationRunListSchema>>().toEqualTypeOf<{ items: Served<AutomationRunRow>[]; nextCursor: string | null }>();
    const json = JSON.stringify(z.toJSONSchema(automationRunDetailSchema, { unrepresentable: "any" }));
    expect(json).toContain('"x-stubwise-opaque":"SimulationEffectPreview"');
  });

  it("la prova, la sezione del progetto, l'origine", () => {
    expectTypeOf<z.output<typeof simulationExamplesViewSchema>>().toEqualTypeOf<SimulationExamplesView>();
    expectTypeOf<z.output<typeof automationTestEstimateSchema>>().toEqualTypeOf<AutomationTestEstimate>();
    expectTypeOf<z.output<typeof simulationClientProjectSchema>>().toEqualTypeOf<SimulationClientProject>();
    expectTypeOf<z.output<typeof projectAutomationsViewSchema>>().toEqualTypeOf<ProjectAutomationsView>();
    expectTypeOf<z.output<typeof automationOriginSchema>>().toEqualTypeOf<AutomationOrigin>();
    // Il passo di Claude: i campi del tipo, più il costo; il resto della risposta di Claude resta.
    expectTypeOf<z.output<typeof automationTestClaudeResponseSchema>>().toMatchTypeOf<AutomationTestClaudeResult & { costUsd: number | null }>();
  });

  it("il flusso e il registro sono opachi nella spec", () => {
    const json = JSON.stringify(z.toJSONSchema(automationDetailSchema, { unrepresentable: "any" }));
    expect(json).toContain('"x-stubwise-opaque":"AutomationFlow"');
    expect(json).toContain('"x-stubwise-opaque":"RunLog"');
  });

  it("la risposta di Claude tiene i suoi campi liberi", () => {
    expect(automationTestClaudeResponseSchema.parse({ reason: "ok", costUsd: null, extra: 1 })).toEqual({ reason: "ok", costUsd: null, extra: 1 });
  });
});
