import { z } from "zod";
import { CLIENT_CONTACT_KINDS } from "../client-contact.js";

/**
 * I clienti di un progetto (fetta 2 di clienti e cartelle del Drive, 4 dic
 * 2026; design `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md`).
 * NON sono il committente del progetto (`projects.client_name`): nessun
 * legame. La sezione si gestisce con `project.settings.manage`; l'elenco lo
 * legge ogni membro, ma i CONTATTI (email e domini, dati di persone esterne
 * al team) solo chi gestisce: per gli altri `contacts` è null.
 */

export const clientContactKindSchema = z.enum(CLIENT_CONTACT_KINDS);

export const projectClientContactSchema = z.object({
  id: z.uuid(),
  kind: clientContactKindSchema,
  /** Normalizzato (`normalizeClientContact`). */
  value: z.string(),
});
export type ProjectClientContact = z.infer<typeof projectClientContactSchema>;

export const projectClientSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  responsibleUserId: z.uuid().nullable().default(null),
  /** La cartella del cliente nel Drive, sotto «Clienti». */
  rootFolderId: z.uuid(),
  archivedAt: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
  /** Null a chi non ha `project.settings.manage`. */
  contacts: z.array(projectClientContactSchema).nullable().default(null),
});
export type ProjectClient = z.infer<typeof projectClientSchema>;

export const projectClientListSchema = z.object({ items: z.array(projectClientSchema).default([]) });
export type ProjectClientList = z.infer<typeof projectClientListSchema>;

/** `archived=include`: anche gli archiviati. */
export const projectClientListQuerySchema = z.object({ archived: z.literal("include").optional() });

export const projectClientNameSchema = z.string().trim().min(1).max(120);

/** Il valore lo normalizza (e lo rifiuta) il server con `normalizeClientContact`. */
export const addProjectClientContactBodySchema = z.object({
  kind: clientContactKindSchema,
  value: z.string().max(320),
});
export type AddProjectClientContactInput = z.input<typeof addProjectClientContactBodySchema>;

export const createProjectClientBodySchema = z.object({
  name: projectClientNameSchema,
  responsibleUserId: z.uuid().nullable().optional(),
  contacts: z.array(addProjectClientContactBodySchema).max(50).optional(),
});
export type CreateProjectClientInput = z.input<typeof createProjectClientBodySchema>;

export const updateProjectClientBodySchema = z.object({
  name: projectClientNameSchema.optional(),
  responsibleUserId: z.uuid().nullable().optional(),
});
export type UpdateProjectClientInput = z.input<typeof updateProjectClientBodySchema>;
