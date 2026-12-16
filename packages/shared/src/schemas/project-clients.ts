import { z } from "zod";
import { CLIENT_CONTACT_KINDS } from "../client-contact.js";
import { PROJECT_COMPANY_ROLES } from "../company-roles.js";

/**
 * I clienti di un progetto (fetta 2 di clienti e cartelle del Drive, 4 dic
 * 2026; design `docs/plans/2026-12-04-clienti-e-cartelle-drive-design.md`).
 * NON sono il committente del progetto (`projects.client_name`): nessun
 * legame. La sezione si gestisce con `project.settings.manage`; l'elenco lo
 * legge ogni membro, ma i CONTATTI (email e domini, dati di persone esterne
 * al team) solo chi gestisce: per gli altri `contacts` è null.
 */

export const clientContactKindSchema = z.enum(CLIENT_CONTACT_KINDS);

/** Il ruolo di un'azienda del progetto (Sviluppo prodotti, fetta 3, D1). */
export const projectCompanyRoleSchema = z.enum(PROJECT_COMPANY_ROLES);
/**
 * L'insieme dei ruoli in scrittura: un elenco qualunque. La regola (almeno uno,
 * solo ruoli noti, senza doppioni) la applica il server con `canonicalCompanyRoles`
 * e risponde 400 `invalid_roles` (review della #221, D2: un errore solo, non
 * anche quello di validazione); il server lo rimette in ordine canonico.
 */
export const projectCompanyRolesInputSchema = z.array(z.string());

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
  /** La cartella dell'azienda nel Drive, sotto la radice del suo primo ruolo («Clienti», «Fornitori», «Partner»). */
  rootFolderId: z.uuid(),
  /**
   * I ruoli (Sviluppo prodotti, fetta 3), in ordine canonico. Additivo: un server di prima ha solo
   * clienti, quindi il default dice il vero. Stringhe, non l'enum (review della
   * #221, D12): un client più vecchio deve poter tenere un ruolo che non conosce
   * e rimandarlo intatto (`readerSchema` lo trasformerebbe in `__unknown__`).
   * I ruoli noti sono `PROJECT_COMPANY_ROLES`.
   */
  roles: z.array(z.string()).default(["client"]),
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
  /** Assente = `["client"]`, come prima della fetta 3 dello sviluppo prodotti. */
  roles: projectCompanyRolesInputSchema.optional(),
  contacts: z.array(addProjectClientContactBodySchema).max(50).optional(),
});
export type CreateProjectClientInput = z.input<typeof createProjectClientBodySchema>;

export const updateProjectClientBodySchema = z.object({
  name: projectClientNameSchema.optional(),
  responsibleUserId: z.uuid().nullable().optional(),
  /** L'insieme intero, non vuoto (Sviluppo prodotti, fetta 3, D4). Cambiarlo non sposta la cartella. */
  roles: projectCompanyRolesInputSchema.optional(),
});
export type UpdateProjectClientInput = z.input<typeof updateProjectClientBodySchema>;
