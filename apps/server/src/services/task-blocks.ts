import { isBlockedByOpen, projects, tickets, type Db } from "@stubwise/db";
import { BlockedByOpenError } from "@stubwise/notifications";
// La verifica preventiva e il suo errore stanno nel package (fetta 4.2 dello sviluppo prodotti): li usa anche il worker.
export { assertNotBlocked, BlockedByOpenError } from "@stubwise/notifications";
import { and, eq, sql } from "drizzle-orm";
import { visibleTasksCondition, type TaskViewer } from "./task-view.js";

/**
 * Il blocco vero sul server (Sviluppo prodotti, fetta 2, piano
 * `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`, invariante
 * `docs/invariants/task-blocks.md`). L'AUTORITÀ è il trigger
 * `tickets_open_blocker` (0270); qui la verifica PREVENTIVA degli scrittori
 * delle persone, per un 409 `blocked_by_open` pulito, e il messaggio, che
 * nomina il bloccante solo a chi lo vede (D8).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Un errore del blocco: quello tipato della verifica, o quello del trigger (SW409). */
export function asBlocked(error: unknown, ticketId: string | null = null): BlockedByOpenError | null {
  if (error instanceof BlockedByOpenError) return error;
  if (isBlockedByOpen(error)) {
    const e = error as { detail?: string; cause?: { detail?: string } };
    const detail = e.cause?.detail ?? e.detail ?? null;
    return new BlockedByOpenError(ticketId ?? "", detail && /^[0-9a-f-]{36}$/i.test(detail) ? detail : null);
  }
  return null;
}

/** Il codice del bloccante (`ACQ-12`) se chi guarda lo vede, altrimenti null (D8). */
export async function visibleBlockerCode(db: Db, viewer: TaskViewer, blockerId: string | null): Promise<string | null> {
  if (!blockerId) return null;
  const visible = await visibleTasksCondition(db, viewer);
  const [row] = await db
    .select({ code: sql<string>`${projects.code} || '-' || ${tickets.number}` })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(and(eq(tickets.id, blockerId), ...(visible ? [visible] : [])));
  return row?.code ?? null;
}

/** Il messaggio del 409 (D8): col codice solo se chi agisce vede il bloccante. */
export function blockedMessage(code: string | null): string {
  return code ? `Blocked by ${code}, which is still open` : "Blocked by a task that is still open";
}
