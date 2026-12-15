import { sql } from "drizzle-orm";
import type { Db } from "./client.js";

/**
 * Il BLOCCO VERO delle task (Wilco 2, 15 dic 2026, piano
 * `docs/plans/2026-12-15-wilco-2-inizio-blocco-plan.md`, invariante
 * `docs/invariants/task-blocks.md`). L'autorità è il trigger
 * `tickets_open_blocker` (0270): una task con un bloccante aperto, suo o di un
 * antenato, non entra in una famiglia `active` o `closed` da un'altra famiglia;
 * alza `SW409`. Qui:
 * - `openBlockerOf`: il primo bloccante aperto (e l'antenato da cui eredita);
 * - `isBlockedByOpen`: l'errore del trigger, per un 409 pulito;
 * - `allowBlockedTransitions`: la GUC per la transazione, SOLO per gli
 *   scrittori di FATTI dell'elenco chiuso (test sul sorgente,
 *   `block-check-writers.test.ts` del server).
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Tx;

export interface OpenBlocker {
  blockerId: string;
  /** L'antenato che ha il bloccante (il blocco è ereditato), null se diretto. */
  viaId: string | null;
}

export async function openBlockerOf(db: DbOrTx, ticketId: string): Promise<OpenBlocker | null> {
  const rows = await db.execute<{ blocker_id: string; via_id: string | null }>(sql`select * from stubwise_open_blocker_of(${ticketId}::uuid)`);
  const row = rows[0];
  return row ? { blockerId: row.blocker_id, viaId: row.via_id } : null;
}

export const BLOCKED_BY_OPEN = "SW409";

/** L'errore del trigger del blocco (anche avvolto da Drizzle in `cause`). */
export function isBlockedByOpen(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === BLOCKED_BY_OPEN || e?.cause?.code === BLOCKED_BY_OPEN;
}

/**
 * Lascia passare, per QUESTA transazione, i cambi di stato di un FATTO già
 * avvenuto (il merge su GitHub, un lavoro di Claude già partito, la
 * rimappatura di uno stato cancellato, l'annullamento di una chiusura): D4.
 * Chi la chiama sta nell'elenco chiuso del test sul sorgente.
 */
export async function allowBlockedTransitions(tx: Tx): Promise<void> {
  await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
}
