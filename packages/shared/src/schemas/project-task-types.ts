import { z } from "zod";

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
});
export type ProjectTaskType = z.infer<typeof projectTaskTypeSchema>;

export const projectTaskTypeListSchema = z.object({ items: z.array(projectTaskTypeSchema).default([]) });
export type ProjectTaskTypeList = z.infer<typeof projectTaskTypeListSchema>;

/** `archived=include`: anche gli archiviati. */
export const projectTaskTypeListQuerySchema = z.object({ archived: z.literal("include").optional() });

export const projectTaskTypeNameSchema = z.string().trim().min(1).max(80);

export const createProjectTaskTypeBodySchema = z.object({ name: projectTaskTypeNameSchema });
export type CreateProjectTaskTypeInput = z.input<typeof createProjectTaskTypeBodySchema>;

/** Una PATCH: i campi assenti restano. Oggi solo il nome; altri campi del tipo arriveranno qui. */
export const updateProjectTaskTypeBodySchema = z.object({ name: projectTaskTypeNameSchema.optional() });
export type UpdateProjectTaskTypeInput = z.input<typeof updateProjectTaskTypeBodySchema>;

/** Il nuovo ordine: ESATTAMENTE i tipi vivi del progetto. */
export const reorderProjectTaskTypesBodySchema = z.object({ ids: z.array(z.uuid()).max(500) });
export type ReorderProjectTaskTypesInput = z.input<typeof reorderProjectTaskTypesBodySchema>;
