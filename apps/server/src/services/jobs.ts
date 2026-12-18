/**
 * Servizio dei job AI: unica fonte di verità su chi può lanciare un run, su
 * come un run nasce (o riprende) e su cosa succede quando un piano viene
 * approvato o rifiutato. Le rotte HTTP ci passano attraverso invece di scrivere
 * `ai_jobs` a mano, così ogni superficie (oggi `/api/tickets/:id/run-ai` e le
 * due di approvazione) applica le stesse regole.
 *
 * Modello dei permessi (dal 22 ott 2026, prima i ruoli della Fase 0): conta
 * `plans.approve` nel progetto del ticket, calcolato dal server.
 *  - chi ce l'ha (il MAINTAINER di prima) approva i piani e può far partire il
 *    fix diretto;
 *  - chi non ce l'ha (l'OPERATOR) propone il lavoro, ma non lo approva. Ogni
 *    run che chiede si ferma sul gate del piano prima di toccare il codice —
 *    SALVO che qualcuno con `plans.approve` abbia pre-approvato il piano CORRENTE del
 *    ticket (fase 7, `POST /tickets/:id/pre-approve-plan`): `startRun` legge
 *    `planPreApproved` confrontando `tickets.plan_approved_digest` col
 *    digest del piano attuale (`planDigest`, `@stubwise/db`) — un'eventuale
 *    riscrittura del piano lo fa decadere da solo. `requirePlanApproval`
 *    (i run nati da una proposta del sistema) vince SEMPRE sulla
 *    pre-approvazione, anche per un maintainer.
 */
import {
  CANCEL_REQUEST_CLEARED,
  aiJobs,
  comments,
  openBlockerOf,
  planDigest,
  prCorrections,
  projectDecisions,
  projects,
  projectTaskTypes,
  recordDecision,
  repositories,
  ticketRepositories,
  tickets,
  type Db,
} from "@stubwise/db";
import { t } from "@stubwise/i18n";
import {
  canResumeCorrection,
  colleagueCorrectionPermitted,
  correctionActionAllowed,
  aiBudgetState,
  completeCorrection,
  correctionManualTrigger,
  IN_FLIGHT_JOB_STATUSES,
  publishNotification,
} from "@stubwise/notifications";
import { isAdoptedBranchProtected, type ProjectPermission } from "@stubwise/shared";
import { and, count, desc, eq, isNull, like, notInArray, sql } from "drizzle-orm";
import { projectPermissionsOfUser } from "../auth/access.js";
import { ticketUrl } from "../ingest/shared.js";
import { getContentLanguage } from "../settings.js";
import { propagateDecision } from "./notifications-propagation.js";
import { notifyTaskActivity } from "./task-notify.js";

/**
 * Chi chiede l'azione col solo ruolo d'istanza derivato: lo usano ancora i
 * servizi non passati ai permessi di progetto (inbox, domande, backlog…).
 */
export type Actor = { id: string; role: "admin" | "member" };

/**
 * Chi chiede l'azione: `id` per l'audit sul job, `permissions` = i SUOI
 * permessi nel progetto del ticket, calcolati dal server (rotta: hook
 * `config.access`; altri chiamanti: `projectPermissionsOfUser`).
 */
export type ProjectActor = { id: string; permissions: ReadonlySet<ProjectPermission> };

/**
 * L'attore con i SUOI permessi nel progetto del ticket, per i chiamanti che
 * non passano dall'hook `config.access` (azioni dell'inbox, Slack, pulse).
 * Ticket inesistente o progetto invisibile → nessun permesso: il servizio
 * risponde poi `ticket_not_found` o `forbidden` come per chiunque.
 */
export async function projectActorForTicket(
  db: Db,
  actorId: string,
  ticketId: string,
): Promise<ProjectActor> {
  const [ticket] = await db
    .select({ projectId: tickets.projectId })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  const permissions = ticket ? await projectPermissionsOfUser(db, actorId, ticket.projectId) : null;
  return { id: actorId, permissions: permissions ?? new Set() };
}

/**
 * Stati in cui un job è VIVO: in coda, in lavorazione dal worker, o fermo su un
 * piano che aspetta una risposta. Rilanciare su uno di questi significherebbe
 * scippare il lavoro in corso (il worker che lo sta eseguendo perderebbe la
 * ownership a metà), perciò `startRun` rifiuta con `job_in_flight` invece di
 * riscrivere la riga come faceva la vecchia rotta.
 *
 * La lista vive in `@stubwise/notifications` (`actions.ts`), dove serve anche a
 * decidere se una notifica può offrire il `relaunch`: qui viene RI-ESPORTATA
 * col suo nome storico, così le due non possono divergere.
 */
export const IN_FLIGHT = IN_FLIGHT_JOB_STATUSES;

export type StartRunResult =
  | { ok: true; jobId: string; status: "queued" | "awaiting_plan_approval" }
  | { ok: false; error: "ticket_not_found" | "job_in_flight"; jobStatus?: string }
  // Area 9, F4: l'ultimo job del ticket non è più quello atteso (`expectLatestJobId`).
  | { ok: false; error: "latest_changed"; jobStatus?: undefined }
  // Senza `runs.start` nel progetto del ticket. Le guardie stanno già prima
  // (hook della rotta, `actorAllows` dell'inbox e del pulse): questa è la
  // difesa in profondità, come `plans.approve` nelle funzioni sul piano.
  | { ok: false; error: "forbidden" }
  // Un operatore che prova a forzare una correzione ferma per BUDGET: solo un
  // maintainer scavalca il budget (E7), e la forzatura di un member tornerebbe
  // `held` al primo controllo del worker. Niente scritto.
  | { ok: false; error: "needs_maintainer" }
  // Rimandi, lotto 4 (D-7.1): budget mensile finito e chi avvia non lo scavalca (senza `plans.approve`).
  | { ok: false; error: "budget_exhausted"; jobStatus?: undefined }
  // «Riprendi» su una correzione che NON è più quella ferma che la schermata
  // mostrava (annullata con la PR mergiata, riconciliata, finita, o superata
  // da un job più recente): con `resumeCorrectionJobId` non si cade nel
  // rilancio generico — che dopo una correzione terminale avvierebbe un FIX
  // nuovo. Niente scritto.
  | { ok: false; error: "correction_not_held" }
  // Un ticket di tipo `review` (la review automatica di una PR che Stubwise
  // non ha aperto) non si «lavora» con un fix: ripartirebbe dal branch di
  // default e non toccherebbe la PR rivista. Con l'ADOZIONE (6 ott 2026) un
  // ticket review ha i job delle sue correzioni, e una correzione fallita
  // pubblica `job.failed` — la cui card in inbox e su Slack offre «Rilancia».
  // L'unico run ammesso è la ripresa della correzione ferma. Niente scritto.
  | { ok: false; error: "review_ticket_not_runnable" }
  // La ripresa di una correzione ferma su una PR ADOTTATA il cui branch è nel
  // frattempo diventato PROTETTO (7 ott 2026, `isAdoptedBranchProtected`):
  // ripartirebbe solo per fallire nel worker. Niente scritto.
  | { ok: false; error: "adopted_branch_protected" }
  // La ripresa di una correzione ferma su una PR di un collega con «Solo
  // analisi» o il repository «spento» (area 8, F1, S8). Niente scritto.
  | { ok: false; error: "colleague_analysis_only" }
  // Sviluppo prodotti, fetta 2 (D5): la task ha un bloccante aperto (suo o di un antenato): il lavoro non parte.
  // `blockerId` serve al messaggio, che lo nomina solo a chi lo vede. Niente scritto.
  | { ok: false; error: "blocked_by_open"; blockerId: string };

export interface StartRunInput {
  ticketId: string;
  /**
   * Area 9, F4: chiamato DENTRO la transazione di `startRun`, solo se il job è
   * ripartito, con il suo id. Serve a scrivere nella stessa transazione ciò
   * che deve esistere esattamente quando il job riparte (la voce del registro
   * `job.retried`, invariante di `change-log.md`). Se lancia, la transazione
   * si annulla: niente ripartenza.
   */
  afterInTx?: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0], jobId: string) => Promise<void>;
  /**
   * Area 9, F4: l'ultimo job del ticket che il chiamante ha visto. Verificato
   * sotto il lock: diverso → `latest_changed`, niente scritto.
   */
  expectLatestJobId?: string;
  actor: ProjectActor;
  /**
   * `"ai_plan"` forza il flusso normale (triage + pianificazione) anche se il
   * ticket ha già un piano salvato: è l'unico valore ammesso.
   */
  mode?: "ai_plan";
  /**
   * Rilancio "con istruzioni": salta il triage e riparte dal fix, che rilegge i
   * commenti del team lasciati sul ticket. Perde contro il piano salvato.
   */
  withInstructions?: boolean;
  /**
   * URL pubblico dell'istanza (PUBLIC_URL), per il link al ticket nella
   * notifica `job.plan_review` del ramo parcheggiato. Assente = il link è il
   * solo path (stessa convenzione di `ingest/shared.ts`). Il servizio non
   * conosce fastify: la rotta glielo passa con `publicUrlOrUndefined(app)`.
   */
  publicUrl?: string;
  /**
   * Forza il gate del piano ANCHE per un maintainer: `planApprovalRequired`
   * acceso e, col piano salvato, parcheggio diretto in `awaiting_plan_approval`
   * invece della partenza in execute. Serve ai run che nascono da un
   * suggerimento del sistema (il "Procedi con X" del pulse, fase 2): chi clicca
   * accetta una proposta, non ha letto un piano — quindi nulla si esegue prima
   * che qualcuno lo approvi davvero. Assente/false = comportamento invariato
   * (passa dal gate solo chi non ha `plans.approve`).
   */
  requirePlanApproval?: boolean;
  /**
   * «Riprendi» di UNA correzione ferma: l'id del suo job `held`
   * (`cycle.heldJobId` del dettaglio ticket). Presente, `startRun` forza
   * QUEL job solo se è ancora l'ultimo del ticket, di una correzione e
   * `held`; altrimenti `correction_not_held` senza scrivere niente. Assente =
   * comportamento di sempre (lo usa solo la rotta run-ai; l'inbox no).
   */
  resumeCorrectionJobId?: string;
}

/**
 * Avvia (o rilancia) il run AI di un ticket. Riusa l'ultimo job del ticket se
 * è concluso **e non è di una correzione**, altrimenti ne crea uno nuovo; se
 * invece è ancora in volo non tocca nulla e ritorna `job_in_flight`. Il job
 * `held` di una correzione ancora in coda lo **forza** (stesso job,
 * `correction_id` intatto, niente gate del piano) con `manualTrigger` della
 * regola unica `correctionManualTrigger`: solo chi ha `plans.approve` scavalca
 * il budget.
 *
 * ESECUZIONE DIRETTA DAL PIANO SALVATO: con `implementationPlan` sul ticket e
 * senza `mode:"ai_plan"`, il job parte in execute-diretta (`resumeMode`
 * `"execute"`, `planText` = piano): il worker salta triage e pianificazione.
 * Il piano salvato ha la precedenza su `withInstructions` — è la scelta più
 * forte, c'è già un piano da eseguire.
 *
 * GATE DEL PIANO PER GLI OPERATOR: chi non ha `plans.approve` non può far
 * partire codice senza che qualcuno che ce l'ha abbia approvato. Se ha un piano salvato il job nasce già
 * `awaiting_plan_approval` (stesso stato che il worker produce con
 * `parkForPlanApproval`); se non ce l'ha parte `queued` con
 * `planApprovalRequired`, così il worker si fermerà a piano pronto (gate letto
 * dal worker in `resolveFixMode`: Task 3 della fase 0).
 *
 * `requirePlanApproval` estende lo stesso gate a un attore qualsiasi (anche un
 * maintainer): è il guardrail dei run che nascono da una proposta del sistema.
 *
 * Nel ramo che parcheggia subito (gate + piano salvato) è QUESTA funzione a
 * pubblicare `job.plan_review`: è l'unico `awaiting_plan_approval` che non nasce
 * dal worker, e senza la notifica la richiesta di approvazione resterebbe muta.
 *
 * Tutta la decisione (lettura dell'ultimo job + UPDATE o INSERT) sta in una
 * transazione aperta da un lock advisory sul ticket: due rilanci concorrenti si
 * serializzano, così il secondo VEDE il job appena accodato dal primo e risponde
 * `job_in_flight` invece di accodarne un altro.
 */
export async function startRun(db: Db, input: StartRunInput): Promise<StartRunResult> {
  const { ticketId, actor } = input;
  const [ticket] = await db
    .select({
      id: tickets.id,
      implementationPlan: tickets.implementationPlan,
      // Un ticket `review` accetta solo la ripresa di una correzione ferma.
      type: tickets.type,
      // Pre-approvazione del piano (fase 7): letta qui, non altrove, perché
      // decide se un member scavalca il gate. Vedi `planPreApproved` sotto.
      planApprovedAt: tickets.planApprovedAt,
      planApprovedDigest: tickets.planApprovedDigest,
      // Il resto serve alla notifica del ramo parcheggiato (vedi in fondo).
      number: tickets.number,
      title: tickets.title,
      projectId: tickets.projectId,
      projectName: projects.name,
      // Sviluppo prodotti, fetta 4b: la strada del lavoro la dice il tipo della task.
      claudeWork: projectTaskTypes.claudeWork,
    })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .leftJoin(projectTaskTypes, eq(projectTaskTypes.id, tickets.taskTypeId))
    .where(eq(tickets.id, ticketId));
  if (!ticket) return { ok: false, error: "ticket_not_found" };
  if (!actor.permissions.has("runs.start")) return { ok: false, error: "forbidden" };
  // Rimandi, lotto 4 (D-7.1, il maintainer): a budget MENSILE finito un avvio a
  // mano lo rifiuta subito chi non ha `plans.approve` nel progetto (prima la
  // richiesta passava e il worker la fermava `held`). Chi ce l'ha lo scavalca
  // come sempre (`manualTrigger`, «Il budget di una correzione lo scavalca solo
  // chi ha plans.approve»). Niente scritto. docs/invariants/providers.md.
  if (!actor.permissions.has("plans.approve") && (await aiBudgetState(db)).exhausted) return { ok: false, error: "budget_exhausted" };
  // Sviluppo prodotti, fetta 2 (D5): niente lavoro su una task bloccata; il worker ricontrolla al claim (`held: blocked`).
  const blocker = await openBlockerOf(db, ticketId);
  if (blocker) return { ok: false, error: "blocked_by_open", blockerId: blocker.blockerId };

  // Sviluppo prodotti, fetta 4b: una task di un tipo «analisi» fa lavorare Claude
  // senza codice. Nessun piano e quindi nessun gate (P3: restano budget,
  // `runs.start`, blocco e lock); il worker rilegge il tipo al claim.
  const analysis = ticket.type === "task" && ticket.claudeWork === "analysis";
  const useSavedPlan = !analysis && ticket.implementationPlan !== null && input.mode !== "ai_plan";
  // resumeMode: "execute" col piano salvato; altrimenti "fix" se withInstructions
  // (riparte dal fix scavalcando il triage), else null (si rifà il triage).
  const resumeMode = analysis ? null : useSavedPlan ? "execute" : input.withInstructions ? "fix" : null;
  // planText: il piano salvato in esecuzione diretta, altrimenti azzerato (un
  // piano residuo di un run precedente non deve sopravvivere al re-triage).
  const planText = useSavedPlan ? ticket.implementationPlan : null;

  // Pre-approvazione del piano (fase 7): un maintainer può approvare in
  // anticipo il piano CORRENTE del ticket (`POST /tickets/:id/pre-approve-plan`).
  // Vale SOLO quando questo run eseguirà davvero quel piano (`useSavedPlan`):
  // con `mode: "ai_plan"` il member sta chiedendo una pianificazione NUOVA, e
  // il digest approvato — per quanto combaci col testo salvato — non descrive
  // ciò che sta per girare. Il confronto è sul digest, non solo su
  // `planApprovedAt`: qualunque riscrittura del piano lo fa decadere da solo
  // (vedi `planDigest` in `@stubwise/db`).
  const planPreApproved =
    useSavedPlan &&
    ticket.planApprovedAt !== null &&
    ticket.planApprovedDigest === planDigest(ticket.implementationPlan!);

  // Passa dal gate chi non può approvare da sé (senza `plans.approve`) SENZA un
  // piano già pre-approvato, e chiunque, permessi a parte, avvii un run che il
  // chiamante ha marcato come da approvare (`requirePlanApproval` vince
  // SEMPRE: chi clicca "Procedi" su una proposta del sistema non ha letto un
  // piano).
  const needsApproval =
    !analysis && ((!actor.permissions.has("plans.approve") && !planPreApproved) || input.requirePlanApproval === true);
  const status = needsApproval && useSavedPlan ? "awaiting_plan_approval" : "queued";
  const values = {
    status,
    manualTrigger: true,
    resumeMode,
    planText,
    requestedByUserId: actor.id,
    // Acceso per TUTTI i run che passano dal gate, anche quello già
    // parcheggiato: se il maintainer rifiuta il piano, la ripianificazione
    // dovrà fermarsi di nuovo sul gate.
    planApprovalRequired: needsApproval,
    workKind: analysis ? "analysis" : "code",
    // Review della 4b (A1): un avvio da una persona non ha un'esecuzione d'origine.
    automationRunId: null,
  } as const;

  const result = await db.transaction(async (tx): Promise<StartRunResult> => {
    const outcome = await (async (): Promise<StartRunResult> => {
      // Lock advisory di transazione sul ticket (stesso pattern del setup admin
      // in routes/auth.ts): serializza i rilanci concorrenti SULLO STESSO ticket
      // e si rilascia da solo al commit. Senza, due richieste su un ticket senza
      // job leggerebbero entrambe "nessun job" e ne accoderebbero due.
      // Un'eventuale collisione di hashtext serializza due ticket diversi:
      // innocuo, il lock si tiene per pochi millisecondi.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ticketId}))`);

      // L'ultimo job del ticket (per createdAt, id come spareggio): è quello che
      // la timeline mostra in cima e che l'utente intende rilanciare.
      const [latest] = await tx
        .select({
          id: aiJobs.id,
          status: aiJobs.status,
          correctionId: aiJobs.correctionId,
          heldReason: aiJobs.heldReason,
        })
        .from(aiJobs)
        .where(eq(aiJobs.ticketId, ticketId))
        .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id))
        .limit(1);

      // Area 9, F4 (review M1): il rilancio dallo Stato dell'istanza chiede di
      // rimettere in coda QUEL job fallito. Se sotto il lock l'ultimo job del
      // ticket è un altro (nato nel frattempo, magari una correzione ferma), non
      // si tocca niente: il rilancio generico non forza mai una correzione.
      if (input.expectLatestJobId !== undefined && latest?.id !== input.expectLatestJobId) {
        return { ok: false, error: "latest_changed" };
      }

      // «Riprendi» chiede QUELLA correzione ferma, non un rilancio qualunque.
      // Una schermata vecchia può mostrarla `held` quando nel frattempo è stata
      // annullata (PR mergiata → job `skipped`), riconciliata (job `failed`) o
      // ripresa da qualcun altro: senza questo controllo il ramo del job
      // terminale qui sotto avvierebbe un FIX COMPLETO NUOVO, con
      // `manualTrigger` true e quindi oltre il budget. Sotto il lock del ticket,
      // prima di ogni scrittura; se combacia si prosegue nella forzatura di
      // sempre (permesso `needs_maintainer` compreso).
      if (
        input.resumeCorrectionJobId !== undefined &&
        !(
          latest &&
          latest.id === input.resumeCorrectionJobId &&
          latest.correctionId !== null &&
          latest.status === "held"
        )
      ) {
        return { ok: false, error: "correction_not_held" };
      }

      if (latest && isInFlight(latest.status)) {
        return { ok: false, error: "job_in_flight", jobStatus: latest.status };
      }

      // Il job di una CORREZIONE (ciclo post-PR) ancora `held` — tipicamente
      // per budget: il ciclo automatico, un "Request changes" della piattaforma e
      // il bottone di un member non hanno manualTrigger, e il resume poller non
      // riaccoda un held per budget — si FORZA: stesso job, `correction_id`
      // intatto (non è in `set`). `manualTrigger` è la regola UNICA di
      // `@stubwise/notifications` (`correctionManualTrigger`): solo chi ha
      // `plans.approve` scavalca il budget. Chi non ce l'ha la rimette in coda, ma a budget esaurito il
      // worker la riferma `held` per budget: per quella serve un maintainer (la
      // riga di stato lo dice con `cycle.canResume`). Il worker la esegue come la
      // correzione che era. `manualTrigger` lo decide CHI AGISCE ORA, non chi
      // l'aveva avviata: chi senza `plans.approve` riprende una correzione ferma
      // per `limit` avviata da chi ce l'ha la DECLASSA (`manualTrigger` true → false),
      // e a budget esaurito il worker la fermerà `held` per budget. È voluto:
      // scavalcare il budget è una decisione di spesa, e conta chi la prende. Niente gate del piano: una correzione
      // non è un piano nuovo (design §3), e un `awaiting_plan_approval` con
      // `correction_id` non avrebbe consumatori. Un fix nuovo al suo posto
      // lascerebbe la correzione `queued` per sempre, e sarebbe rifiutato al push.
      if (latest && latest.correctionId !== null && latest.status === "held") {
        // La regola di chi può riprenderla è quella della riga di stato
        // (`canResumeCorrection`, `cycle.canResume`): un member non forza una
        // correzione ferma per budget. Si risponde PRIMA di scrivere.
        if (!canResumeCorrection(latest.heldReason ?? "other", actor.permissions)) {
          return { ok: false, error: "needs_maintainer" };
        }
        // Su una PR ADOTTATA la ripresa è di chi ha `prs.adopt` (7 ott 2026,
        // `correctionActionAllowed`, la stessa regola di `cycle.canResume`).
        const [adoption] = await tx
          .select({
            branch: ticketRepositories.branch,
            adoptedAt: ticketRepositories.adoptedAt,
            adoptionReleasedAt: ticketRepositories.adoptionReleasedAt,
            adoptedByUserId: ticketRepositories.adoptedByUserId,
            protectedBranches: repositories.protectedBranches,
            repositoryId: prCorrections.repositoryId,
            prNumber: prCorrections.prNumber,
          })
          .from(prCorrections)
          .innerJoin(
            ticketRepositories,
            and(
              eq(ticketRepositories.ticketId, prCorrections.ticketId),
              eq(ticketRepositories.repositoryId, prCorrections.repositoryId),
            ),
          )
          .innerJoin(repositories, eq(repositories.id, prCorrections.repositoryId))
          .where(eq(prCorrections.id, latest.correctionId));
        // Branch protetto PRIMA del ruolo: nessuno la può riprendere, e dire a
        // un member «la riprende un maintainer» sarebbe falso.
        if (adoption && isAdoptedBranchProtected(adoption, adoption.protectedBranches)) {
          return { ok: false, error: "adopted_branch_protected" };
        }
        if (adoption && !correctionActionAllowed(actor.permissions, adoption)) {
          return { ok: false, error: "needs_maintainer" };
        }
        // Le PR dei colleghi (area 8, F1, S8): una ripresa è una richiesta in
        // Stubwise; «spento» o «Solo analisi» sulla PR la fermano.
        if (
          adoption &&
          !(await colleagueCorrectionPermitted(tx, { ...adoption, ticketNumber: ticket.number, trigger: "stubwise" }))
        ) {
          return { ok: false, error: "colleague_analysis_only" };
        }
        const forced = await tx
          .update(aiJobs)
          .set({
            status: "queued",
            manualTrigger: correctionManualTrigger(actor.permissions),
            requestedByUserId: actor.id,
            planApprovalRequired: false,
            startedAt: null,
            finishedAt: null,
            error: null,
            // Un annullamento vale per il tentativo di prima (`CANCEL_REQUEST_CLEARED`).
            ...CANCEL_REQUEST_CLEARED,
            lastActivityAt: sql`now()`,
          })
          // Guardato anche sul MOTIVO letto: il permesso qui sopra è stato
          // deciso su quel motivo. Se nel frattempo il job è ripassato `held`
          // per un altro (es. `limit` → `budget`), un member non deve forzarlo
          // col permesso del motivo vecchio.
          .where(
            and(
              eq(aiJobs.id, latest.id),
              eq(aiJobs.status, "held"),
              latest.heldReason === null ? isNull(aiJobs.heldReason) : eq(aiJobs.heldReason, latest.heldReason),
            ),
          )
          .returning({ id: aiJobs.id });
        if (forced.length === 0) {
          const [current] = await tx
            .select({ status: aiJobs.status })
            .from(aiJobs)
            .where(eq(aiJobs.id, latest.id));
          return { ok: false, error: "job_in_flight", jobStatus: current?.status };
        }
        return { ok: true, jobId: latest.id, status: "queued" };
      }

      // Un ticket `review` (vedi `review_ticket_not_runnable`): passata la
      // forzatura della correzione ferma qui sopra, nient'altro parte.
      if (ticket.type === "review") return { ok: false, error: "review_ticket_not_runnable" };

      // Il job TERMINALE di una correzione non si ricicla: rimesso in coda con
      // `correction_id` ancora valorizzato, il worker lo eseguirebbe come una
      // correzione — worktree sul branch della PR, niente triage — invece che
      // come il fix che si sta chiedendo. Si crea un job nuovo (il ramo
      // d'inserimento sotto), e quello della correzione resta legato a lei: è la
      // storia con cui `derivePrCycle` legge l'esito della correzione.
      if (latest && latest.correctionId === null) {
        // UPDATE guardato sugli stati NON in volo: il lock esclude gli altri
        // startRun, ma non chi tocca il job da fuori (il claim del worker o il
        // resume poller possono portare un `held` a `queued` proprio ora). In quel
        // caso 0 righe → si rilegge lo stato per rispondere il vero motivo.
        const updated = await tx
          .update(aiJobs)
          .set({
            ...values,
            startedAt: null,
            finishedAt: null,
            error: null,
            // Un annullamento vale per il tentativo di prima (`CANCEL_REQUEST_CLEARED`).
            ...CANCEL_REQUEST_CLEARED,
            lastActivityAt: sql`now()`,
          })
          .where(and(eq(aiJobs.id, latest.id), notInArray(aiJobs.status, [...IN_FLIGHT])))
          .returning({ id: aiJobs.id });
        if (updated.length === 0) {
          const [current] = await tx
            .select({ status: aiJobs.status })
            .from(aiJobs)
            .where(eq(aiJobs.id, latest.id));
          return { ok: false, error: "job_in_flight", jobStatus: current?.status };
        }
        return { ok: true, jobId: latest.id, status };
      }

      const [created] = await tx
        .insert(aiJobs)
        .values({ ticketId, ...values })
        .returning({ id: aiJobs.id });
      return { ok: true, jobId: created!.id, status };
    })();
    // Area 9, F4: ciò che il chiamante deve scrivere INSIEME alla ripartenza
    // (la voce del registro), nella stessa transazione: se lancia, niente
    // ripartenza e niente voce.
    if (outcome.ok && input.afterInTx) await input.afterInTx(tx, outcome.jobId);
    return outcome;
  });

  // Il ramo che parcheggia SUBITO il job (gate + piano salvato) è
  // l'unico punto in cui un `awaiting_plan_approval` nasce senza passare dal
  // worker: se non notificasse qui, la richiesta di approvazione resterebbe
  // muta (il worker emette `job.plan_review` solo quando pianifica lui).
  // Best-effort e FUORI transazione: l'esito della rotta non dipende dalla
  // notifica (publishNotification non lancia comunque mai).
  if (result.ok && result.status === "awaiting_plan_approval") {
    await publishNotification(
      db,
      {
        kind: "job.plan_review",
        ticketNumber: ticket.number,
        ticketTitle: ticket.title,
        projectName: ticket.projectName,
        ticketUrl: await ticketUrl(db, input.publicUrl, ticket.id),
      },
      { projectId: ticket.projectId, ticketId: ticket.id, jobId: result.jobId },
    );
  }
  return result;
}

export type ResolvePlanResult =
  | {
      ok: true;
      jobId: string;
      /**
       * Righe d'inbox chiuse dalla decisione (le copie `job.plan_review` di
       * tutti i destinatari). Il loro rispecchiamento su Slack è GIÀ stato
       * accodato da qui: il chiamante non deve rifarlo, gli id servono solo a
       * riferire cos'è cambiato.
       */
      changedNotificationIds: string[];
      /** Rifiuto senza istruzioni: il lavoro si è fermato e il ticket è libero (il chiamante promuove le richieste in fila). */
      stopped: boolean;
    }
  | { ok: false; error: "ticket_not_found" | "plan_not_pending" | "plan_changed" | "forbidden" };

export interface ResolvePlanInput {
  ticketId: string;
  actor: ProjectActor;
  /**
   * `"execute"` approva (il piano si esegue), `"fix"` rifiuta: con le
   * `instructions` si ripianifica, senza il lavoro si ferma (`skipped`).
   */
  mode: "execute" | "fix";
  /**
   * Indicazioni con cui rilanciare la pianificazione: finiscono in un commento
   * `authorType: "user"` sul ticket, cioè esattamente dove il worker rilegge le
   * "indicazioni del team" per costruire il prompt di re-plan.
   */
  instructions?: string;
  /**
   * Il digest del piano che chi decide ha LETTO (area 3): se il piano del job
   * nel frattempo è cambiato, niente si decide (`plan_changed`). Facoltativo:
   * senza, come prima (web vecchio, app mobile).
   */
  expectedPlanDigest?: string;
}

/**
 * Approva (`execute`) o rifiuta (`fix`) il piano fermo sul gate. Solo chi ha
 * `plans.approve` nel progetto: è la decisione che sblocca la scrittura di
 * codice. La rotta lo dichiara in `config.access`, e il servizio lo RIPETE
 * (difesa in profondità: anche l'inbox e Slack passano da qui).
 *
 * Verifica il ticket, individua l'ultimo job in `awaiting_plan_approval` e, in
 * una transazione, fa un UPDATE CONDIZIONATO a quello stato: se 0 righe →
 * `plan_not_pending` (idempotente contro doppi click e race). Altrimenti
 * inserisce nella stessa transazione le eventuali istruzioni del team e il
 * commento di sistema. `execute` conserva il piano, `fix` lo azzera.
 *
 * CHIUDE ANCHE L'INBOX. Decidere su un piano rende obsolete le notifiche
 * `job.plan_review` di TUTTI i destinatari, non solo di chi ha deciso e non solo
 * sulla superficie da cui ha deciso: la propagazione sta qui, nel servizio, così
 * la ottengono per costruzione la pagina ticket
 * (`POST /tickets/:id/approve-plan`), l'inbox e Slack. Finché è vissuta nelle
 * sole `executeAction` + handler Slack, una decisione presa dalla pagina ticket
 * lasciava le copie aperte e i DM con i bottoni di una scelta già fatta.
 */
export async function resolvePlan(db: Db, input: ResolvePlanInput): Promise<ResolvePlanResult> {
  const { ticketId, actor, mode } = input;
  if (!actor.permissions.has("plans.approve")) return { ok: false, error: "forbidden" };

  const [ticket] = await db
    // Titolo e progetto servono al registro decisioni (fase 5): la voce si
    // intitola col ticket ed è ancorata al progetto.
    .select({ id: tickets.id, title: tickets.title, projectId: tickets.projectId })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  if (!ticket) return { ok: false, error: "ticket_not_found" };

  // Si prende l'ultimo job IN STATO awaiting_plan_approval, non l'ultimo job in
  // assoluto: un job più recente in altro stato renderebbe altrimenti
  // irraggiungibile un piano genuinamente in attesa.
  const [latest] = await db
    .select({ id: aiJobs.id, correctionId: aiJobs.correctionId })
    .from(aiJobs)
    .where(and(eq(aiJobs.ticketId, ticketId), eq(aiJobs.status, "awaiting_plan_approval")))
    .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id))
    .limit(1);
  if (!latest) return { ok: false, error: "plan_not_pending" };

  const lang = await getContentLanguage(db);
  const instructions = input.instructions?.trim();
  // RIFIUTO SENZA ISTRUZIONI = IL LAVORO SI FERMA (scelta del maintainer, 29
  // nov 2026): il job si chiude `skipped`, terminale come un «Annulla il
  // lavoro» (`cancel-run.ts`). Ripianificare senza sapere cosa cambiare
  // rifarebbe lo stesso piano; con le istruzioni si ripianifica come prima.
  const stop = mode === "fix" && !instructions;
  // planText: conservato in execute (è il piano approvato), azzerato in fix.
  // Il riassunto "in breve" (fase 5) segue il piano nello STESSO oggetto e non
  // in una scrittura a parte: è la faccia leggibile di QUEL piano, e un
  // riassunto sopravvissuto alla ripianificazione resterebbe nelle card
  // dell'inbox a descrivere un piano che non esiste più.
  const planTextUpdate = mode === "fix" ? { planText: null, planSummary: null } : {};

  const resolved = await db.transaction(async (tx) => {
    // Fermare è un'uscita dal lavoro come «Annulla il lavoro»: lo stesso lock
    // del ticket di `startRun`/`cancelRun`, così un avvio non si incrocia.
    if (stop) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ticketId}))`);
    const updated = await tx
      .update(aiJobs)
      .set(
        stop
          ? {
              status: "skipped",
              ...planTextUpdate,
              finishedAt: sql`now()`,
              lastActivityAt: sql`now()`,
              // Chi ha fermato il lavoro, come in `cancelRun`.
              cancelRequestedAt: sql`now()`,
              cancelRequestedByUserId: actor.id,
            }
          : {
              status: "queued",
              resumeMode: mode,
              ...planTextUpdate,
              startedAt: null,
              finishedAt: null,
              error: null,
              // Un annullamento chiesto prima del parcheggio non vale per la ripresa.
              ...CANCEL_REQUEST_CLEARED,
              lastActivityAt: sql`now()`,
            },
      )
      .where(
        and(
          eq(aiJobs.id, latest.id),
          eq(aiJobs.status, "awaiting_plan_approval"),
          // Lo stesso digest di `planDigest` (sha256 del testo in UTF-8, hex),
          // calcolato da Postgres sotto lo stesso UPDATE guardato: il confronto
          // e la decisione sono atomici.
          input.expectedPlanDigest === undefined
            ? undefined
            : sql`encode(sha256(convert_to(coalesce(${aiJobs.planText}, ''), 'UTF8')), 'hex') = ${input.expectedPlanDigest}`,
        ),
      )
      .returning({ id: aiJobs.id });
    if (updated.length === 0) {
      if (input.expectedPlanDigest === undefined) return null;
      const [still] = await tx.select({ status: aiJobs.status }).from(aiJobs).where(eq(aiJobs.id, latest.id));
      return still?.status === "awaiting_plan_approval" ? ("plan_changed" as const) : null;
    }

    // Le istruzioni PRIMA del commento di sistema: sono un contributo umano al
    // ticket, il commento di sistema è la nota di ciò che è appena successo.
    if (instructions) {
      await tx
        .insert(comments)
        .values({ ticketId, authorType: "user", authorId: actor.id, body: instructions });
    }
    await tx.insert(comments).values({
      ticketId,
      authorType: "system",
      body: t(lang, mode === "execute" ? "comment.planApproved" : stop ? "comment.planRejectedStopped" : "comment.planRejected"),
      // clock_timestamp() e non il default now(): dentro una transazione now()
      // è l'istante di INIZIO, identico per i due insert, e la timeline (che
      // ordina per createdAt) potrebbe mostrarli invertiti.
      createdAt: sql`clock_timestamp()`,
    });

    // REGISTRO DECISIONI (fase 5), nella stessa transazione del gate: una
    // decisione che sopravvive a un UPDATE annullato (il piano risolto da un
    // altro maintainer fra la lettura e la scrittura) racconterebbe
    // un'approvazione mai avvenuta.
    //
    // ⚠️ Nessuna AI tocca questi testi: `decision.plan.*` sono template i18n, e
    // l'unica parte variabile del rifiuto sono le istruzioni SCRITTE DA UNA
    // PERSONA. Il `plan_summary` del job — che è generato — resta FUORI di
    // proposito: è la narrativa "in breve" per le card, non il fatto, e il
    // registro contiene solo fatti. Chi vuole rileggere quel piano parte da
    // `sourceRef.jobId`.
    //
    // RIFIUTO SENZA ISTRUZIONI: dal 29 nov 2026 ferma il lavoro, ed è quindi
    // una decisione da tramandare («il team ha detto di no»), col suo
    // template. Con le istruzioni la voce dice cosa il team ha stabilito.
    await recordDecision(tx, {
      projectId: ticket.projectId,
      source: "plan_review",
      // `n` distingue i cicli di gate dello STESSO job (rifiuta → ripianifica
      // → riparcheggia → approva). Si conta dentro la transazione, dopo
      // l'UPDATE guardato che ha già stabilito che questo ciclo è nostro:
      // due risoluzioni concorrenti non possono arrivare entrambe qui.
      sourceKey: `plan_review:${latest.id}:${(await planReviewRound(tx, latest.id)) + 1}`,
      sourceRef: { jobId: latest.id, mode },
      ticketId,
      title: ticket.title,
      decision:
        mode === "execute"
          ? t(lang, "decision.plan.approved")
          : stop
            ? t(lang, "decision.plan.rejectedStopped")
            : t(lang, "decision.plan.rejected", { instructions: instructions! }),
      decidedByUserId: actor.id,
    });
    if (stop) {
      // Job e correzione si chiudono INSIEME (`docs/invariants/pr-corrections.md`).
      if (latest.correctionId) await completeCorrection(tx, latest.correctionId);
      // Ai follower, come per un annullamento: il lavoro non c'è più.
      await notifyTaskActivity(tx, { ticketId, actorUserId: actor.id, change: "run_cancelled", summary: "" });
    }
    return updated[0]!;
  });

  if (resolved === "plan_changed") return { ok: false, error: "plan_changed" };
  if (!resolved) return { ok: false, error: "plan_not_pending" };

  // FUORI dalla transazione, come la `publishNotification` di `startRun`: la
  // decisione è presa e scritta, e nulla di ciò che segue deve poterla
  // annullare. `propagateDecision` è best-effort sul rispecchiamento Slack; la
  // chiusura delle righe è un solo UPDATE guardato.
  const changedNotificationIds = await propagateDecision(db, {
    target: { jobId: resolved.id, kind: "job.plan_review" },
    actorId: actor.id,
  });
  // Un lavoro fermato libera il ticket: le richieste in fila le promuove il
  // CHIAMANTE dopo il commit (`stopped`), non questo modulo, che il catalogo
  // di Claude raggiunge e da cui nessuna uscita parte da sola
  // (`claude-actions-effects.test.ts`). Se nessuno lo fa, la ripesca il tick del worker.
  return { ok: true, jobId: resolved.id, changedNotificationIds, stopped: stop };
}

export type PreApprovePlanResult =
  | {
      ok: true;
      planApprovedAt: Date;
      planApprovedByUserId: string;
      planApprovedDigest: string;
    }
  | { ok: false; error: "ticket_not_found" | "no_plan" | "forbidden" };

/**
 * Approva IN ANTICIPO il piano CORRENTE di un ticket (fase 7): un maintainer
 * legge il piano una volta e un operatore (member) può poi farlo partire
 * senza fermarsi sul gate (`startRun` confronta `planPreApproved` col digest
 * appena scritto qui). Solo con `plans.approve`: dichiarato sulla rotta,
 * ripetuto qui come difesa in profondità — stesso pattern di `resolvePlan`.
 *
 * 409 `no_plan` se il ticket non ha (ancora) un `implementationPlan`: non ha
 * senso approvare in anticipo il nulla.
 *
 * IDEMPOTENTE per costruzione: la `sourceKey` della decisione include il
 * digest, quindi due maintainer che approvano lo STESSO piano concorrentemente
 * scrivono lo stesso UPDATE (innocuo, l'ultimo vince ma il risultato è
 * identico) e `recordDecision` ne registra una sola (unique su
 * `(project_id, source_key)`, `onConflictDoNothing`).
 */
export async function preApprovePlan(db: Db, input: {
  ticketId: string;
  actor: ProjectActor;
}): Promise<PreApprovePlanResult> {
  const { ticketId, actor } = input;
  if (!actor.permissions.has("plans.approve")) return { ok: false, error: "forbidden" };

  const [ticket] = await db
    .select({
      id: tickets.id,
      title: tickets.title,
      projectId: tickets.projectId,
      implementationPlan: tickets.implementationPlan,
    })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  if (!ticket) return { ok: false, error: "ticket_not_found" };
  if (ticket.implementationPlan === null) return { ok: false, error: "no_plan" };

  const digest = planDigest(ticket.implementationPlan);
  const approvedAt = new Date();
  const lang = await getContentLanguage(db);

  await db.transaction(async (tx) => {
    await tx
      .update(tickets)
      .set({
        planApprovedAt: approvedAt,
        planApprovedByUserId: actor.id,
        planApprovedDigest: digest,
      })
      .where(eq(tickets.id, ticketId));

    // ⚠️ Testo da template i18n, MAI dall'AI (stessa disciplina di
    // `resolvePlan`): la pre-approvazione è un fatto (un maintainer ha letto
    // QUESTO piano), non una narrativa da generare.
    await recordDecision(tx, {
      projectId: ticket.projectId,
      source: "plan_review",
      sourceKey: `plan_review:pre_approve:${ticketId}:${digest}`,
      sourceRef: { ticketId, digest },
      ticketId,
      title: ticket.title,
      decision: t(lang, "decision.plan.preApproved"),
      decidedByUserId: actor.id,
    });
  });

  return { ok: true, planApprovedAt: approvedAt, planApprovedByUserId: actor.id, planApprovedDigest: digest };
}

export type RevokePlanApprovalResult =
  | { ok: true }
  | { ok: false; error: "ticket_not_found" | "forbidden" };

/**
 * Revoca la pre-approvazione del piano di un ticket (fase 7): azzera i tre
 * campi. Idempotente (revocare un ticket mai approvato è un no-op che
 * comunque ritorna `ok`) e senza voce nel registro decisioni: la revoca non è
 * il fatto degno di nota, lo era l'approvazione — e chi la revoca di solito lo
 * fa perché sta per approvarne una diversa, che scriverà la propria voce.
 */
export async function revokePlanApproval(
  db: Db,
  input: { ticketId: string; actor: ProjectActor },
): Promise<RevokePlanApprovalResult> {
  const { ticketId, actor } = input;
  if (!actor.permissions.has("plans.approve")) return { ok: false, error: "forbidden" };

  const updated = await db
    .update(tickets)
    .set({ planApprovedAt: null, planApprovedByUserId: null, planApprovedDigest: null })
    .where(eq(tickets.id, ticketId))
    .returning({ id: tickets.id });
  if (updated.length === 0) return { ok: false, error: "ticket_not_found" };
  return { ok: true };
}

/**
 * Quanti cicli di gate ha già registrato QUESTO job: il progressivo `n` di
 * `plan_review:<jobId>:<n>`.
 *
 * Il `LIKE` sul prefisso della `sourceKey` è la chiave del conto e non un
 * ripiego su `sourceRef`: la `sourceKey` è la colonna che porta l'unique, cioè
 * l'unica su cui il conteggio e l'idempotenza guardano lo stesso dato.
 */
async function planReviewRound(
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  jobId: string,
): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(projectDecisions)
    .where(like(projectDecisions.sourceKey, `plan_review:${jobId}:%`));
  return row?.n ?? 0;
}

/** True se lo stato del job è uno di {@link IN_FLIGHT}. */
function isInFlight(status: string): boolean {
  return (IN_FLIGHT as readonly string[]).includes(status);
}
