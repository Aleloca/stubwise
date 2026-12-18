import { z } from "zod";
import { customFieldGroupSchema } from "./custom-fields.js";
import { milestoneWithCountsSchema } from "./milestone.js";
import { projectDetailSchema } from "./project.js";
import { projectClientSchema } from "./project-clients.js";
import { projectTaskTypeSchema } from "./project-task-types.js";
import { decisionRequestViewSchema, projectStatusViewSchema, taskViewSchema } from "./task-view.js";

/**
 * La lettura in blocco di un progetto (Sviluppo prodotti, fetta 7, piano
 * `docs/plans/2026-12-18-sviluppo-prodotti-7-api-plan.md`):
 * `GET /api/projects/:projectId/bulk`. Per l'app esterna che si sincronizza in
 * pochi giri. Ogni sezione ha la forma della sua rotta singola; le sezioni
 * piccole escono solo sulla prima pagina (`first`, senza `cursor`), le task a
 * pagine per numero crescente. Ogni pagina è coerente in sé (una transazione
 * `REPEATABLE READ`); fra le pagine vale «webhook prima, poi lettura».
 * Le bozze dei campi escono solo come SEGNALE (P2): il contenuto sta in
 * `…/fields/drafts`.
 */

/** Il tetto delle richieste di decisione della prima pagina (le più recenti). */
export const PROJECT_BULK_DECISION_CAP = 2000;
/** Le task per pagina: di default e al massimo. */
export const PROJECT_BULK_TASKS_DEFAULT = 1000;
export const PROJECT_BULK_TASKS_MAX = 2000;

export const projectBulkQuerySchema = z.object({
  /** Opaco: lo dà `nextCursor` della pagina prima. Assente = la prima pagina. */
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(PROJECT_BULK_TASKS_MAX).optional(),
});
export type ProjectBulkQuery = z.infer<typeof projectBulkQuerySchema>;

export const projectBulkFirstSchema = z.object({
  project: projectDetailSchema,
  statuses: z.array(projectStatusViewSchema),
  /** Archiviati compresi: una task può portarne uno. */
  taskTypes: z.array(projectTaskTypeSchema),
  /** Archiviati compresi, coi campi. */
  fieldGroups: z.array(customFieldGroupSchema),
  /** Le aziende (`clients`/`clientId` dell'API), archiviate comprese; `contacts` solo a chi gestisce il progetto. */
  companies: z.array(projectClientSchema),
  milestones: z.array(milestoneWithCountsSchema),
  /** Le richieste di decisione delle task del progetto che chi legge vede, le più recenti prima, fino al tetto. */
  decisionRequests: z.object({ items: z.array(decisionRequestViewSchema), truncated: z.boolean() }),
});
export type ProjectBulkFirst = z.infer<typeof projectBulkFirstSchema>;

export const projectBulkSchema = z.object({
  /** L'istante della transazione della pagina (informativo). */
  asOf: z.iso.datetime(),
  /** Solo sulla prima pagina. */
  first: projectBulkFirstSchema.optional(),
  /** Le task che chi legge vede, per numero crescente dopo il cursore. */
  tasks: z.array(taskViewSchema),
  /** Il cursore della pagina dopo; null sull'ultima. */
  nextCursor: z.string().nullable(),
});
export type ProjectBulk = z.infer<typeof projectBulkSchema>;
