import { z } from "zod";

/**
 * Il tipo di task del progetto su una task (Sviluppo prodotti, fetta 1a, 14 dic 2026): un
 * sottotipo dell'«attività», solo con `type = 'task'`. Foglia: nessun import
 * da altri schemi (`load-isolated.test.ts`), come `client-ref.ts`.
 */
export const taskTypeRefSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Archiviato: resta sulle task che già lo avevano, con l'etichetta «archiviato». */
  archived: z.boolean().default(false),
});
export type TaskTypeRef = z.infer<typeof taskTypeRefSchema>;
