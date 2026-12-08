import { z } from "zod";

/**
 * Le chiavi API (fetta 1 di «API pubbliche», 7 dic 2026; design
 * `docs/plans/2026-12-07-api-pubbliche-design.md`). Una chiave (`stw_key_…`)
 * non è di nessuno: ha dietro un utente di servizio, un perimetro di progetti
 * (alcuni o «tutti», anche futuri), un ruolo di progetto e un ruolo d'istanza
 * separato. Il segreto esce UNA volta, nella risposta di creazione o di
 * rigenerazione (`apiKeyCreatedSchema`): la vista non lo porta mai.
 */

export const API_KEY_RATE_LIMIT_DEFAULT = 600;
export const API_KEY_RATE_LIMIT_MAX = 6000;
/** Il ruolo d'istanza di sistema, vuoto, delle chiavi senza permessi d'istanza (0259). */
export const API_KEY_BASE_ROLE_PRESET = "api_key_base";

const refSchema = z.object({ id: z.uuid(), name: z.string() });

export const apiKeyViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  allProjects: z.boolean(),
  /** Solo i progetti del perimetro che chi guarda vede; gli altri sono contati in `hiddenProjectCount`. */
  projects: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })).default([]),
  hiddenProjectCount: z.number().int().min(0).default(0),
  /** Null solo per una chiave revocata il cui ruolo è stato poi eliminato. */
  projectRole: refSchema.nullable(),
  /** Null = nessun permesso d'istanza. */
  instanceRole: refSchema.nullable().default(null),
  rateLimitPerMinute: z.number().int(),
  expiresAt: z.iso.datetime().nullable().default(null),
  lastUsedAt: z.iso.datetime().nullable().default(null),
  revokedAt: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
  createdBy: refSchema.nullable().default(null),
  /** L'utente di servizio: è l'attore delle voci che la chiave scrive. */
  serviceUserId: z.uuid(),
  /** Lo calcola il server (`canManageApiKey`): la stessa regola della creazione su TUTTO il perimetro. */
  canManage: z.boolean().default(false),
});
export type ApiKeyView = z.infer<typeof apiKeyViewSchema>;

export const apiKeyListSchema = z.object({ items: z.array(apiKeyViewSchema).default([]) });
export type ApiKeyList = z.infer<typeof apiKeyListSchema>;

/** `revoked=include`: anche le revocate. */
export const apiKeyListQuerySchema = z.object({ revoked: z.literal("include").optional() });

const nameSchema = z.string().trim().min(1).max(80);
const rateLimitSchema = z.number().int().min(1).max(API_KEY_RATE_LIMIT_MAX);

export const createApiKeyBodySchema = z.object({
  name: nameSchema,
  allProjects: z.boolean(),
  /** Vuoto con `allProjects`; altrimenti almeno uno (400 `empty_perimeter`). */
  projectIds: z.array(z.uuid()).max(200).default([]),
  /** Un ruolo di scope `project`. */
  projectRoleId: z.uuid(),
  /** Un ruolo di scope `instance` senza `instance.full_admin`; null = nessuno. */
  instanceRoleId: z.uuid().nullable().default(null),
  rateLimitPerMinute: rateLimitSchema.default(API_KEY_RATE_LIMIT_DEFAULT),
  expiresAt: z.iso.datetime().nullable().default(null),
});
export type CreateApiKeyInput = z.input<typeof createApiKeyBodySchema>;
export type CreateApiKeyBody = z.output<typeof createApiKeyBodySchema>;

/** Una patch: i campi assenti restano com'erano. */
export const updateApiKeyBodySchema = z.object({
  name: nameSchema.optional(),
  allProjects: z.boolean().optional(),
  projectIds: z.array(z.uuid()).max(200).optional(),
  projectRoleId: z.uuid().optional(),
  instanceRoleId: z.uuid().nullable().optional(),
  rateLimitPerMinute: rateLimitSchema.optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
});
export type UpdateApiKeyInput = z.input<typeof updateApiKeyBodySchema>;

/** Creare e rigenerare: la chiave e il segreto, che non si vedrà più. */
export const apiKeyCreatedSchema = z.object({ key: apiKeyViewSchema, token: z.string() });
export type ApiKeyCreated = z.infer<typeof apiKeyCreatedSchema>;
