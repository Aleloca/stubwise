import { inArray, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { projectStatuses } from "./schema.js";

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

/**
 * C'è un CICLO fra i legami delle task del progetto (D6)? Due forme:
 * - nella catena dei padri (una task antenata di sé stessa);
 * - nel grafo «aspetta»: X aspetta Y se Y blocca X o un antenato di X. Una
 *   figlia che blocca il proprio padre è un ciclo (il padre aspetta la figlia,
 *   che eredita il blocco del padre).
 * Le scritture dei legami la chiamano DOPO l'inserimento, nella stessa
 * transazione e sotto il lock del progetto (`lockProjectLinks`): un ciclo
 * annulla tutto. Le stesse query hanno cercato i cicli esistenti prima della 0270.
 */
export async function projectLinksHaveCycle(tx: DbOrTx, projectId: string): Promise<boolean> {
  const rows = await tx.execute<{ cycle: boolean }>(sql`
    with recursive pl as (
      select l.source_ticket_id as source, l.target_ticket_id as target, l.kind
      from ticket_links l join tickets t on t.id = l.target_ticket_id
      where t.project_id = ${projectId}::uuid
    ), up(start, node, depth) as (
      select target, source, 1 from pl where kind = 'parent'
      union all
      select u.start, pl.source, u.depth + 1 from up u join pl on pl.kind = 'parent' and pl.target = u.node
      where u.depth < 100 and u.node <> u.start
    ), linked as (
      select source as id from pl union select target from pl
    ), anc(t, a, d) as (
      select id, id, 0 from linked
      union all
      select anc.t, pl.source, anc.d + 1 from anc join pl on pl.kind = 'parent' and pl.target = anc.a where anc.d < 50
    ), w as (
      select distinct anc.t as x, pl.source as y from anc join pl on pl.kind = 'blocks' and pl.target = anc.a
    ), reach(start, node, d) as (
      select x, y, 1 from w
      union all
      select r.start, w.y, r.d + 1 from reach r join w on w.x = r.node where r.d < 50 and r.node <> r.start
    )
    select exists (select 1 from up where node = start) or exists (select 1 from reach where node = start) as cycle
  `);
  return rows[0]?.cycle === true;
}

/** Il lock delle scritture dei legami di un progetto (D6): il controllo dei cicli vede tutti i legami. */
export async function lockProjectLinks(tx: DbOrTx, projectId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ticket-links:${projectId}`}))`);
}
