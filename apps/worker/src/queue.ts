import { agentRuns, aiJobs, CANCEL_REQUEST_CLEARED, prCorrections, projectQueueRunnable, type Db } from "@stubwise/db";
import {
  completeCorrection,
  promotePendingForTicket,
  promoteStalePendings as promoteStalePendingsImpl,
  reconcileOrphanCorrections as reconcileOrphanCorrectionsImpl,
} from "@stubwise/notifications";
import type { HeldReason } from "@stubwise/shared";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { AgentRunUsage, UsageTag } from "./agent/runner.js";
import { cancelRequestedThisAttempt } from "./pipeline/cancel.js";
import {
  claimNextDocJob as claimNextDocJobImpl,
  requeueStaleDocJobs as requeueStaleDocJobsImpl,
  type DocJob,
} from "./docs/queue.js";
import { requeueStaleNodes as requeueStaleNodesImpl } from "./docs/nodes.js";
import { pruneAgentSessions as pruneAgentSessionsImpl } from "./sessions/store.js";

export type AiJob = typeof aiJobs.$inferSelect;

/**
 * Il db o una transazione aperta su di esso. `completeJob`/`failJob` sono un
 * solo UPDATE guardato su ACTIVE_STATUSES, senza effetti collaterali: la
 * correzione post-PR li chiama nella STESSA transazione di `completeCorrection`
 * (pipeline/correction.ts), così job terminale e correzione `done` non possono
 * separarsi.
 */
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Registra i consumi di un run dell'agente: una riga `agent_runs` per ciascun
 * modello in `usage.models`, etichettata dal `tag` del run (operazione,
 * progetto, owner facoltativo e fase) con `runId` e `providerId`. Il costo è
 * quello per-modello quando il CLI lo riporta, altrimenti null (non si tenta
 * di spalmare il totale: meglio un dato mancante che uno inventato).
 *
 * BEST-EFFORT: qualunque errore (DB, CHECK violato — es. due owner, o un job
 * senza fase —, usage malformato) viene inghiottito: la registrazione dei
 * consumi non deve MAI far fallire un lavoro. Senza usage, o con usage senza
 * modelli, non scrive nulla.
 *
 * La chiamano `TrackingAgentRunner` (agent/tracking-runner.ts) per ogni run
 * con `record` acceso e i writer storici (triage, fix, correzione, posta) che
 * il consumo lo scrivono da sé con `record: false`: mai entrambi per lo
 * stesso run, o il consumo conterebbe due volte. La review ha una sua
 * funzione in `run-review.ts`, perché scrive dentro la transazione della
 * review.
 *
 * numeric(12,6) in Postgres si mappa a stringa lato drizzle: il costo va
 * passato come stringa (toFixed) per evitare problemi di precisione.
 */
export async function recordUsage(
  db: Db,
  input: {
    usage?: AgentRunUsage;
    tag: UsageTag;
    runId: string | null;
    providerId: string | null;
  },
): Promise<void> {
  try {
    const models = input.usage?.models ?? [];
    if (models.length === 0) return;
    const { tag } = input;
    await db.insert(agentRuns).values(
      models.map((m) => ({
        jobId: tag.jobId ?? null,
        prReviewId: tag.prReviewId ?? null,
        emailMessageId: tag.emailMessageId ?? null,
        automationId: tag.automationId ?? null,
        automationRunId: tag.automationRunId ?? null,
        operation: tag.operation,
        phase: tag.phase ?? null,
        projectId: tag.projectId,
        providerId: input.providerId,
        runId: input.runId,
        model: m.model,
        inputTokens: Math.trunc(m.inputTokens) || 0,
        outputTokens: Math.trunc(m.outputTokens) || 0,
        cacheReadTokens: Math.trunc(m.cacheReadTokens) || 0,
        cacheCreationTokens: Math.trunc(m.cacheCreationTokens) || 0,
        costUsd: m.costUsd !== undefined ? m.costUsd.toFixed(6) : null,
      })),
    );
  } catch {
    // Inghiottito di proposito: i consumi sono accessori, il lavoro no.
  }
}

/**
 * Stati "in lavorazione": un worker può chiudere o far avanzare un job solo
 * finché è in uno di questi. Le transizioni terminali (completeJob/failJob)
 * e markFixing filtrano su questi stati: se nel frattempo il job è stato
 * riportato in coda e reclamato da un altro worker, l'UPDATE non tocca righe
 * e il chiamante riceve false (ha perso la ownership, deve fermarsi).
 */
const ACTIVE_STATUSES = ["triaging", "fixing"] as const;

/**
 * Reclama atomicamente il job `queued` più vecchio e lo marca `triaging`.
 * Il claim è un singolo UPDATE con subquery `FOR UPDATE SKIP LOCKED`: due
 * worker concorrenti non possono mai prendere lo stesso job, chi trova la
 * riga già lockata passa alla successiva (o riceve null se la coda è vuota).
 *
 * MUTUA ESCLUSIONE FIX↔GENERAZIONE (M7, per-PROGETTO in Fase 3): `excludeProjectIds`
 * esclude dal claim i fix-job dei PROGETTI con una GENERAZIONE di documentazione attiva
 * (worktree aperto su un loro repo). Un fix di progetto apre un worktree su TUTTI i repo
 * del progetto (`withProjectWorktrees`); se una generazione ha un worktree aperto su uno
 * di quei repo, l'ensureMirror del fix farebbe `fetch --prune` nel mirror condiviso di
 * quel repo, cancellando il ref `stubwise/*` checked-out del worktree di generazione
 * (limite documentato in mirrors.ts). La subquery filtra i job per `tickets.project_id`
 * (il ticket è product-level in Fase 3, non ha più `repository_id`) e salta i job di quei
 * progetti; gli ALTRI fix (progetti senza generazione attiva) restano reclamabili nel
 * loro ordine. Insieme vuoto (default) = nessuna esclusione, comportamento storico. La
 * generazione resta comunque la priorità BASSA (fix-first): questa esclusione tocca solo
 * i progetti con un worktree aperto.
 */
export async function claimNextJob(
  db: Db,
  excludeProjectIds: string[] = [],
): Promise<AiJob | null> {
  // Subquery del claim: il job queued più vecchio, opzionalmente escludendo i progetti
  // con una generazione attiva (join a tickets per il progetto del ticket). La lista di
  // esclusione è interpolata come tupla `(v1, v2, …)` per il NOT IN (drizzle param-binda
  // ciascun valore, niente SQL injection).
  const excludeTuple = sql.join(
    excludeProjectIds.map((id) => sql`${id}`),
    sql`, `,
  );
  // Area 9, F4: un progetto con la coda in pausa non dà lavoro nuovo
  // (`projectQueueRunnable`, il progetto del ticket).
  const excluded = excludeProjectIds.length === 0 ? sql`` : sql` AND t.project_id NOT IN (${excludeTuple})`;
  const subquery = sql`(
          SELECT j.id FROM ai_jobs j
          JOIN tickets t ON t.id = j.ticket_id
          WHERE j.status = 'queued'${excluded}
            AND ${projectQueueRunnable(sql`t.project_id`)}
          ORDER BY j.created_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED
        )`;
  const [job] = await db
    .update(aiJobs)
    .set({ status: "triaging", startedAt: sql`now()`, lastActivityAt: sql`now()` })
    .where(eq(aiJobs.id, subquery))
    .returning();
  return job ?? null;
}

/**
 * Riaccoda i job fermi per BLOCCO (Sviluppo prodotti, fetta 2, D5: `held` con `held_reason =
 * 'blocked'`) la cui task non ha più bloccanti aperti (`stubwise_open_blocker_of`,
 * diretti o ereditati). Guardato su stato e ragione, come la ripresa dei limiti:
 * un job già riaccodato da una persona non si tocca. Restituisce gli id.
 */
export async function resumeUnblockedJobs(db: Db): Promise<string[]> {
  // Review della #220, B6: la task nel frattempo è chiusa (un merge, una chiusura): il lavoro non
  // serve più, il job si chiude `skipped` invece di ripartire.
  const closedTask = sql`exists (select 1 from tickets t join project_statuses s on s.id = t.status_id where t.id = ${aiJobs.ticketId} and s.family = 'closed')`;
  // Verifica della #220, 2: il job di una CORREZIONE si chiude insieme alla correzione, nella
  // stessa transazione (l'invariante «Job e correzione si chiudono INSIEME», come
  // `closeJobAndCorrection` della pipeline): la correzione letta FOR UPDATE, poi il job e
  // `completeCorrection`; dopo, le richieste in attesa del ticket.
  const corrections = await db
    .select({ id: aiJobs.id, ticketId: aiJobs.ticketId, correctionId: aiJobs.correctionId })
    .from(aiJobs)
    .where(and(eq(aiJobs.status, "held"), eq(aiJobs.heldReason, "blocked"), isNotNull(aiJobs.correctionId), closedTask));
  for (const job of corrections) {
    const closure = await db.transaction(async (tx): Promise<"closed" | "cancelled" | "untouched"> => {
      await tx.select({ id: prCorrections.id }).from(prCorrections).where(eq(prCorrections.id, job.correctionId!)).for("update");
      // Verifica della #220: la task si ricontrolla qui, sotto il lock: riaperta dopo la select,
      // né il job né la correzione si toccano (il giro dopo la riaccoda, se non è più bloccata).
      const done = await tx
        .update(aiJobs)
        .set({
          status: "skipped",
          finishedAt: sql`now()`,
          lastActivityAt: sql`now()`,
          log: sql`${aiJobs.log} || ${"[stubwise] la task si è chiusa mentre era bloccata: la correzione non riparte\n"}`,
        })
        .where(and(eq(aiJobs.id, job.id), eq(aiJobs.status, "held"), eq(aiJobs.heldReason, "blocked"), closedTask))
        .returning({ id: aiJobs.id });
      if (done.length === 0) return "untouched";
      // Come «cancelled» della pipeline: la correzione non era più `queued` (PR chiusa), il job
      // resta `skipped` e non si promuove niente.
      return (await completeCorrection(tx, job.correctionId!, "stopped")) ? "closed" : "cancelled";
    });
    if (closure === "cancelled") {
      await appendLog(db, job.id, "[correction] la correzione non era più in coda (annullata: PR chiusa): niente promozione");
    } else if (closure === "closed" && job.ticketId) {
      try {
        const promoted = await promotePendingForTicket(db, job.ticketId);
        for (const id of promoted) await appendLog(db, job.id, `[correction] richiesta di correzione in attesa avviata (${id})`);
      } catch (err) {
        await appendLog(db, job.id, `[correction] promozione delle richieste in attesa fallita: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  await db
    .update(aiJobs)
    .set({
      status: "skipped",
      finishedAt: sql`now()`,
      lastActivityAt: sql`now()`,
      log: sql`${aiJobs.log} || ${"[stubwise] la task si è chiusa mentre era bloccata: il lavoro non riparte\n"}`,
    })
    .where(
      and(
        eq(aiJobs.status, "held"),
        eq(aiJobs.heldReason, "blocked"),
        isNull(aiJobs.correctionId),
        closedTask,
      ),
    );
  const rows = await db
    .update(aiJobs)
    .set({
      status: "queued",
      startedAt: null,
      finishedAt: null,
      ...CANCEL_REQUEST_CLEARED,
      lastActivityAt: sql`now()`,
      log: sql`${aiJobs.log} || ${"[stubwise] la task non è più bloccata: il lavoro riparte\n"}`,
    })
    .where(
      and(
        eq(aiJobs.status, "held"),
        eq(aiJobs.heldReason, "blocked"),
        sql`not exists (select 1 from stubwise_open_blocker_of(${aiJobs.ticketId}))`,
      ),
    )
    .returning({ id: aiJobs.id });
  return rows.map((r) => r.id);
}

/**
 * Accoda una riga al log del job (con newline finale). L'append è fatto
 * lato DB (`log || riga`) così più scritture concorrenti non si perdono.
 * Aggiorna anche `lastActivityAt`: ogni riga di log è un heartbeat gratuito
 * che tiene il job fuori dal radar di requeueStale.
 */
export async function appendLog(db: Db, jobId: string, line: string): Promise<void> {
  await db
    .update(aiJobs)
    .set({ log: sql`${aiJobs.log} || ${`${line}\n`}`, lastActivityAt: sql`now()` })
    .where(eq(aiJobs.id, jobId));
}

/**
 * Heartbeat silenzioso: bumpa SOLO `lastActivityAt`, senza toccare il log.
 * Pensato per essere chiamato a intervalli (<< della soglia di staleness) da
 * un fix lungo ma vivo, così requeueStale non lo riporta in coda creando una
 * PR duplicata. A differenza di appendLog non aggiunge rumore al log a ogni
 * battito. Non filtra sugli stati attivi: è idempotente e innocuo su un job
 * già chiuso (bumpa una colonna che non cambia più nulla).
 */
export async function touchJob(db: Db, jobId: string): Promise<void> {
  await db.update(aiJobs).set({ lastActivityAt: sql`now()` }).where(eq(aiJobs.id, jobId));
}

/**
 * Registra su ai_jobs.provider_id la credenziale del provider effettivamente
 * usata per il job (la prima della catena, vedi handler.ts). Non status-guarded:
 * è solo un dato di storico/diagnosi e va scritto appena la credenziale è scelta,
 * prima che il job possa essere riaccodato. Best-effort: un errore (DB
 * transitorio, provider eliminato nel frattempo → FK) non deve far fallire il
 * job, l'auth è comunque già stata iniettata nel run.
 */
export async function setJobProvider(db: Db, jobId: string, providerId: string): Promise<void> {
  try {
    await db.update(aiJobs).set({ providerId }).where(eq(aiJobs.id, jobId));
  } catch {
    // Inghiottito: il provider_id è accessorio, il job no.
  }
}

export interface CompleteJobInput {
  status: "pr_opened" | "skipped" | "completed";
  log: string;
  prUrl?: string;
}

/**
 * Invariante resume_mode/plan_text: questi campi sono di PROPRIETÀ di chi
 * rimette il job in coda (run-ai/approve-plan/reject-plan/requeueStale), NON
 * vengono azzerati alla chiusura terminale (completeJob/failJob/holdJob). Ogni
 * percorso che riporta un job a `queued` imposta esplicitamente resume_mode
 * (e gestisce plan_text), quindi le transizioni terminali qui sotto possono
 * lasciarli invariati senza rischio di stato sporco al prossimo claim.
 */

/**
 * Chiude il job con un esito positivo (`pr_opened` o `skipped`): accoda il
 * log finale, registra l'eventuale URL della PR e imposta `finishedAt`.
 * Restituisce false se il job non era più in lavorazione (ownership persa):
 * il chiamante deve interpretarlo come "fermati, il job non è più tuo".
 */
export async function completeJob(
  db: DbOrTx,
  jobId: string,
  input: CompleteJobInput,
): Promise<boolean> {
  const updated = await db
    .update(aiJobs)
    .set({
      status: input.status,
      log: sql`${aiJobs.log} || ${`${input.log}\n`}`,
      finishedAt: sql`now()`,
      lastActivityAt: sql`now()`,
      ...(input.prUrl !== undefined ? { prUrl: input.prUrl } : {}),
    })
    .where(and(eq(aiJobs.id, jobId), inArray(aiJobs.status, [...ACTIVE_STATUSES])))
    .returning({ id: aiJobs.id });
  return updated.length > 0;
}

export interface FailJobInput {
  log: string;
  error: string;
}

/**
 * Chiude il job come `failed`: accoda il log, registra l'errore e
 * `finishedAt`. Come completeJob, restituisce false se la ownership è persa.
 */
export async function failJob(db: DbOrTx, jobId: string, input: FailJobInput): Promise<boolean> {
  const updated = await db
    .update(aiJobs)
    .set({
      status: "failed",
      log: sql`${aiJobs.log} || ${`${input.log}\n`}`,
      error: input.error,
      finishedAt: sql`now()`,
      lastActivityAt: sql`now()`,
    })
    .where(and(eq(aiJobs.id, jobId), inArray(aiJobs.status, [...ACTIVE_STATUSES])))
    .returning({ id: aiJobs.id });
  return updated.length > 0;
}

/**
 * Scrive il riassunto "in breve" del fallimento (fase 7, Task 9), generato
 * DOPO che `failJob` e la notifica `job.failed` sono già passati — vedi il
 * docblock di `summaries/failure-summary.ts` per il perché del disaccoppiamento.
 * Guardata su `status = 'failed'`: un job `failed` è terminale (fuori da
 * ACTIVE_STATUSES, mai riaccodato), quindi qui non serve — e non c'è — la
 * guardia sull'ownership che ha `failJob`; la guardia sullo stato è solo
 * difesa in profondità contro un chiamante che la invocasse su un job che
 * fallito non lo è (mai, nei call-site attuali).
 */
export async function writeFailureSummary(db: Db, jobId: string, summary: string): Promise<void> {
  await db
    .update(aiJobs)
    .set({ failureSummary: summary })
    .where(and(eq(aiJobs.id, jobId), eq(aiJobs.status, "failed")));
}

/**
 * Legge il log COMMITTATO del job, per il riassunto del fallimento: `failJob`
 * lo scrive con una concatenazione SQL (`log || ...`), quindi il testo finale
 * lo si legge da qui, non lo si ricostruisce lato applicativo.
 */
export async function getJobLog(db: Db, jobId: string): Promise<string> {
  const [row] = await db.select({ log: aiJobs.log }).from(aiJobs).where(eq(aiJobs.id, jobId));
  return row?.log ?? "";
}

/**
 * Transizione triage → fix: il triage ha deciso che il bug è aggredibile.
 * Restituisce false se la ownership è persa (job requeued e reclamato da
 * un altro worker): il chiamante non deve iniziare la fase di fix.
 */
export async function markFixing(db: Db, jobId: string): Promise<boolean> {
  const updated = await db
    .update(aiJobs)
    .set({ status: "fixing", lastActivityAt: sql`now()` })
    .where(and(eq(aiJobs.id, jobId), inArray(aiJobs.status, [...ACTIVE_STATUSES])))
    .returning({ id: aiJobs.id });
  return updated.length > 0;
}

export interface HoldJobInput {
  log: string;
  /**
   * Classificazione del hold, OBBLIGATORIA (ogni call-site dichiara il perché):
   * "limit" = provider AI al limite di rate/usage (il resume poller riaccoderà
   * il job automaticamente al reset); "budget" = tetto di spesa superato;
   * "other" = gate di automazione o altra causa che richiede un umano.
   */
  heldReason: HeldReason;
}

/**
 * Transizione verso `held`: il job è in pausa per una ragione non-errore (gate
 * di automazione, budget superato, provider al limite) e attende uno sblocco —
 * umano (POST /run-ai) o automatico (resume poller, solo held_reason "limit").
 * Status-guarded come markFixing: restituisce false se la ownership è persa
 * (job requeued e reclamato altrove) e in quel caso il chiamante non deve
 * toccare nulla.
 */
export async function holdJob(db: Db, jobId: string, input: HoldJobInput): Promise<ParkResult> {
  const updated = await db
    .update(aiJobs)
    .set({
      status: "held",
      heldReason: input.heldReason,
      log: sql`${aiJobs.log} || ${`${input.log}\n`}`,
      finishedAt: sql`now()`,
      lastActivityAt: sql`now()`,
    })
    .where(parkable(jobId))
    .returning({ id: aiJobs.id });
  return updated.length > 0 ? "parked" : await cancelledOrLost(db, jobId);
}

/**
 * L'esito di un parcheggio (`held`, piano, domanda): `parked`; `lost` se la
 * ownership è persa (job riaccodato e reclamato altrove: il chiamante non
 * tocca niente); `cancelled` se per QUESTO tentativo è stato chiesto «Annulla
 * il lavoro» (review dell'area 3, punto 2): il job non si parcheggia, è già
 * chiuso `skipped` con la sua correzione, e il chiamante scrive il commento
 * (`recordRunCancelled`) invece della notifica del parcheggio. Senza, un job
 * annullato mentre lavorava si parcheggiava prima dell'abort, e la richiesta
 * si perdeva alla ripresa.
 */
export type ParkResult = "parked" | "lost" | "cancelled";

/** Un job attivo, senza «Annulla il lavoro» chiesto in questo tentativo: si può parcheggiare. */
const parkable = (jobId: string) =>
  and(eq(aiJobs.id, jobId), inArray(aiJobs.status, [...ACTIVE_STATUSES]), sql`not ${cancelRequestedThisAttempt}`);

/** Il parcheggio non è avvenuto: chiude il job se è per l'annullamento, altrimenti la ownership è persa. */
async function cancelledOrLost(db: Db, jobId: string): Promise<"cancelled" | "lost"> {
  return (await closeCancelledJob(db, jobId)) ? "cancelled" : "lost";
}

/**
 * Chiude `skipped`, con la sua correzione (job e correzione si chiudono
 * INSIEME), un job attivo con «Annulla il lavoro» chiesto in questo tentativo.
 * `true` se l'ha chiuso.
 */
export async function closeCancelledJob(db: Db, jobId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const closed = await tx
      .update(aiJobs)
      .set({
        status: "skipped",
        finishedAt: sql`now()`,
        lastActivityAt: sql`now()`,
        log: sql`${aiJobs.log} || ${"[stubwise] lavoro annullato da una persona prima del parcheggio: niente commit, push né PR\n"}`,
      })
      .where(and(eq(aiJobs.id, jobId), inArray(aiJobs.status, [...ACTIVE_STATUSES]), cancelRequestedThisAttempt))
      .returning({ correctionId: aiJobs.correctionId });
    for (const { correctionId } of closed) {
      if (correctionId !== null) await completeCorrection(tx, correctionId);
    }
    return closed.length > 0;
  });
}

export interface ParkForPlanApprovalInput {
  planText: string;
  /**
   * Riassunto "in breve" del piano per chi non legge codice (fase 5), già
   * generato dal chiamante PRIMA di chiamare qui. Assente/null = generazione
   * saltata o fallita: la colonna resta NULL e il piano si parcheggia comunque.
   *
   * Sta in QUESTO input — e non in una UPDATE successiva — di proposito: la
   * scrittura deve passare dallo STESSO guard sulla ownership del parcheggio.
   * Una seconda query potrebbe atterrare su un job nel frattempo riaccodato e
   * reclamato da un altro worker, scrivendogli addosso il riassunto di un piano
   * che non è più il suo.
   */
  planSummary?: string | null;
  log: string;
}

/**
 * Transizione fix → awaiting_plan_approval: la pianificazione ha prodotto un
 * piano pronto che attende l'approvazione umana. A differenza di holdJob NON
 * imposta finishedAt: il job non è concluso, è in pausa e riprenderà quando il
 * piano sarà approvato. Status-guarded come markFixing/holdJob: restituisce
 * false se la ownership è persa (job requeued e reclamato altrove) e in quel
 * caso il chiamante non deve toccare nulla.
 */
export async function parkForPlanApproval(
  db: Db,
  jobId: string,
  input: ParkForPlanApprovalInput,
): Promise<ParkResult> {
  const updated = await db
    .update(aiJobs)
    .set({
      status: "awaiting_plan_approval",
      planText: input.planText,
      planSummary: input.planSummary ?? null,
      log: sql`${aiJobs.log} || ${`${input.log}\n`}`,
      lastActivityAt: sql`now()`,
    })
    .where(parkable(jobId))
    .returning({ id: aiJobs.id });
  return updated.length > 0 ? "parked" : await cancelledOrLost(db, jobId);
}

export interface ParkForInputInput {
  /**
   * Id della sessione CLI del run di pianificazione, da cui la risposta
   * riprenderà con `--resume`. Assente/null quando il run è riuscito ma il CLI
   * non ha esposto un sessionId parsabile: la ripresa ricadrà sulla
   * ri-pianificazione da zero con la storia delle domande già risposte. (Un
   * timeout non arriva mai qui: il runner lancia prima del parcheggio.)
   */
  cliSessionId?: string | null;
  log: string;
}

/**
 * Transizione fix → awaiting_input: l'agente che pianifica ha fatto una domanda
 * a un umano e il job resta parcheggiato finché non arriva la risposta. Gemello
 * di parkForPlanApproval — stesso guard sulla ownership, NESSUN finishedAt (il
 * job non è concluso) — con in più il salvataggio del `cliSessionId` per la
 * ripresa.
 *
 * `awaiting_input` sta FUORI da ACTIVE_STATUSES: il job non è più claimabile né
 * sorvegliato da requeueStale, quindi l'attesa può durare quanto serve senza
 * che nessuno lo riaccodi alle spalle di chi deve rispondere.
 */
export async function parkForInput(
  db: Db,
  jobId: string,
  input: ParkForInputInput,
): Promise<ParkResult> {
  const updated = await db
    .update(aiJobs)
    .set({
      status: "awaiting_input",
      cliSessionId: input.cliSessionId ?? null,
      log: sql`${aiJobs.log} || ${`${input.log}\n`}`,
      lastActivityAt: sql`now()`,
    })
    .where(parkable(jobId))
    .returning({ id: aiJobs.id });
  return updated.length > 0 ? "parked" : await cancelledOrLost(db, jobId);
}

/**
 * Dimentica la sessione CLI del job: si è provato a riprenderla e non c'era più
 * (scaduta, o vissuta sul volume `claude-config` di un altro host). Serve a non
 * farci riprovare nessuno: il run che segue ne apre una nuova, e sarà quella
 * che `parkForInput` salverà se anche lui si fermerà su una domanda.
 *
 * NON è status-guarded di proposito: azzerare un puntatore a una sessione che
 * non esiste è vero in qualunque stato il job si trovi, e questa scrittura non
 * deve poter fallire per una transizione concorrente.
 */
export async function clearCliSessionId(db: Db, jobId: string): Promise<void> {
  await db.update(aiJobs).set({ cliSessionId: null }).where(eq(aiJobs.id, jobId));
}

export interface RequeueStaleOptions {
  olderThanMinutes: number;
}

/**
 * Riporta in coda i job `triaging`/`fixing` senza attività oltre la soglia:
 * è il segno di un worker crashato a metà lavoro. La staleness si misura su
 * `lastActivityAt` (non su `startedAt`): un fix lungo che continua a loggare
 * è vivo e non va toccato. `startedAt` torna NULL e il log riceve una riga
 * che documenta il recupero. Restituisce quanti job sono stati ripristinati.
 */
export async function requeueStale(db: Db, options: RequeueStaleOptions): Promise<number> {
  const stale = and(
    inArray(aiJobs.status, [...ACTIVE_STATUSES]),
    sql`${aiJobs.lastActivityAt} < now() - make_interval(mins => ${options.olderThanMinutes}::int)`,
  );
  // Uno stantio con «Annulla il lavoro» chiesto in QUESTO tentativo (review
  // dell'area 3, punto 10): chi l'ha chiesto non lo vuole di nuovo in coda, si
  // chiude `skipped`, con la sua correzione (job e correzione si chiudono
  // INSIEME). Il commento di chiusura non c'è: il processo che lo avrebbe
  // scritto è morto (limite dichiarato).
  await db.transaction(async (tx) => {
    const closed = await tx
      .update(aiJobs)
      .set({
        status: "skipped",
        finishedAt: sql`now()`,
        lastActivityAt: sql`now()`,
        log: sql`${aiJobs.log} || ${"[stubwise] job chiuso: annullato («Annulla il lavoro») e il worker non ha dato segni di vita\n"}`,
      })
      .where(and(stale, cancelRequestedThisAttempt))
      .returning({ correctionId: aiJobs.correctionId });
    for (const { correctionId } of closed) {
      if (correctionId !== null) await completeCorrection(tx, correctionId);
    }
  });
  const requeued = await db
    .update(aiJobs)
    .set({
      status: "queued",
      startedAt: null,
      // Una richiesta di un tentativo di prima non vale per il prossimo.
      ...CANCEL_REQUEST_CLEARED,
      lastActivityAt: sql`now()`,
      log: sql`${aiJobs.log} || ${"[stubwise] job riportato in coda: il worker non ha dato segni di vita entro il timeout\n"}`,
    })
    .where(stale)
    .returning({ id: aiJobs.id });
  return requeued.length;
}

/**
 * Override test-only delle dipendenze interne di runWorker: permette di
 * simulare errori DB transitori e accelerare il backoff senza toccare
 * l'API pubblica. Non usare in produzione.
 */
export interface RunWorkerInternals {
  claimNextJob?: typeof claimNextJob;
  requeueStale?: typeof requeueStale;
  /** Override del claim dei doc-job (default claimNextDocJob). */
  claimNextDocJob?: typeof claimNextDocJobImpl;
  /** Override del requeue dei doc-job orfani (default requeueStaleDocJobs). */
  requeueStaleDocJobs?: typeof requeueStaleDocJobsImpl;
  /** Override del requeue dei nodi orfani del DAG (default requeueStaleNodes). */
  requeueStaleNodes?: typeof requeueStaleNodesImpl;
  /** Override della rete di sicurezza del ciclo di correzione (default promoteStalePendings). */
  promoteStalePendings?: typeof promoteStalePendingsImpl;
  /** Override della potatura delle sessioni degli agenti (default pruneAgentSessions). */
  pruneAgentSessions?: typeof pruneAgentSessionsImpl;
  /** Override della riconciliazione delle correzioni orfane (default reconcileOrphanCorrections, A8c). */
  reconcileOrphanCorrections?: typeof reconcileOrphanCorrectionsImpl;
  /** Primo intervallo di backoff dopo un errore DB (default 1s). */
  backoffBaseMs?: number;
  /** Tetto del backoff esponenziale (default 30s). */
  backoffMaxMs?: number;
}

export interface RunWorkerOptions {
  db: Db;
  /**
   * Esegue il lavoro vero (triage → fix, Task 22-24). Riceve il job già
   * reclamato (`triaging`); è sua responsabilità chiudere il job con
   * completeJob/failJob. Se lancia, il job viene marcato `failed`.
   */
  handler: (job: AiJob) => Promise<void>;
  /**
   * Handler del TRIGGER di doc-generation (M7: avvia l'ORIENTAMENTO del DAG). Se
   * assente, il loop NON reclama doc-job (retro-compat: la sola pipeline fix).
   * Riceve il doc-job già reclamato (`running`); l'orientamento semina il DAG e
   * lascia il trigger `running` (lo chiude la finalizzazione), oppure lo fallisce.
   * Se lancia, il job è marcato `failed` via docHandlerOnError. DEVE condividere la
   * catena per-progetto con `handler` (vedi createProjectSerializer in handler.ts)
   * perché orientamento e fix dello stesso progetto non si sovrappongano sul mirror.
   */
  docHandler?: (job: DocJob) => Promise<void>;
  /** Marca il doc-job `failed` se docHandler lancia (vedi failDocJobOnError). */
  docHandlerOnError?: (db: Db, job: DocJob, err: unknown) => Promise<void>;
  /**
   * Dispatch di UN job-nodo del DAG (M7): RECLAMA un nodo claimabile e, se c'è,
   * registra l'esecuzione (explore/synthesize + join + eventuale finalizzazione) via
   * `track(work)` e ritorna `true` APPENA fatto il claim — l'esecuzione prosegue in
   * background, tracciata in volo dal loop. Ritorna `false` (senza chiamare `track`)
   * se la coda nodi è vuota. Così il loop sa subito se continuare a reclamare nodi
   * (parallelizzano fino alla concorrenza) senza bloccarsi sull'esecuzione di un
   * agente. Se assente, il loop NON reclama job-nodo (retro-compat: niente DAG). I
   * job-nodo NON passano dal serializzatore per-progetto. Vedi node-dispatch.ts.
   */
  dispatchNode?: (track: (work: Promise<void>) => void) => Promise<boolean>;
  /**
   * Insieme dei PROJECT id con una GENERAZIONE attiva (worktree aperto su un loro repo).
   * Il loop NON reclama fix-job di quei progetti (mutua esclusione col mirror, M7,
   * per-progetto in Fase 3): un fix di progetto apre un worktree su TUTTI i suoi repo, e
   * un `fetch --prune` cancellerebbe il ref checked-out del worktree di generazione su uno
   * di essi. Di default vuoto (nessuna esclusione). Vedi registry.activeProjectIds.
   */
  activeGenerationProjectIds?: () => Set<string>;
  /** Job in lavorazione contemporanea (default 2). */
  concurrency?: number;
  /** Intervallo di poll della coda quando non c'è niente da fare (default 3s). */
  pollMs?: number;
  /** Ferma il loop: smette di reclamare e attende i job in volo. */
  signal?: AbortSignal;
  /** Soglia di inattività oltre cui un job in lavorazione è orfano (default 30':
   * deve superare il timeout del fix + triage, vedi l'invariante in index.ts). */
  staleAfterMinutes?: number;
  /** Ogni quanto cercare job orfani (default 60s; il primo controllo è subito). */
  requeueEveryMs?: number;
  /** Solo per i test: vedi RunWorkerInternals. */
  _internals?: RunWorkerInternals;
}

/** Sleep interrompibile: si risolve subito se il segnale viene abortito. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done);
  });
}

/** Esegue l'handler su un job reclamato; se lancia, marca il job `failed`. */
async function runJob(db: Db, job: AiJob, handler: (job: AiJob) => Promise<void>): Promise<void> {
  try {
    await handler(job);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      // Se restituisce false la ownership era già persa: il job è di un
      // altro worker, non c'è niente da marcare.
      await failJob(db, job.id, { log: `[stubwise] handler fallito: ${message}`, error: message });
    } catch {
      // Anche il failJob è fallito (DB irraggiungibile?): il job resta in
      // lavorazione e verrà recuperato da requeueStale.
    }
  }
}

/**
 * Esegue il docHandler su un doc-job reclamato; se lancia, marca il job
 * `failed` via onError (mirror di runJob per la coda fix).
 */
async function runDocJob(
  db: Db,
  job: DocJob,
  handler: (job: DocJob) => Promise<void>,
  onError: (db: Db, job: DocJob, err: unknown) => Promise<void>,
): Promise<void> {
  try {
    await handler(job);
  } catch (err) {
    await onError(db, job, err);
  }
}

/**
 * Loop principale del worker: reclama job fino a saturare `concurrency`
 * (tracciandoli come promise in volo, niente thread), poi attende `pollMs`
 * e riprova. Periodicamente riporta in coda i job orfani di worker crashati
 * (il primo controllo avviene subito, all'avvio). Gli errori DB transitori
 * non uccidono il loop: si riprova con backoff esponenziale (1s → 2s → 4s
 * → … → 30s, azzerato al primo successo). Sull'abort smette di reclamare e
 * attende il completamento dei job in volo prima di risolvere; i job in
 * volo vengono attesi anche se il loop terminasse per un errore imprevisto.
 */
export async function runWorker(options: RunWorkerOptions): Promise<void> {
  const {
    db,
    handler,
    docHandler,
    docHandlerOnError,
    dispatchNode,
    activeGenerationProjectIds,
    concurrency = 2,
    pollMs = 3000,
    signal,
    staleAfterMinutes = 15,
    requeueEveryMs = 60_000,
    _internals,
  } = options;
  const claim = _internals?.claimNextJob ?? claimNextJob;
  const requeue = _internals?.requeueStale ?? requeueStale;
  const claimDoc = _internals?.claimNextDocJob ?? claimNextDocJobImpl;
  const requeueDoc = _internals?.requeueStaleDocJobs ?? requeueStaleDocJobsImpl;
  const requeueNodes = _internals?.requeueStaleNodes ?? requeueStaleNodesImpl;
  const promoteStale = _internals?.promoteStalePendings ?? promoteStalePendingsImpl;
  const pruneSessions = _internals?.pruneAgentSessions ?? pruneAgentSessionsImpl;
  const reconcileOrphans = _internals?.reconcileOrphanCorrections ?? reconcileOrphanCorrectionsImpl;
  const backoffBaseMs = _internals?.backoffBaseMs ?? 1000;
  const backoffMaxMs = _internals?.backoffMaxMs ?? 30_000;

  const inFlight = new Set<Promise<void>>();
  let nextRequeueAt = 0; // 0 = il primo requeueStale parte subito.
  let backoffMs = 0; // 0 = nessun errore DB recente.
  // Pending la cui promozione è già fallita in questo processo: il warn si dà
  // UNA volta per id. La stessa riga fallirebbe a ogni tick (ogni minuto), e
  // un log che ripete la stessa riga all'infinito smette di essere letto.
  const stalePromotionWarned = new Set<string>();
  // Stessa regola, in un insieme A SÉ, per le correzioni orfane la cui
  // riconciliazione fallisce: un id segnalato da un passo non zittisce l'altro.
  const reconcileWarned = new Set<string>();

  try {
    while (!signal?.aborted) {
      try {
        if (Date.now() >= nextRequeueAt) {
          await requeue(db, { olderThanMinutes: staleAfterMinutes });
          // requeue dei doc-job orfani sullo STESSO cadence dei fix: un doc-job
          // running senza heartbeat oltre soglia torna in coda (Task 5.4).
          if (docHandler) await requeueDoc(db, { olderThanMinutes: staleAfterMinutes });
          // requeue dei NODI orfani del DAG sullo STESSO cadence (M7): un nodo
          // exploring/synthesizing senza heartbeat oltre soglia torna claimabile
          // (la sua generazione verrà ri-aperta on-demand dal dispatch se necessario).
          if (dispatchNode) await requeueNodes(db, staleAfterMinutes);
          // RETE DI SICUREZZA del ciclo di correzione, in DUE passi e con DUE
          // try/catch SEPARATI: un errore della riconciliazione non deve
          // saltare la promozione (e viceversa). Ognuno ha il suo messaggio.
          // Nessuno dei due deve far ripetere requeueStale a ogni giro né
          // portare il loop in backoff — li ritenta il prossimo tick.
          //
          // 1. PRIMA le correzioni `queued` orfane del loro job (A8c): una
          //    `queued` rimasta lì blocca la pending della sua PR, e la
          //    promozione qui sotto la salterebbe. Riconciliate, la pending
          //    parte in QUESTO stesso tick.
          try {
            const reconciled = await reconcileOrphans(db, {
              onError: (correctionId, error) => {
                if (reconcileWarned.has(correctionId)) return;
                reconcileWarned.add(correctionId);
                console.error(
                  `[stubwise-worker] correction: riconciliazione della correzione ${correctionId} fallita, la si ritenta a ogni tick senza riscriverlo (${error instanceof Error ? error.message : String(error)})`,
                );
              },
            });
            for (const id of reconciled) {
              console.error(`[stubwise-worker] correction: correzione ${id} chiusa dal tick (job terminale o assente)`);
            }
          } catch (err) {
            console.error(
              `[stubwise-worker] correction: riconciliazione delle correzioni orfane fallita (${err instanceof Error ? err.message : String(err)})`,
            );
          }
          // Sviluppo prodotti, fetta 2 (D5): i job fermi per blocco la cui task non è più bloccata ripartono.
          try {
            for (const id of await resumeUnblockedJobs(db)) console.error(`[stubwise-worker] blocco: job ${id} riaccodato, la task non è più bloccata`);
          } catch (err) {
            console.error(`[stubwise-worker] blocco: ripresa dei job sbloccati fallita (${err instanceof Error ? err.message : String(err)})`);
          }
          // 2. POI le `pending` su un ticket dove nessun job blocca più (A7).
          //    Una riga per ciascuna, che NON afferma una causa: può essere un
          //    punto di promozione mancato come, del tutto normalmente, la
          //    pending di un'altra PR dopo una review (la review promuove solo
          //    la sua).
          try {
            const promoted = await promoteStale(db, {
              onError: (pendingId, pr, error) => {
                if (stalePromotionWarned.has(pendingId)) return;
                stalePromotionWarned.add(pendingId);
                console.error(
                  `[stubwise-worker] correction: promozione della richiesta in attesa ${pendingId} (${pr.repositoryId}#${pr.prNumber}) fallita, la si ritenta a ogni tick senza riscriverlo (${error instanceof Error ? error.message : String(error)})`,
                );
              },
            });
            for (const id of promoted) {
              console.error(`[stubwise-worker] correction: richiesta in attesa ${id} avviata dal tick`);
            }
          } catch (err) {
            console.error(
              `[stubwise-worker] correction: rete di sicurezza delle richieste in attesa fallita (${err instanceof Error ? err.message : String(err)})`,
            );
          }
          // Potatura delle sessioni degli agenti (14 giorni, design §5.4), con
          // la stessa forma dei passi qui sopra: un errore (tabella assente,
          // DB giù) si logga e NON porta il loop in backoff né ripete il tick
          // — la si ritenta al prossimo.
          try {
            const pruned = await pruneSessions(db);
            if (pruned.sessions + pruned.events + pruned.inputs > 0) {
              console.error(
                `[stubwise-worker] sessioni degli agenti potate: ${pruned.sessions} sessioni, ${pruned.events} eventi, ${pruned.inputs} interventi`,
              );
            }
          } catch (err) {
            console.error(
              `[stubwise-worker] potatura delle sessioni fallita (${err instanceof Error ? err.message : String(err)})`,
            );
          }
          // Avanzato solo dopo il successo: se la requeue fallisce si
          // ritenta alla prossima iterazione, non tra requeueEveryMs.
          nextRequeueAt = Date.now() + requeueEveryMs;
        }

        // PRIORITÀ: i fix prima di tutto. Si satura `concurrency` con i fix
        // disponibili; SOLO se resta capacità (nessun fix in coda) si reclamano i
        // job-nodo del DAG, poi UN trigger di generazione per tick. Così le
        // generazioni di documentazione (lunghe e costose) non affamano i fix dei
        // bug, che restano la priorità del worker. Single-process: niente slot
        // dedicato, si condivide il budget di concorrenza. Politica loggata in index.ts.
        //
        // MUTUA ESCLUSIONE FIX↔GENERAZIONE (M7, per-PROGETTO in Fase 3): i fix dei
        // PROGETTI con una generazione attiva (worktree aperto su un loro repo) sono
        // ESCLUSI dal claim — un fix di progetto apre un worktree su TUTTI i suoi repo e un
        // `fetch --prune` cancellerebbe il ref checked-out del worktree (vedi claimNextJob
        // e registry.activeProjectIds). Gli altri fix restano reclamabili.
        const excluded = activeGenerationProjectIds ? [...activeGenerationProjectIds()] : [];
        let claimedFix = false;
        while (inFlight.size < concurrency && !signal?.aborted) {
          const job = await claim(db, excluded);
          if (!job) break;
          claimedFix = true;
          const task = runJob(db, job, handler).finally(() => {
            inFlight.delete(task);
          });
          inFlight.add(task);
        }

        // JOB-NODO del DAG: solo a fix esauriti e con capacità libera. PARALLELIZZANO
        // fino a `concurrency` (il DAG si espande in larghezza). Si SONDA con un
        // dispatch ATTESO sul solo CLAIM (non sull'esecuzione): `dispatchNode` ritorna
        // appena saputo se un nodo è stato reclamato, mentre l'esecuzione (agente +
        // join + eventuale finalizzazione) prosegue in background, tracciata in volo
        // via `track`. Se il claim trova un nodo si continua a riempire la capacità;
        // se la coda nodi è vuota il dispatch ritorna false e ci si ferma (niente
        // busy-spin di no-op). Vedi node-dispatch.ts.
        if (dispatchNode) {
          while (!claimedFix && inFlight.size < concurrency && !signal?.aborted) {
            const claimedNode = await dispatchNode((work) => {
              const task = work.finally(() => {
                inFlight.delete(task);
              });
              inFlight.add(task);
            });
            if (!claimedNode) break;
          }
        }

        // Trigger di generazione (orientamento): solo a fix esauriti e con capacità
        // libera. Uno per tick: il prossimo arriva al giro successivo, dopo aver
        // ridato priorità ai fix e ai nodi del DAG in corso.
        if (
          docHandler &&
          docHandlerOnError &&
          !claimedFix &&
          inFlight.size < concurrency &&
          !signal?.aborted
        ) {
          const docJob = await claimDoc(db);
          if (docJob) {
            const task = runDocJob(db, docJob, docHandler, docHandlerOnError).finally(() => {
              inFlight.delete(task);
            });
            inFlight.add(task);
          }
        }

        backoffMs = 0;
      } catch {
        // Errore DB transitorio (connessione caduta, failover): non
        // uccidere il loop, riprova con backoff esponenziale.
        backoffMs = backoffMs === 0 ? backoffBaseMs : Math.min(backoffMs * 2, backoffMaxMs);
        await sleep(backoffMs, signal);
        continue;
      }

      await sleep(pollMs, signal);
    }
  } finally {
    // Qualunque cosa accada al loop, i job in volo vanno attesi: runWorker
    // non si risolve mai lasciando handler orfani in esecuzione.
    await Promise.all(inFlight);
  }
}
