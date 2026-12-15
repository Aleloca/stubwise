import { z } from "zod";
import { PROJECT_COMPANY_ROLES } from "../company-roles.js";

/**
 * Il cliente di progetto su una task o una richiesta (fetta 2 di clienti e
 * cartelle del Drive, 4 dic 2026): solo interno, etichetta e filtro. Foglia:
 * nessun import da altri schemi (`load-isolated.test.ts`), perché lo leggono
 * sia `task-view.ts` sia `project-request.ts`.
 */
export const clientRefSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Archiviato: resta sulle voci che già lo avevano, con l'etichetta «archiviato». */
  archived: z.boolean().default(false),
  /** I ruoli dell'azienda (Wilco 3), in ordine canonico. Additivo: un server di prima ha solo clienti. */
  roles: z.array(z.enum(PROJECT_COMPANY_ROLES)).default(["client"]),
});
export type ClientRef = z.infer<typeof clientRefSchema>;
