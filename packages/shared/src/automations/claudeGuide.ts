import { AUTOMATION_W42_AVAILABILITY } from "./availability.js";
import { STUBWISE_TRIGGER_FIELDS } from "./triggerFields.js";
import type { AutomationFlow } from "./types.js";

/**
 * Area 10, F2 (S1): come è fatto un flusso, per Claude. Il contratto della
 * chat lo porta accanto alle firme delle azioni: senza, il modello inventa la
 * forma dell'inizio (il golden `chat-s1-automation` del 19 nov 2026 proponeva
 * `trigger: { kind: "support.request" }`). Gli eventi e i campi vengono dal
 * motore (`STUBWISE_TRIGGER_FIELDS`), l'esempio è un `AutomationFlow` tipato che
 * `claudeGuide.test.ts` fa validare al motore: la guida non diverge dai tipi.
 */

/** Il posto del reparto nell'esempio: Claude lo sostituisce con l'id da `list_departments`. */
export const CLAUDE_GUIDE_DEPARTMENT_PLACEHOLDER = "00000000-0000-4000-8000-000000000000";

export const CLAUDE_AUTOMATION_EXAMPLE: AutomationFlow = {
  titleTemplate: "Urgente: {{richiesta.titolo}}",
  trigger: {
    kind: "stubwise",
    event: "request_created",
    filter: {
      all: [
        { left: { ref: "richiesta.urgenza" }, op: "is", right: { value: "high" } },
        { left: { ref: "richiesta.dal_supporto" }, op: "is", right: { value: true } },
      ],
    },
  },
  steps: [
    {
      id: "s1",
      kind: "notify",
      who: { departmentId: CLAUDE_GUIDE_DEPARTMENT_PLACEHOLDER },
      text: "Richiesta urgente dal supporto: {{richiesta.codice}} — {{richiesta.titolo}}",
      approval: { mode: "auto" },
    },
  ],
};

/** Gli eventi di Stubwise che la build offre, coi loro campi (`chiave (tipo)`). */
function eventLines(): string[] {
  const offered = new Set(AUTOMATION_W42_AVAILABILITY.triggers);
  return Object.entries(STUBWISE_TRIGGER_FIELDS)
    .filter(([event]) => offered.has(`stubwise:${event}` as never))
    .map(([event, fields]) => `  - ${event}: ${fields.map((f) => `${f.key} (${f.type})`).join(", ")}`);
}

export function claudeAutomationGuide(): string {
  return [
    "AUTOMATION FLOWS (the `flow` of createAutomation and saveAutomationDraft)",
    "- A flow is { titleTemplate, trigger, steps }. titleTemplate names each run and may use {{field}}.",
    '- trigger: { kind: "manual" }, or { kind: "stubwise", event, filter? } with one of these events and the fields it gives:',
    ...eventLines(),
    '  Urgency is "low" | "medium" | "high"; dal_supporto is true when the request came from support.',
    '- filter and the `when` of a condition: { left: { ref: "<field>" }, op, right: { value } }, with op one of is, is_not, contains, empty, not_empty, gt, lt; combine with { all: [...] } or { any: [...] }.',
    "- steps, each with a unique id and approval: { mode: \"auto\" }:",
    '  - notify: { kind: "notify", who: { departmentId } | { personId } | { projectRole }, text }. The department id comes from list_departments, the person id from list_people.',
    '  - createTask: { kind: "createTask", title, description, assignee: null | { personId } | { departmentId } | { projectRole } | { claude: true }, dueInDays: null | number, project: { mode: "own" }, milestoneRef: null }. { claude: true } only with a taskTypeId of an analysis task type: Claude then researches the web and fills the type\'s fields as drafts for a person to confirm.',
    '    Optional on createTask: as (a name; later steps read <as>.id, <as>.codice, <as>.inizio, <as>.scadenza), taskTypeId, parentKey and blockedByKeys (fields holding a task id, like task.id or <as>.id), milestoneKey (like traguardo.id), clientId or clientKey, startDate and dueDate as { from: "<date field>" | "now", days } in calendar days, fields: [{ key, value }] for the task type\'s custom fields. Task type, a fixed company and field values only in a project automation on its own project.',
    '  - createRequest: { kind: "createRequest", title, description, project: { mode: "own" } }',
    '  - createMilestone: { kind: "createMilestone", name, dueInDays: null | number, project: { mode: "own" } }',
    '  - findTask: { kind: "findTask", milestoneKey: null | "<field with a milestone id>", taskTypeId: null | id, openOnly: true, as } finds the lowest-numbered task; later steps read <as>.trovata (boolean), <as>.id, <as>.codice. Project automations only.',
    '  - askDecision: { kind: "askDecision", taskKey: "<field with a task id>", who: { personId } | { personRef } | { projectRole }, question, options: [texts] } asks a person (never Claude) and the run waits, with no deadline; later steps read decisione.arrivata (false if withdrawn), decisione.risposta, decisione.da.',
    '  - recordDecision: { kind: "recordDecision", title, decision, context, consequences, taskKey: null | "<field>", decidedBy: null | { personRef: "decisione.da" } } writes the project decision log. Its texts never use fields written by a claude step: the log is never written by AI.',
    '  - updateTask: { kind: "updateTask", taskKey, statusId?, assignee?, startDate?, dueDate?, fields? }; what is left out stays as it is. assignee can be { claude: true } only for a task of an analysis task type (Claude starts the research). Project automations only.',
    '  - condition: { kind: "condition", when, then: [steps], else: [steps] }',
    "- Texts may use {{field}} of the trigger. Stubwise checks the flow before the card: if it answers with errors, fix the flow, do not guess.",
    `- Example, notify a department of urgent requests from support (put the real department id instead of ${CLAUDE_GUIDE_DEPARTMENT_PLACEHOLDER}):`,
    `  ${JSON.stringify(CLAUDE_AUTOMATION_EXAMPLE)}`,
  ].join("\n");
}
