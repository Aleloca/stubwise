import { decisionRequests, projects, tickets, type Db } from "@stubwise/db";
import { eq } from "drizzle-orm";
import { projectPermissionsOfUser } from "./project-access.js";
import { publishNotification } from "./publish.js";
import { notifyTaskActivity } from "./task-patch.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DecisionRequestRow = typeof decisionRequests.$inferSelect;

/**
 * LO SCRITTORE delle richieste di decisione (sviluppo prodotti, fetta 4.2,
 * D10): spostato qui dal server (`services/decisions.ts`, che lo ri-esporta)
 * perché lo usa anche il worker, per il passo «chiedi una decisione» delle
 * automazioni. La regola resta una: chi deve decidere vede la task; la riga,
 * `decision.requested` e l'avviso ai follower nella stessa transazione.
 */

async function ticketRef(db: Db | Tx, ticketId: string) {
  const [row] = await db
    .select({ number: tickets.number, projectId: tickets.projectId, code: projects.code })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(eq(tickets.id, ticketId));
  return row ?? null;
}

/**
 * Chi deve decidere vede la task: `tickets.view_all` nel progetto, oppure è
 * lui ad averla chiesta (la regola di `canSeeTicket` del server). A
 * differenza di `canUserSeeTicket` l'utente di sistema Claude NON passa: non
 * ha permessi di progetto, quindi non decide.
 */
export async function canDecideOn(db: Db | Tx, userId: string, ticketId: string): Promise<boolean> {
  const [ticket] = await db
    .select({ projectId: tickets.projectId, requestedBy: tickets.requestedByUserId })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  if (!ticket) return false;
  const permissions = await projectPermissionsOfUser(db as Db, userId, ticket.projectId);
  return permissions !== null && (permissions.has("tickets.view_all") || ticket.requestedBy === userId);
}

export interface DecisionRequestInput {
  ticketId: string;
  /** Chi chiede: la persona, o il proprietario per un'automazione. */
  askedById: string;
  askedOfId: string;
  question: string;
  options: string[];
  /** L'esecuzione che la apre (0273): l'origine si deriva a lettura, la sveglia nasce nel DB. */
  automationRunId?: string | null;
}

/**
 * La richiesta dentro la transazione del chiamante, SENZA il controllo di chi
 * deve decidere (lo fa {@link askDecision}, o il chiamante prima): riga,
 * `decision.requested` e i follower tranne chi deve decidere.
 */
export async function insertDecisionRequest(tx: Tx, input: DecisionRequestInput): Promise<DecisionRequestRow> {
  const ref = await ticketRef(tx, input.ticketId);
  if (!ref) throw new Error(`insertDecisionRequest: task ${input.ticketId} assente`);
  const [row] = await tx
    .insert(decisionRequests)
    .values({
      ticketId: input.ticketId,
      askedByUserId: input.askedById,
      askedOfUserId: input.askedOfId,
      question: input.question,
      options: input.options,
      automationRunId: input.automationRunId ?? null,
    })
    .returning();
  await publishNotification(
    tx,
    {
      kind: "decision.requested",
      ticketId: input.ticketId,
      ticketNumber: ref.number,
      projectId: ref.projectId,
      projectCode: ref.code,
      decisionId: row!.id,
      question: row!.question,
      askedByUserId: input.askedById,
    },
    { projectId: ref.projectId, ticketId: input.ticketId },
  );
  // Chi segue la task lo sa (design: i follower ricevono anche le
  // decisioni), tranne chi deve decidere: ha già `decision.requested`.
  await notifyTaskActivity(tx, {
    ticketId: input.ticketId,
    actorUserId: input.askedById,
    change: "decision",
    summary: "requested",
    excludeUserIds: [input.askedOfId],
  });
  return row!;
}

export type AskDecisionResult =
  | { ok: true; row: DecisionRequestRow; projectId: string }
  | { ok: false; error: "decision_target_cannot_see" };

/** Il controllo di chi deve decidere, poi la richiesta in una transazione sua. */
export async function askDecision(db: Db, input: DecisionRequestInput): Promise<AskDecisionResult> {
  if (!(await canDecideOn(db, input.askedOfId, input.ticketId))) return { ok: false, error: "decision_target_cannot_see" };
  const row = await db.transaction((tx) => insertDecisionRequest(tx, input));
  const ref = await ticketRef(db, input.ticketId);
  return { ok: true, row, projectId: ref!.projectId };
}
