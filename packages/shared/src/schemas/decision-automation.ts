import { z } from "zod";

/**
 * L'automazione che ha chiesto una decisione o scritto una voce del registro
 * (sviluppo prodotti, fetta 4.2, D10–D11): «chiesta dall'automazione
 * `AUD-A1 #3`», «registrata dall'automazione…». Si DERIVA a lettura
 * (`decision_requests.automation_run_id`, `project_decisions.source_ref`),
 * mai scritto nell'evento: vale anche per le card di prima. Una foglia, come
 * `base-enums.ts`: la usano `task-view.ts`, `project.ts` e `notification.ts`.
 *
 * Additivo: `.nullable().optional()` dove compare (un server più vecchio non
 * la manda; null = non da un'automazione, o un'esecuzione che non c'è più).
 */
export const decisionAutomationSchema = z.object({
  automationId: z.uuid(),
  /** Il codice dell'automazione (`AUD-A1`). */
  code: z.string(),
  /** Il numero dell'esecuzione (`#3`). */
  runNumber: z.number().int(),
});
export type DecisionAutomation = z.infer<typeof decisionAutomationSchema>;
