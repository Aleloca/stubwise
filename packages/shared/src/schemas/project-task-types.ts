import { z } from "zod";
import { ANALYSIS_LIMITS, CLAUDE_WORK_KINDS } from "../task-analysis.js";

/** Chi rivede (fetta 4b, P1): una persona, o un ruolo del progetto (la chiave del preset o l'id del ruolo). */
export const taskTypeReviewerSchema = z.union([z.object({ personId: z.uuid() }), z.object({ role: z.string().min(1).max(100) })]);
export type TaskTypeReviewer = z.infer<typeof taskTypeReviewerSchema>;

/** Le impostazioni di Claude di un tipo in INGRESSO (POST e PATCH): facoltative, gli assenti restano. */
const claudeSettingsInput = {
  claudeWork: z.enum(CLAUDE_WORK_KINDS).optional(),
  claudeInstructions: z.string().trim().max(ANALYSIS_LIMITS.instructions).nullable().optional(),
  reviewer: taskTypeReviewerSchema.nullable().optional(),
};

/**
 * I tipi di task di un progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026; piano
 * `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`). Un tipo è un sottotipo
 * dell'«attività» (`type = 'task'`). L'elenco lo legge ogni membro; si
 * gestiscono con `project.settings.manage`. Si archiviano, non si eliminano,
 * e (come i clienti) non si riattivano.
 */
export const projectTaskTypeSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  /** L'ordine nel progetto (crescente). */
  position: z.number().int(),
  archivedAt: z.iso.datetime().nullable().default(null),
  /** Quante task portano il tipo (anche chiuse). */
  taskCount: z.number().int().default(0),
  createdAt: z.iso.datetime(),
  /** Sviluppo prodotti, fetta 4b: la strada del lavoro di Claude su una task di questo tipo. */
  claudeWork: z.enum(CLAUDE_WORK_KINDS).default("code"),
  /** Le istruzioni per Claude (cosa cercare, quanti concorrenti, quali campi); null = nessuna. */
  claudeInstructions: z.string().nullable().default(null),
  /** Chi rivede dopo un'analisi: una persona o un ruolo del progetto; null = chi ha assegnato Claude. */
  reviewer: taskTypeReviewerSchema.nullable().default(null),
});
export type ProjectTaskType = z.infer<typeof projectTaskTypeSchema>;

export const projectTaskTypeListSchema = z.object({ items: z.array(projectTaskTypeSchema).default([]) });
export type ProjectTaskTypeList = z.infer<typeof projectTaskTypeListSchema>;

/** `archived=include`: anche gli archiviati. */
export const projectTaskTypeListQuerySchema = z.object({ archived: z.literal("include").optional() });

export const projectTaskTypeNameSchema = z.string().trim().min(1).max(80);

export const createProjectTaskTypeBodySchema = z.object({ name: projectTaskTypeNameSchema, ...claudeSettingsInput });
export type CreateProjectTaskTypeInput = z.input<typeof createProjectTaskTypeBodySchema>;

/** Una PATCH: i campi assenti restano. Oggi solo il nome; altri campi del tipo arriveranno qui. */
/**
 * La modifica di un tipo (PATCH): il nome e, dalla fetta 4b, le impostazioni di
 * Claude — la strada del lavoro (`claudeWork`: codice o analisi dal web), le
 * istruzioni per Claude, chi rivede (una persona o un ruolo che può confermare,
 * `invalid_reviewer` altrimenti). Tutto facoltativo: gli assenti restano.
 */
export const updateProjectTaskTypeBodySchema = z.object({ name: projectTaskTypeNameSchema.optional(), ...claudeSettingsInput });
export type UpdateProjectTaskTypeInput = z.input<typeof updateProjectTaskTypeBodySchema>;

/** Il nuovo ordine: ESATTAMENTE i tipi vivi del progetto. */
export const reorderProjectTaskTypesBodySchema = z.object({ ids: z.array(z.uuid()).max(500) });
export type ReorderProjectTaskTypesInput = z.input<typeof reorderProjectTaskTypesBodySchema>;
