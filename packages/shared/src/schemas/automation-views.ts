import { z } from "zod";
import type { AutomationFlow, RunLogEntry } from "../automations/types.js";
import type { SimulationContext, SimulationEffectPreview } from "../automations/views.js";
import { opaque } from "./opaque.js";

/**
 * Gli schemi di risposta delle Automations (fetta 2 di «API pubbliche», Task 5
 * e 6): la stessa forma dei tipi di `automations/views.ts` e `types.ts`, con
 * un test di parità dei tipi (`automation-views.test.ts`). Le strutture del
 * MOTORE restano opache (Scelta 4 del piano): il flusso (`AutomationFlow`),
 * il registro di un'esecuzione (`RunLog`) e il contesto della prova
 * (`SimulationContext`): nella spec `x-stubwise-opaque`, la regola di
 * compatibilità non ne copre la forma interna.
 *
 * Id e date restano `z.string()` (una risposta più severa del servizio
 * farebbe un 500); gli oggetti liberi (`event`, `vars`, l'anteprima) sono
 * `Record<string, unknown>` come nei tipi.
 */

const record = () => z.record(z.string(), z.unknown());

export const runStatusSchema = z.enum([
  "running",
  "waiting_approval",
  "waiting_event",
  "waiting_project",
  "suspended",
  "done",
  "failed",
  "cancelled",
]);

export const flowIssueSchema = z.object({
  path: z.string(),
  code: z.enum([
    "incomplete",
    "unknown_ref",
    "type_mismatch",
    "approver_cant_see",
    "department_cant_see",
    "source_disconnected",
    "limit",
    "not_available",
    "untrusted_target",
    // Sviluppo prodotti, fetta 4.1 (D8): un id di un progetto solo (tipo, azienda, campi) fuori dal progetto dell'automazione.
    "project_only",
    // Sviluppo prodotti, fetta 4.1 (review B7): il nome dei dati di un passo non va.
    "bad_name",
    // Sviluppo prodotti, fetta 4.2 (D11): «registra decisione» cita un dato di Claude.
    "claude_in_decision",
  ]),
  message: z.string(),
});

export const automationVersionSchema = z.object({
  n: z.number(),
  flow: opaque<AutomationFlow>("AutomationFlow"),
  publishedAt: z.string().nullable(),
  publishedById: z.string().nullable(),
  savedAt: z.string().nullable().optional(),
  savedById: z.string().nullable().optional(),
  rev: z.number().nullable().optional(),
  testedRev: z.number().nullable().optional(),
});

export const automationWebhookLimitsSchema = z.object({
  perMinute: z.number().nullable(),
  perDay: z.number().nullable(),
  defaultPerMinute: z.number(),
  defaultPerDay: z.number(),
  maxPerMinute: z.number(),
  maxPerDay: z.number(),
  effective: z.object({ perMinute: z.number(), perDay: z.number() }),
});

export const automationSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string(),
  projectId: z.string().nullable(),
  ownerId: z.string().nullable(),
  status: z.enum(["draft", "active", "paused"]),
  versions: z.array(automationVersionSchema),
  createdAt: z.string(),
  createdById: z.string().nullable().optional(),
  pausedById: z.string().nullable().optional(),
  pausedAt: z.string().nullable().optional(),
  pausedReason: z.enum(["manual", "owner_lost_permission", "mailbox_lost"]).nullable().optional(),
  mailbox: z.string().nullable().optional(),
  mailboxAccountId: z.string().nullable().optional(),
  createdVia: z.literal("claude").optional(),
  webhookLimits: automationWebhookLimitsSchema.optional(),
});

export const automationRowSchema = automationSchema.extend({
  permissions: z.object({ manage: z.boolean() }),
  openRuns: z.number(),
  waitingRuns: z.number(),
  lastRunAt: z.string().nullable(),
  hasDraft: z.boolean(),
  configErrorCount: z.number(),
  liveErrorCount: z.number(),
});

/**
 * L'attesa del passo di Claude. `byName` è null quando la maschera delle
 * persone (`registerPersonMask`, A11 r.1414) nasconde chi ha messo in pausa la
 * coda: l'id diventa `hidden-N` e il nome null (review della #195, A). Il tipo
 * `AiBlock` di shared dice `string`: è la forma prima della maschera.
 */
const aiBlockSchema = z.union([
  z.object({ reason: z.literal("monthly_budget") }),
  z.object({ reason: z.literal("queue_paused"), byId: z.string(), byName: z.string().nullable(), since: z.string() }),
]);

export const automationRunSchema = z.object({
  id: z.string(),
  automationId: z.string(),
  n: z.number(),
  version: z.number(),
  title: z.string(),
  status: runStatusSchema,
  event: record(),
  vars: record(),
  cursor: z.string().nullable(),
  waitingUntil: z.string().nullable(),
  pending: z.object({ approverIds: z.array(z.string()), preview: record() }).nullable(),
  log: opaque<RunLogEntry[]>("RunLog"),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  error: z.string().nullable(),
  projectIds: z.array(z.string()),
  loops: z.record(z.string(), z.array(z.unknown())).optional(),
  projects: z.record(z.string(), z.string()).optional(),
  parentRunId: z.string().nullable().optional(),
  detailsPruned: z.boolean().optional(),
  eventUntrusted: z.boolean().optional(),
  mailHidden: z.boolean().optional(),
  origin: z.enum(["manual", "source", "stubwise", "schedule", "automation"]).optional(),
  suspendedFrom: z.enum(["running", "waiting_approval", "waiting_event", "waiting_project"]).optional(),
  aiWaiting: aiBlockSchema.nullable().optional(),
  aiWaitingCode: z.string().nullable().optional(),
});

export const automationRunRowSchema = automationRunSchema.extend({
  detailsPruned: z.boolean().optional(),
  code: z.string(),
  automationCode: z.string(),
  automationName: z.string(),
  automationProjectId: z.string().nullable(),
  round: z.number().optional(),
});

/**
 * Task 6: un'esecuzione intera. Il flusso della versione e l'anteprima del
 * passo da approvare (`SimulationEffectPreview`, la stessa della prova) sono
 * strutture del motore: opache.
 */
export const automationRunDetailSchema = automationRunRowSchema.extend({
  flow: opaque<AutomationFlow>("AutomationFlow"),
  deciders: z.array(z.string()),
  ownerId: z.string().nullable(),
  permissions: z.object({
    manage: z.boolean(),
    approve: z.boolean(),
    chooseProject: z.boolean(),
    rememberClient: z.boolean().optional(),
  }),
  parent: z.object({ id: z.string(), code: z.string() }).nullable(),
  children: z.array(z.object({ id: z.string(), code: z.string(), status: runStatusSchema })),
  pendingEffect: opaque<SimulationEffectPreview>("SimulationEffectPreview").nullable(),
  inputQueued: z.boolean().optional(),
});

/** `GET /api/automation-runs`: una pagina di esecuzioni e il cursore della prossima. */
export const automationRunListSchema = z.object({ items: z.array(automationRunRowSchema), nextCursor: z.string().nullable() });

export const automationDetailSchema = z.object({
  automation: automationRowSchema,
  configErrors: z.array(flowIssueSchema),
  liveErrors: z.array(flowIssueSchema),
  runs: z.array(automationRunRowSchema),
});

export const automationRowListSchema = z.object({ items: z.array(automationRowSchema) });

/** `POST /api/automations/:code/check`: gli errori del flusso, come lo salverebbe la bozza. */
export const flowCheckSchema = z.object({ issues: z.array(flowIssueSchema) });

export const simulationExampleSchema = z.object({
  label: z.string(),
  code: z.string().nullable(),
  at: z.string().nullable(),
  event: record(),
});

export const simulationExamplesViewSchema = z.object({
  items: z.array(simulationExampleSchema),
  context: opaque<SimulationContext>("SimulationContext"),
  written: z.object({ passes: record().nullable(), fails: record().nullable() }).optional(),
});

export const automationTestEstimateSchema = z.object({
  claudeSteps: z.number(),
  estimateUsd: z.number().nullable(),
  model: z.string(),
  upperBound: z.boolean().optional(),
});

/**
 * `POST /api/automations/:code/test/claude`: la risposta di Claude al passo
 * provato (i suoi campi liberi restano: `looseObject`), più `costUsd`, il
 * costo del passo (null se non si sa).
 */
export const automationTestClaudeResponseSchema = z.looseObject({
  outcome: z.string().optional(),
  fields: record().optional(),
  reason: z.string(),
  truncated: z.array(z.string()).optional(),
  costUsd: z.number().nullable(),
});

export const simulationPersonSchema = z.object({
  id: z.string(),
  name: z.string(),
  departmentIds: z.array(z.string()),
  isClaude: z.boolean(),
  deactivated: z.boolean(),
  defaultDepartmentId: z.string().nullable(),
});

export const simulationContextProjectSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  gone: z.boolean(),
  seenBy: z.array(z.string()),
  ownerCan: z.object({ createTask: z.boolean(), createMilestone: z.boolean(), createRequest: z.boolean(), startRuns: z.boolean().optional() }),
  analysisTaskTypeIds: z.array(z.string()).optional(),
  roleHolders: z.record(z.string(), z.array(z.string())),
  departmentMembers: z.record(z.string(), z.array(z.string())),
  milestoneNames: z.array(z.string()).optional(),
});

export const simulationClientProjectSchema = z.object({
  project: simulationContextProjectSchema.nullable(),
  people: z.array(simulationPersonSchema),
});

export const projectAutomationRunSchema = z.object({
  id: z.string(),
  n: z.number(),
  code: z.string(),
  title: z.string(),
  status: runStatusSchema,
  startedAt: z.string(),
  automationCode: z.string(),
  automationName: z.string(),
  linkable: z.boolean(),
});

export const projectAutomationsViewSchema = z.object({
  show: z.boolean(),
  canCreate: z.boolean(),
  automations: z.array(automationRowSchema),
  runs: z.array(projectAutomationRunSchema),
  general: z.array(
    z.object({ id: z.string(), code: z.string(), name: z.string(), lastActedAt: z.string(), runCount: z.number() }),
  ),
});

export const automationOriginSchema = z.union([
  z.object({ visible: z.literal(false) }),
  z.object({ visible: z.literal(true), code: z.string(), name: z.string(), n: z.number(), entry: z.string().nullable() }),
]);
