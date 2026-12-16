import { inArray, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { projectStatuses } from "./schema.js";

/**
 * Il BLOCCO VERO delle task (Sviluppo prodotti, fetta 2, 15 dic 2026, piano
 * `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`, invariante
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

/**
 * Il bloccante che FERMA il passaggio di una task da uno stato a un altro (la
 * regola del trigger, D1): solo l'ingresso in una famiglia `active` o `closed`
 * da un'altra famiglia; null se il passaggio è libero.
 */
export async function blockerOfTransition(db: DbOrTx, ticketId: string, fromStatusId: string, toStatusId: string): Promise<string | null> {
  if (fromStatusId === toStatusId) return null;
  const rows = await db.select({ id: projectStatuses.id, family: projectStatuses.family }).from(projectStatuses).where(inArray(projectStatuses.id, [fromStatusId, toStatusId]));
  const from = rows.find((r) => r.id === fromStatusId)?.family;
  const to = rows.find((r) => r.id === toStatusId)?.family;
  if ((to !== "active" && to !== "closed") || to === from) return null;
  return (await openBlockerOf(db, ticketId))?.blockerId ?? null;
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
 * Chi la chiama sta nell'elenco chiuso del test sul sorgente, e la chiama
 * DENTRO una transazione (fuori varrebbe solo per sé stessa).
 */
export async function allowBlockedTransitions(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
}

/** Rimette il blocco vero, dopo `allowBlockedTransitions`, per il resto della transazione. */
export async function requireBlockChecks(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`select set_config('stubwise.block_check', 'on', true)`);
}

/**
 * Il legame NUOVO (`source` → `target`, di tipo `kind`) creerebbe un ciclo
 * (D6; review della #220, B1: si guarda solo il legame nuovo, non tutto il
 * progetto, e un ciclo preesistente altrove non conta)?
 * - Un ciclo di padri: col nuovo padre `source`, la catena tornerebbe su sé
 *   stessa se `source` è già `target` o un suo discendente.
 * - Il grafo «aspetta»: X aspetta Y se Y blocca X o un suo antenato. Il
 *   legame nuovo fa aspettare `target` e i suoi discendenti (per `blocks`:
 *   `source`; per `parent`: i bloccanti di `source` e dei suoi antenati). C'è
 *   un ciclo se da lì, seguendo ciò che si aspetta, si torna in `target` o in
 *   un suo discendente.
 * Una visita in ampiezza sugli stati (task, «aspettata?») con UNION: lineare
 * nei legami, senza profondità. La si chiama PRIMA dell'inserimento, nella
 * transazione e sotto il lock del progetto (`lockProjectLinks`).
 */
export async function linkWouldCycle(tx: DbOrTx, sourceId: string, targetId: string, kind: "blocks" | "parent"): Promise<boolean> {
  const rows = await tx.execute<{ cycle: boolean }>(sql`
    with recursive down(id) as (
      select ${targetId}::uuid
      union
      select l.target_ticket_id from ticket_links l join down d on l.source_ticket_id = d.id and l.kind = 'parent'
    ), walk(id, waited) as (
      select ${sourceId}::uuid, ${kind === "blocks"}::boolean
      union
      -- Dal nodo: il suo padre (risalire, non aspettato) o un suo bloccante (aspettato).
      select l.source_ticket_id, l.kind = 'blocks'
      from walk w join ticket_links l on l.target_ticket_id = w.id and l.kind in ('parent', 'blocks')
    )
    select exists (select 1 from walk w join down d on d.id = w.id where w.waited)
      or (${kind === "parent"}::boolean and exists (select 1 from down where id = ${sourceId}::uuid)) as cycle
  `);
  return rows[0]?.cycle === true;
}

/** Il lock delle scritture dei legami di un progetto (D6): il controllo dei cicli vede tutti i legami. */
export async function lockProjectLinks(tx: DbOrTx, projectId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ticket-links:${projectId}`}))`);
}
