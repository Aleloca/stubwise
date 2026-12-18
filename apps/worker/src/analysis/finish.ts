import { allowBlockedTransitions, comments, recordTicketStatusChange, roleUpdate, ticketColumns, tickets, ticketStatusSql, type Db } from "@stubwise/db";
import { applyTaskPatch, reviewerFor, writeFieldDraftsTx, type DraftEntry } from "@stubwise/notifications";
import type { AnalysisDraft } from "@stubwise/shared";
import { eq } from "drizzle-orm";
import { completeJob, type AiJob } from "../queue.js";

/**
 * La fine di un'analisi riuscita (sviluppo prodotti, fetta 4b;
 * `docs/invariants/task-analysis.md`, punto 3), in UNA transazione:
 * 1. le bozze nei campi (attore Claude, `writeFieldDraftsTx`, che le rivalida);
 * 2. la task in revisione (`in_review`);
 * 3. l'assegnatario: chi rivede (`reviewerFor`), o nessuno, mai Claude;
 * 4. il commento di Claude;
 * 5. il job `completed`.
 * Se il job non è più di questo worker (annullato, riaccodato) non si scrive
 * niente: la transazione si annulla.
 *
 * Il passo di stato è un FATTO di un lavoro già partito (il claim ha guardato
 * il blocco): `allowBlockedTransitions`, come la pipeline di fix (elenco chiuso
 * in `block-check-writers.test.ts`).
 */
export class AnalysisJobLostError extends Error {}

/**
 * L'avvio: la task passa a `in_progress` (come il fix quando parte), attore
 * Claude. Lo stesso passo di un lavoro già partito: `allowBlockedTransitions`.
 */
export async function startAnalysis(db: Db, ticketId: string, claudeId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await allowBlockedTransitions(tx);
    const [before] = await tx.select({ status: ticketStatusSql }).from(tickets).where(eq(tickets.id, ticketId));
    const [reached] = await tx.update(tickets).set(roleUpdate("in_progress")).where(eq(tickets.id, ticketId)).returning({ status: ticketStatusSql });
    if (before) await recordTicketStatusChange(tx, { ticketId, from: before.status, to: reached?.status ?? "in_progress", actorId: claudeId });
  });
}

export async function finishAnalysis(
  db: Db,
  input: {
    job: Pick<AiJob, "id" | "ticketId" | "requestedByUserId">;
    projectId: string;
    taskTypeId: string;
    claudeId: string;
    drafts: readonly AnalysisDraft[];
    comment: string;
    /** La riga del log di fine, che dice anche se la task è rimasta senza assegnatario. */
    log: (reviewerId: string | null) => string;
  },
): Promise<{ reviewerId: string | null }> {
  return db.transaction(async (tx) => {
    await allowBlockedTransitions(tx);
    const entries: DraftEntry[] = input.drafts.map((d) => ({ key: d.key, ...(d.rows !== undefined ? { rows: d.rows } : { value: d.value ?? null }), meta: d.meta }));
    await writeFieldDraftsTx(tx, input.claudeId, { kind: "task", id: input.job.ticketId }, entries);

    const [before] = await tx.select({ status: ticketStatusSql }).from(tickets).where(eq(tickets.id, input.job.ticketId));
    const [reached] = await tx.update(tickets).set(roleUpdate("in_review")).where(eq(tickets.id, input.job.ticketId)).returning({ status: ticketStatusSql });
    if (before) await recordTicketStatusChange(tx, { ticketId: input.job.ticketId, from: before.status, to: reached?.status ?? "in_review", actorId: input.claudeId });

    const reviewerId = await reviewerFor(tx, { projectId: input.projectId, taskTypeId: input.taskTypeId, requestedByUserId: input.job.requestedByUserId });
    const [current] = await tx.select(ticketColumns).from(tickets).where(eq(tickets.id, input.job.ticketId));
    if (current) await applyTaskPatch(tx, input.claudeId, current, { assigneeId: reviewerId });

    await tx.insert(comments).values({ ticketId: input.job.ticketId, authorType: "ai", body: input.comment });
    const closed = await completeJob(tx, input.job.id, { status: "completed", log: input.log(reviewerId) });
    if (!closed) throw new AnalysisJobLostError("il job non è più in lavorazione");
    return { reviewerId };
  });
}
