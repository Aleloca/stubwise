import { and, desc, eq, gt, inArray, isNull, lt, not, or, sql, type SQL } from "drizzle-orm";
import { canReadPublic, holdForOwnerMessage, readerCut } from "./claude-public.js";
import { jobPlanView } from "./plan-view.js";
import { enrichAsides } from "./claude-asides.js";
import { inputContextsForViewer } from "./claude-contexts-view.js";
import { turnCitationsFor } from "./claude-citations.js";
import { alias } from "drizzle-orm/pg-core";
import {
  agentQuestions,
  agentSessionEvents,
  agentSessionInputs,
  agentSessions,
  aiJobs,
  backlogItemRequesters,
  backlogItems,
  backlogJobs,
  backlogRefineSessions,
  claudeConversations,
  docGenerations,
  emailMessages,
  prReviews,
  projects,
  repositories,
  tickets,
  users,
  type Db, currentOAuthScope } from "@stubwise/db";
import { t } from "@stubwise/i18n";
import { actorAllows, aiBudgetState, stateAllows } from "@stubwise/notifications";
import {
  AGENT_SESSION_INPUT_CHANNEL,
  agentQuestionAnswerSchema,
  type AgentQuestionAnswer,
  describeAgentActivity,
  INTERVENABLE_SESSION_KINDS,
  PROJECT_PERMISSIONS,
  TURN_BASED_SESSION_KINDS,
  type AgentSessionKind,
  type InstancePermission,
  type ProjectPermission,
  type AgentSessionDetail,
  type AgentSessionEvent,
  type AgentInputStatus,
  type AgentSessionInput,
  type AgentSessionListQuery,
  type AgentSessionOutcome,
  type AgentSessionQuestion,
  type AgentSessionState,
  type AgentSessionSummary,
  type AiJobStatus,
  type BacklogJobStatus,
  type DocGenerationStatus,
  type Language,
  conversationTitleFrom,
} from "@stubwise/shared";
import { getContentLanguage } from "../settings.js";
import { memoPermissions, type PermissionsOf } from "./permissions-memo.js";
import { reopenRefineSessionIfClosed } from "./backlog-refine.js";
import {
  inProjects,
  isAllProjects,
  projectIdsWithPermission,
  projectPermissionsFor,
} from "../auth/access.js";
import { agentSessionProjectId } from "../auth/project-resolvers.js";
import type { Actor } from "./jobs.js";

/**
 * Chi guarda o scrive: identità e permessi d'istanza, da cui si risolvono
 * quelli nel progetto della sessione (anche per `actorAllows` delle domande).
 */
export type SessionViewer = Actor & { instancePermissions: ReadonlySet<InstancePermission> };

/**
 * Il permesso per SCRIVERE (e fermare) in una sessione, per kind: nel
 * refinement del backlog scrive chi modifica il backlog (`backlog.edit`, come
 * i member prima), in ogni altro kind chi ha `agent_sessions.intervene`
 * (prima: solo un maintainer). UN posto: lo usano il dettaglio (`canWrite`,
 * `canIntervene`, `canClose`, `canInterrupt`) e `sendAgentMessage`.
 */
function writePermissionFor(kind: AgentSessionKind): ProjectPermission {
  return kind === "backlog_refine" ? "backlog.edit" : "agent_sessions.intervene";
}

const ALL_PROJECT_PERMISSIONS: ReadonlySet<ProjectPermission> = new Set(PROJECT_PERMISSIONS);
const NO_PROJECT_PERMISSIONS: ReadonlySet<ProjectPermission> = new Set();

/**
 * I permessi di `viewer` nel progetto della sessione `id`, o `null` se la
 * sessione è di un progetto che non vede (→ 404, come per una sessione che
 * non esiste). Una sessione SENZA progetto (la classificazione di un'email)
 * non è una risorsa di progetto: la visibilità resta quella di
 * {@link visibleTo}, e nessuno ci interviene salvo un full admin (che prima,
 * da admin, poteva — oggi nessun kind senza progetto è intervenibile).
 */
async function sessionPermissions(
  db: Db,
  viewer: SessionViewer,
  id: string,
): Promise<ReadonlySet<ProjectPermission> | null> {
  const projectId = await agentSessionProjectId(db, id);
  if (projectId === null) {
    // «Accedi con Stubwise» (D10): una sessione senza progetto (la posta) non
    // esiste per il token di un'app. Dal contesto, non dall'attore, che i
    // chiamanti a volte ricostruiscono ridotto.
    if (currentOAuthScope() !== null) return null;
    return viewer.instancePermissions.has("instance.full_admin")
      ? ALL_PROJECT_PERMISSIONS
      : NO_PROJECT_PERMISSIONS;
  }
  const permissions = await projectPermissionsFor(db, viewer, projectId);
  if (!permissions) return null;
  const [row] = await db
    .select({ kind: agentSessions.kind })
    .from(agentSessions)
    .where(eq(agentSessions.id, id));
  return row && canReadSessionKind(row.kind, permissions) ? permissions : null;
}

/**
 * Leggere le sessioni di un progetto vuole `repos.view` (ruling R26: le
 * sessioni sono lavoro sul codice): senza, la sessione è invisibile (404).
 * Il refinement del backlog lo legge ANCHE chi ci può scrivere
 * (`writePermissionFor`, cioè `backlog.edit`): avviarlo e non poterlo aprire
 * non avrebbe senso, ed è in sola lettura sul codice per costruzione
 * (`docs/invariants/backlog-refine.md`). UN posto: dettaglio, eventi ed elenco
 * (quest'ultimo con la stessa regola in SQL, in {@link listAgentSessions}).
 */
function canReadSessionKind(kind: AgentSessionKind, permissions: ReadonlySet<ProjectPermission>): boolean {
  return (
    permissions.has("repos.view") ||
    (kind === "backlog_refine" && permissions.has(writePermissionFor(kind)))
  );
}

/**
 * Lettura delle sessioni degli agenti (design 2026-10-08 §8). Stato, esito,
 * ultima azione, canWrite, domande e nome di chi è intervenuto si DERIVANO a
 * lettura: niente di tutto ciò è scritto dal worker in una forma che invecchi.
 */

export const LIVE_HEARTBEAT_SECONDS = 90;
const RECENT_LIMIT = 50;
const MAX_INPUTS = 100;
const WINDOW_DAYS = 14;

/**
 * Visibilità: una sessione di posta la vede SOLO il proprietario della
 * casella, nessun ramo per ruolo (invariante mailbox_owner).
 */
export function visibleTo(viewer: Actor & { instancePermissions?: ReadonlySet<string> }): SQL {
  return and(
    or(isNull(agentSessions.mailboxOwnerUserId), eq(agentSessions.mailboxOwnerUserId, viewer.id)),
    // La conversazione libera con Claude (chat, fetta 1) la vede il suo autore;
    // dalla fetta 5, se è PUBBLICA, anche chi ha `claude.public.view`
    // (`claude-public.ts`). Una privata resta dell'autore: nessun ramo per
    // ruolo, nemmeno per un full admin.
    // Anche la chiamata a @Claude nella Chat (`chat_mention`, fetta 3): la vede
    // SOLO chi ha chiamato (D5: gli eventi dei tool sono suoi), mai pubblica.
    or(
      sql`${agentSessions.kind} not in ('free', 'chat_mention')`,
      sql`exists (select 1 from ${claudeConversations} cc where cc.session_id = ${agentSessions.id} and cc.owner_id = ${viewer.id})`,
      canReadPublic(viewer)
        ? sql`exists (select 1 from ${claudeConversations} cc where cc.session_id = ${agentSessions.id} and cc.visibility = 'public')`
        : sql`false`,
    ),
  )!;
}

/**
 * Visibilità della RISORSA di una sessione, oltre al progetto (ruling R26):
 *  - il ticket (quello della sessione o del suo job) segue `tickets.view_all`:
 *    senza, solo i ticket che chi guarda ha chiesto, come il ticket stesso;
 *  - la voce di backlog (refinement, stima/merge dell'intake) segue
 *    `backlog.view_all`: senza, solo le voci di cui chi guarda è richiedente.
 * Le sessioni senza ticket né voce non sono toccate. `undefined` = nessun
 * filtro (i permessi ci sono ovunque). Autonoma sulla sola `agent_sessions`:
 * vale anche fuori da `baseSelect`.
 */
async function sessionResourceVisible(db: Db, viewer: SessionViewer): Promise<SQL | undefined> {
  const [ticketsViewAll, backlogViewAll] = await Promise.all([
    projectIdsWithPermission(db, viewer, "tickets.view_all"),
    projectIdsWithPermission(db, viewer, "backlog.view_all"),
  ]);
  const ticketsAllowed = inProjects(sql`st.project_id`, ticketsViewAll);
  const backlogAllowed = inProjects(sql`sb.project_id`, backlogViewAll);
  const conditions: SQL[] = [];
  if (ticketsAllowed) {
    conditions.push(sql`not exists (
      select 1 from ${tickets} st
      where st.id = coalesce(
        ${agentSessions.ticketId},
        (select sj.ticket_id from ${aiJobs} sj where sj.id = ${agentSessions.aiJobId})
      )
        and not (${ticketsAllowed} or st.requested_by_user_id = ${viewer.id})
    )`);
  }
  if (backlogAllowed) {
    conditions.push(sql`not exists (
      select 1 from ${backlogItems} sb
      where sb.id = ${agentSessions.backlogItemId}
        and not (${backlogAllowed} or exists (
          select 1 from ${backlogItemRequesters} sr
          where sr.item_id = sb.id and sr.user_id = ${viewer.id}
        ))
    )`);
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export interface SessionDerivationInput {
  live: boolean;
  aiJobStatus: AiJobStatus | null;
  prReviewStatus: "running" | "completed" | "failed" | null;
  docGenerationStatus: DocGenerationStatus | null;
  backlogJobStatus: BacklogJobStatus | null;
  lastSegmentEnd: Record<string, unknown> | null;
  /** Solo sessioni di refinement (2026-10-14): stato della riga, null/assente altrimenti. */
  refineStatus?: "active" | "closed" | null;
  /** Un input `pending` sulla sessione (refinement: un turno in coda). */
  pendingInput?: boolean;
  /** Solo la conversazione libera (chat, fetta 1): c'è la sua riga. */
  conversation?: boolean;
}

/** Regola UNICA dello stato (design §8.2); l'ordine dei casi è la precedenza. */
export function deriveAgentSessionState(i: SessionDerivationInput): AgentSessionState {
  if (i.live) return "working";
  // Refinement: aperta ma ferma è `idle` (scrivere la fa ripartire), con un
  // messaggio in attesa di un turno è `queued`. Nessun'altra fonte vale qui.
  if (i.refineStatus === "closed") return "ended";
  if (i.refineStatus === "active") return i.pendingInput === true ? "queued" : "idle";
  // Conversazione libera: come un refinement aperto, sempre (archiviata compresa).
  if (i.conversation === true) return i.pendingInput === true ? "queued" : "idle";
  if (i.aiJobStatus === "awaiting_input") return "waiting_input";
  if (i.aiJobStatus === "awaiting_plan_approval") return "awaiting_approval";
  if (i.aiJobStatus === "held" || i.docGenerationStatus === "paused") return "held";
  if (
    i.aiJobStatus === "triaging" ||
    i.aiJobStatus === "fixing" ||
    i.prReviewStatus === "running" ||
    i.docGenerationStatus === "running" ||
    i.backlogJobStatus === "running"
  ) {
    return "working";
  }
  if (
    i.aiJobStatus === "queued" ||
    i.docGenerationStatus === "pending" ||
    i.backlogJobStatus === "queued"
  ) {
    return "queued";
  }
  return "ended";
}

/**
 * Ciò che serve a {@link deriveAgentSessionPaused}. Gli eventi sono i soli
 * «ultimi» che contano, letti per indice (vedi `loadPauseEvents`).
 */
export interface PausedDerivationInput {
  live: boolean;
  /**
   * Il segmento attivo è aperto e accetta ancora interventi
   * (`active_segment_interactive`). Il worker lo abbassa (`onInputsClosed`)
   * quando un result RIUSCITO chiude un segmento col deliverable nell'output:
   * in quel caso la pausa finisce SENZA annullare (Q2 I1), e qui deve finire
   * anche `paused`.
   */
  interactive: boolean;
  /** Gli interventi della sessione (l'ordine non conta). */
  inputs: ReadonlyArray<{
    text: string;
    interrupt: boolean;
    status: AgentInputStatus;
    createdAt: Date;
    deliveredAt: Date | null;
  }>;
  /** L'ultimo `assistant_text`/`tool_use` della sessione. */
  lastActivity: { id: bigint; at: Date } | null;
  /** L'ultimo `turn_end` con l'id MINORE di `lastActivity` (null se non c'è, o senza attività). */
  turnEndBeforeLastActivity: { at: Date } | null;
  /** L'ultimo `segment_end` della sessione. */
  lastSegmentEnd: { at: Date } | null;
}

type PauseInput = PausedDerivationInput["inputs"][number];
type PauseEvents = Pick<
  PausedDerivationInput,
  "lastActivity" | "turnEndBeforeLastActivity" | "lastSegmentEnd"
>;

/** L'ultimo intervento CONSEGNATO (per `deliveredAt`, a pari data il più recente). */
function lastDeliveredInput<T extends PauseInput>(
  inputs: ReadonlyArray<T>,
): (T & { deliveredAt: Date }) | null {
  let last: (T & { deliveredAt: Date }) | null = null;
  for (const i of inputs) {
    if (i.status !== "delivered" || i.deliveredAt === null) continue;
    const at = i.deliveredAt.getTime();
    const lastAt = last?.deliveredAt.getTime() ?? -Infinity;
    if (at > lastAt || (at === lastAt && i.createdAt >= last!.createdAt)) {
      last = i as T & { deliveredAt: Date };
    }
  }
  return last;
}

/**
 * La parte degli INTERVENTI della pausa: l'ultimo consegnato, se è un «Ferma»
 * senza testo e nessun intervento successivo è in attesa. Un intervento scritto
 * dopo (in attesa o già consegnato) toglie la pausa: chi guarda ha già detto
 * all'agente cosa fare. Uno NON consegnato no: l'agente non l'ha mai letto.
 */
function pauseCandidate<T extends PauseInput>(
  inputs: ReadonlyArray<T>,
): (T & { deliveredAt: Date }) | null {
  const last = lastDeliveredInput(inputs);
  if (!last || !last.interrupt || last.text !== "") return null;
  if (inputs.some((i) => i.status === "pending")) return null;
  return last;
}

/** Uno «Ferma» senza testo scritto e non ancora consegnato (il relay lo reclama in un attimo). */
function stopPending(inputs: ReadonlyArray<PauseInput>): boolean {
  return inputs.some((i) => i.status === "pending" && i.interrupt && i.text === "");
}

/**
 * La parte degli EVENTI: dopo la consegna (`deliveredAt`) l'agente non ha
 * cominciato un turno NUOVO. Monotona: una volta falsa per questa consegna,
 * nessun evento successivo la rende di nuovo vera (vedi
 * {@link deriveAgentSessionPaused}).
 */
function pauseHolds(deliveredAt: Date, e: PauseEvents): boolean {
  const d = deliveredAt.getTime();
  if (e.lastSegmentEnd && e.lastSegmentEnd.at.getTime() > d) return false;
  if (!e.lastActivity || e.lastActivity.at.getTime() <= d) return true;
  // C'è attività dopo la consegna: è di un turno NUOVO solo se fra la consegna
  // e quell'attività c'è un `turn_end` (quello del turno interrotto). Senza, è
  // la CODA del turno interrotto, registrata dopo la consegna: non conta.
  return !(e.turnEndBeforeLastActivity && e.turnEndBeforeLastActivity.at.getTime() >= d);
}

/**
 * «In pausa», DERIVATO a lettura (design queue-stop §2): nessuna colonna, nessun
 * tipo di evento nuovo. Vero quando:
 * - la sessione è viva E il segmento attivo accetta ancora interventi
 *   (`interactive`: un result riuscito di un segmento col deliverable
 *   nell'output li chiude, e con loro la pausa — percorso Q2 I1);
 * - l'ultimo intervento consegnato è un «Ferma» col testo vuoto, e nessun
 *   intervento successivo è in attesa o consegnato;
 * - dopo la consegna non c'è un `segment_end`, né attività
 *   (`assistant_text`/`tool_use`) di un turno NUOVO.
 *
 * «Turno nuovo» = attività con un `turn_end` fra lei e la consegna (quel
 * `turn_end` è il `result` del turno interrotto: `error_during_execution`, o
 * `success` se il CLI l'aveva già chiuso). Il ponte fra le due tabelle è il
 * tempo (`agent_session_events.created_at` contro
 * `agent_session_inputs.delivered_at`, entrambi `now()` del database), fra
 * eventi l'id (bigserial, l'ordine vero di scrittura).
 *
 * È MONOTONA dalla consegna in poi: la coda del turno interrotto, registrata
 * dopo la consegna ma prima del suo `turn_end`, NON toglie la pausa nemmeno per
 * un istante (lo stream rilegge il dettaglio a ogni batch del recorder, e un
 * true→false→true farebbe lampeggiare la barra). Una volta che un turno nuovo
 * è cominciato, la pausa resta finita: gli eventi si aggiungono e basta.
 *
 * `tool_result` non serve: segue sempre il suo `tool_use`; `turn_end` e `input`
 * non sono attività dell'agente. Un «Ferma» in un segmento coi FILE a cui il
 * CLI risponde con un result riuscito resta in pausa: lì il worker resta in
 * pausa davvero (il CLI è fermo e un messaggio può ancora entrare).
 */
export function deriveAgentSessionPaused(i: PausedDerivationInput): boolean {
  if (!i.live || !i.interactive) return false;
  const stop = pauseCandidate(i.inputs);
  return stop !== null && pauseHolds(stop.deliveredAt, i);
}

/**
 * Gli «ultimi» eventi per {@link pauseHolds}, ciascuno con un `order by id
 * desc limit 1` sull'indice `(session_id, id)`, e si fermano appena l'esito è
 * deciso: il `segment_end` e l'attività hanno i loro indici parziali (stessi
 * letterali dei predicati qui sotto); il `turn_end` si cerca SOLO se c'è
 * attività dopo la consegna, all'indietro a partire da quella attività (che è
 * recente), quindi non scorre l'intera sessione.
 */
async function loadPauseEvents(
  db: Db,
  sessionId: string,
  deliveredAt: Date,
): Promise<PauseEvents> {
  const last = async (where: SQL) => {
    const [row] = await db
      .select({ id: agentSessionEvents.id, at: agentSessionEvents.createdAt })
      .from(agentSessionEvents)
      .where(and(eq(agentSessionEvents.sessionId, sessionId), where))
      .orderBy(desc(agentSessionEvents.id))
      .limit(1);
    return row ?? null;
  };
  const none: PauseEvents = {
    lastActivity: null,
    turnEndBeforeLastActivity: null,
    lastSegmentEnd: null,
  };
  const lastSegmentEnd = await last(sql`${agentSessionEvents.type} = 'segment_end'`);
  if (lastSegmentEnd && lastSegmentEnd.at > deliveredAt) return { ...none, lastSegmentEnd };
  const lastActivity = await last(sql`${agentSessionEvents.type} in ('tool_use','assistant_text')`);
  if (!lastActivity || lastActivity.at <= deliveredAt) {
    return { ...none, lastSegmentEnd, lastActivity };
  }
  const turnEndBeforeLastActivity = await last(
    sql`${agentSessionEvents.type} = 'turn_end' and ${agentSessionEvents.id} < ${lastActivity.id}`,
  );
  return { lastSegmentEnd, lastActivity, turnEndBeforeLastActivity };
}

/** Esito derivato, mai scritto (design §8.2). `null` = non si sa. */
export function deriveAgentSessionOutcome(
  state: AgentSessionState,
  i: SessionDerivationInput,
): AgentSessionOutcome | null {
  if (state !== "ended") return null;
  if (i.aiJobStatus !== null) {
    if (
      i.aiJobStatus === "pr_opened" ||
      i.aiJobStatus === "pr_merged" ||
      i.aiJobStatus === "pr_closed" ||
      // Review della 4b (A6): un'analisi finita senza PR.
      i.aiJobStatus === "completed"
    ) {
      return "completed";
    }
    if (i.aiJobStatus === "failed") return "failed";
    if (i.aiJobStatus === "skipped") return "skipped";
    return null;
  }
  if (i.prReviewStatus !== null) {
    return i.prReviewStatus === "completed"
      ? "completed"
      : i.prReviewStatus === "failed"
        ? "failed"
        : null;
  }
  if (i.docGenerationStatus !== null) {
    return i.docGenerationStatus === "succeeded"
      ? "completed"
      : i.docGenerationStatus === "failed"
        ? "failed"
        : null;
  }
  if (i.backlogJobStatus !== null) {
    return i.backlogJobStatus === "done"
      ? "completed"
      : i.backlogJobStatus === "failed"
        ? "failed"
        : null;
  }
  const end = i.lastSegmentEnd;
  if (end === null) return null;
  if (end["timedOut"] === true) return "failed";
  return end["exitCode"] === 0 ? "completed" : "failed";
}

/** Regola di Task 6: almeno un segmento aperto E heartbeat fresco. */
const liveSql = sql<boolean>`(cardinality(${agentSessions.liveSegmentIds}) > 0 and ${agentSessions.heartbeatAt} > now() - make_interval(secs => ${LIVE_HEARTBEAT_SECONDS}::int))`;

/**
 * `active_segment_*` può ancora nominare un segmento CHIUSO mentre un altro
 * gira (la fine di un segmento toglie solo sé stesso): il segmento attivo vale
 * solo se è fra quelli aperti.
 */
const activeSegmentOpenSql = sql<boolean>`coalesce(${agentSessions.activeSegmentId} = any(${agentSessions.liveSegmentIds}), false)`;

/**
 * Un input `pending` sulla sessione (refinement: un turno in coda). Gira per
 * riga: lo copre l'indice parziale `agent_session_inputs_pending_idx` (0086).
 */
const pendingInputSql = sql<boolean>`exists (
  select 1 from ${agentSessionInputs}
  where ${agentSessionInputs.sessionId} = ${agentSessions.id} and ${agentSessionInputs.status} = 'pending')`;

/**
 * Le due sottoquery correlate qui sotto girano per OGNI riga di elenco e
 * dettaglio: le servono gli indici PARZIALI della 0086
 * (`agent_session_events_activity_idx`, `agent_session_events_segment_end_idx`).
 * I predicati sul tipo sono gli stessi letterali di quegli indici: chi li
 * cambia qui li cambia anche lì, o il planner torna a scorrere la sessione.
 */
const lastToolEvent = sql<{ type: string; data: Record<string, unknown> } | null>`(
  select json_build_object('type', e.type, 'data', e.data)
  from ${agentSessionEvents} e
  where e.session_id = ${agentSessions.id} and e.type in ('tool_use', 'assistant_text')
  order by e.id desc limit 1)`;

const lastSegmentEndSql = sql<Record<string, unknown> | null>`(
  select e.data from ${agentSessionEvents} e
  where e.session_id = ${agentSessions.id} and e.type = 'segment_end'
  order by e.id desc limit 1)`;

/**
 * Sovrainsieme SQL degli stati diversi da `ended` di `deriveAgentSessionState`:
 * una sessione che lo soddisfa PUÒ essere non finita, una che non lo soddisfa
 * è certamente `ended`. Deve restare d'accordo con quella funzione: chi
 * aggiunge uno stato «non finito» là lo aggiunge anche qui, o la sessione
 * finisce sotto il tetto delle recenti. `coalesce` perché senza riga
 * proprietaria lo stato è NULL, e `not(NULL)` escluderebbe la riga da entrambe
 * le query.
 */
const possiblyActiveSql = sql`coalesce((
  cardinality(${agentSessions.liveSegmentIds}) > 0
  or ${aiJobs.status} in ('queued', 'triaging', 'fixing', 'awaiting_input', 'awaiting_plan_approval', 'held')
  or ${prReviews.status} = 'running'
  or ${docGenerations.status} in ('pending', 'running', 'paused')
  or ${backlogJobs.status} in ('queued', 'running')
  or ${backlogRefineSessions.status} = 'active'
), false)`;

/** La STESSA espressione della potatura (Task 6) e dell'indice della 0086. */
const lastActivitySql = sql`coalesce(${agentSessions.lastEventAt}, ${agentSessions.startedAt})`;

/**
 * Il progetto della sessione sui join di `baseSelect`: la colonna diretta,
 * poi il ticket, il ticket del job, la voce di backlog — lo stesso ordine di
 * `agentSessionProjectId` (`auth/project-resolvers.ts`).
 */
const sessionProjectSql = sql<string | null>`coalesce(${agentSessions.projectId}, ${tickets.projectId}, (select jt.project_id from tickets jt where jt.id = ${aiJobs.ticketId}), ${backlogItems.projectId})`;

/** Repository della review e della generazione Docs: due join sulla stessa tabella. */
const reviewRepositories = alias(repositories, "review_repositories");
const docRepositories = alias(repositories, "doc_repositories");

function baseSelect(db: Db) {
  return (
    db
      .select({
        id: agentSessions.id,
        kind: agentSessions.kind,
        ownerKey: agentSessions.ownerKey,
        storedTitle: agentSessions.title,
        ticketTitle: tickets.title,
        reviewPrNumber: prReviews.prNumber,
        reviewRepositoryName: reviewRepositories.name,
        docRepositoryName: docRepositories.name,
        backlogItemTitle: backlogItems.title,
        backlogItemStatus: backlogItems.status,
        refineStatus: backlogRefineSessions.status,
        conversationOwnerId: claudeConversations.ownerId,
        conversationTitle: claudeConversations.title,
        conversationArchivedAt: claudeConversations.archivedAt,
        pendingInput: pendingInputSql,
        backlogJobKind: backlogJobs.kind,
        emailMessageId: emailMessages.id,
        emailSubject: emailMessages.subject,
        projectId: agentSessions.projectId,
        projectName: projects.name,
        ticketId: agentSessions.ticketId,
        ticketNumber: tickets.number,
        startedAt: agentSessions.startedAt,
        lastEventAt: agentSessions.lastEventAt,
        live: liveSql,
        aiJobStatus: aiJobs.status,
        prReviewStatus: prReviews.status,
        docGenerationStatus: docGenerations.status,
        backlogJobStatus: backlogJobs.status,
        lastSegmentEnd: lastSegmentEndSql,
        activeSegment: agentSessions.activeSegmentLabel,
        activeSegmentOpen: activeSegmentOpenSql,
        interactive: agentSessions.activeSegmentInteractive,
        capabilities: agentSessions.capabilities,
        lastTool: lastToolEvent,
        aiJobId: agentSessions.aiJobId,
        backlogItemId: agentSessions.backlogItemId,
        // Lotto 4 (§7.1): chi l'ha avviata, per i kind che lo sanno.
        jobRequestedBy: aiJobs.requestedByUserId,
        refineStartedBy: backlogRefineSessions.startedByUserId,
      })
      .from(agentSessions)
      .leftJoin(projects, eq(projects.id, agentSessions.projectId))
      .leftJoin(tickets, eq(tickets.id, agentSessions.ticketId))
      .leftJoin(aiJobs, eq(aiJobs.id, agentSessions.aiJobId))
      .leftJoin(prReviews, eq(prReviews.id, agentSessions.prReviewId))
      .leftJoin(docGenerations, eq(docGenerations.id, agentSessions.docGenerationId))
      .leftJoin(backlogJobs, eq(backlogJobs.id, agentSessions.backlogJobId))
      .leftJoin(backlogItems, eq(backlogItems.id, agentSessions.backlogItemId))
      .leftJoin(backlogRefineSessions, eq(backlogRefineSessions.agentSessionId, agentSessions.id))
      .leftJoin(claudeConversations, eq(claudeConversations.sessionId, agentSessions.id))
      .leftJoin(reviewRepositories, eq(reviewRepositories.id, prReviews.repositoryId))
      .leftJoin(docRepositories, eq(docRepositories.id, docGenerations.repositoryId))
      // Per FK (0086, CASCADE): un join sulla chiave primaria del messaggio,
      // non sulla concatenazione dell'owner_key che il planner non può usare.
      .leftJoin(emailMessages, eq(emailMessages.id, agentSessions.emailMessageId))
  );
}

type Row = Awaited<ReturnType<ReturnType<typeof baseSelect>["execute"]>>[number];

/**
 * Titolo MOSTRATO, derivato a lettura dal proprietario e nella lingua
 * dell'istanza: il ticket rinominato, la lingua cambiata e i titoli scritti
 * dal worker in una lingua sola si correggono da soli. `agent_sessions.title`
 * resta solo il ripiego quando la riga proprietaria non c'è più.
 */
function displayTitle(row: Row, lang: Language): string {
  const project = row.projectName;
  switch (row.kind) {
    case "ai_job":
      if (row.ticketNumber !== null && row.ticketTitle !== null) {
        return t(lang, "agentSession.title.aiJob", {
          number: row.ticketNumber,
          title: row.ticketTitle,
        });
      }
      break;
    case "pr_review":
      if (row.reviewPrNumber !== null && row.reviewRepositoryName !== null) {
        return t(lang, "agentSession.title.prReview", {
          repository: row.reviewRepositoryName,
          number: row.reviewPrNumber,
        });
      }
      break;
    case "backlog_item":
      if (row.backlogItemTitle !== null) return row.backlogItemTitle;
      break;
    case "free":
      if (row.conversationTitle !== null) return row.conversationTitle;
      break;
    case "backlog_refine":
      if (row.backlogItemTitle !== null) {
        return t(lang, "agentSession.title.backlogRefine", { title: row.backlogItemTitle });
      }
      break;
    case "backlog_job":
      if (row.backlogJobKind !== null) {
        return t(
          lang,
          row.backlogJobKind === "intake"
            ? "agentSession.title.backlogIntake"
            : "agentSession.title.backlogJob",
        );
      }
      break;
    case "doc_generation":
      if (row.docRepositoryName !== null) {
        return t(lang, "agentSession.title.docGeneration", { repository: row.docRepositoryName });
      }
      // Aggiornamento dopo un push (`doc_update:<jobId>`, STORICO: il worker non le
      // crea più dal 16 ott 2026, restano le righe vecchie): il job non resta, il progetto sì.
      if (row.ownerKey.startsWith("doc_update:") && project !== null) {
        return t(lang, "agentSession.title.docUpdate", { project });
      }
      break;
    case "email_message":
      if (row.emailMessageId !== null) {
        return row.emailSubject ?? t(lang, "agentSession.title.emailNoSubject");
      }
      break;
    case "project_brief":
      if (project !== null) return t(lang, "agentSession.title.projectBrief", { project });
      break;
    case "daily_report": {
      // Chiave `daily_report:<projectId>:<giorno>`.
      const day = row.ownerKey.split(":")[2];
      if (project !== null && day)
        return t(lang, "agentSession.title.dailyReport", { day, project });
      break;
    }
  }
  return row.storedTitle;
}

function toSummary(row: Row, lang: Language): AgentSessionSummary {
  const input: SessionDerivationInput = {
    live: row.live === true,
    aiJobStatus: row.aiJobStatus ?? null,
    prReviewStatus: row.prReviewStatus ?? null,
    docGenerationStatus: row.docGenerationStatus ?? null,
    backlogJobStatus: row.backlogJobStatus ?? null,
    lastSegmentEnd: row.lastSegmentEnd ?? null,
    refineStatus: row.refineStatus ?? null,
    pendingInput: row.pendingInput === true,
    conversation: row.conversationOwnerId !== null,
  };
  const state = deriveAgentSessionState(input);
  return {
    id: row.id,
    kind: row.kind,
    title: displayTitle(row, lang),
    projectId: row.projectId,
    projectName: row.projectName ?? null,
    ticketId: row.ticketId,
    ticketNumber: row.ticketNumber ?? null,
    startedAt: row.startedAt.toISOString(),
    lastEventAt: row.lastEventAt?.toISOString() ?? null,
    state,
    activeSegment:
      input.live && row.activeSegmentOpen === true ? (row.activeSegment ?? null) : null,
    lastActivity: input.live && row.lastTool ? describeAgentActivity(row.lastTool) : null,
    aiJobId: row.aiJobId ?? null,
    backlogItemId: row.backlogItemId ?? null,
    // Rimandi, lotto 4 (§7.1): il richiedente del job (`ai_job`), chi ha avviato
    // il refinement (`backlog_refine`); null per le sessioni automatiche e per
    // un utente eliminato. Lo maschera la rotta (chi si conosce, r.1414).
    startedById: row.kind === "ai_job" ? (row.jobRequestedBy ?? null) : row.kind === "backlog_refine" ? (row.refineStartedBy ?? null) : null,
    outcome: deriveAgentSessionOutcome(state, input),
    // Lo calcola `withWaitsOnViewer` per chi guarda (elenco e dettaglio).
    waitsOnViewer: false,
  };
}

/**
 * Lo stato derivato di più conversazioni libere di chi guarda, in UNA query
 * (l'elenco di `/api/claude/conversations`): le altre, e quelle di un altro,
 * non tornano.
 */
export async function freeSessionStates(
  db: Db,
  viewer: SessionViewer,
  ids: readonly string[],
): Promise<Map<string, { state: AgentSessionState; lastEventAt: string | null }>> {
  if (ids.length === 0) return new Map();
  const lang = await getContentLanguage(db);
  const rows = await baseSelect(db).where(
    and(visibleTo(viewer), eq(agentSessions.kind, "free"), inArray(agentSessions.id, [...ids])),
  );
  return new Map(
    rows.map((row) => {
      const summary = toSummary(row, lang);
      return [summary.id, { state: summary.state, lastEventAt: summary.lastEventAt }] as const;
    }),
  );
}

/** Email degli utenti in `ids` (UNA query): la stessa proiezione degli autori dei commenti. */
async function emailsOf(db: Db, ids: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, string>();
  if (unique.length === 0) return out;
  const found = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.id, unique));
  for (const user of found) out.set(user.id, user.email);
  return out;
}

export async function listAgentSessions(
  db: Db,
  viewer: SessionViewer,
  filters: AgentSessionListQuery = {},
): Promise<{ live: AgentSessionSummary[]; recent: AgentSessionSummary[] }> {
  const conditions: SQL[] = [
    visibleTo(viewer),
    sql`${lastActivitySql} > now() - make_interval(days => ${WINDOW_DAYS}::int)`,
    // Le conversazioni libere hanno il loro elenco (`/api/claude/conversations`)
    // e le chiamate di @Claude nella Chat vivono nel loro thread (review della
    // fetta 3): qui solo le sessioni di lavoro.
    sql`${agentSessions.kind} not in ('free', 'chat_mention')`,
  ];
  // Solo le sessioni dei progetti in cui chi guarda ha `repos.view` (ruling
  // R26; le sessioni senza progetto, la posta, restano governate da
  // `visibleTo`). Il progetto è lo stesso di `agentSessionProjectId`, scritto
  // sui join di `baseSelect`.
  // Il refinement anche con `backlog.edit` (`canReadSessionKind`).
  const [readable, refineReadable] = await Promise.all([
    projectIdsWithPermission(db, viewer, "repos.view"),
    projectIdsWithPermission(db, viewer, writePermissionFor("backlog_refine")),
  ]);
  if (isAllProjects(readable)) {
    // Un full admin: ogni sessione tranne quelle degli archiviati (F6); restano le senza progetto.
    const open = inProjects(sessionProjectSql, readable);
    if (open) conditions.push(open);
  } else {
    // «Accedi con Stubwise» (D10): col token di un'app, niente sessioni senza progetto.
    const allowed: SQL[] = currentOAuthScope() !== null ? [sql`false`] : [isNull(sessionProjectSql)];
    if (readable.length > 0) allowed.push(inArray(sessionProjectSql, [...readable]));
    if (isAllProjects(refineReadable)) {
      allowed.push(and(eq(agentSessions.kind, "backlog_refine"), inProjects(sessionProjectSql, refineReadable))!);
    } else if (refineReadable.length > 0) {
      allowed.push(and(eq(agentSessions.kind, "backlog_refine"), inArray(sessionProjectSql, [...refineReadable]))!);
    }
    conditions.push(or(...allowed)!);
  }
  const resourceVisible = await sessionResourceVisible(db, viewer);
  if (resourceVisible) conditions.push(resourceVisible);
  if (filters.projectId) conditions.push(eq(agentSessions.projectId, filters.projectId));
  if (filters.ticketId) conditions.push(eq(agentSessions.ticketId, filters.ticketId));
  if (filters.aiJobId) conditions.push(eq(agentSessions.aiJobId, filters.aiJobId));
  if (filters.kind) conditions.push(eq(agentSessions.kind, filters.kind));
  const lang = await getContentLanguage(db);
  // Le sessioni non finite si mostrano TUTTE (spec §8.2, «Al lavoro ora»): il
  // tetto vale solo per le finite. Prima le possibilmente attive, senza limite;
  // poi le altre, al più RECENT_LIMIT.
  const activeRows = await baseSelect(db).where(and(...conditions, possiblyActiveSql));
  const restRows = await baseSelect(db)
    .where(and(...conditions, not(possiblyActiveSql)))
    .orderBy(desc(lastActivitySql))
    .limit(RECENT_LIMIT);
  const lastActivity = (s: AgentSessionSummary) => s.lastEventAt ?? s.startedAt;
  const byLastActivityDesc = (a: AgentSessionSummary, b: AgentSessionSummary) =>
    lastActivity(b).localeCompare(lastActivity(a));
  // Una sola lettura dei permessi per pagina: attive e recenti insieme.
  const all = await withWaitsOnViewer(db, viewer, [
    ...activeRows.map((row) => toSummary(row, lang)),
    ...restRows.map((row) => toSummary(row, lang)),
  ]);
  const active = all.slice(0, activeRows.length);
  const rest = all.slice(activeRows.length);
  // Stato e «aspetta me» sono DERIVATI: si filtrano dopo la derivazione.
  const keep = (s: AgentSessionSummary) =>
    (filters.state === undefined || s.state === filters.state) &&
    (filters.waitingOnMe === undefined || s.waitsOnViewer === (filters.waitingOnMe === "true"));
  return {
    live: active.filter((s) => s.state !== "ended" && keep(s)).sort(byLastActivityDesc),
    recent: [...active.filter((s) => s.state === "ended"), ...rest]
      .filter(keep)
      .sort(byLastActivityDesc)
      .slice(0, RECENT_LIMIT),
  };
}

/**
 * `waitsOnViewer` di ogni riga (area 3, fetta 3a), in blocco: un piano in
 * attesa aspetta chi ha `plans.approve` nel progetto (il gate), una domanda
 * chi la può rispondere — `actorAllows`/`stateAllows`, le stesse di
 * `answerQuestion` e di `canAnswer`. Una query per i job delle righe che
 * aspettano, una lettura di permessi per progetto.
 */
async function withWaitsOnViewer(
  db: Db,
  viewer: SessionViewer,
  rows: AgentSessionSummary[],
  permissionsOf: PermissionsOf = memoPermissions(async (pid) => (await projectPermissionsFor(db, viewer, pid)) ?? new Set()),
): Promise<AgentSessionSummary[]> {
  const waiting = rows.filter(
    (r) => (r.state === "waiting_input" || r.state === "awaiting_approval") && r.aiJobId !== null && r.projectId !== null,
  );
  if (waiting.length === 0) return rows;
  const jobs = await db
    .select({ id: aiJobs.id, status: aiJobs.status, requestedByUserId: aiJobs.requestedByUserId })
    .from(aiJobs)
    .where(inArray(aiJobs.id, waiting.map((r) => r.aiJobId!)));
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const projectIds = [...new Set(waiting.map((r) => r.projectId!))];
  const permsOf = new Map(await Promise.all(projectIds.map(async (pid) => [pid, await permissionsOf(pid)] as const)));
  const waits = new Set<string>();
  for (const r of waiting) {
    const job = jobOf.get(r.aiJobId!);
    const permissions = permsOf.get(r.projectId!)!;
    if (!job) continue;
    if (job.status === "awaiting_plan_approval" && permissions.has("plans.approve")) waits.add(r.id);
    if (
      job.status === "awaiting_input" &&
      actorAllows({ kind: "job.awaiting_input", requestedByUserId: job.requestedByUserId }, "answer", { id: viewer.id, permissions }) &&
      stateAllows("job.awaiting_input", "answer", job.status)
    ) {
      waits.add(r.id);
    }
  }
  return rows.map((r) => (waits.has(r.id) ? { ...r, waitsOnViewer: true } : r));
}

/**
 * La risposta salvata in `answer` (jsonb), letta in modo DIFENSIVO: il dato
 * può venire da una versione precedente, e una forma che non combacia diventa
 * `null` (il client mostra la sola dicitura «risposta»), mai un 500.
 */
function storedAnswerOf(answer: unknown): AgentQuestionAnswer | null {
  if (answer == null) return null;
  const parsed = agentQuestionAnswerSchema.safeParse(answer);
  return parsed.success ? parsed.data : null;
}

/**
 * Le domande dell'agente di un job, con `canAnswer` calcolato per chi guarda.
 * `canAnswer` applica le STESSE due funzioni che `answerQuestion` applica prima
 * di scrivere (`actorAllows`: il richiedente o un maintainer; `stateAllows`: il
 * job deve essere davvero fermo su una domanda): niente regola ricopiata qui.
 */
async function agentQuestionsOf(
  db: Db,
  viewer: Actor,
  permissions: ReadonlySet<ProjectPermission>,
  aiJobId: string,
): Promise<AgentSessionQuestion[]> {
  const [job] = await db
    .select({ status: aiJobs.status, requestedByUserId: aiJobs.requestedByUserId })
    .from(aiJobs)
    .where(eq(aiJobs.id, aiJobId));
  const mayAnswer =
    job !== undefined &&
    actorAllows(
      { kind: "job.awaiting_input", requestedByUserId: job.requestedByUserId },
      "answer",
      { id: viewer.id, permissions },
    ) &&
    stateAllows("job.awaiting_input", "answer", job.status);
  const rows = await db.select().from(agentQuestions).where(eq(agentQuestions.jobId, aiJobId));
  return rows.map((q) => ({
    id: q.id,
    source: "agent" as const,
    question: q.question,
    askedAt: q.askedAt.toISOString(),
    answered: q.answeredAt !== null,
    round: q.round,
    options: q.options,
    recommendedIndex: q.recommendedIndex ?? undefined,
    allowFreeText: q.allowFreeText,
    canAnswer: q.answeredAt === null && q.cancelledAt === null && mayAnswer,
    cancelled: q.cancelledAt !== null,
    ticketId: q.ticketId,
    answer: q.answeredAt !== null ? storedAnswerOf(q.answer) : null,
    // Lotto 4 (§7.1): chi ha risposto e quando; null su un'aperta o annullata.
    answeredById: q.answeredAt !== null ? (q.answeredByUserId ?? null) : null,
    answeredAt: q.answeredAt?.toISOString() ?? null,
  }));
}

export async function loadAgentSession(
  db: Db,
  viewer: SessionViewer,
  id: string,
  opts: { permissionsOf?: PermissionsOf } = {},
): Promise<{
  detail: AgentSessionDetail;
  live: boolean;
  /** Stato della riga di refinement (`null` = nessuna): interno, non nel dettaglio. */
  refineStatus: "active" | "closed" | null;
  /** Solo la conversazione libera: archiviata (si legge, non si scrive). */
  conversationArchived: boolean;
  /** I permessi di chi guarda nel progetto della sessione: interni. */
  permissions: ReadonlySet<ProjectPermission>;
} | null> {
  const [row] = await baseSelect(db).where(
    and(eq(agentSessions.id, id), visibleTo(viewer), await sessionResourceVisible(db, viewer)),
  );
  if (!row) return null;
  const permissions = await sessionPermissions(db, viewer, id);
  if (!permissions) return null;
  const summary = (
    await withWaitsOnViewer(db, viewer, [toSummary(row, await getContentLanguage(db))], opts.permissionsOf)
  )[0]!;
  const live = row.live === true;
  const turnBased = TURN_BASED_SESSION_KINDS.has(row.kind);
  // La parte dell'ATTORE, senza lo stato del segmento: il permesso di
  // scrittura del kind (`writePermissionFor`) nel progetto della sessione, su
  // un tipo in cui si interviene (job AI e refinement). Stabile per tutto il
  // run, così il client tiene montato il campo anche fra un segmento e l'altro.
  // La conversazione libera: ci scrive SOLO il suo autore (nessun permesso di progetto).
  const intervenable =
    INTERVENABLE_SESSION_KINDS.has(row.kind) &&
    (row.kind === "free" ? row.conversationOwnerId === viewer.id : permissions.has(writePermissionFor(row.kind)));
  // In un processo si interviene solo a un segmento aperto e interattivo.
  const liveWritable = intervenable && live && row.activeSegmentOpen === true && row.interactive;
  const itemOpen = row.backlogItemStatus !== "converted" && row.backlogItemStatus !== "archived";
  // A turni: scrivere avvia (o riprende) la sessione, viva o no, finché la
  // voce è aperta — attiva o chiusa che sia.
  // Una conversazione archiviata si legge, non si scrive.
  const writable =
    row.kind === "free"
      ? intervenable && row.conversationArchivedAt === null
      : turnBased
        ? intervenable && row.refineStatus !== null && itemOpen
        : liveWritable;
  const questions: AgentSessionQuestion[] = row.aiJobId
    ? await agentQuestionsOf(db, viewer, permissions, row.aiJobId)
    : [];
  // Interventi, consegnati o no (design §6.2): gli ultimi MAX_INPUTS, in ordine.
  // Chi LEGGE una pubblica di un altro non riceve gli interventi (in coda,
  // consegnati o no): i messaggi pubblicati sono gli eventi `input` fino al
  // confine del seguito privato (fetta 5).
  const reader = row.kind === "free" && row.conversationOwnerId !== viewer.id;
  // Un lettore col seguito privato non vede l'attività del turno trattenuto
  // (il tool in corso, il segmento): review della fetta 5.
  const readerHeld = reader && (await readerCut(db, viewer.id, id)) !== null;
  const inputRows = reader
    ? []
    : (
        await db
          .select()
          .from(agentSessionInputs)
          .where(eq(agentSessionInputs.sessionId, id))
          .orderBy(desc(agentSessionInputs.createdAt))
          .limit(MAX_INPUTS)
      ).reverse();
  const authors = await emailsOf(
    db,
    inputRows.flatMap((r) => (r.authorUserId !== null ? [r.authorUserId] : [])),
  );
  const inputs: AgentSessionInput[] = inputRows.map((r) => ({
    id: r.id,
    text: r.text,
    status: r.status,
    reason: r.reason ?? null,
    authorUserId: r.authorUserId,
    authorName: r.authorUserId !== null ? (authors.get(r.authorUserId) ?? null) : null,
    interrupt: r.interrupt,
    createdAt: r.createdAt.toISOString(),
  }));
  // La pausa si guarda solo se sessione e interventi la rendono possibile: le
  // letture degli eventi non si pagano su ogni dettaglio. Stessa regola di
  // `deriveAgentSessionPaused`, composta qui per valutare il candidato UNA volta.
  const stop =
    live && row.activeSegmentOpen === true && row.interactive ? pauseCandidate(inputRows) : null;
  const paused =
    stop !== null && pauseHolds(stop.deliveredAt, await loadPauseEvents(db, id, stop.deliveredAt));
  return {
    live,
    refineStatus: row.refineStatus ?? null,
    conversationArchived: row.conversationArchivedAt !== null,
    permissions,
    detail: {
      ...summary,
      // Lotto 4 (§7.2): il piano del job, con la regola di `/work`.
      plan: row.kind === "ai_job" && row.aiJobId ? await jobPlanView(db, row.aiJobId) : null,
      ...(readerHeld ? { lastActivity: null, activeSegment: null, state: "idle" as const } : {}),
      canWrite: writable,
      canIntervene: intervenable,
      // «Chiudi sessione»: solo a turni, su una sessione aperta, per chi può scrivere.
      canClose: row.kind === "backlog_refine" && row.refineStatus === "active" && intervenable,
      // Niente «Ferma» su un agente già fermo: né in pausa, né mentre uno
      // «Ferma» senza testo aspetta ancora la consegna (la finestra prima che
      // `paused` diventi vero). Lo leggono i client: spariscono «Ferma» e
      // «Ferma e scrivi», e `sendAgentMessage` risponde 409 con lo STESSO flag.
      // Solo con un turno vivo: `liveWritable`, non `writable` (una sessione a
      // turni ferma si scrive ma non ha niente da fermare).
      canInterrupt:
        liveWritable &&
        row.capabilities.some((c) => c.startsWith("interrupt_")) &&
        !paused &&
        !stopPending(inputRows),
      paused,
      questions,
      inputs,
    },
  };
}

export async function getAgentSession(
  db: Db,
  viewer: SessionViewer,
  id: string,
  opts: { permissionsOf?: PermissionsOf } = {},
): Promise<AgentSessionDetail | null> {
  return (await loadAgentSession(db, viewer, id, opts))?.detail ?? null;
}

export async function listAgentSessionEvents(
  db: Db,
  viewer: SessionViewer,
  id: string,
  page: { after?: string; before?: string; limit: number },
): Promise<{ events: AgentSessionEvent[]; before: string | null } | null> {
  const [visible] = await db
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(and(eq(agentSessions.id, id), visibleTo(viewer), await sessionResourceVisible(db, viewer)));
  if (!visible) return null;
  if (!(await sessionPermissions(db, viewer, id))) return null;
  const conditions = [eq(agentSessionEvents.sessionId, id)];
  // Il seguito privato di una pubblica: chi la LEGGE non riceve nulla oltre
  // il confine finché non è rilasciato (fetta 5, `claude-public.ts`).
  const cut = await readerCut(db, viewer.id, id);
  if (cut !== null) conditions.push(lt(agentSessionEvents.id, cut));
  if (page.after) conditions.push(gt(agentSessionEvents.id, BigInt(page.after)));
  if (page.before) conditions.push(lt(agentSessionEvents.id, BigInt(page.before)));
  // Con `after` si legge in avanti (riconnessione SSE); altrimenti le ultime N.
  const rows = await db
    .select()
    .from(agentSessionEvents)
    .where(and(...conditions))
    .orderBy(page.after ? agentSessionEvents.id : desc(agentSessionEvents.id))
    .limit(page.limit);
  const ordered = page.after ? rows : rows.reverse();
  // Area 10, review di F3–F8 (I2a): in una conversazione con Claude, a chi NON
  // ne è l'autore (il lettore di una pubblica) le letture dei tool arrivano
  // senza contenuto. Quel contenuto è la risposta del server all'AUTORE, coi
  // suoi permessi: un filtro per chi guarda su un evento strutturato non
  // serve a niente se il JSON grezzo arriva accanto (`claude-actions.md`).
  const [conversation] = await db.select({ ownerId: claudeConversations.ownerId }).from(claudeConversations).where(eq(claudeConversations.sessionId, id));
  const withheld = conversation !== undefined && conversation.ownerId !== viewer.id;
  // Autore degli interventi: DERIVATO qui e sovrascritto su quello che il jsonb dicesse.
  const authors = await emailsOf(
    db,
    ordered.flatMap((e) =>
      e.type === "input" && typeof e.data["authorUserId"] === "string"
        ? [e.data["authorUserId"]]
        : [],
    ),
  );
  // Lotto 8, voce 3: i contesti con cui è partito ogni messaggio, DERIVATI
  // dall'input e filtrati per chi guarda (una pubblica non fa uscire i codici
  // dei progetti che il lettore non vede).
  const inputContexts = conversation
    ? await inputContextsForViewer(
        db,
        viewer,
        ordered.flatMap((e) => (e.type === "input" && typeof e.data["inputId"] === "string" ? [e.data["inputId"]] : [])),
        !withheld,
      )
    : new Map<string, { kind: string; id: string }[]>();
  // Lotto 9, voce 1: le citazioni di ogni turno (ciò che Claude ha letto e i
  // codici della sua prosa), sul `turn_end`, filtrate per chi guarda.
  const turnCitations = conversation
    ? await turnCitationsFor(db, viewer, id, ordered.filter((e) => e.type === "turn_end").map((e) => e.id), !withheld)
    : new Map<bigint, unknown[]>();
  const events = ordered.map((e) => ({
    id: e.id.toString(),
    type: e.type,
    segmentId: e.segmentId,
    at: e.createdAt.toISOString(),
    data:
      e.type === "input"
        ? {
            ...e.data,
            authorName:
              typeof e.data["authorUserId"] === "string"
                ? (authors.get(e.data["authorUserId"]) ?? null)
                : null,
            // Sovrascrive quello che il jsonb dicesse: la fonte è l'input, filtrata.
            ...(conversation ? { contexts: (typeof e.data["inputId"] === "string" ? inputContexts.get(e.data["inputId"]) : undefined) ?? [] } : {}),
          }
        : withheld && (e.type === "tool_use" || e.type === "tool_result")
          ? toolEventForReader(e.type, e.data)
          : conversation && e.type === "turn_end"
            ? { ...e.data, citations: turnCitations.get(e.id) ?? [] }
            : e.data,
  }));
  const before = !page.after && rows.length === page.limit ? (events[0]?.id ?? null) : null;
  // Area 10, F3: gli `aside` del lavoro fermo, coi codici e la visibilità di chi guarda.
  return { events: await enrichAsides(db, viewer, events), before };
}

/**
 * Il `tool_use`/`tool_result` per chi legge una conversazione altrui: il nome
 * del tool e l'esito, mai argomenti né contenuto (`withheld: true`).
 */
function toolEventForReader(type: "tool_use" | "tool_result", data: Record<string, unknown>): Record<string, unknown> {
  if (type === "tool_use") return { toolUseId: data["toolUseId"], name: data["name"], input: {}, withheld: true };
  return { toolUseId: data["toolUseId"], isError: data["isError"] === true, content: "", withheld: true };
}

export type SendAgentMessageResult =
  | { ok: true; inputId: string }
  | {
      ok: false;
      error:
        | "forbidden"
        | "not_found"
        | "session_ended"
        | "not_interactive"
        | "interrupt_unsupported"
        | "item_closed"
        | "conversation_archived"
        | "budget_exhausted";
    };

/**
 * Intervento su una sessione (spec §6.2–6.3). Il permesso si decide QUI, per
 * kind (`writePermissionFor`): `backlog.edit` nel refinement,
 * `agent_sessions.intervene` altrove, nel progetto della sessione, e il
 * controllo sta prima di qualunque riga (la rotta dichiara solo `user`,
 * perché le sessioni di posta non hanno un progetto). Scrivere/interrompere lo decidono `canWrite` e
 * `canInterrupt` di {@link loadAgentSession}, la STESSA regola che il dettaglio mostra ai
 * client: nessuna copia. Una sessione che chi chiede non vede (la posta di un
 * altro) è `not_found`, mai `forbidden`: non se ne rivela l'esistenza.
 * `text` vuoto arriva SOLO con `interrupt` (lo garantisce
 * `sendAgentMessageInputSchema` sulla rotta): è «Ferma» senza testo, con gli
 * stessi cancelli di «Ferma e scrivi», e mette la sessione in pausa
 * ({@link deriveAgentSessionPaused}).
 *
 * Kind a turni (`TURN_BASED_SESSION_KINDS`, il refinement): non serve un
 * processo vivo — il messaggio diventa il turno successivo, e su una sessione
 * chiusa la riapre nella stessa transazione. Voce chiusa: `item_closed`.
 * Nessuna riga di refinement (mai avviata, o sparita fra la lettura e la
 * transazione, es. voce eliminata): `not_found` — non c'è niente da riaprire.
 */
export async function sendAgentMessage(
  db: Db,
  input: { sessionId: string; actor: SessionViewer; text: string; interrupt: boolean },
): Promise<SendAgentMessageResult> {
  const loaded = await loadAgentSession(db, input.actor, input.sessionId);
  if (!loaded) return { ok: false, error: "not_found" };
  const kind = loaded.detail.kind;
  // La conversazione libera (chat, fetta 1): la vede e la scrive solo l'autore
  // (un altro non arriva qui: `loadAgentSession` gli risponde null → 404).
  if (kind === "free") {
    if (!loaded.detail.canIntervene) return { ok: false, error: "forbidden" };
    if (loaded.conversationArchived) return { ok: false, error: "conversation_archived" };
    if (input.interrupt && !loaded.detail.canInterrupt) return { ok: false, error: "interrupt_unsupported" };
    // Un messaggio con testo è un turno nuovo: col budget del mese finito non parte.
    if (input.text.trim().length > 0 && (await monthlyBudgetExhausted(db))) {
      return { ok: false, error: "budget_exhausted" };
    }
    return db.transaction(async (tx) => {
      // Nata vuota (la casella crea prima, poi scrive): il primo messaggio le
      // dà il titolo, da TEMPLATE (`conversationTitleFrom`), mai dal modello.
      // Solo se è ancora vuoto: un titolo rinominato non si tocca.
      const title = input.text.trim().length > 0 ? conversationTitleFrom(input.text) : "";
      await tx
        .update(claudeConversations)
        .set({
          updatedAt: sql`now()`,
          ...(title ? { title: sql`case when ${claudeConversations.title} = '' then ${title} else ${claudeConversations.title} end` } : {}),
        })
        .where(eq(claudeConversations.sessionId, input.sessionId));
      if (title) {
        await tx
          .update(agentSessions)
          .set({ title })
          .where(and(eq(agentSessions.id, input.sessionId), eq(agentSessions.title, "")));
      }
      // In una pubblica il turno resta privato finché non è finito e pulito (fetta 5).
      if (input.text.trim().length > 0) await holdForOwnerMessage(tx, input.sessionId);
      return insertInput(tx, input);
    });
  }
  // Il permesso, UN posto, prima di qualunque riga: senza il permesso di
  // scrittura del kind (`writePermissionFor`) nel progetto della sessione non
  // si scrive. Un kind su cui non si interviene lo dicono, dopo,
  // `canWrite`/`session_ended`.
  if (!loaded.permissions.has(writePermissionFor(kind))) {
    return { ok: false, error: "forbidden" };
  }
  if (TURN_BASED_SESSION_KINDS.has(kind)) {
    if (input.interrupt && !loaded.detail.canInterrupt) {
      return { ok: false, error: "interrupt_unsupported" };
    }
    if (!loaded.detail.canWrite) {
      return { ok: false, error: loaded.refineStatus === null ? "not_found" : "item_closed" };
    }
    return db.transaction(async (tx): Promise<SendAgentMessageResult> => {
      // Riapre la sessione chiusa (e tocca l'attività) nella STESSA transazione
      // dell'input: il worker vede insieme sessione attiva e messaggio. Nessun
      // lock sulla sessione prima di questa chiamata: blocca lei la voce, POI
      // la sessione (ordine dei lock di `backlog-refine.ts`). Qualunque esito
      // diverso da `active` ferma l'insert.
      // Un messaggio con testo porta anche una voce `new` in `refining`
      // (decisione 6 del 19 ott 2026); un «Ferma» vuoto no.
      const reopened = await reopenRefineSessionIfClosed(tx, input.sessionId, {
        withMessage: input.text.trim().length > 0,
      });
      if (reopened === "item_closed") return { ok: false, error: "item_closed" };
      if (reopened === "not_refine") return { ok: false, error: "not_found" };
      return insertInput(tx, input);
    });
  }
  // Viva = un processo con stdin aperto (Task 6/10), NON lo stato mostrato:
  // un job in install fra due segmenti è `working` ma non ha a chi scrivere.
  if (!loaded.live) return { ok: false, error: "session_ended" };
  if (!loaded.detail.canWrite) return { ok: false, error: "not_interactive" };
  if (input.interrupt && !loaded.detail.canInterrupt) {
    return { ok: false, error: "interrupt_unsupported" };
  }
  // Controllo e insert NON sono atomici, di proposito: se il segmento finisce
  // fra la lettura qui sopra e l'insert, la riga nasce `pending` e il relay del
  // worker la marca `undelivered` (`session_not_live` o `stdin_closed`), che
  // chi l'ha scritta vede. Il 202 vuol dire quindi «accettato», mai
  // «consegnato» (design §6.2, H4): non va «chiuso» con un lock, che non
  // potrebbe comunque tenere aperto lo stdin di un processo in un altro
  // servizio.
  return db.transaction((tx) => insertInput(tx, input));
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function insertInput(
  tx: Tx,
  input: { sessionId: string; actor: SessionViewer; text: string; interrupt: boolean },
): Promise<{ ok: true; inputId: string }> {
  // Lotto 8, voce 3: in una conversazione con Claude, il messaggio parte coi
  // contesti del gruppo di ADESSO (gli eventi `input` li ricevono a lettura).
  const [conv] = await tx
    .select({ refs: claudeConversations.contextRefs, ref: claudeConversations.contextRef })
    .from(claudeConversations)
    .where(eq(claudeConversations.sessionId, input.sessionId));
  const [row] = await tx
    .insert(agentSessionInputs)
    .values({
      sessionId: input.sessionId,
      authorUserId: input.actor.id,
      text: input.text,
      interrupt: input.interrupt,
      ...(conv ? { contexts: conv.refs.length > 0 ? conv.refs : conv.ref ? [conv.ref] : [] } : {}),
    })
    .returning({ id: agentSessionInputs.id });
  // Dentro la transazione: la NOTIFY parte al commit, quindi il relay del
  // worker non cerca mai un input che non esiste ancora.
  await tx.execute(
    sql`select pg_notify(${AGENT_SESSION_INPUT_CHANNEL}, ${JSON.stringify({ sessionId: input.sessionId })})`,
  );
  return { ok: true, inputId: row!.id };
}

/**
 * Il budget del mese dell'istanza è finito (`instance_settings.monthly_budget_usd`,
 * `null` = nessun limite): un turno nuovo di una conversazione libera non parte
 * (chat, fetta 1). Lo stesso conto dei run (`monthlyCostUsd`).
 */
export async function monthlyBudgetExhausted(db: Db | Tx): Promise<boolean> {
  // Area 7, F3 (C-F3-1): la lettura sta in UN posto, `@stubwise/notifications`.
  return (await aiBudgetState(db)).exhausted;
}

