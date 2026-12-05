import { and, eq, isNull } from "drizzle-orm";
import { backlogItems, projectClients, type Db } from "@stubwise/db";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Il cliente che una task nata da una richiesta EREDITA: quello della
 * richiesta se è ancora vivo, altrimenti nessuno (decisione del maintainer
 * del 5 dic 2026). Lo usano TUTTE le strade che convertono una richiesta
 * (`createTask` con `requestId`, `convertBacklogItem`): una regola sola.
 *
 * Modulo FOGLIA, solo il DB: `task-writes.ts` è raggiungibile dal catalogo
 * delle azioni di Claude, e `project-clients.ts` porta il Drive e lo storage
 * (`claude-actions-effects.test.ts`, «sul sorgente»).
 */
export async function inheritedClientOfRequest(db: Db | Tx, itemId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: projectClients.id })
    .from(backlogItems)
    .innerJoin(projectClients, and(eq(projectClients.id, backlogItems.clientId), eq(projectClients.projectId, backlogItems.projectId)))
    .where(and(eq(backlogItems.id, itemId), isNull(projectClients.archivedAt)));
  return row?.id ?? null;
}
