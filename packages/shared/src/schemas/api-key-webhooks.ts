import { z } from "zod";
import { dataEventTypeSchema, STORED_DATA_EVENT_TYPES } from "../data-events.js";

/**
 * I webhook delle chiavi API (fetta 3 di «API pubbliche», 7 dic 2026). Un
 * webhook appartiene a una chiave e lo gestisce chi gestisce la chiave. Il
 * segreto (`whsec_…`) esce UNA volta, nella risposta di creazione e di
 * rigenerazione: la vista porta solo `secretRotatedAt`.
 */

const refSchema = z.object({ id: z.uuid(), name: z.string() });

export const apiKeyWebhookViewSchema = z.object({
  id: z.uuid(),
  apiKeyId: z.uuid(),
  name: z.string(),
  url: z.string(),
  events: z.array(dataEventTypeSchema).default([]),
  enabled: z.boolean(),
  /** `failures`: spento dopo 24 ore di errori; `manual`: spento da qualcuno. */
  disabledReason: z.enum(["manual", "failures"]).nullable().default(null),
  consecutiveFailures: z.number().int().default(0),
  lastSuccessAt: z.iso.datetime().nullable().default(null),
  lastFailureAt: z.iso.datetime().nullable().default(null),
  secretRotatedAt: z.iso.datetime(),
  createdBy: refSchema.nullable().default(null),
  createdAt: z.iso.datetime(),
});
export type ApiKeyWebhookView = z.infer<typeof apiKeyWebhookViewSchema>;

export const apiKeyWebhookWithSecretSchema = apiKeyWebhookViewSchema.extend({ secret: z.string() });
export type ApiKeyWebhookWithSecret = z.infer<typeof apiKeyWebhookWithSecretSchema>;

export const apiKeyWebhookListSchema = z.object({ items: z.array(apiKeyWebhookViewSchema).default([]) });
export type ApiKeyWebhookList = z.infer<typeof apiKeyWebhookListSchema>;

const nameSchema = z.string().trim().min(1).max(80);
const urlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => /^https:\/\//i.test(u), "The URL must start with https://");
/** Gli eventi che un webhook sceglie: almeno uno, senza doppioni, mai il ping (lo manda la prova). */
const eventsSchema = z
  .array(z.enum(STORED_DATA_EVENT_TYPES as [string, ...string[]]))
  .min(1)
  .max(STORED_DATA_EVENT_TYPES.length)
  .refine((e) => new Set(e).size === e.length, "Duplicate events");

export const createApiKeyWebhookBodySchema = z.object({ name: nameSchema, url: urlSchema, events: eventsSchema });
export type CreateApiKeyWebhookInput = z.input<typeof createApiKeyWebhookBodySchema>;

/** Una patch. Cambiare `url` chiede la riconferma; `enabled: true` azzera i contatori. */
export const updateApiKeyWebhookBodySchema = z.object({
  name: nameSchema.optional(),
  url: urlSchema.optional(),
  events: eventsSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateApiKeyWebhookInput = z.input<typeof updateApiKeyWebhookBodySchema>;

export const apiKeyWebhookDeliverySchema = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  eventType: dataEventTypeSchema,
  projectId: z.uuid(),
  status: z.enum(["pending", "sent", "failed", "skipped"]),
  skipReason: z.enum(["not_visible", "gone", "webhook_disabled", "key_inactive"]).nullable().default(null),
  attempts: z.number().int(),
  nextAttemptAt: z.iso.datetime().nullable().default(null),
  lastStatusCode: z.number().int().nullable().default(null),
  /** Un codice breve (`timeout`, `blocked_address`, `http_500`…), mai il corpo della risposta. */
  lastError: z.string().nullable().default(null),
  durationMs: z.number().int().nullable().default(null),
  resendOf: z.uuid().nullable().default(null),
  createdAt: z.iso.datetime(),
  sentAt: z.iso.datetime().nullable().default(null),
});
export type ApiKeyWebhookDelivery = z.infer<typeof apiKeyWebhookDeliverySchema>;

export const apiKeyWebhookDeliveryListSchema = z.object({
  items: z.array(apiKeyWebhookDeliverySchema).default([]),
  nextCursor: z.string().nullable().default(null),
});
export type ApiKeyWebhookDeliveryList = z.infer<typeof apiKeyWebhookDeliveryListSchema>;

export const apiKeyWebhookDeliveryQuerySchema = z.object({
  status: z.enum(["pending", "sent", "failed", "skipped"]).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ApiKeyWebhookDeliveryQuery = z.input<typeof apiKeyWebhookDeliveryQuerySchema>;
