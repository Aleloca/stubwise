import {
  aiJobs,
  prCorrections,
  prReviewJobs,
  prReviews,
  projects,
  repositories,
  ticketRepositories,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import {
  colleagueCorrectionAllowed,
  isAdoptedBranchProtected,
  isCorrectablePr,
  stubwiseTicketNumber,
  prNumberFromUrl,
  type AiJobStatus,
  type HeldReason,
  type PrComment,
  type PrCorrectionTrigger,
  type PrCycle,
  type PrCycleState,
  type ProjectPermission,
} from "@stubwise/shared";
import { and, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { IN_FLIGHT_JOB_STATUSES } from "./actions.js";
import type { DbOrTx, Tx } from "./dispatch.js";
import { WEBHOOK_REVIEW_BODY_ID } from "./pr-correction-feedback.js";

/**
 * IL CICLO DI CORREZIONE di una PR aperta da Stubwise (design
 * `docs/plans/2026-09-30-pr-correction-loop-design.md`), condiviso fra SERVER
 * (il bottone, il webhook del provider, la riga di stato sul ticket) e WORKER
 * (la review che chiede modifiche, la correzione che ha pushato). Sta qui per
 * la stessa ragione di `project-timeline.ts`: due writer della stessa coda in
 * due app diverse sono esattamente due regole che poi divergono.
 *
 * Una correzione è una riga `pr_corrections` più, quando parte, una riga
 * `ai_jobs` con `correction_id`. Il CONTATORE dei giri automatici non si salva
 * da nessuna parte: si deriva dalle righe, così non può andare fuori sincrono.
 */

/** Dove: una PR di una repository. */
export interface PrRef {
  repositoryId: string;
  prNumber: number;
}

/** I trigger di una persona: azzerano il contatore della tornata. */
const HUMAN_TRIGGERS = ["stubwise", "provider"] as const;

/** Le righe di UNA PR. */
function onPr(pr: PrRef) {
  return and(
    eq(prCorrections.repositoryId, pr.repositoryId),
    eq(prCorrections.prNumber, pr.prNumber),
  );
}

/**
 * Quante correzioni AUTOMATICHE (`trigger='review'`) ha fatto la tornata
 * corrente della PR: quelle create DOPO l'ultima richiesta umana
 * (`stubwise`/`provider`), o tutte se una persona non ha mai chiesto niente.
 *
 * Le `cancelled` non contano in nessuno dei due sensi (una correzione annullata
 * con la PR chiusa non è né un giro né un azzeramento). Una richiesta umana
 * ancora `pending` azzera GIÀ: la tornata nuova comincia quando una persona
 * chiede, non quando la sua correzione riesce a partire — altrimenti il ciclo
 * automatico potrebbe fermarsi al tetto proprio mentre una persona ha appena
 * chiesto di andare avanti.
 *
 * A parità di istante l'automatica conta come PRECEDENTE all'umana (confronto `>` stretto): non è un giro della tornata nuova.
 *
 * La correzione `queued` in corso CONTA: è il giro che sta girando ("Giro 2 di
 * 3 · correzione in corso").
 */
export async function autoRoundsInCurrentSeries(db: DbOrTx, pr: PrRef): Promise<number> {
  // UNA sola query: la soglia dell'ultima richiesta umana è una subquery, così
  // il confronto resta in Postgres alla precisione dei microsecondi (un `Date`
  // JS la troncherebbe ai millisecondi) e non c'è una finestra fra due letture.
  const human = alias(prCorrections, "human");
  const lastHumanAt = db
    .select({ at: sql`max(${human.createdAt})` })
    .from(human)
    .where(
      and(
        eq(human.repositoryId, pr.repositoryId),
        eq(human.prNumber, pr.prNumber),
        inArray(human.trigger, [...HUMAN_TRIGGERS]),
        ne(human.status, "cancelled"),
      ),
    );
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(prCorrections)
    .where(
      and(
        onPr(pr),
        eq(prCorrections.trigger, "review"),
        ne(prCorrections.status, "cancelled"),
        // Lotto 4, D-1.2 (decisione di 46): una scartata (qualcuno ha pushato
        // prima) non conta nel tetto, come nel prototipo («doesn't count»).
        sql`${prCorrections.outcome} is distinct from 'discarded'`,
        sql`${prCorrections.createdAt} > coalesce((${lastHumanAt}), '-infinity'::timestamptz)`,
      ),
    );
  return row?.n ?? 0;
}

/** Cosa chiede una correzione. */
export interface EnqueueCorrectionInput {
  ticketId: string;
  repositoryId: string;
  prNumber: number;
  trigger: PrCorrectionTrigger;
  requestedByUserId?: string | null;
  requestedByProviderLogin?: string | null;
  /** Assente = l'ultima review completata della PR. */
  reviewId?: string | null;
  note?: string | null;
  providerFeedback?: PrComment[] | null;
  /**
   * I permessi di progetto di CHI AGISCE su Stubwise (il bottone «Chiedi
   * modifiche»): decidono `manualTrigger` del job
   * ({@link correctionManualTrigger}) e se può correggere una PR adottata
   * ({@link correctionActionAllowed}). Assente = nessun utente di Stubwise
   * (webhook della piattaforma, ciclo automatico): il job rispetta budget e
   * gate.
   */
  actorPermissions?: ActorPermissions | null;
}

/**
 * Esito. `jobId` è null solo per una `pending` (non ha ancora un job). I
 * rifiuti non scrivono NIENTE: il server li traduce nel 409 omonimo.
 * `pr_not_open`: la riga `ticket_repositories` della PR non è più aperta
 * (riletta SOTTO il lock: vedi {@link enqueueCorrection}); per il webhook e
 * per la review è un no-op. `pr_not_correctable`: la PR è aperta ma Stubwise
 * non può più correggerla (`isCorrectablePr`: un'adozione rilasciata nel
 * frattempo, 6 ott 2026) — anche lui riletto sotto il lock, così «Smetti di
 * correggere» e un «Request changes» in volo non lasciano una correzione su
 * una PR restituita.
 *
 * `status: "pending"` con `trigger='review'` ha due forme: una pending NUOVA
 * (giro automatico bloccato da un job su un'altra parte del ticket), oppure —
 * se sulla PR ce n'era già una — l'id di QUELLA, invariata: nessuna riga
 * scritta. Per il chiamante sono la stessa cosa: il giro partirà dopo.
 */
export type EnqueueCorrectionResult =
  | { ok: true; correctionId: string; status: "queued" | "pending"; jobId: string | null }
  | {
      ok: false;
      error:
        | "correction_in_flight"
        | "job_in_flight"
        | "pr_not_open"
        | "pr_not_correctable"
        | "adopted_branch_protected"
        | "forbidden"
        /** Area 8, F1, S8: l'impostazione delle PR dei colleghi non la lascia partire. */
        | "colleague_analysis_only";
    };

/**
 * Lo stesso lock advisory di `startRun` (`apps/server/src/services/jobs.ts`):
 * una correzione e un rilancio del fix sullo stesso ticket si serializzano.
 */
async function lockTicket(tx: Tx, ticketId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ticketId}))`);
}

/**
 * La riga `ticket_repositories` del ticket su quel repository è ANCORA la PR
 * aperta, e Stubwise può ancora correggerla? `prState = 'open'`, un `prUrl`,
 * e lo stesso numero (dalla colonna; per le righe storiche senza, dall'URL —
 * la stessa regola della rotta). Un numero diverso è una PR nuova dello
 * stesso ticket: quella vecchia non si corregge più. Poi la regola unica
 * `isCorrectablePr` (branch di Stubwise del ticket, o adottata e non
 * rilasciata).
 */
async function prStillCorrectable(
  tx: Tx,
  ticketId: string,
  pr: PrRef,
  actorPermissions: ActorPermissions | null | undefined,
  trigger: PrCorrectionTrigger,
): Promise<"ok" | "pr_not_open" | "pr_not_correctable" | "adopted_branch_protected" | "forbidden" | "colleague_analysis_only"> {
  const [row] = await tx
    .select({
      prState: ticketRepositories.prState,
      prUrl: ticketRepositories.prUrl,
      prNumber: ticketRepositories.prNumber,
      branch: ticketRepositories.branch,
      adoptedAt: ticketRepositories.adoptedAt,
      adoptionReleasedAt: ticketRepositories.adoptionReleasedAt,
      adoptedByUserId: ticketRepositories.adoptedByUserId,
      ticketNumber: tickets.number,
      protectedBranches: repositories.protectedBranches,
    })
    .from(ticketRepositories)
    .innerJoin(tickets, eq(tickets.id, ticketRepositories.ticketId))
    .innerJoin(repositories, eq(repositories.id, ticketRepositories.repositoryId))
    .where(and(eq(ticketRepositories.ticketId, ticketId), eq(ticketRepositories.repositoryId, pr.repositoryId)));
  if (!row || row.prState !== "open" || row.prUrl === null) return "pr_not_open";
  if ((row.prNumber ?? prNumberFromUrl(row.prUrl)) !== pr.prNumber) return "pr_not_open";
  if (!isCorrectablePr(row)) return "pr_not_correctable";
  // PR adottata col branch PROTETTO (7 ott 2026): per OGNI trigger — click,
  // giro automatico, piattaforma —, prima del ruolo: nessuno può farla partire.
  if (isAdoptedBranchProtected(row, row.protectedBranches)) return "adopted_branch_protected";
  // Il click «Chiedi modifiche» di un member su una PR ADOTTATA: no
  // (`correctionActionAllowed`). Solo il trigger `stubwise` ha un ruolo; il
  // ciclo automatico e la piattaforma restano invariati.
  if (trigger === "stubwise" && !correctionActionAllowed(actorPermissions, row)) return "forbidden";
  // Le PR dei colleghi (area 8, F1, S8): l'impostazione del repository e il
  // «Solo analisi» della PR, sotto lo stesso lock.
  if (!(await colleagueCorrectionPermitted(tx, { ...row, ...pr, trigger }))) return "colleague_analysis_only";
  return "ok";
}

/** Il trigger di una correzione come lo legge {@link colleagueCorrectionAllowed}. */
function gateTrigger(trigger: PrCorrectionTrigger): "automatic" | "provider" | "requested" {
  return trigger === "review" ? "automatic" : trigger === "provider" ? "provider" : "requested";
}

/**
 * Area 8, F1, S8 (invariante «Le PR dei colleghi»): l'impostazione lascia
 * partire (o proseguire fino al push) una correzione su questa PR? Una PR di
 * Stubwise (il branch del ticket) non la guarda mai. Per quella di un collega
 * legge `colleague_prs` del repository e il «Solo analisi» della PR (su
 * qualunque riga `pr_reviews` della PR), e passa da
 * {@link colleagueCorrectionAllowed}. La usano `enqueueCorrection` e il
 * worker prima del push.
 */
export async function colleagueCorrectionPermitted(
  db: DbOrTx,
  input: {
    repositoryId: string;
    prNumber: number;
    ticketNumber: number;
    branch: string;
    adoptedByUserId: string | null;
    trigger: PrCorrectionTrigger;
  },
): Promise<boolean> {
  if (stubwiseTicketNumber(input.branch) === input.ticketNumber) return true;
  const [repo] = await db
    .select({ mode: repositories.colleaguePrs })
    .from(repositories)
    .where(eq(repositories.id, input.repositoryId));
  if (!repo) return false;
  const [flag] = await db
    .select({ on: sql<boolean>`coalesce(bool_or(${prReviews.analysisOnly}), false)` })
    .from(prReviews)
    .where(and(eq(prReviews.repositoryId, input.repositoryId), eq(prReviews.prNumber, input.prNumber)));
  return colleagueCorrectionAllowed({
    mode: repo.mode,
    prAnalysisOnly: flag?.on === true,
    explicitlyAdopted: input.adoptedByUserId !== null,
    trigger: gateTrigger(input.trigger),
  });
}

/** La `queued` e la `pending` della PR (al più una ciascuna, per indice unico). */
async function openCorrections(
  db: DbOrTx,
  pr: PrRef,
): Promise<{ queued: string | null; pending: string | null }> {
  const rows = await db
    .select({ id: prCorrections.id, status: prCorrections.status })
    .from(prCorrections)
    .where(and(onPr(pr), inArray(prCorrections.status, ["queued", "pending"])));
  return {
    queued: rows.find((r) => r.status === "queued")?.id ?? null,
    pending: rows.find((r) => r.status === "pending")?.id ?? null,
  };
}

/**
 * Vero se la PR ha una correzione `pending` o `queued`. È la domanda che fix e
 * correzione si fanno DOPO {@link promotePendingForTicket}, per ogni loro PR:
 * con una correzione aperta la review NON si accoda — arriverà dopo il push di
 * quella correzione (design §6: la richiesta umana parte al posto della
 * review). La promozione è per ticket e ne dice solo gli id, per questo serve
 * una domanda per PR.
 */
export async function prHasOpenCorrection(db: DbOrTx, pr: PrRef): Promise<boolean> {
  const open = await openCorrections(db, pr);
  return open.queued !== null || open.pending !== null;
}

/**
 * QUANDO un job `ai_jobs` blocca una correzione sul suo ticket — l'UNICA
 * definizione, da riusare (`hasJobInFlight`, `promoteStalePendings` e
 * `canRequestCorrection` del ciclo), mai da ricopiare. La regola è UN LAVORO
 * PER TICKET, qualunque sia la PR:
 *
 * - un job in `IN_FLIGHT_JOB_STATUSES` (qualunque, correzioni comprese);
 * - un job parcheggiato in `held`, di QUALUNQUE tipo. `held` non è in
 *   `IN_FLIGHT_JOB_STATUSES` (quella lista risponde a un'altra domanda), ma un
 *   job fermo su limite/budget/gate RIPARTE da solo. Un FIX `held` che
 *   ripartisse dopo il push di una correzione andrebbe in conflitto sullo
 *   stesso branch; una CORREZIONE `held` sulla PR A deve bloccare anche la PR
 *   B, altrimenti la rete di sicurezza (`promoteStalePendings`) farebbe
 *   partire una seconda correzione sullo stesso ticket e al risveglio della
 *   prima ce ne sarebbero due in volo.
 *
 * (Fino alla revisione di A7 una correzione `held` restava fuori, lasciando
 * decidere alla sua riga `queued`: ma quella regola è per PR, e bastava una
 * seconda PR sullo stesso ticket per aggirarla.)
 */
export function jobBlocksCorrection(): SQL {
  return or(inArray(aiJobs.status, [...IN_FLIGHT_JOB_STATUSES]), eq(aiJobs.status, "held"))!;
}

/**
 * Vero se il ticket ha un job che blocca una correzione ({@link
 * jobBlocksCorrection}). Qualsiasi job, non solo l'ultimo come in `startRun`:
 * una correzione che partisse accanto a un fix vivo avrebbe due writer sullo
 * stesso branch.
 */
export async function hasJobInFlight(db: DbOrTx, ticketId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: aiJobs.id })
    .from(aiJobs)
    .where(and(eq(aiJobs.ticketId, ticketId), jobBlocksCorrection()))
    .limit(1);
  return row !== undefined;
}

async function latestCompletedReviewId(db: DbOrTx, pr: PrRef): Promise<string | null> {
  const [row] = await db
    .select({ id: prReviews.id })
    .from(prReviews)
    .where(
      and(
        eq(prReviews.repositoryId, pr.repositoryId),
        eq(prReviews.prNumber, pr.prNumber),
        eq(prReviews.status, "completed"),
      ),
    )
    .orderBy(desc(prReviews.createdAt))
    .limit(1);
  return row?.id ?? null;
}

async function insertCorrection(
  tx: Tx,
  input: EnqueueCorrectionInput,
  reviewId: string | null,
  status: "queued" | "pending",
): Promise<string> {
  const [row] = await tx
    .insert(prCorrections)
    .values({
      ticketId: input.ticketId,
      repositoryId: input.repositoryId,
      prNumber: input.prNumber,
      trigger: input.trigger,
      status,
      requestedByUserId: input.requestedByUserId ?? null,
      requestedByProviderLogin: input.requestedByProviderLogin ?? null,
      reviewId,
      note: input.note ?? null,
      providerFeedback: input.providerFeedback ?? null,
    })
    .returning({ id: prCorrections.id });
  return row!.id;
}

/**
 * Unisce due fotografie dei commenti del provider, deduplicando per `id`: a
 * parità di id vince la versione NUOVA (un commento modificato), nella
 * posizione della vecchia; i commenti nuovi si accodano.
 */
function mergeFeedback(
  existing: PrComment[] | null,
  incoming: PrComment[] | null | undefined,
): PrComment[] | null {
  if (incoming == null) return existing;
  if (existing === null) return incoming;
  const byId = new Map<string, PrComment>();
  for (const c of existing) byId.set(c.id, c);
  for (const c of incoming) byId.set(c.id, c);
  return [...byId.values()];
}

/**
 * Fonde una richiesta nella `pending` esistente (design §6: più "Request
 * changes" in attesa diventano una).
 *
 * - I commenti del provider si UNISCONO (dedup per `id`), mai si sostituiscono:
 *   due "Request changes" in attesa sono due insiemi di commenti da leggere.
 * - Una `pending` che porta commenti del provider (`providerFeedback !== null`)
 *   e riceve un CLICK resta `trigger='provider'` e tiene il suo
 *   `requestedByProviderLogin`: il click aggiunge solo `note`,
 *   `requestedByUserId` e `reviewId`. Altrimenti la correzione dimenticherebbe
 *   di essere nata da una review sul provider, e con lei la ragione per cui
 *   la pipeline deve rileggere quei commenti.
 * - Negli altri casi chi ha chiesto è l'ULTIMO; nota e review si sostituiscono
 *   solo se la richiesta nuova le porta.
 */
async function mergeIntoPending(
  tx: Tx,
  pendingId: string,
  input: EnqueueCorrectionInput,
  reviewId: string | null,
): Promise<string> {
  const [current] = await tx
    .select({ providerFeedback: prCorrections.providerFeedback })
    .from(prCorrections)
    .where(eq(prCorrections.id, pendingId));
  const existingFeedback = current?.providerFeedback ?? null;
  const keepProvider = existingFeedback !== null && input.trigger !== "provider";
  const providerFeedback = mergeFeedback(existingFeedback, input.providerFeedback);
  await tx
    .update(prCorrections)
    .set({
      ...(keepProvider
        ? {}
        : {
            trigger: input.trigger,
            requestedByProviderLogin: input.requestedByProviderLogin ?? null,
          }),
      requestedByUserId: input.requestedByUserId ?? null,
      ...(input.note != null ? { note: input.note } : {}),
      ...(providerFeedback !== existingFeedback ? { providerFeedback } : {}),
      ...(reviewId !== null ? { reviewId } : {}),
    })
    .where(eq(prCorrections.id, pendingId));
  return pendingId;
}

/**
 * I permessi di progetto di chi agisce o guarda, calcolati dal SERVER (mai
 * dal client) per il progetto del ticket.
 */
export type ActorPermissions = ReadonlySet<ProjectPermission>;

/**
 * LA regola di `manualTrigger` per il job di una correzione — in un posto
 * solo, chiamata da {@link createCorrectionJob} e dalla forzatura di una
 * correzione `held` in `startRun` (server). `manualTrigger` scavalca budget
 * mensile, tetto per ticket e gate di automazione (`checkBudgetsBeforeRun` del
 * worker): è VERO SOLO se chi agisce ha `plans.approve` nel progetto (il
 * maintainer di prima). Decide l'ATTORE, mai il trigger della riga:
 *
 * - senza `plans.approve` si ottiene la correzione (senza gate del piano) ma
 *   si rispetta il budget: a budget esaurito il job va `held` col commento
 *   dedicato e serve chi ha `plans.approve` per forzarla — è lo stesso divieto
 *   dell'operatore di CLAUDE.md («non può approvare da sé»), applicato alla
 *   spesa, e per questo segue lo stesso permesso;
 * - nessun attore (webhook "Request changes" della piattaforma, ciclo
 *   automatico, promozione a fine lavoro o dal tick): `false`. "Request
 *   changes" lo preme chiunque abbia scrittura sul repository, anche senza
 *   ruoli in Stubwise.
 */
export function correctionManualTrigger(
  actorPermissions: ActorPermissions | null | undefined,
): boolean {
  return actorPermissions?.has("plans.approve") ?? false;
}

/**
 * Il job di una correzione, con `manualTrigger` dalla regola unica
 * {@link correctionManualTrigger}. Niente gate del piano: una correzione non è
 * un piano nuovo (design §3).
 */
async function createCorrectionJob(
  tx: Tx,
  job: {
    ticketId: string;
    correctionId: string;
    actorPermissions: ActorPermissions | null | undefined;
    requestedByUserId: string | null;
  },
): Promise<string> {
  const [row] = await tx
    .insert(aiJobs)
    .values({
      ticketId: job.ticketId,
      status: "queued",
      correctionId: job.correctionId,
      manualTrigger: correctionManualTrigger(job.actorPermissions),
      requestedByUserId: job.requestedByUserId,
      planApprovalRequired: false,
      resumeMode: null,
      planText: null,
    })
    .returning({ id: aiJobs.id });
  return row!.id;
}

/**
 * `pending → queued` più il suo job. Da chiamare sotto il lock del ticket.
 *
 * `actorPermissions`: chi fa partire ADESSO la promozione — un click del
 * bottone fuso nella pending (`enqueueCorrection` con `actorPermissions`). Una pending che
 * porta commenti del provider resta `provider` anche dopo il click
 * (`mergeIntoPending`), ma la regola guarda chi agisce, non il trigger. Ogni
 * altra promozione (fine di un lavoro, tick) non ha attore: `manualTrigger`
 * false, qualunque sia il trigger della riga.
 */
async function promoteRow(
  tx: Tx,
  correctionId: string,
  reviewId: string | null,
  opts: { actorPermissions?: ActorPermissions | null } = {},
): Promise<string> {
  const [row] = await tx
    .update(prCorrections)
    .set({ status: "queued", ...(reviewId !== null ? { reviewId } : {}) })
    .where(and(eq(prCorrections.id, correctionId), eq(prCorrections.status, "pending")))
    .returning({
      ticketId: prCorrections.ticketId,
      requestedByUserId: prCorrections.requestedByUserId,
    });
  if (!row) throw new Error(`correzione ${correctionId} non più pending: promozione impossibile`);
  return createCorrectionJob(tx, {
    ticketId: row.ticketId,
    requestedByUserId: row.requestedByUserId,
    correctionId,
    actorPermissions: opts.actorPermissions ?? null,
  });
}

/**
 * Finestra entro cui un "Request changes" identico a quello di una correzione
 * `queued` della stessa PR è una RICONSEGNA del webhook, non una richiesta
 * nuova. Bitbucket ritenta una consegna fallita (timeout, 5xx) per un po' e
 * GitHub permette di riconsegnarla a mano: senza questa regola la seconda
 * consegna diventerebbe una `pending` e, a correzione finita, una SECONDA
 * correzione sulla stessa richiesta (e sullo stesso budget). Trenta minuti
 * coprono i tentativi automatici di Bitbucket e una riconsegna a mano fatta
 * subito. Dal vivo (B14 T41, 1 ott 2026) Bitbucket ritenta 3 volte in pochi
 * minuti con lo STESSO `X-Request-UUID`: quei tentativi li ferma già la dedup
 * in memoria del server (`createDeliveryDedupe`, 5'), e questa regola resta
 * la seconda difesa — server riavviato, ritentativo oltre i 5', riconsegna a
 * mano su GitHub (non verificata in B14); oltre, la stessa persona che rifà la stessa richiesta la sta
 * chiedendo davvero di nuovo (la correzione di prima non è bastata).
 */
export const REDELIVERY_WINDOW_MINUTES = 30;

/** Il testo della review che il webhook ha messo nella fotografia, o null. */
function webhookReviewBody(feedback: readonly PrComment[] | null | undefined): PrComment | null {
  return feedback?.find((c) => c.id === WEBHOOK_REVIEW_BODY_ID) ?? null;
}

/**
 * La correzione `queued` è la STESSA richiesta che arriva di nuovo? Stessa PR
 * (lo garantisce il chiamante), `trigger='provider'`, stesso
 * `requestedByProviderLogin`, nata da meno di {@link REDELIVERY_WINDOW_MINUTES}
 * e con la stessa voce {@link WEBHOOK_REVIEW_BODY_ID} (stesso testo a meno
 * degli spazi ai bordi; entrambe SENZA voce — sempre su Bitbucket, che non ha
 * il testo della review — contano come uguali).
 *
 * Su GitHub il worker, quando la correzione parte, rifà la fotografia e
 * SOSTITUISCE la voce del webhook con quella della review vera
 * (`review-<id>`, stesso autore e stesso testo: C8). Anche quella è la stessa
 * voce: è la stessa equivalenza che usa il worker per non mettere il testo
 * due volte.
 *
 * L'id dei commenti NON entra nel confronto: una riconsegna può avere un id
 * di consegna diverso ma la stessa richiesta (non i tentativi automatici di
 * Bitbucket, che tengono lo stesso: B14 T41). Il caso `pending` non passa di qui:
 * la fusione deduplica già per id della fotografia.
 */
async function isRedeliveryOfQueued(
  tx: Tx,
  queuedId: string,
  input: EnqueueCorrectionInput,
): Promise<{ jobId: string | null } | null> {
  const [row] = await tx
    .select({
      trigger: prCorrections.trigger,
      login: prCorrections.requestedByProviderLogin,
      providerFeedback: prCorrections.providerFeedback,
      jobId: aiJobs.id,
    })
    .from(prCorrections)
    .leftJoin(aiJobs, eq(aiJobs.correctionId, prCorrections.id))
    .where(
      and(
        eq(prCorrections.id, queuedId),
        sql`${prCorrections.createdAt} > now() - make_interval(mins => ${REDELIVERY_WINDOW_MINUTES})`,
      ),
    )
    .limit(1);
  if (!row || row.trigger !== "provider") return null;
  if ((row.login ?? null) !== (input.requestedByProviderLogin ?? null)) return null;
  const incoming = webhookReviewBody(input.providerFeedback);
  const existing = webhookReviewBody(row.providerFeedback);
  const sameVoice =
    incoming === null
      ? existing === null
      : (existing !== null && existing.body.trim() === incoming.body.trim()) ||
        (row.providerFeedback ?? []).some(
          (c) =>
            c.id.startsWith("review-") &&
            c.authorId === incoming.authorId &&
            c.body.trim() === incoming.body.trim(),
        );
  return sameVoice ? { jobId: row.jobId ?? null } : null;
}

/**
 * Accoda una correzione sulla PR — l'UNICO punto che scrive una riga
 * `pr_corrections` nuova. La tabella di decisione (trigger × cosa è in volo)
 * è nel piano della Tappa A e nei test: in breve, il bottone rifiuta se
 * qualcosa è in volo; la review rifiuta se sulla SUA PR c'è una `queued`, ma
 * se a bloccare è un job su un'altra parte del ticket diventa una `pending`
 * `trigger='review'` (o risponde con la pending già in fila sulla PR);
 * "Request changes" non si può rifiutare a chi l'ha premuto e diventa
 * `pending`; una `pending` libera parte al posto di qualunque richiesta nuova
 * (vince la persona).
 *
 * Il lock è lo stesso di `startRun` (`pg_advisory_xact_lock(hashtext(ticketId))`),
 * e ha tre conseguenze per chi la chiama:
 *
 * - accetta anche una transazione (dentro ne apre una annidata, un savepoint),
 *   ma il lock advisory vale fino al COMMIT della transazione ESTERNA: per
 *   tutto quel tempo ogni `startRun` sullo stesso ticket resta in attesa.
 *   Tenere corta la transazione esterna;
 * - protegge solo in READ COMMITTED (il default): sotto REPEATABLE READ lo
 *   snapshot è preso alla prima query, prima di ottenere il lock, e le letture
 *   non vedrebbero ciò che l'altro ha appena committato;
 * - dentro una transazione esterna va chiamata PRIMA di altre scritture su
 *   `ai_jobs`/`pr_corrections`: `startRun` prende il lock e POI scrive, e
 *   l'ordine inverso (righe bloccate, poi il lock) è un deadlock con lui.
 *
 * Sotto il lock, PRIMA di tutto, si rilegge che la PR sia ancora aperta
 * ({@link prStillCorrectable}): chi chiama l'ha letta fuori, e il webhook di
 * chiusura può averla chiusa nel frattempo. Il webhook scrive lo stato della
 * riga PRIMA di `cancelOpenCorrections`, che prende lo stesso lock: o questa
 * vede la PR chiusa e rifiuta (`pr_not_open`), o il suo inserimento è già
 * committato quando l'annullamento lo cerca. Nessuna `queued` orfana su una
 * PR chiusa.
 */
export async function enqueueCorrection(
  db: DbOrTx,
  input: EnqueueCorrectionInput,
): Promise<EnqueueCorrectionResult> {
  const pr: PrRef = { repositoryId: input.repositoryId, prNumber: input.prNumber };
  // Cast e non union: `transaction` su `Db | Tx` non è chiamabile per il
  // compilatore, ma entrambi la espongono (su una Tx è un savepoint).
  return (db as Db).transaction(async (tx): Promise<EnqueueCorrectionResult> => {
    await lockTicket(tx, input.ticketId);
    const still = await prStillCorrectable(tx, input.ticketId, pr, input.actorPermissions, input.trigger);
    if (still !== "ok") return { ok: false, error: still };
    const open = await openCorrections(tx, pr);
    const jobBusy = await hasJobInFlight(tx, input.ticketId);
    const reviewId = input.reviewId ?? (await latestCompletedReviewId(tx, pr));

    // GIRO AUTOMATICO bloccato dal lavoro su un'ALTRA parte del ticket (un
    // job che blocca, nessuna `queued` su QUESTA PR): non si perde, diventa
    // una `pending` con `trigger='review'` che partirà alla fine di quel
    // lavoro (promotePendingForTicket, o il tick). Se sulla PR c'è già una
    // pending (umana o automatica) non si crea e non si fonde niente: si
    // risponde con QUELLA — la richiesta in fila vale già per questa PR, e una
    // richiesta umana non deve prendere il trigger della review.
    if (input.trigger === "review" && open.queued === null && jobBusy) {
      if (open.pending !== null) {
        return { ok: true, correctionId: open.pending, status: "pending", jobId: null };
      }
      const correctionId = await insertCorrection(
        tx,
        { ...input, requestedByUserId: null, requestedByProviderLogin: null },
        reviewId,
        "pending",
      );
      return { ok: true, correctionId, status: "pending", jobId: null };
    }

    // RICONSEGNA dello stesso "Request changes" mentre la sua correzione è in
    // fila o in corso: si risponde con QUELLA, senza scrivere niente.
    if (input.trigger === "provider" && open.queued !== null) {
      const redelivered = await isRedeliveryOfQueued(tx, open.queued, input);
      if (redelivered !== null) {
        return { ok: true, correctionId: open.queued, status: "queued", jobId: redelivered.jobId };
      }
    }

    if (open.queued !== null || jobBusy) {
      if (input.trigger !== "provider") {
        return { ok: false, error: open.queued !== null ? "correction_in_flight" : "job_in_flight" };
      }
      const correctionId =
        open.pending !== null
          ? await mergeIntoPending(tx, open.pending, input, reviewId)
          : await insertCorrection(tx, input, reviewId, "pending");
      return { ok: true, correctionId, status: "pending", jobId: null };
    }

    if (open.pending !== null) {
      // Una richiesta umana aspettava e niente la blocca più: parte lei. Una
      // richiesta umana nuova ci si fonde; la review no — ha perso (§6).
      if (input.trigger !== "review") await mergeIntoPending(tx, open.pending, input, reviewId);
      const jobId = await promoteRow(tx, open.pending, reviewId, {
        actorPermissions: input.actorPermissions ?? null,
      });
      return { ok: true, correctionId: open.pending, status: "queued", jobId };
    }

    const correctionId = await insertCorrection(tx, input, reviewId, "queued");
    const jobId = await createCorrectionJob(tx, {
      ticketId: input.ticketId,
      correctionId,
      actorPermissions: input.actorPermissions ?? null,
      requestedByUserId: input.requestedByUserId ?? null,
    });
    return { ok: true, correctionId, status: "queued", jobId };
  });
}

/**
 * `queued → done`: il job della correzione è TERMINATO (qualunque esito — il
 * fallimento si legge da `ai_jobs.status`). Il worker la chiama nella STESSA
 * transazione che rende terminale il job (`completeJob`/`failJob` accettano una
 * `tx`), e solo se quella chiusura è riuscita (ownership del job ancora sua);
 * poi, fuori dalla transazione, `promotePendingForTicket`/la review: finché la
 * `queued` esiste, nessuna `pending` può partire. `false` = non era più
 * `queued` (es. annullata alla chiusura della PR): niente da fare.
 */
/** Come si è chiusa una correzione `done` (0220). */
export type PrCorrectionOutcome = "pushed" | "discarded" | "stopped";

export async function completeCorrection(db: DbOrTx, correctionId: string, outcome: PrCorrectionOutcome = "stopped"): Promise<boolean> {
  const rows = await db
    .update(prCorrections)
    // L'esito nello STESSO update guardato che la chiude (lotto 4): job e
    // correzione si chiudono insieme, e l'esito con loro.
    .set({ status: "done", outcome })
    .where(and(eq(prCorrections.id, correctionId), eq(prCorrections.status, "queued")))
    .returning({ id: prCorrections.id });
  return rows.length > 0;
}

/**
 * Fa partire la richiesta umana in attesa sulla PR, se niente la blocca più:
 * nessuna `queued` sulla PR e nessun job vivo sul ticket ({@link
 * hasJobInFlight}). Ritorna l'id della correzione promossa, o null (nessuna
 * pending, o ancora bloccata — resta lì, e la ripescherà il prossimo punto di
 * promozione: fine di una correzione, fine di un fix — aperto, fallito o
 * saltato —, fine di una review con QUALUNQUE verdetto).
 *
 * Il worker la chiama DOPO la transazione che chiude job e correzione: a una
 * correzione che ha pushato segue la `pending` AL POSTO della review (design §6).
 *
 * ⚠️ MAI chiamarla nella transazione in cui il job del chiamante non è ancora
 * terminale: `hasJobInFlight` vedrebbe quel job stesso e la pending non
 * partirebbe mai (nessun errore, solo un null). Prende lo stesso lock del
 * ticket di `enqueueCorrection`/`startRun`, e — come lì — dentro una
 * transazione esterna il lock resta attivo fino al COMMIT di quella esterna.
 *
 * Il job vivo blocca per TICKET, la pending è per PR: chi chiude il lavoro di
 * un ticket chiami {@link promotePendingForTicket}, non questa su una PR sola,
 * o la pending di un'altra PR dello stesso ticket resterebbe ferma.
 */
export async function promotePendingCorrection(db: DbOrTx, pr: PrRef): Promise<string | null> {
  return (db as Db).transaction(async (tx) => {
    const [pending] = await tx
      .select({ id: prCorrections.id, ticketId: prCorrections.ticketId })
      .from(prCorrections)
      .where(and(onPr(pr), eq(prCorrections.status, "pending")))
      .limit(1);
    if (!pending) return null;
    await lockTicket(tx, pending.ticketId);
    // Riletto SOTTO il lock: fra la prima lettura e il lock un'altra
    // transazione può averla promossa o annullata.
    const open = await openCorrections(tx, pr);
    if (open.pending !== pending.id || open.queued !== null) return null;
    if (await hasJobInFlight(tx, pending.ticketId)) return null;
    await promoteRow(tx, pending.id, await latestCompletedReviewId(tx, pr));
    return pending.id;
  });
}

/**
 * Porta allo stato VERO (`merged` / `closed_unmerged`) le righe
 * `ticket_repositories` ancora `open` di questa PR — stesso repository, stesso
 * numero (dalla colonna; per le righe storiche senza, dall'URL: la regola
 * unica di `@stubwise/shared`). Tocca SOLO `pr_state` e solo righe `open`: una
 * ri-consegna non trova niente. Ritorna i ticket toccati.
 *
 * Gira PRIMA di `cancelOpenCorrections` (vedi il commento nel ramo di
 * chiusura): è ciò che `enqueueCorrection` rilegge sotto il lock. Le
 * transazioni del ramo stubwise più sotto restano quelle di sempre (upsert,
 * commento, gate aggregato): questa scrittura le anticipa soltanto, e scrive
 * lo stato anche quando quei rami escono prima (ticket già chiuso o ripreso a
 * mano), dove la riga restava `open` su una PR che non lo era più.
 *
 * Due chiamanti, stesso percorso: il webhook di chiusura della PR
 * (`apps/server/src/routes/webhooks.ts`) e lo script una tantum
 * `backfill-pr-states` (G7), che allinea le righe rimaste `open` PRIMA che
 * il webhook le scrivesse. Sta qui e non nella rotta perché gli script del
 * server non importano da `src/` (`rootDir: scripts` nel loro build).
 */
export async function markPrRowsClosed(
  db: DbOrTx,
  pr: { repositoryId: string; prNumber: number },
  state: "merged" | "closed_unmerged",
): Promise<Set<string>> {
  return movePrRows(db, pr, "open", state);
}

/**
 * Una PR chiusa senza merge e poi RIAPERTA (GitHub `pull_request` `reopened`,
 * che `parsePrEvent` mappa su `opened`): le righe `ticket_repositories`
 * `closed_unmerged` di questa PR — stesso repository, stesso numero, con
 * ripiego sull'URL per le righe storiche, la regola di `markPrRowsClosed` —
 * tornano `open`. Una riga `merged` non si riapre mai (una PR mergiata non si
 * riapre, e il gate aggregato del `done` la conta già). Lo stato del ticket
 * NON si tocca: la chiusura l'ha portato a `triaged`, e se rimetterlo in
 * review è una decisione di chi riapre, non del webhook. Ritorna i ticket
 * toccati. Idempotente: una riconsegna non trova righe `closed_unmerged`.
 *
 * Il webhook la chiama SOLO su una riapertura esplicita
 * (`PrActivityEvent.reopened`, oggi solo GitHub): un `opened`/`updated`
 * qualunque — ripetuto o arrivato in ritardo dopo la chiusura — riaprirebbe a
 * torto una riga chiusa. Bitbucket Cloud non ha un evento di riapertura
 * (`ensureWebhook` sottoscrive created/updated/fulfilled/rejected/
 * changes_request_created), e una PR rifiutata NON si può riaprire: dalla UI
 * di una PR `DECLINED` non c'è nessuna azione di riapertura (B14 T42, 1 ott
 * 2026). Limitarla a GitHub è quindi corretto.
 */
export async function reopenPrRows(
  db: DbOrTx,
  pr: { repositoryId: string; prNumber: number },
): Promise<Set<string>> {
  // Difesa in profondità (6 ott 2026): una riga ADOTTATA e non rilasciata non
  // si riapre da sola. La chiusura rilascia già l'adozione
  // (`releaseAdoptionsOnPrClose`), quindi qui non dovrebbe mai arrivarne una;
  // se arrivasse (una chiusura che il webhook non ha visto), riaprirla
  // riaccenderebbe le correzioni su un branch di una persona senza che nessuno
  // l'abbia richiesto di nuovo.
  return movePrRows(db, pr, "closed_unmerged", "open", { skipActiveAdoptions: true });
}

/**
 * La PR di una riga ADOTTATA (6 ott 2026) si è chiusa, mergiata o no:
 * l'adozione si RILASCIA da sola. Una PR riaperta (GitHub) torna così a chi
 * l'ha aperta, e serve un'adozione nuova per correggerla ancora — mai il ciclo
 * che riparte in silenzio su un ticket review già chiuso. Stesso filtro di
 * {@link markPrRowsClosed} (repository + numero, con ripiego sull'URL), su
 * qualunque `pr_state`. Ritorna i ticket rilasciati (per il commento di
 * sistema). Idempotente: una riconsegna non trova righe da rilasciare.
 */
export async function releaseAdoptionsOnPrClose(
  db: DbOrTx,
  pr: { repositoryId: string; prNumber: number },
): Promise<string[]> {
  const rows = await db
    .select({ id: ticketRepositories.id, prUrl: ticketRepositories.prUrl, prNumber: ticketRepositories.prNumber })
    .from(ticketRepositories)
    .where(
      and(
        eq(ticketRepositories.repositoryId, pr.repositoryId),
        sql`${ticketRepositories.adoptedAt} is not null`,
        sql`${ticketRepositories.adoptionReleasedAt} is null`,
      ),
    );
  const ids = rows
    .filter((r) => (r.prNumber ?? (r.prUrl === null ? null : prNumberFromUrl(r.prUrl))) === pr.prNumber)
    .map((r) => r.id);
  if (ids.length === 0) return [];
  const released = await db
    .update(ticketRepositories)
    .set({ adoptionReleasedAt: new Date() })
    .where(and(inArray(ticketRepositories.id, ids), sql`${ticketRepositories.adoptionReleasedAt} is null`))
    .returning({ ticketId: ticketRepositories.ticketId });
  return [...new Set(released.map((r) => r.ticketId))];
}

/** Le righe di QUESTA PR (repository + numero, ripiego sull'URL) da `from` a `to`. */
async function movePrRows(
  db: DbOrTx,
  pr: { repositoryId: string; prNumber: number },
  from: "open" | "closed_unmerged",
  to: "open" | "merged" | "closed_unmerged",
  opts: { skipActiveAdoptions?: boolean } = {},
): Promise<Set<string>> {
  const rows = await db
    .select({ id: ticketRepositories.id, prUrl: ticketRepositories.prUrl, prNumber: ticketRepositories.prNumber })
    .from(ticketRepositories)
    .where(
      and(
        eq(ticketRepositories.repositoryId, pr.repositoryId),
        eq(ticketRepositories.prState, from),
        ...(opts.skipActiveAdoptions === true
          ? [sql`not (${ticketRepositories.adoptedAt} is not null and ${ticketRepositories.adoptionReleasedAt} is null)`]
          : []),
      ),
    );
  const ids = rows
    .filter((r) => (r.prNumber ?? (r.prUrl === null ? null : prNumberFromUrl(r.prUrl))) === pr.prNumber)
    .map((r) => r.id);
  if (ids.length === 0) return new Set();
  const updated = await db
    .update(ticketRepositories)
    .set({ prState: to })
    .where(and(inArray(ticketRepositories.id, ids), eq(ticketRepositories.prState, from)))
    .returning({ ticketId: ticketRepositories.ticketId });
  return new Set(updated.map((r) => r.ticketId));
}

/** La riga che il job annullato riceve nel log, nello stile di `queue.ts` del worker. */
const CANCELLED_LOG_LINE = "[correction] PR chiusa: correzione annullata\n";

/** Stati del job di una correzione che l'annullamento può ancora fermare. */
const CANCELLABLE_JOB_STATUSES = ["queued", "held"] as const;

/**
 * La PR si è chiusa (mergiata o rifiutata): le correzioni `pending` e `queued`
 * diventano `cancelled`, e i loro job che non sono ancora partiti (`queued`)
 * o sono parcheggiati (`held`, che il resume poller riaccoderebbe) diventano
 * `skipped`. Un job GIÀ in lavorazione non si tocca: è `runCorrection` a
 * ricontrollare lo stato della PR prima del push (design §7).
 *
 * Prende i lock dei ticket coinvolti (in ordine, niente deadlock) per non
 * incrociarsi con un `enqueueCorrection`/`promotePendingCorrection` a metà.
 * `lockTicketIds`: ticket da bloccare ANCHE se non hanno ancora una
 * correzione aperta visibile — il webhook passa quelli di cui ha appena
 * chiuso la riga PR, così un `enqueueCorrection` che ha letto la PR aperta
 * un attimo prima viene aspettato e la sua riga annullata.
 *
 * Ritorna i ticket (distinti, ordinati) delle correzioni annullate: sono gli
 * unici su cui ha senso ritentare la promozione delle `pending`.
 */
export async function cancelOpenCorrections(
  db: DbOrTx,
  pr: PrRef,
  opts: {
    lockTicketIds?: readonly string[];
    /**
     * La riga nel log dei job annullati. Default: la PR chiusa. Il rilascio di
     * un'adozione (6 ott 2026) passa la sua: «PR chiusa» sarebbe falso.
     */
    logLine?: string;
  } = {},
): Promise<string[]> {
  return (db as Db).transaction(async (tx) => {
    const open = await tx
      .select({ ticketId: prCorrections.ticketId })
      .from(prCorrections)
      .where(and(onPr(pr), inArray(prCorrections.status, ["pending", "queued"])));
    const toLock = new Set([...open.map((r) => r.ticketId), ...(opts.lockTicketIds ?? [])]);
    if (toLock.size === 0) return [];
    for (const ticketId of [...toLock].sort()) {
      await lockTicket(tx, ticketId);
    }
    const cancelled = await tx
      .update(prCorrections)
      .set({ status: "cancelled" })
      .where(and(onPr(pr), inArray(prCorrections.status, ["pending", "queued"])))
      .returning({ id: prCorrections.id, ticketId: prCorrections.ticketId });
    if (cancelled.length > 0) {
      const now = new Date();
      await tx
        .update(aiJobs)
        .set({
          status: "skipped",
          finishedAt: now,
          lastActivityAt: now,
          log: sql`${aiJobs.log} || ${opts.logLine ?? CANCELLED_LOG_LINE}`,
        })
        .where(
          and(
            inArray(
              aiJobs.correctionId,
              cancelled.map((c) => c.id),
            ),
            inArray(aiJobs.status, [...CANCELLABLE_JOB_STATUSES]),
          ),
        );
    }
    return [...new Set(cancelled.map((c) => c.ticketId))].sort();
  });
}

/** Le PR distinte con una `pending`, filtrate da `where`, in ordine stabile. */
async function prsWithPending(db: DbOrTx, where: SQL | undefined): Promise<PrRef[]> {
  return db
    .selectDistinct({ repositoryId: prCorrections.repositoryId, prNumber: prCorrections.prNumber })
    .from(prCorrections)
    .where(and(eq(prCorrections.status, "pending"), where))
    .orderBy(prCorrections.repositoryId, prCorrections.prNumber);
}

/**
 * Prova a far partire le `pending` di TUTTE le PR del ticket: il punto di
 * promozione da chiamare alla fine di una review, di un fix (qualunque esito) e
 * di una correzione. Il job vivo blocca per ticket, mentre la pending è per PR:
 * promuovere solo la PR del lavoro appena finito lascerebbe ferma per sempre
 * la pending di un'altra PR dello stesso ticket.
 *
 * Al più una parte davvero (la prima crea un job `queued`, che blocca le
 * altre): le restanti le ripesca il prossimo punto di promozione. Ritorna gli
 * id promossi. Stesse avvertenze di {@link promotePendingCorrection}.
 */
export async function promotePendingForTicket(db: DbOrTx, ticketId: string): Promise<string[]> {
  const promoted: string[] = [];
  for (const pr of await prsWithPending(db, eq(prCorrections.ticketId, ticketId))) {
    const id = await promotePendingCorrection(db, pr);
    if (id !== null) promoted.push(id);
  }
  return promoted;
}

/**
 * RETE DI SICUREZZA per il tick periodico del worker: promuove le `pending` dei
 * ticket su cui nessun job blocca più una correzione ({@link
 * jobBlocksCorrection}). Copre ogni punto di promozione mancato — un worker
 * morto fra la chiusura del job e la promozione, un errore ingoiato, un
 * percorso futuro che dimentica di chiamarla, e le pending di un'altra PR
 * dopo una review (la review promuove solo la SUA). Una `queued` ancora
 * presente la scarta già `promotePendingCorrection`.
 *
 * Best-effort PER RIGA: un errore su una pending va a `onError` (default: una
 * riga `console.warn`) e non ferma le altre. Il worker passa un `onError` che
 * avvisa una volta sola per id: la stessa riga fallirebbe a ogni tick.
 * Ritorna gli id promossi, così il chiamante logga una riga per ciascuno.
 */
export async function promoteStalePendings(
  db: DbOrTx,
  opts: { onError?: (pendingId: string, pr: PrRef, error: unknown) => void } = {},
): Promise<string[]> {
  const onError =
    opts.onError ??
    ((pendingId: string, pr: PrRef, error: unknown) => {
      console.warn(
        `[correction] promozione della pending ${pendingId} su ${pr.repositoryId}#${pr.prNumber} fallita:`,
        error,
      );
    });
  // Una pending per PR (indice unico): l'id identifica anche la PR.
  const candidates = await db
    .select({
      id: prCorrections.id,
      repositoryId: prCorrections.repositoryId,
      prNumber: prCorrections.prNumber,
    })
    .from(prCorrections)
    .where(
      and(
        eq(prCorrections.status, "pending"),
        sql`not exists (${db
          .select({ one: sql`1` })
          .from(aiJobs)
          .where(and(eq(aiJobs.ticketId, prCorrections.ticketId), jobBlocksCorrection()))})`,
      ),
    )
    .orderBy(prCorrections.repositoryId, prCorrections.prNumber);
  const promoted: string[] = [];
  for (const { id: pendingId, ...pr } of candidates) {
    try {
      const id = await promotePendingCorrection(db, pr);
      if (id !== null) promoted.push(id);
    } catch (error) {
      onError(pendingId, pr, error);
    }
  }
  return promoted;
}

/**
 * Gli stati TERMINALI di un job `ai_jobs`, per la riconciliazione delle
 * correzioni orfane ({@link reconcileOrphanCorrections}). Un ELENCO ESPLICITO,
 * non il complemento di {@link jobBlocksCorrection}, e il verso è voluto: se
 * uno stato nuovo dell'enum finisse qui per default, una correzione col job
 * ancora VIVO verrebbe chiusa e ne partirebbe un doppione — un danno
 * silenzioso. Con l'elenco esplicito, al peggio la correzione resta appesa:
 * si vede, e si recupera.
 *
 * Gli stati di attesa umana (`awaiting_plan_approval`, `awaiting_input`) sono
 * in `IN_FLIGHT_JOB_STATUSES`, e `held` blocca a sé: il lavoro non è finito.
 *
 * ⚠️ Uno stato NUOVO di `aiJobStatusSchema` obbliga a una scelta esplicita:
 * o qui (terminale) o fra quelli che bloccano (`IN_FLIGHT_JOB_STATUSES`/`held`).
 * Il test di PARTIZIONE in `pr-correction-cycle.test.ts` diventa rosso finché
 * non la si fa.
 */
export const TERMINAL_JOB_STATUSES = [
  "pr_opened",
  "pr_merged",
  "pr_closed",
  "failed",
  "skipped",
  // Sviluppo prodotti, fetta 4b: un lavoro finito senza PR (l'analisi).
  "completed",
] as const satisfies readonly AiJobStatus[];

/** La riga che il job di una correzione riconciliata riceve nel log. */
const reconciledLogLine = (jobStatus: string) =>
  `[correction] correzione chiusa dalla riconciliazione: il job era ${jobStatus}\n`;

/**
 * RETE DI SICUREZZA gemella di {@link promoteStalePendings}, da chiamare nel
 * tick del worker SUBITO PRIMA di lei: chiude (`queued → done`) le correzioni
 * `queued` rimaste ORFANE del loro job — il job è in uno stato terminale
 * ({@link TERMINAL_JOB_STATUSES}) oppure non esiste affatto.
 *
 * Il percorso normale è `completeCorrection` nella stessa transazione che rende
 * terminale il job. Ma un job può diventare terminale per altre strade: un'eccezione
 * non gestita nel handler (`failJob` chiamato fuori da `closeJobAndCorrection`),
 * il recovery degli stantii, un rollback manuale sul database, o un percorso
 * futuro che dimentica la correzione. Senza questa rete la `queued` resterebbe lì per sempre — stato
 * `correcting` eterno, bottone tolto, ogni `pending` della PR bloccata. I
 * percorsi terminali cambiano nel tempo; questa rete no.
 *
 * Per riga, sotto il lock del ticket (lo stesso di `startRun`/
 * `enqueueCorrection`/`promotePendingCorrection`) e con un UPDATE guardato
 * (`status = 'queued'`): non corre con `completeCorrection` del worker né con
 * un annullamento. Lo stato del job si RILEGGE sotto il lock: un job che nel
 * frattempo è ripartito (es. `held → queued`) lascia la correzione intatta. Al
 * job esistente si appende una riga di log. Non promuove niente: lo fa
 * `promoteStalePendings`, dopo, nello stesso tick.
 *
 * Best-effort PER RIGA, come `promoteStalePendings`: un errore va a `onError`
 * (default: `console.warn`) e non ferma le altre. Ritorna gli id riconciliati.
 */
export async function reconcileOrphanCorrections(
  db: DbOrTx,
  opts: { onError?: (correctionId: string, error: unknown) => void } = {},
): Promise<string[]> {
  const onError =
    opts.onError ??
    ((correctionId: string, error: unknown) => {
      console.warn(`[correction] riconciliazione della correzione ${correctionId} fallita:`, error);
    });
  const candidates = await db
    .select({ id: prCorrections.id, ticketId: prCorrections.ticketId })
    .from(prCorrections)
    .leftJoin(aiJobs, eq(aiJobs.correctionId, prCorrections.id))
    .where(
      and(
        eq(prCorrections.status, "queued"),
        or(sql`${aiJobs.id} is null`, inArray(aiJobs.status, [...TERMINAL_JOB_STATUSES])),
      ),
    )
    .orderBy(prCorrections.id);
  const reconciled: string[] = [];
  for (const { id, ticketId } of candidates) {
    try {
      const done = await (db as Db).transaction(async (tx) => {
        await lockTicket(tx, ticketId);
        // Riletto SOTTO il lock: il job può essere ripartito, o la correzione
        // chiusa da `completeCorrection`/annullata, fra la lettura e il lock.
        const [job] = await tx
          .select({ id: aiJobs.id, status: aiJobs.status })
          .from(aiJobs)
          .where(eq(aiJobs.correctionId, id));
        if (job && !(TERMINAL_JOB_STATUSES as readonly string[]).includes(job.status)) return false;
        const [row] = await tx
          .update(prCorrections)
          .set({ status: "done", outcome: "stopped" })
          .where(and(eq(prCorrections.id, id), eq(prCorrections.status, "queued")))
          .returning({ id: prCorrections.id });
        if (!row) return false;
        if (job) {
          await tx
            .update(aiJobs)
            .set({ log: sql`${aiJobs.log} || ${reconciledLogLine(job.status)}` })
            .where(eq(aiJobs.id, job.id));
        }
        return true;
      });
      if (done) reconciled.push(id);
    } catch (error) {
      onError(id, error);
    }
  }
  return reconciled;
}

/**
 * Annulla la `pending` della PR, se c'è (`pending → cancelled`; non ha ancora
 * un job). Per quando la PR non si può più correggere ma è ancora aperta — il
 * branch sparito (`BranchNotFoundError` nella correzione): senza, la rete di
 * sicurezza la ripromuoverebbe a ogni tick, e ogni giro fallirebbe allo stesso
 * modo. Sotto il lock del ticket, come la promozione, per non annullare una
 * riga che un altro sta promuovendo. Ritorna l'id annullato, o null.
 */
export async function cancelPendingCorrection(
  db: DbOrTx,
  pr: PrRef,
  /**
   * `trigger`: annulla la pending SOLO se ha questo trigger, riletto SOTTO il
   * lock (nell'UPDATE guardato). Serve a C10: un'approvazione annulla un giro
   * automatico ormai superato (`review`), mai una richiesta umana — e un click
   * fuso nella pending prima del lock ne cambia il trigger in `stubwise`, che
   * così resta intatta. Assente = qualunque trigger (comportamento di sempre).
   */
  opts: { trigger?: PrCorrectionTrigger } = {},
): Promise<string | null> {
  return (db as Db).transaction(async (tx) => {
    const [pending] = await tx
      .select({ id: prCorrections.id, ticketId: prCorrections.ticketId })
      .from(prCorrections)
      .where(and(onPr(pr), eq(prCorrections.status, "pending")))
      .limit(1);
    if (!pending) return null;
    await lockTicket(tx, pending.ticketId);
    const [row] = await tx
      .update(prCorrections)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(prCorrections.id, pending.id),
          eq(prCorrections.status, "pending"),
          ...(opts.trigger !== undefined ? [eq(prCorrections.trigger, opts.trigger)] : []),
        ),
      )
      .returning({ id: prCorrections.id });
    return row?.id ?? null;
  });
}

/** I fatti da cui si deriva lo stato: vedi la tabella di verità nel piano (Task A8). */
export interface PrCycleFacts {
  prOpen: boolean;
  /** C'è una correzione `queued` sulla PR. */
  correctionQueued: boolean;
  /**
   * C'è una correzione `pending` con `trigger='review'` sulla PR: un giro
   * AUTOMATICO messo in fila perché un altro lavoro del ticket blocca. Si
   * legge come correzione in arrivo (`correcting`), non come una richiesta
   * umana in attesa.
   */
  autoCorrectionPending: boolean;
  /** Review in coda (`pr_review_jobs`) o l'ultima non fallita è `running`. */
  reviewInProgress: boolean;
  /** L'ultima review `completed`. */
  lastCompletedReview: {
    verdict: "approve" | "request_changes" | null;
    createdAt: Date;
  } | null;
  /** L'ultima correzione `done` e se il suo job è fallito. */
  lastDoneCorrection: { createdAt: Date; jobFailed: boolean } | null;
  round: number;
  maxRounds: number;
}

/**
 * La precedenza degli stati, PURA (tabella di verità del piano, Tappa A,
 * Task A8). La prima regola che combacia vince:
 *
 * 1. PR aperta + correzione in corso (`queued`) o giro automatico in fila
 *    (`pending` `review`) → `correcting`;
 * 2. PR aperta + review in coda/in corso → `reviewing`;
 * 3–4. l'ultima correzione chiusa è PIÙ RECENTE dell'ultima review: se il suo
 *    job è fallito `correction_failed`, altrimenti `idle` (nessuno ha ancora
 *    guardato la versione corretta);
 * 5. nessuna review (o senza verdetto) → `idle`;
 * 6. `approve` → `approved`;
 * 7–9. `request_changes`: tetto 0 → `changes_requested`; round ≥ tetto →
 *    `stopped_at_cap`; altrimenti `changes_requested`.
 *
 * Con la PR non aperta le regole 1–2 non si applicano: le correzioni aperte
 * sono già annullate, e una review a metà non racconta più niente.
 */
export function resolvePrCycleState(f: PrCycleFacts): PrCycleState {
  if (f.prOpen && (f.correctionQueued || f.autoCorrectionPending)) return "correcting";
  if (f.prOpen && f.reviewInProgress) return "reviewing";
  const review = f.lastCompletedReview;
  const done = f.lastDoneCorrection;
  if (done && (!review || done.createdAt > review.createdAt)) {
    return done.jobFailed ? "correction_failed" : "idle";
  }
  if (!review || review.verdict === null) return "idle";
  if (review.verdict === "approve") return "approved";
  if (f.maxRounds > 0 && f.round >= f.maxRounds) return "stopped_at_cap";
  return "changes_requested";
}

/**
 * `canResume` del ciclo: la correzione è FERMA (`heldReason` non null) e chi
 * guarda può davvero riprenderla con *Run AI* (`startRun` la forza, con
 * `manualTrigger` = {@link correctionManualTrigger} dei SUOI permessi). Chi
 * ha `plans.approve` sempre; gli altri solo se non è ferma per budget —
 * ripresa da loro tornerebbe `held` per budget al primo controllo del worker,
 * perché il loro `manualTrigger` è false. Lo calcola il SERVER coi permessi
 * del viewer nel progetto, mai il client (stesso criterio di `canMerge`:
 * CLAUDE.md, «I due divieti dell'operatore»).
 */
/**
 * Su una PR ADOTTATA (7 ott 2026, decisione del maintainer) «Chiedi
 * modifiche» in Stubwise e la ripresa di una correzione ferma sono di chi ha
 * `prs.adopt` nel progetto (prima: un ADMIN): il branch è di una persona, e
 * decidere cosa ci finisce sopra spetta a chi può affidarlo. Sulle PR che
 * Stubwise apre per i suoi ticket non cambia niente (si chiedono modifiche
 * con `corrections.request`, come prima), e nemmeno per il ciclo
 * automatico e il «Request changes» della piattaforma (filtrato dal permesso
 * di scrittura lassù): quelli non hanno un ruolo su Stubwise.
 *
 * UNA regola: la usano `derivePrCycle` (`canRequestCorrection`/`canResume`,
 * letti dai client), `enqueueCorrection` (sotto il lock), la rotta delle
 * correzioni e `startRun` (la ripresa). Mai copiata nei client.
 */
export function correctionActionAllowed(
  actorPermissions: ActorPermissions | null | undefined,
  row: { adoptedAt: Date | string | null; adoptionReleasedAt: Date | string | null },
): boolean {
  const adopted = row.adoptedAt !== null && row.adoptionReleasedAt === null;
  return !adopted || (actorPermissions?.has("prs.adopt") ?? false);
}

export function canResumeCorrection(
  heldReason: HeldReason | null,
  viewerPermissions: ActorPermissions | null | undefined,
): boolean {
  if (heldReason === null) return false;
  return correctionManualTrigger(viewerPermissions) || heldReason !== "budget";
}

/**
 * Il ciclo di UNA PR di un ticket, come la riga sotto la PR lo racconta (web e
 * app lo LEGGONO dalla risposta del dettaglio ticket, non lo ricostruiscono).
 * `null` = la PR non è di Stubwise (o non c'è ancora): niente ciclo, niente
 * bottone. Sette letture per PR (riga del ticket, correzioni, due su
 * `pr_reviews`, `pr_review_jobs`, job che blocca, giri della tornata): si
 * chiama per ogni voce PR del dettaglio di UN ticket, non su liste.
 *
 * «Correzione più recente della review» (regole 3–4) confronta
 * `pr_corrections.created_at`, cioè l'ora della RICHIESTA, non quella della
 * chiusura (`updated_at` si sposta con `completeCorrection`). Caso limite
 * accettato: una review creata MENTRE la correzione gira (sulla versione
 * precedente al push) risulta più recente della correzione, e finché non
 * arriva la review della versione nuova lo stato può mostrare quel verdetto
 * stantio.
 *
 * `lastRequest.name` ha un ripiego (login ↔ email) e può essere `""`: una
 * richiesta dal bottone il cui utente è stato cancellato (`requested_by_user_id`
 * SET NULL) non ha né email né login. In quel caso il client omette «da X».
 *
 * Le `pending` si leggono per TRIGGER: una umana (`stubwise`/`provider`) è
 * `pendingRequest` e `lastRequest`; una `review` è un giro automatico in fila
 * (stato `correcting`, e conta già in `round`, come in
 * {@link autoRoundsInCurrentSeries}).
 */
export async function derivePrCycle(
  db: DbOrTx,
  input: {
    ticketId: string;
    repositoryId: string;
    /**
     * I permessi di progetto di CHI GUARDA: decidono `canResume` (vedi
     * {@link canResumeCorrection}) e `canRequestCorrection` su una PR
     * adottata. Assente = nessun permesso, il più restrittivo: un chiamante
     * che lo dimentica non promette a nessuno un'azione che non può fare.
     */
    viewerPermissions?: ActorPermissions;
  },
): Promise<PrCycle | null> {
  const [tr] = await db
    .select({
      branch: ticketRepositories.branch,
      prUrl: ticketRepositories.prUrl,
      prState: ticketRepositories.prState,
      prNumber: ticketRepositories.prNumber,
      maxRounds: projects.prCorrectionMaxRounds,
      provider: repositories.provider,
      ticketNumber: tickets.number,
      adoptedAt: ticketRepositories.adoptedAt,
      adoptionReleasedAt: ticketRepositories.adoptionReleasedAt,
      adoptedByUserId: ticketRepositories.adoptedByUserId,
      protectedBranches: repositories.protectedBranches,
    })
    .from(ticketRepositories)
    .innerJoin(tickets, eq(tickets.id, ticketRepositories.ticketId))
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .innerJoin(repositories, eq(repositories.id, ticketRepositories.repositoryId))
    .where(
      and(
        eq(ticketRepositories.ticketId, input.ticketId),
        eq(ticketRepositories.repositoryId, input.repositoryId),
      ),
    );
  // Solo una PR che Stubwise può correggere (`isCorrectablePr` di
  // @stubwise/shared, la regola unica: il branch `stubwise/ticket-<N>` del
  // TICKET stesso, o una PR adottata e non rilasciata): è la condizione della
  // rotta delle correzioni, quindi un ciclo mostrato è un bottone che funziona.
  if (!tr || tr.prUrl === null || !isCorrectablePr(tr)) return null;
  // Riga senza `pr_number` (scritta da un worker precedente alla 0081 dopo il
  // backfill): la regola unica di @stubwise/shared, null se non combacia.
  const prNumber = tr.prNumber ?? prNumberFromUrl(tr.prUrl);
  if (prNumber === null) return null;
  const pr: PrRef = { repositoryId: input.repositoryId, prNumber };
  // La STESSA regola del rifiuto di `enqueueCorrection`: un bottone spento qui
  // è un 409 là, e viceversa.
  const branchProtected = isAdoptedBranchProtected(tr, tr.protectedBranches);

  const corrections = await db
    .select({
      status: prCorrections.status,
      trigger: prCorrections.trigger,
      createdAt: prCorrections.createdAt,
      updatedAt: prCorrections.updatedAt,
      login: prCorrections.requestedByProviderLogin,
      email: users.email,
      jobId: aiJobs.id,
      jobStatus: aiJobs.status,
      jobHeldReason: aiJobs.heldReason,
    })
    .from(prCorrections)
    .leftJoin(users, eq(users.id, prCorrections.requestedByUserId))
    .leftJoin(aiJobs, eq(aiJobs.correctionId, prCorrections.id))
    .where(and(onPr(pr), ne(prCorrections.status, "cancelled")))
    .orderBy(desc(prCorrections.createdAt), desc(prCorrections.id));

  const reviewOnPr = and(
    eq(prReviews.repositoryId, pr.repositoryId),
    eq(prReviews.prNumber, pr.prNumber),
  );
  const [lastLive] = await db
    .select({ status: prReviews.status })
    .from(prReviews)
    .where(and(reviewOnPr, inArray(prReviews.status, ["running", "completed"])))
    .orderBy(desc(prReviews.createdAt))
    .limit(1);
  const [lastCompleted] = await db
    .select({ verdict: prReviews.verdict, createdAt: prReviews.createdAt })
    .from(prReviews)
    .where(and(reviewOnPr, eq(prReviews.status, "completed")))
    .orderBy(desc(prReviews.createdAt))
    .limit(1);
  const [reviewJob] = await db
    .select({ id: prReviewJobs.id })
    .from(prReviewJobs)
    .where(
      and(eq(prReviewJobs.repositoryId, pr.repositoryId), eq(prReviewJobs.prNumber, pr.prNumber)),
    )
    .limit(1);
  // La regola del job che blocca è UNA (`jobBlocksCorrection`, `held` compreso):
  // qui si riusa, mai si ricopia.
  const jobBusy = await hasJobInFlight(db, input.ticketId);
  const round = await autoRoundsInCurrentSeries(db, pr);
  // Le PR dei colleghi (registro, area 8): lo stesso cancello di
  // `enqueueCorrection` per «Chiedi modifiche» (trigger `stubwise`), o il
  // bottone c'è e la rotta risponde 409 `colleague_analysis_only`.
  const colleagueAllows = await colleagueCorrectionPermitted(db, {
    repositoryId: pr.repositoryId,
    prNumber: pr.prNumber,
    ticketNumber: tr.ticketNumber,
    branch: tr.branch,
    adoptedByUserId: tr.adoptedByUserId,
    trigger: "stubwise",
  });

  const isHuman = (t: PrCorrectionTrigger) => t === "stubwise" || t === "provider";
  const prOpen = tr.prState === "open";
  const queuedRow = corrections.find((c) => c.status === "queued");
  const queued = queuedRow !== undefined;
  const autoPending = corrections.some((c) => c.status === "pending" && c.trigger === "review");
  const done = corrections.find((c) => c.status === "done");
  const human = corrections.find((c) => isHuman(c.trigger));

  const state = resolvePrCycleState({
    prOpen,
    correctionQueued: queued,
    autoCorrectionPending: autoPending,
    reviewInProgress: reviewJob !== undefined || lastLive?.status === "running",
    lastCompletedReview: lastCompleted ?? null,
    lastDoneCorrection: done
      ? { createdAt: done.createdAt, jobFailed: done.jobStatus === "failed" }
      : null,
    round,
    maxRounds: tr.maxRounds,
  });

  // La correzione in corso è FERMA (job `held`): la riga di stato dice
  // perché, invece di "in correzione" all'infinito. Solo con `correcting`
  // (PR aperta): con la PR chiusa la correzione è già annullata. Un `held`
  // senza motivo scritto (job di un worker vecchio) si legge `other`.
  const heldReason: HeldReason | null =
    state === "correcting" && queuedRow?.jobStatus === "held"
      ? (queuedRow.jobHeldReason ?? "other")
      : null;

  return {
    state,
    round,
    maxRounds: tr.maxRounds,
    // Solo una PERSONA in attesa: un giro automatico in fila è `correcting`.
    pendingRequest: corrections.some((c) => c.status === "pending" && isHuman(c.trigger)),
    lastRequest: human
      ? {
          via: human.trigger === "provider" ? "provider" : "stubwise",
          // La piattaforma è quella della repository: "Request changes" arriva
          // solo dal provider che la ospita.
          platform: human.trigger === "provider" ? tr.provider : null,
          name:
            (human.trigger === "provider"
              ? (human.login ?? human.email)
              : (human.email ?? human.login)) ?? "",
          // L'ora della RICHIESTA: `updated_at` solo per una `pending` (la
          // fusione la rinnova); su una chiusa si è spostato col push.
          at: (human.status === "pending" ? human.updatedAt : human.createdAt).toISOString(),
        }
      : null,
    // La stessa condizione per cui `enqueueCorrection` (trigger `stubwise`) NON
    // rifiuterebbe: un bottone mostrato è un bottone che funziona. Una pending
    // (umana o automatica) non toglie il bottone: il click vi si fonde.
    canRequestCorrection:
      prOpen && !queued && !jobBusy && !branchProtected && colleagueAllows && correctionActionAllowed(input.viewerPermissions, tr),
    heldReason,
    canResume:
      !branchProtected &&
      // La stessa impostazione delle PR dei colleghi di «Chiedi modifiche» (revisione del lotto 1).
      colleagueAllows &&
      canResumeCorrection(heldReason, input.viewerPermissions) &&
      correctionActionAllowed(input.viewerPermissions, tr),
    // Insieme a `heldReason`: l'id che «Riprendi» rimanda a run-ai
    // (`resumeCorrectionJobId`), perché il server forzi QUESTA correzione e
    // nessun'altra cosa.
    heldJobId: heldReason !== null ? (queuedRow?.jobId ?? null) : null,
    blockedReason: branchProtected ? "adopted_branch_protected" : null,
  };
}
