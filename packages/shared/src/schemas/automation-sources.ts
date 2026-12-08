import { z } from "zod";
import type { DataField } from "../automations/types.js";

/**
 * Gli schemi di risposta delle sorgenti delle automazioni e della tabella
 * cliente → progetto (fetta 2 di «API pubbliche», Task 7): la stessa forma
 * dei tipi di `automations/views.ts`, con la parità dei tipi
 * (`automation-sources.test.ts`). Gli eventi d'esempio e il corpo di un evento
 * arrivato sono liberi (`Record<string, unknown>`, `unknown`) come nei tipi.
 */

const fieldTypeSchema = z.enum(["text", "number", "date", "email", "person", "list", "file", "boolean"]);

/**
 * Un dato degli eventi; un elenco porta i campi dei suoi elementi (ricorsivo).
 * L'`id` serve alla spec OpenAPI: la definizione di un ciclo senza nome
 * (`schema0`) fastify-type-provider-zod non la scrive da nessuna parte, mentre
 * uno schema con `id` finisce in `components.schemas` (`jsonSchemaTransformObject`
 * in `apps/server/src/app.ts`) e il `$ref` si risolve.
 */
export const dataFieldSchema: z.ZodType<DataField> = z
  .lazy(() =>
    z.object({
      key: z.string(),
      label: z.string(),
      type: fieldTypeSchema,
      of: z.array(dataFieldSchema).optional(),
    }),
  )
  .meta({ id: "DataField" });

export const automationSourceViewSchema = z.object({
  id: z.string(),
  kind: z.enum(["audin", "hubspot", "webhook"]),
  name: z.string(),
  status: z.enum(["connected", "expired", "disconnected"]),
  connectedById: z.string(),
  sampleEvents: z.array(z.record(z.string(), z.unknown())),
  fields: z.array(dataFieldSchema),
  address: z.string().optional(),
  connectedAt: z.string().optional(),
  reconnectedById: z.string().nullable().optional(),
  reconnectedAt: z.string().nullable().optional(),
  expiredAt: z.string().nullable().optional(),
  permissions: z.object({ manage: z.boolean() }),
  usedBy: z.object({ code: z.string(), name: z.string() }).nullable().optional(),
  usedByHidden: z.boolean().optional(),
});

export const automationSourceEventSchema = z.object({
  id: z.string(),
  receivedAt: z.string(),
  status: z.enum(["accepted", "duplicate", "rejected"]),
  reason: z.string().nullable(),
  // Il corpo com'è arrivato da fuori: libero, opaco nell'API pubblica.
  payload: z.unknown().meta({ "x-stubwise-opaque": "WebhookEventPayload" }),
});

export const webhookExamplePreviewSchema = z.object({
  error: z.string().nullable(),
  fields: z.array(dataFieldSchema),
  missing: z.array(z.object({ key: z.string(), label: z.string(), usedBy: z.array(z.string()) })),
});

export const clientSuggestionSchema = z.object({ clientKey: z.string(), clientName: z.string() });

export const clientLinkViewSchema = z.object({
  clientKey: z.string(),
  clientName: z.string(),
  projectId: z.string(),
  addedById: z.string().optional(),
  addedAt: z.string().optional(),
  projectVisible: z.boolean(),
});

export const automationSourceListSchema = z.object({ items: z.array(automationSourceViewSchema) });
export const automationSourceEventListSchema = z.object({ items: z.array(automationSourceEventSchema) });
export const clientLinkListSchema = z.object({ items: z.array(clientLinkViewSchema) });
export const clientSuggestionListSchema = z.object({ items: z.array(clientSuggestionSchema) });
