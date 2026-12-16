import { and, eq } from "drizzle-orm";
import type { Db } from "./client.js";
import { ticketEvents, ticketLinks } from "./schema.js";
import { linkWouldCycle, lockProjectLinks } from "./ticket-blocks.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Una task come la vede lo scrittore dei legami: id, numero, progetto. */
export interface LinkEnd {
  id: string;
  number: number;
  projectId: string;
}

export type LinkKind = "blocks" | "parent" | "relates_to";

export type LinkRefusal = "self_link" | "cross_project_link" | "link_exists" | "second_parent" | "link_cycle";

export type InsertLinkResult =
  | { ok: true; link: typeof ticketLinks.$inferSelect }
  | { ok: false; error: LinkRefusal };

/**
 * L'UNICO SCRITTORE dei legami fra task (Sviluppo prodotti, fetta 4.1, D6; rimando della fetta 2 dello sviluppo prodotti
 * «un ciclo creato da un legame scritto fuori dalla rotta»). Lo usano la rotta
 * `POST /api/tickets/:id/links` e il `createTask` delle automazioni. Dentro la
 * transazione del chiamante:
 * - il lock dei legami del progetto (`lockProjectLinks`): il controllo dei
 *   cicli vede tutti i legami;
 * - `parent`: `source` è il padre, `target` la figlia, che ne ha al massimo uno;
 * - `blocks`/`parent`: nessun ciclo, guardando solo il legame nuovo
 *   (`linkWouldCycle`, PRIMA di scriverlo);
 * - la riga e le due voci della storia (`relation_added`), coll'attore.
 * Chi vede cosa (il bersaglio visibile a chi agisce) lo decide il chiamante.
 */
export async function insertTicketLink(
  tx: Tx,
  input: { source: LinkEnd; target: LinkEnd; kind: LinkKind; actorId: string | null },
): Promise<InsertLinkResult> {
  const { source, target, kind } = input;
  if (source.id === target.id) return { ok: false, error: "self_link" };
  if (source.projectId !== target.projectId) return { ok: false, error: "cross_project_link" };
  await lockProjectLinks(tx, source.projectId);
  const [existing] = await tx
    .select({ id: ticketLinks.id })
    .from(ticketLinks)
    .where(and(eq(ticketLinks.sourceTicketId, source.id), eq(ticketLinks.targetTicketId, target.id), eq(ticketLinks.kind, kind)));
  if (existing) return { ok: false, error: "link_exists" };
  if (kind === "parent") {
    const [parent] = await tx
      .select({ id: ticketLinks.id })
      .from(ticketLinks)
      .where(and(eq(ticketLinks.targetTicketId, target.id), eq(ticketLinks.kind, "parent")));
    if (parent) return { ok: false, error: "second_parent" };
  }
  if (kind !== "relates_to" && (await linkWouldCycle(tx, source.id, target.id, kind))) {
    return { ok: false, error: "link_cycle" };
  }
  const [link] = await tx.insert(ticketLinks).values({ sourceTicketId: source.id, targetTicketId: target.id, kind }).returning();
  await tx.insert(ticketEvents).values([
    {
      ticketId: source.id,
      actorId: input.actorId,
      kind: "relation_added",
      payload: { kind, direction: "outgoing", otherTicketId: target.id, otherNumber: target.number },
    },
    {
      ticketId: target.id,
      actorId: input.actorId,
      kind: "relation_added",
      payload: { kind, direction: "incoming", otherTicketId: source.id, otherNumber: source.number },
    },
  ]);
  return { ok: true, link: link! };
}
