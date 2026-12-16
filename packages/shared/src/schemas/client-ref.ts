import { z } from "zod";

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
  /**
   * I ruoli dell'azienda (Sviluppo prodotti, fetta 3), in ordine canonico. Additivo: un server di
   * prima ha solo clienti. Stringhe, come `projectClientSchema` (review della
   * #221): un ruolo che chi legge non conosce resta com'è, e chi mostra filtra
   * i noti (`PROJECT_COMPANY_ROLES`).
   */
  roles: z.array(z.string()).default(["client"]),
});
export type ClientRef = z.infer<typeof clientRefSchema>;
