import { z } from "zod";

/**
 * Gli schemi di risposta dei rilasci e delle PR (fetta 2 di «API pubbliche»,
 * Task 3): la stessa forma dei tipi di `releases/views.ts`, che il server già
 * restituisce e l'api-client già importa. Un test di parità dei tipi li tiene
 * uguali (`release-views.test.ts`): un campo aggiunto al tipo e non qui
 * sparirebbe dalla risposta (il serializzatore filtra).
 *
 * Gli id e le date restano `z.string()`: la risposta non si valida più
 * stretta di quanto il servizio prometta (uno schema più severo farebbe un
 * 500 in produzione).
 */

export const releaseStatusSchema = z.object({
  kind: z.enum(["running", "succeeded", "failed", "not_in_production", "in_production", "unavailable", "unknown"]),
  since: z.string().nullable(),
  reason: z.enum(["no_production_env", "no_server", "no_server_for_repository"]).optional(),
});

export const releaseRunSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["running", "success", "failed"]),
  url: z.string().nullable(),
  failedStep: z.string().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});

const releasePermissionsSchema = z.object({ fix: z.boolean(), startFix: z.boolean().optional() });

export const releaseRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  projectId: z.string(),
  repositoryId: z.string(),
  repositoryName: z.string(),
  repositoryFullName: z.string().optional(),
  prNumber: z.number().nullable(),
  prUrl: z.string(),
  title: z.string(),
  mergeSha: z.string(),
  mergedAt: z.string(),
  mergedById: z.string().nullable(),
  mergedGitName: z.string().nullable(),
  viaStubwise: z.boolean(),
  status: releaseStatusSchema,
  fixTask: z
    .object({ id: z.string(), code: z.string(), title: z.string().optional(), open: z.boolean().optional() })
    .nullable(),
  permissions: releasePermissionsSchema.optional(),
  waitsOnViewer: z.boolean().optional(),
  origin: z.enum(["pr", "push"]).optional(),
  fromSha: z.string().nullable().optional(),
  rewritten: z.boolean().optional(),
  open: z.boolean().optional(),
  hasNote: z.boolean().optional(),
  noteSignificant: z.boolean().nullable().optional(),
});

export const releaseNoteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  significant: z.boolean(),
  links: z.array(z.object({ slug: z.string(), title: z.string() })),
  writtenAt: z.string(),
});

export const releaseDetailSchema = releaseRowSchema.extend({
  runs: z.array(releaseRunSchema),
  releaseNotes: z.string().nullable(),
  seenInProductionAt: z.string().nullable(),
  permissions: releasePermissionsSchema,
  relatedTaskCode: z.string().nullable().optional(),
  fixBlock: z.object({ reason: z.literal("monthly_budget") }).nullable().optional(),
  productionServer: z
    .object({ serverId: z.string(), serverName: z.string(), reportedSha: z.string().nullable() })
    .nullable()
    .optional(),
  note: releaseNoteSchema.nullable().optional(),
});

export const releaseFixResultSchema = z.object({
  taskId: z.string(),
  taskCode: z.string(),
  existing: z.boolean(),
  noteAdded: z.boolean(),
  started: z.boolean(),
});

export const openPrStateSchema = z.object({
  state: z.enum([
    "analyzing",
    "clean",
    "issues",
    "correcting",
    "corrected",
    "discarded",
    "capped",
    "analysis_only",
    "analysis_off",
    "not_fixable",
  ]),
  notFixable: z
    .enum(["fork", "protected", "default_branch", "release_branch", "target_branch", "other_task_branch"])
    .optional(),
  autoRound: z.number(),
  canAutoCorrect: z.boolean(),
});

const analysisOnlyMarkSchema = z.object({ byId: z.string().nullable(), at: z.string() });

export const openPullSchema = z.object({
  projectId: z.string().optional(),
  projectCode: z.string().optional(),
  origin: z.enum(["stubwise", "external"]),
  ticketId: z.string(),
  ticketNumber: z.number(),
  ticketTitle: z.string(),
  repositoryId: z.string(),
  repositoryName: z.string(),
  branch: z.string(),
  baseBranch: z.string().nullable(),
  prUrl: z.string(),
  prNumber: z.number().nullable(),
  headSha: z.string().nullable(),
  createdAt: z.string(),
  checks: z.object({
    status: z.string(),
    checks: z.array(z.object({ name: z.string(), status: z.string() })),
    headSha: z.string().optional(),
  }),
  deployedOn: z.array(z.string()),
  analysis: z.object({ verdict: z.string().nullable(), summary: z.string().nullable(), stale: z.boolean() }),
  corrections: z.object({ count: z.number(), lastStatus: z.string().nullable() }),
  cap: z.number(),
  analysisOnly: analysisOnlyMarkSchema.nullable(),
  prState: openPrStateSchema.optional(),
  ready: z.boolean().optional(),
  fromFork: z.boolean().nullable().optional(),
  mergeable: z.boolean().nullable().optional(),
  colleaguePrs: z.enum(["analyze_and_fix", "analyze_only", "off"]).optional(),
  issues: z.array(z.object({ title: z.string(), file: z.string().nullable() })).optional(),
  correctionHistory: z
    .array(
      z.object({
        id: z.string(),
        trigger: z.enum(["auto", "person"]),
        byId: z.string().nullable(),
        state: z.enum(["running", "pushed", "discarded", "stopped"]),
        commitSha: z.string().nullable(),
        why: z.string().nullable(),
        at: z.string(),
      }),
    )
    .optional(),
  onStaging: z.boolean().optional(),
  repositoryFullName: z.string().optional(),
  releaseNotes: z.string().nullable().optional(),
  permissions: z.object({ analysisOnly: z.boolean(), requestCorrection: z.boolean(), editReleaseNotes: z.boolean() }),
});

export const prReleaseNotesSchema = z.object({
  repositoryId: z.string(),
  prNumber: z.number(),
  body: z.string().nullable(),
  updatedById: z.string().nullable(),
  updatedAt: z.string().nullable(),
  draft: z.object({ text: z.string(), sources: z.array(z.string()) }),
  commitsRead: z.boolean(),
  canEdit: z.boolean(),
});

/** «Solo analisi» su una PR: il segno nuovo (null = tolto). */
export const prAnalysisOnlyResultSchema = z.object({ analysisOnly: analysisOnlyMarkSchema.nullable() });

export const releaseRowListSchema = z.object({ items: z.array(releaseRowSchema) });
export const openPullListSchema = z.object({ items: z.array(openPullSchema) });
