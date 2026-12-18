import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import { aiJobs, CANCEL_REQUEST_CLEARED, openBlockerOf, type Db } from "@stubwise/db";
import { IN_FLIGHT_JOB_STATUSES } from "./actions.js";
import { aiBudgetState } from "./ai-budget.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Accoda il lavoro di analisi di Claude su una task, dal WORKER (sviluppo
 * prodotti, fetta 4b: «crea task» e «aggiorna task» delle automazioni con
 * Claude incaricato). È la strada `analysis` di `startRun` del server, che il
 * worker non può importare: stesse regole, nella transazione del chiamante.
 * - Lo stesso lock del ticket di `startRun` (`pg_advisory_xact_lock`).
 * - Niente se c'è già un lavoro in volo, o fermo (`held`), o una correzione.
 * - Niente su una task bloccata (`blocked_by_open`).
 * - Niente a budget mensile finito (Q8: un'automazione lavora DENTRO il budget;
 *   nessuno lo scavalca da qui).
 * - Ricicla l'ultimo job finito della task, o ne crea uno; mai un gate del piano.
 * Chi chiama ha già controllato `runs.start` del proprietario e il tipo
 * «analisi» (`claudeAssignment`). Un rifiuto non lancia: l'assegnazione resta,
 * e il motivo va nel registro dell'esecuzione.
 */
export type EnqueueAnalysisResult = { ok: true; jobId: string } | { ok: false; error: "job_in_flight" | "blocked_by_open" | "budget_exhausted" | "correction_held" };

export async function enqueueAnalysisRun(tx: Tx, input: { ticketId: string; requestedByUserId: string; automationRunId: string }): Promise<EnqueueAnalysisResult> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.ticketId}))`);
  if (await openBlockerOf(tx as unknown as Db, input.ticketId)) return { ok: false, error: "blocked_by_open" };
  if ((await aiBudgetState(tx)).exhausted) return { ok: false, error: "budget_exhausted" };
  const [latest] = await tx
    .select({ id: aiJobs.id, status: aiJobs.status, correctionId: aiJobs.correctionId })
    .from(aiJobs)
    .where(eq(aiJobs.ticketId, input.ticketId))
    .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id))
    .limit(1);
  if (latest && ((IN_FLIGHT_JOB_STATUSES as readonly string[]).includes(latest.status) || latest.status === "held")) {
    return { ok: false, error: latest.correctionId !== null && latest.status === "held" ? "correction_held" : "job_in_flight" };
  }
  const values = {
    status: "queued" as const,
    manualTrigger: false,
    resumeMode: null,
    planText: null,
    requestedByUserId: input.requestedByUserId,
    planApprovalRequired: false,
    workKind: "analysis" as const,
    // A1: l'origine, perché avvio e fine scrivano eventi che la catena conta.
    automationRunId: input.automationRunId,
  };
  if (latest && latest.correctionId === null) {
    const [updated] = await tx
      .update(aiJobs)
      .set({ ...values, startedAt: null, finishedAt: null, error: null, ...CANCEL_REQUEST_CLEARED, lastActivityAt: sql`now()` })
      .where(and(eq(aiJobs.id, latest.id), notInArray(aiJobs.status, [...IN_FLIGHT_JOB_STATUSES, "held"])))
      .returning({ id: aiJobs.id });
    if (!updated) return { ok: false, error: "job_in_flight" };
    return { ok: true, jobId: updated.id };
  }
  const [created] = await tx.insert(aiJobs).values({ ticketId: input.ticketId, ...values }).returning({ id: aiJobs.id });
  return { ok: true, jobId: created!.id };
}
