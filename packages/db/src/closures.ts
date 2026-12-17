import { randomUUID } from "node:crypto";
import { allowBlockedTransitions, openBlockerOf } from "./ticket-blocks.js";
import { PROPOSAL_ACTION_DETAIL_MAX, PROPOSAL_CLOSURE_TITLE_MAX, truncateText } from "@stubwise/shared";
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "./client.js";
import { closeProposalCards } from "./email-proposal-cards.js";
import { holdProjectCodes } from "./project-codes.js";
import {
  agentQuestions,
  aiJobs,
  backlogItems,
  backlogItemRequesters,
  backlogJobs,
  backlogRefineSessions,
  closures,
  decisionRequests,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  notifications,
  projectAccess,
  projectStatuses,
  projects,
  releaseNotesWritten,
  releases,
  ticketEvents,
  ticketRepositories,
  tickets,
} from "./schema.js";
import { projectAccessPermissionsSql, projectAccessRowCounts, userIsFullAdmin } from "./member-permissions.js";
import { recordTicketStatusChange } from "./ticket-events.js";
import { roleUpdate, ticketStatusSql } from "./ticket-status.js";

// Chiusure automatiche (`docs/plans/2026-11-30-chiusure-automatiche-design.md`):
// lo SCRITTORE UNICO delle chiusure. Il worker (chiusure automatiche e card
// dalla posta e dai rilasci) e il server (conferma di una card, «Riapri»)
// passano tutti da qui, così la rivalidazione (§3) e ciò che cambia sulla
// voce (§4) sono una regola sola. ⚠️ Nessun testo del modello entra qui: le
// righe dicono solo QUALE voce, da QUALE fonte, in che stato.

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** `Db` o una transazione drizzle: le scritture vanno dove sta il chiamante. */
type DbOrTx = Db | Tx;

export type ClosureTargetKind = "task" | "request" | "email_proposal";

/** Una voce da chiudere: il tipo, l'id e il progetto in cui il chiamante la crede. */
export interface ClosureTarget {
  kind: ClosureTargetKind;
  id: string;
  projectId: string;
  /**
   * Solo per `email_proposal` (0263, chiusura per azione): gli indici di
   * `classification.actions` a cui si riferisce. Assente = tutte le azioni
   * ancora aperte, cioè la proposta intera.
   */
  actionIndices?: readonly number[];
}

/**
 * La fonte: una mail del thread (`email_messages.id`), un rilascio
 * (`releases.id`, col suo codice) o il BACKFILL (0254,
 * `docs/plans/2026-11-30-chiusure-backfill-design.md` §5): il controllo a mano
 * delle voci aperte, la cui prova (un commit fuori da ogni rilascio, una mail
 * di un altro thread) non ha una riga a cui puntare — `code` la dice in breve
 * come CODICE (`commit:<sha>`, `other_thread`, `legacy_note`). Una fonte `backfill` PROPONE e
 * basta: {@link revalidateTarget} con `auto` la rifiuta (`suggest_only`).
 */
export type ClosureSourceRef =
  | { kind: "email"; emailMessageId: string }
  | { kind: "release"; releaseId: string; code?: string | null }
  | { kind: "backfill"; code: string | null };

/** Le colonne della fonte di una riga di `closures`: `source_ref` è null solo per `backfill` (CHECK della 0254). */
function sourceColumns(source: ClosureSourceRef): { source: ClosureSourceRef["kind"]; sourceRef: string | null; sourceCode: string | null } {
  if (source.kind === "email") return { source: "email", sourceRef: source.emailMessageId, sourceCode: null };
  if (source.kind === "release") return { source: "release", sourceRef: source.releaseId, sourceCode: source.code ?? null };
  return { source: "backfill", sourceRef: null, sourceCode: source.code };
}

/**
 * Gli stati di un `ai_jobs` che vogliono dire «c'è lavoro dell'agente sulla
 * task»: `IN_FLIGHT_JOB_STATUSES` di `@stubwise/notifications` più `held`
 * (limite, budget o gate: una decisione umana pendente). `db` non può
 * importare da `notifications` (ciclo di dipendenze): la parità la verifica
 * `closures-parity.test.ts` di `packages/notifications`.
 */
export const CLOSURE_LIVE_JOB_STATUSES = ["queued", "triaging", "fixing", "awaiting_plan_approval", "awaiting_input", "held"] as const;

/** Gli stati di un `backlog_jobs` ancora vivo (`backlogJobStatusSchema`: `done` e `failed` sono finali). */
export const CLOSURE_LIVE_BACKLOG_JOB_STATUSES = ["queued", "running"] as const;

/** Perché una voce non si chiude (§3). */
export type ClosureRejectReason =
  | "not_found"
  | "other_project"
  | "not_in_thread"
  | "not_same_mailbox_thread"
  | "source_mismatch"
  | "task_closed"
  | "decision_open"
  | "question_open"
  | "plan_awaiting"
  | "job_alive"
  | "pr_open"
  | "request_not_open"
  | "refine_alive"
  | "backlog_job_alive"
  | "proposal_not_open"
  /** Una fonte che propone soltanto (`backfill`): mai una chiusura automatica, sempre una card. */
  | "suggest_only"
  /**
   * Una persona ha già RIAPERTO una chiusura di questa voce («Riapri»): da lì
   * in poi la voce non si chiude più da sola, da nessuna fonte (al più una card).
   */
  | "reopened_before"
  /** La mail fonte è CONTESTO del thread (`admitted = false`): non diventa mai una card né una chiusura. */
  | "source_not_admitted"
  /** Sviluppo prodotti, fetta 2 (D4): la task ha un bloccante aperto, suo o di un antenato (il blocco vero). */
  | "blocked"
  /** Chiusura per azione (0263): un'azione indicata non esiste o è già chiusa da sola. */
  | "action_closed"
  /**
   * Chiusura per azione (0263): l'esecuzione PARZIALE non è riuscita. Niente
   * ripiego su `ignored`, che nasconderebbe le azioni ancora aperte: la
   * proposta resta com'era.
   */
  | "action_failed"
  /** Fra thread (0263): il titolare della casella della mail inviata non può chiudere la voce. */
  | "cannot_close"
  /** Fra thread (0263): la mail inviata è precedente alla nascita della voce. */
  | "before_birth"
  /** Fra thread (0263): il progetto della voce non è fra quelli della mail (`scope_project_ids`). */
  | "other_project_scope";

/**
 * I motivi che fermano solo la chiusura AUTOMATICA: con uno di questi la voce
 * resta chiudibile da una persona, quindi diventa una card (§3: «con uno di
 * questi, niente chiusura automatica: diventa una card»). Gli altri motivi
 * (voce sparita, già chiusa, fuori dal thread…) non fanno nemmeno la card.
 */
export const CLOSURE_BUSY_REASONS: readonly ClosureRejectReason[] = ["not_same_mailbox_thread", "decision_open", "question_open", "plan_awaiting", "job_alive", "pr_open", "refine_alive", "backlog_job_alive", "suggest_only", "reopened_before", "blocked"];

export type RevalidateResult = { ok: true } | { ok: false; reason: ClosureRejectReason };

/** Una voce del thread come la vede il prompt della classificazione (§2.1). */
export interface ThreadClosureTarget extends ClosureTarget {
  /** `MEE-12`, `MEE-R3`; null per una proposta. */
  code: string | null;
  /** Il titolo della task o della richiesta; le azioni per una proposta ({@link proposalClosureTitle}). */
  title: string;
  /** Lo stato di adesso: il ruolo di una task, lo stato di una richiesta o di una proposta. */
  status: string;
  /** La voce è ancora aperta (una task fuori dalla famiglia `closed`, una richiesta `new`/`refining`/`ready`, una proposta da decidere). */
  open: boolean;
  /** La proposta del thread da cui nasce (la proposta stessa, per una proposta aperta); null per una voce di un altro thread (0263). */
  proposalId: string | null;
  /**
   * La voce è del thread della STESSA casella (`account_id` + `thread_id` del
   * provider): la proposta — o una delle proposte confermate da cui nasce — sta
   * su un messaggio di questo thread in questa casella. Solo queste si chiudono
   * DA SOLE. Una voce trovata dalla chiave (`rfc_message_id`, che sceglie il
   * mittente: un Message-ID si può falsificare) resta contesto e card, mai una
   * chiusura automatica.
   */
  sameMailboxThread: boolean;
  /**
   * Solo una proposta (0263, chiusura per azione): l'etichetta di ogni azione
   * v2, per INDICE ({@link proposalActionLabels}, "" per un'azione senza
   * testo), il riassunto della mail come contesto, e gli indici già chiusi da
   * soli (`auto_done`).
   */
  actionLabels?: string[];
  context?: string;
  doneActions?: number[];
  /** Una voce di un ALTRO thread (0263, {@link crossThreadClosureTargets}). */
  crossThread?: boolean;
}

const OPEN_PROPOSAL = ["classified", "proposed"] as const;

/** Il tetto di {@link proposalClosureTitle} sta in `@stubwise/shared` (lo legge anche il prompt della nota di rilascio). */
export { PROPOSAL_CLOSURE_TITLE_MAX };

/**
 * Come una PROPOSTA della posta si mostra al modello che decide se è FATTA
 * (9 dic 2026, il caso Valsecchi): le sue AZIONI, cioè il lavoro proposto, e
 * il riassunto della mail solo come contesto. Col riassunto da solo il
 * modello vedeva la mail («la cliente conferma che…»), non il lavoro («task:
 * caricare reCAPTCHA solo sulle pagine con form»), e una risposta «ho fatto
 * i tre punti» non trovava niente da chiudere.
 *
 * Di ogni azione anche il SUO dettaglio, fra parentesi e tagliato a
 * `PROPOSAL_ACTION_DETAIL_MAX` (10 dic 2026, misurato su Valsecchi dopo la
 * #198): la descrizione di una task o di una richiesta, il testo di una
 * decisione; il corpo di un commento è già il testo dell'azione, tagliato
 * allo stesso modo. Il titolo della task diceva «reCAPTCHA solo sulle pagine
 * con form», la descrizione «… oppure alla prima interazione con il form»:
 * senza la descrizione, «l'ho fatto caricare alla prima interazione» sembrava
 * un lavoro diverso (low 4 volte su 6, high 6 su 6 con la descrizione).
 *
 * Una regola sola per la classificazione e la rilettura
 * (`closureTargetsOfThread`), il backfill e la nota di rilascio. Le azioni
 * sono la forma v2 (`actions[].type/args`) e quella di prima
 * (`proposals[].consequence`); un'azione senza testo si salta. Gli args
 * STRUTTURATI portano uuid (`ticketId`, `assigneeId`) che il prompt non vede
 * mai (una descrizione libera, invece, può contenere un link): di
 * un'azione su una task si dice il tipo, non quale. Unite da « · », poi
 * «— context: <riassunto>» se c'è posto; tetto
 * {@link PROPOSAL_CLOSURE_TITLE_MAX}. Senza azioni (una «Quale progetto?»),
 * solo il riassunto. Il taglio è `truncateText` (mai a metà di una coppia
 * di surrogati). Il testo nasce da una mail: chi lo mette in un prompt lo
 * tiene fra i delimitatori, e dice al modello che ciò che segue «context:»
 * descrive la mail, non lavoro da controllare.
 *
 * Limiti noti, accettati:
 * - il taglio a `PROPOSAL_ACTION_DETAIL_MAX` per azione può togliere proprio
 *   l'alternativa ammessa, se sta in fondo a una descrizione lunga;
 * - «update a task» e «comment on a task» non dicono QUALE task: gli args
 *   portano solo il `ticketId` (uuid), e il numero andrebbe letto dal DB;
 * - la regola unica vale per le CHIUSURE. `describeOpenProposal` della
 *   classificazione (`apps/worker/src/google/classify-v2.ts`, per
 *   `threadRelation`) descrive la stessa proposta in un altro formato e resta
 *   separata; follow-up: derivarle entrambe da una `proposalActionLabels` comune.
 */
export function proposalClosureTitle(classification: Record<string, unknown>): string {
  const summary = closureText(classification.summary);
  const v1 = Array.isArray(classification.proposals) ? (classification.proposals as { consequence?: unknown }[]) : [];
  const actions = [...proposalActionLabels(classification), ...v1.map((p) => labelled("action", closureText(p?.consequence)))].filter((a) => a !== "");
  const cap = (value: string): string => truncateText(value, PROPOSAL_CLOSURE_TITLE_MAX);
  if (actions.length === 0) return cap(summary);
  const head = cap(actions.join(" · "));
  // Il contesto solo se ce ne sta un pezzo leggibile: mai un «— context: Eli…».
  if (!summary || PROPOSAL_CLOSURE_TITLE_MAX - head.length < 40) return head;
  return cap(`${head} — context: ${summary}`);
}

const closureText = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const labelled = (label: string, value: string): string => (value ? `${label}: ${value}` : "");

/**
 * Le etichette delle azioni v2 di una proposta, una per INDICE di
 * `classification.actions` ("" per un'azione senza testo o sconosciuta): la
 * regola di {@link proposalClosureTitle}, che le unisce. La chiusura per azione
 * (0263) le mostra una per riga, con l'id `P1.2`.
 */
export function proposalActionLabels(classification: Record<string, unknown>): string[] {
  const v2 = Array.isArray(classification.actions) ? (classification.actions as { type?: unknown; args?: Record<string, unknown> }[]) : [];
  const detail = (v: unknown): string => truncateText(closureText(v), PROPOSAL_ACTION_DETAIL_MAX);
  // Il titolo con il suo dettaglio fra parentesi; senza titolo l'azione si salta.
  const withDetail = (label: string, title: unknown, more: unknown): string => {
    const head = labelled(label, closureText(title));
    const extra = detail(more);
    return head && extra ? `${head} (${extra})` : head;
  };
  return v2.map((a) => {
    const args = a?.args ?? {};
    switch (a?.type) {
      case "create_task":
        return withDetail("task", args.title, args.description);
      case "create_backlog_item":
        return withDetail("request", args.title, args.description);
      case "create_milestone":
        return labelled("milestone", closureText(args.name));
      case "record_decision":
        return withDetail("decision", args.title, args.decision);
      case "comment_ticket":
        return labelled("comment on a task", detail(args.body));
      case "update_ticket": {
        const patch = (args.patch ?? {}) as Record<string, unknown>;
        // Lo stato e la priorità sono parole; l'incaricato è un uuid e non si mostra.
        const fields = (["status", "priority"] as const).flatMap((k) => (typeof patch[k] === "string" ? [`${k} ${closureText(patch[k])}`] : []));
        return fields.length > 0 ? labelled("update a task", fields.join(", ")) : "update a task";
      }
      default:
        return "";
    }
  });
}

/** I campi per azione di una proposta come voce chiudibile (0263). */
function proposalActionFields(classification: Record<string, unknown>, autoDone: { index: number }[] | null): Pick<ThreadClosureTarget, "actionLabels" | "context" | "doneActions"> {
  return { actionLabels: proposalActionLabels(classification), context: closureText(classification.summary), doneActions: (autoDone ?? []).map((d) => d.index) };
}
const OPEN_REQUEST = ["new", "refining", "ready"] as const;

/**
 * Le voci di un THREAD, fra i progetti `projectIds`: le proposte CONDIVISE
 * (`mail_recipients`) ancora da decidere, più le task e le richieste nate da
 * proposte CONFERMATE del thread (`email_proposals.results`: `task` → il
 * ticket, `request` → `backlog_jobs.result_item_id` del job d'intake), con lo
 * stato di adesso. Il legame si DERIVA (§1), nessuna colonna.
 *
 * Il thread si risale come `loadOpenThreadProposals` della classificazione:
 * i messaggi di questo thread in questa casella, più le proposte la cui chiave
 * (`rfc_message_id`) è il Message-ID di uno di quei messaggi, in qualunque
 * casella (una condivisa sta sulla copia della casella che l'ha classificata
 * per prima). `excludeEmailMessageId` toglie la mail in esame e la sua chiave:
 * una mail non risolve sé stessa.
 *
 * ⚠️ Il legame per chiave è FALSIFICABILE: il Message-ID lo sceglie chi manda
 * la mail, e un estraneo può mandare a una casella una mail col Message-ID di
 * un altro thread. Per questo ogni voce porta `sameMailboxThread`, e solo
 * quelle del thread della stessa casella si chiudono da sole
 * ({@link revalidateTarget} con `auto` lo ricontrolla).
 */
export async function closureTargetsOfThread(
  db: DbOrTx,
  params: { accountId: string; threadId: string; projectIds: readonly string[]; excludeEmailMessageId?: string },
): Promise<ThreadClosureTarget[]> {
  if (params.projectIds.length === 0) return [];
  const exclude = params.excludeEmailMessageId ?? null;
  const threadRfcs = sql`(select m.rfc_message_id from ${emailMessages} m
    where m.account_id = ${params.accountId} and m.thread_id = ${params.threadId}
      and m.rfc_message_id is not null
      ${exclude ? sql`and m.id <> ${exclude}` : sql``})`;
  const ownRfc = exclude ? sql`(select m.rfc_message_id from ${emailMessages} m where m.id = ${exclude})` : null;
  const rows = await db
    .select({
      id: emailProposals.id,
      projectId: emailProposals.projectId,
      status: emailProposals.status,
      classification: emailProposals.classification,
      results: emailProposals.results,
      autoDone: emailProposals.autoDone,
      sameMailbox: sql<boolean>`(${emailMessages.accountId} = ${params.accountId} and ${emailMessages.threadId} = ${params.threadId})`,
    })
    .from(emailProposals)
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .where(
      and(
        or(
          and(eq(emailMessages.accountId, params.accountId), eq(emailMessages.threadId, params.threadId)),
          sql`${emailProposals.rfcMessageId} in ${threadRfcs}`,
        ),
        exclude ? ne(emailProposals.emailMessageId, exclude) : undefined,
        ownRfc ? sql`(${emailProposals.rfcMessageId} is null or ${emailProposals.rfcMessageId} is distinct from ${ownRfc})` : undefined,
        inArray(emailProposals.projectId, [...params.projectIds]),
        eq(emailProposals.audience, "mail_recipients"),
        inArray(emailProposals.status, [...OPEN_PROPOSAL, "actioned"]),
      ),
    )
    .orderBy(asc(emailProposals.createdAt), asc(emailProposals.id));

  const out: ThreadClosureTarget[] = [];
  const seen = new Set<string>();
  const push = (t: ThreadClosureTarget) => {
    const key = `${t.kind}:${t.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  for (const r of rows) {
    if (r.status === "actioned") continue;
    push({
      kind: "email_proposal",
      id: r.id,
      projectId: r.projectId,
      code: null,
      title: proposalClosureTitle(r.classification),
      status: r.status,
      open: true,
      proposalId: r.id,
      sameMailboxThread: r.sameMailbox === true,
      ...proposalActionFields(r.classification, r.autoDone),
    });
  }

  // Le voci nate dalle confermate: il progetto è quello della proposta (mai una task di un altro progetto).
  // `sameMailbox`: basta UNA proposta d'origine sul thread della stessa casella.
  type From = { proposalId: string; projectId: string; sameMailbox: boolean };
  const taskFrom = new Map<string, From>();
  const jobFrom = new Map<string, From>();
  const note = (map: Map<string, From>, id: string, r: (typeof rows)[number]) => {
    const prev = map.get(id);
    if (!prev) map.set(id, { proposalId: r.id, projectId: r.projectId, sameMailbox: r.sameMailbox === true });
    else if (prev.projectId === r.projectId && r.sameMailbox === true) prev.sameMailbox = true;
  };
  for (const r of rows) {
    if (r.status !== "actioned" || !Array.isArray(r.results)) continue;
    for (const res of r.results) {
      if (typeof res?.id !== "string" || res.id === "") continue;
      if (res.kind === "task") note(taskFrom, res.id, r);
      if (res.kind === "request") note(jobFrom, res.id, r);
    }
  }
  if (taskFrom.size > 0) {
    const taskRows = await db
      .select({
        id: tickets.id,
        projectId: tickets.projectId,
        number: tickets.number,
        title: tickets.title,
        status: ticketStatusSql,
        family: projectStatuses.family,
        projectCode: projects.code,
      })
      .from(tickets)
      .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(inArray(tickets.id, [...taskFrom.keys()]));
    const byId = new Map(taskRows.map((t) => [t.id, t]));
    for (const [id, from] of taskFrom) {
      const t = byId.get(id);
      if (!t || t.projectId !== from.projectId) continue;
      push({
        kind: "task",
        id: t.id,
        projectId: t.projectId,
        code: t.projectCode ? `${t.projectCode}-${t.number}` : null,
        title: t.title,
        status: t.status,
        open: t.family !== "closed",
        proposalId: from.proposalId,
        sameMailboxThread: from.sameMailbox,
      });
    }
  }
  if (jobFrom.size > 0) {
    const itemRows = await db
      .select({
        jobId: backlogJobs.id,
        id: backlogItems.id,
        projectId: backlogItems.projectId,
        number: backlogItems.number,
        title: backlogItems.title,
        status: backlogItems.status,
        projectCode: projects.code,
      })
      .from(backlogJobs)
      .innerJoin(backlogItems, eq(backlogItems.id, backlogJobs.resultItemId))
      .innerJoin(projects, eq(projects.id, backlogItems.projectId))
      .where(inArray(backlogJobs.id, [...jobFrom.keys()]));
    const byJob = new Map(itemRows.map((i) => [i.jobId, i]));
    for (const [jobId, from] of jobFrom) {
      const i = byJob.get(jobId);
      if (!i || i.projectId !== from.projectId) continue;
      push({
        kind: "request",
        id: i.id,
        projectId: i.projectId,
        code: i.projectCode ? `${i.projectCode}-R${i.number}` : null,
        title: i.title,
        status: i.status,
        open: (OPEN_REQUEST as readonly string[]).includes(i.status),
        proposalId: from.proposalId,
        sameMailboxThread: from.sameMailbox,
      });
    }
  }
  return out;
}

/** I tetti delle candidate fra thread (0263, design parte A §2): per tipo, e la finestra. */
export const CROSS_THREAD_MAX_PROPOSALS = 10;
export const CROSS_THREAD_MAX_TASKS = 10;
export const CROSS_THREAD_MAX_REQUESTS = 5;
export const CROSS_THREAD_WINDOW_DAYS = 30;

/**
 * Le voci di ALTRI thread che una mail INVIATA dal titolare può chiudere (0263,
 * design chiusure fra thread, parte A §2): un elenco chiuso, solo fra i
 * progetti CANDIDATI della mail e mai di un progetto archiviato, solo ciò che
 * il titolare vede e può chiudere (la condizione 2 della rivalidazione,
 * applicata prima del run: è anche la regola di privacy del prompt), nato
 * prima della mail (`before`):
 * - proposte pubblicate (`proposed`, `mail_recipients`, non «Quale
 *   progetto?») di cui il titolare è destinatario, con la mail d'origine negli
 *   ultimi {@link CROSS_THREAD_WINDOW_DAYS} giorni e fuori da questo thread,
 *   dalla più recente, al più {@link CROSS_THREAD_MAX_PROPOSALS};
 * - task aperte dei progetti dove ha `tickets.edit`: prima le sue
 *   (assegnatario), poi le più aggiornate negli ultimi 30 giorni, al più
 *   {@link CROSS_THREAD_MAX_TASKS};
 * - richieste `new`/`refining`/`ready` dei progetti dove ha `backlog.edit`:
 *   prima quelle di cui è richiedente, poi le più aggiornate, al più
 *   {@link CROSS_THREAD_MAX_REQUESTS}.
 * `excludeIds` toglie le voci già del thread (`closureTargetsOfThread`).
 * Lo scrittore ricontrolla tutto a ogni chiusura.
 */
export async function crossThreadClosureTargets(
  db: DbOrTx,
  params: { ownerUserId: string; accountId: string; threadId: string; candidateProjectIds: readonly string[]; before: Date; excludeIds?: readonly string[] },
): Promise<ThreadClosureTarget[]> {
  if (params.candidateProjectIds.length === 0) return [];
  const exclude = new Set(params.excludeIds ?? []);
  const live = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(inArray(projects.id, [...params.candidateProjectIds]), isNull(projects.archivedAt)));
  const projectIds = live.map((p) => p.id);
  if (projectIds.length === 0) return [];
  const since = new Date(params.before.getTime() - CROSS_THREAD_WINDOW_DAYS * 86_400_000);
  const before = params.before.toISOString();
  const owner = params.ownerUserId;
  const canIn = async (permission: "tickets.edit" | "backlog.edit"): Promise<string[]> => {
    const rows = await db.execute<{ id: string }>(sql`select p.id from ${projects} p where p.id in (${sql.join(
      projectIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) and (${userIsFullAdmin(sql`${owner}::uuid`)} or exists (
      select 1 from ${projectAccess} where ${projectAccess.projectId} = p.id and ${projectAccess.userId} = ${owner} and ${projectAccessRowCounts}
        and ${projectAccessPermissionsSql(projectAccess.projectId, projectAccess.userId)} @> array[${permission}]::text[]))`);
    return [...rows].map((r) => r.id);
  };
  const out: ThreadClosureTarget[] = [];

  const proposals = await db
    .select({ id: emailProposals.id, projectId: emailProposals.projectId, status: emailProposals.status, classification: emailProposals.classification, autoDone: emailProposals.autoDone })
    .from(emailProposals)
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .innerJoin(emailProposalRecipients, and(eq(emailProposalRecipients.proposalId, emailProposals.id), eq(emailProposalRecipients.userId, owner)))
    .where(
      and(
        inArray(emailProposals.projectId, projectIds),
        eq(emailProposals.status, "proposed"),
        eq(emailProposals.audience, "mail_recipients"),
        sql`not (${emailProposals.classification} ? 'choose')`,
        sql`${emailMessages.receivedAt} < ${before}::timestamptz`,
        sql`${emailMessages.receivedAt} > ${since.toISOString()}::timestamptz`,
        sql`not (${emailMessages.accountId} = ${params.accountId} and ${emailMessages.threadId} = ${params.threadId})`,
      ),
    )
    .orderBy(sql`${emailMessages.receivedAt} desc`, asc(emailProposals.id))
    .limit(CROSS_THREAD_MAX_PROPOSALS + exclude.size);
  for (const r of proposals.filter((p) => !exclude.has(p.id)).slice(0, CROSS_THREAD_MAX_PROPOSALS)) {
    out.push({
      kind: "email_proposal",
      id: r.id,
      projectId: r.projectId,
      code: null,
      title: proposalClosureTitle(r.classification),
      status: r.status,
      open: true,
      proposalId: r.id,
      sameMailboxThread: false,
      crossThread: true,
      ...proposalActionFields(r.classification, r.autoDone),
    });
  }

  const taskProjects = await canIn("tickets.edit");
  if (taskProjects.length > 0) {
    const mine = sql`(${tickets.assigneeId} is not distinct from ${owner}::uuid)`;
    const rows = await db
      .select({ id: tickets.id, projectId: tickets.projectId, number: tickets.number, title: tickets.title, status: ticketStatusSql, projectCode: projects.code })
      .from(tickets)
      .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(
        and(
          inArray(tickets.projectId, taskProjects),
          ne(projectStatuses.family, "closed"),
          sql`${tickets.createdAt} < ${before}::timestamptz`,
          sql`(${mine} or ${tickets.updatedAt} > ${since.toISOString()}::timestamptz)`,
        ),
      )
      .orderBy(sql`${mine} desc`, sql`${tickets.updatedAt} desc`, asc(tickets.id))
      .limit(CROSS_THREAD_MAX_TASKS + exclude.size);
    for (const t of rows.filter((r) => !exclude.has(r.id)).slice(0, CROSS_THREAD_MAX_TASKS)) {
      out.push({ kind: "task", id: t.id, projectId: t.projectId, code: t.projectCode ? `${t.projectCode}-${t.number}` : null, title: t.title, status: t.status, open: true, proposalId: null, sameMailboxThread: false, crossThread: true });
    }
  }

  const requestProjects = await canIn("backlog.edit");
  if (requestProjects.length > 0) {
    const mine = sql`exists (select 1 from ${backlogItemRequesters} rq where rq.item_id = ${backlogItems.id} and rq.user_id = ${owner}::uuid)`;
    const rows = await db
      .select({ id: backlogItems.id, projectId: backlogItems.projectId, number: backlogItems.number, title: backlogItems.title, status: backlogItems.status, projectCode: projects.code })
      .from(backlogItems)
      .innerJoin(projects, eq(projects.id, backlogItems.projectId))
      .where(
        and(
          inArray(backlogItems.projectId, requestProjects),
          inArray(backlogItems.status, [...OPEN_REQUEST]),
          sql`${backlogItems.createdAt} < ${before}::timestamptz`,
          sql`(${mine} or ${backlogItems.updatedAt} > ${since.toISOString()}::timestamptz)`,
        ),
      )
      .orderBy(sql`${mine} desc`, sql`${backlogItems.updatedAt} desc`, asc(backlogItems.id))
      .limit(CROSS_THREAD_MAX_REQUESTS + exclude.size);
    for (const i of rows.filter((r) => !exclude.has(r.id)).slice(0, CROSS_THREAD_MAX_REQUESTS)) {
      out.push({ kind: "request", id: i.id, projectId: i.projectId, code: i.projectCode ? `${i.projectCode}-R${i.number}` : null, title: i.title, status: i.status, open: true, proposalId: null, sameMailboxThread: false, crossThread: true });
    }
  }
  return out;
}

/**
 * La RIVALIDAZIONE (§3), uguale per ogni chiusura — automatica, card,
 * conferma — e rifatta da {@link applyClosure} prima di scrivere:
 * - la voce esiste ed è del progetto che il chiamante crede;
 * - con una fonte `email`: la mail è AMMESSA (`admitted`; il contesto del
 *   thread non è mai una fonte → `source_not_admitted`) e la voce è del THREAD di quella mail
 *   ({@link closureTargetsOfThread}), così un id mostrato al modello ma non del
 *   thread non esiste per costruzione; con una fonte `release`: il rilascio è
 *   dello stesso progetto, e una proposta della posta non si chiude MAI da
 *   un rilascio (`auto` → `source_mismatch`, e {@link applyClosure} la rifiuta
 *   comunque): ne riceve solo la card, che la sua card mostra come «Sembra
 *   fatta» ({@link settleProposalSuggestion});
 * - task: fuori dalla famiglia `closed`, nessuna domanda `ask_user` aperta,
 *   nessun piano in attesa d'approvazione, nessun `ai_jobs` vivo né `held`,
 *   nessuna PR aperta;
 * - richiesta: `new`/`refining`/`ready`, nessuna sessione di refinement attiva,
 *   nessun `backlog_jobs` vivo sulla voce;
 * - proposta: ancora `classified`/`proposed`.
 * I motivi di {@link CLOSURE_BUSY_REASONS} fermano solo la chiusura automatica.
 *
 * Con `auto` (una chiusura AUTOMATICA) e una fonte `email`, in più:
 * - la voce dev'essere del thread della STESSA casella della mail
 *   (`sameMailboxThread`), non solo legata per Message-ID, che il mittente può
 *   falsificare → `not_same_mailbox_thread` (resta una card);
 * - una task con una richiesta di decisione aperta (`decision_requests`) →
 *   `decision_open`: resta una card. Una task nella famiglia `active`
 *   (qualcuno ci lavora) invece si chiude da sola come una da fare (3 dic
 *   2026, decisione del maintainer: il motivo `task_active` non c'è più).
 * Con `auto` e una fonte `backfill`: `suggest_only`, sempre (la fonte propone
 * e basta, design del backfill §4); senza `auto` (la card, la sua conferma)
 * vale come un rilascio: stesso progetto, e mai una proposta della posta.
 * Con `auto`, qualunque fonte: se una persona ha già RIAPERTO una chiusura di
 * questa voce (una riga `reopened`), `reopened_before` — la voce non si chiude
 * più da sola, nemmeno con la stessa mail: «Riapri» è una persona che ha
 * detto «non è fatta» (e dal 10 dic 2026 non c'è più un tetto per mail o per
 * thread che la fermerebbe comunque). È un motivo da card ({@link CLOSURE_BUSY_REASONS}).
 * Lo decide il codice qui, non il chiamante: {@link applyClosure} lo passa da sé.
 */
export async function revalidateTarget(
  db: DbOrTx,
  target: ClosureTarget,
  source?: ClosureSourceRef,
  opts: { auto?: boolean } = {},
): Promise<RevalidateResult> {
  const check = await revalidateState(db, target, source, opts);
  if (!check.ok || !opts.auto) return check;
  const [reopened] = await db
    .select({ id: closures.id })
    .from(closures)
    .where(and(eq(closures.targetKind, target.kind), eq(closures.targetId, target.id), eq(closures.state, "reopened")))
    .limit(1);
  if (reopened) return { ok: false, reason: "reopened_before" };
  return check;
}

/** Il corpo di {@link revalidateTarget}: la voce, la fonte e lo stato. */
async function revalidateState(
  db: DbOrTx,
  target: ClosureTarget,
  source: ClosureSourceRef | undefined,
  opts: { auto?: boolean },
): Promise<RevalidateResult> {
  const no = (reason: ClosureRejectReason): RevalidateResult => ({ ok: false, reason });

  // 1. Esiste, ed è del progetto giusto.
  let state: { projectId: string; status: string; closed?: boolean } | undefined;
  if (target.kind === "task") {
    [state] = await db
      .select({ projectId: tickets.projectId, status: ticketStatusSql, family: projectStatuses.family })
      .from(tickets)
      .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
      .where(eq(tickets.id, target.id))
      .then((r) => r.map((t) => ({ projectId: t.projectId, status: t.status, closed: t.family === "closed" })));
  } else if (target.kind === "request") {
    [state] = await db.select({ projectId: backlogItems.projectId, status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, target.id));
  } else {
    [state] = await db.select({ projectId: emailProposals.projectId, status: emailProposals.status }).from(emailProposals).where(eq(emailProposals.id, target.id));
  }
  if (!state) return no("not_found");
  if (state.projectId !== target.projectId) return no("other_project");

  // 2. La fonte: il thread della mail, o il progetto del rilascio.
  if (source?.kind === "email") {
    const [message] = await db
      .select({
        accountId: emailMessages.accountId,
        threadId: emailMessages.threadId,
        admitted: emailMessages.admitted,
        labels: emailMessages.labels,
        receivedAt: emailMessages.receivedAt,
        scopeProjectIds: emailMessages.scopeProjectIds,
      })
      .from(emailMessages)
      .where(eq(emailMessages.id, source.emailMessageId));
    if (!message) return no("not_in_thread");
    // Il contesto del thread (posta mandata dalla casella, fratelli tirati
    // dentro) esiste per farsi leggere: mai la fonte di una card o di una chiusura.
    if (!message.admitted) return no("source_not_admitted");
    const inThread = await closureTargetsOfThread(db, {
      accountId: message.accountId,
      threadId: message.threadId,
      projectIds: [target.projectId],
      excludeEmailMessageId: source.emailMessageId,
    });
    const found = inThread.find((t) => t.kind === target.kind && t.id === target.id);
    if (!found) {
      // Fra thread (0263): solo una mail INVIATA dal titolare, mai una ricevuta.
      if (!message.labels.includes("SENT")) return no("not_in_thread");
      const why = await crossThreadRejection(db, target, { accountId: message.accountId, receivedAt: message.receivedAt, scopeProjectIds: message.scopeProjectIds });
      if (why) return no(why);
    } else if (opts.auto && !found.sameMailboxThread) return no("not_same_mailbox_thread");
  } else if (source?.kind === "release") {
    // Un rilascio non chiude MAI da solo una proposta della posta; la card sì
    // (proposte superate, parte C): la mostra la card della proposta stessa.
    if (target.kind === "email_proposal" && opts.auto) return no("source_mismatch");
    const [release] = await db.select({ projectId: releases.projectId }).from(releases).where(eq(releases.id, source.releaseId));
    if (!release) return no("not_found");
    if (release.projectId !== target.projectId) return no("other_project");
  } else if (source?.kind === "backfill") {
    if (target.kind === "email_proposal") return no("source_mismatch");
    if (opts.auto) return no("suggest_only");
  }

  // 3. Lo stato della voce.
  if (target.kind === "task") {
    if (state.closed) return no("task_closed");
    const [question] = await db
      .select({ id: agentQuestions.id })
      .from(agentQuestions)
      .where(and(eq(agentQuestions.ticketId, target.id), isNull(agentQuestions.answeredAt), isNull(agentQuestions.cancelledAt)))
      .limit(1);
    if (question) return no("question_open");
    const jobs = await db
      .select({ status: aiJobs.status })
      .from(aiJobs)
      .where(and(eq(aiJobs.ticketId, target.id), inArray(aiJobs.status, [...CLOSURE_LIVE_JOB_STATUSES])));
    if (jobs.some((j) => j.status === "awaiting_plan_approval")) return no("plan_awaiting");
    if (jobs.length > 0) return no("job_alive");
    const [pr] = await db
      .select({ id: ticketRepositories.id })
      .from(ticketRepositories)
      .where(and(eq(ticketRepositories.ticketId, target.id), eq(ticketRepositories.prState, "open"), sql`${ticketRepositories.prUrl} is not null`))
      .limit(1);
    if (pr) return no("pr_open");
    // Sviluppo prodotti, fetta 2 (D4, C2): il blocco vero vale anche qui. Una task con un bloccante aperto (suo o
    // di un antenato) non si chiude: la chiusura automatica diventa una card o niente, la
    // conferma un 409 `changed` con questa ragione.
    if (await openBlockerOf(db, target.id)) return no("blocked");
    if (opts.auto && source?.kind === "email") {
      // Aspetta una decisione di una persona: una mail non la chiude da sola,
      // la decide una persona (card). Una task in lavorazione (famiglia
      // `active`) sì, dal 3 dic 2026 (decisione del maintainer): un «fatto»
      // nel thread vale anche per chi ci stava lavorando.
      const [decision] = await db
        .select({ id: decisionRequests.id })
        .from(decisionRequests)
        .where(and(eq(decisionRequests.ticketId, target.id), isNull(decisionRequests.answeredAt), isNull(decisionRequests.withdrawnAt)))
        .limit(1);
      if (decision) return no("decision_open");
    }
    return { ok: true };
  }
  if (target.kind === "request") {
    if (!(OPEN_REQUEST as readonly string[]).includes(state.status)) return no("request_not_open");
    const [session] = await db
      .select({ id: backlogRefineSessions.id })
      .from(backlogRefineSessions)
      .where(and(eq(backlogRefineSessions.itemId, target.id), eq(backlogRefineSessions.status, "active")))
      .limit(1);
    if (session) return no("refine_alive");
    // Un job del backlog vivo sulla voce: una stima (`payload.itemId`) o un
    // intake che l'ha già prodotta o ci si sta fondendo (`result_item_id`).
    const [job] = await db
      .select({ id: backlogJobs.id })
      .from(backlogJobs)
      .where(
        and(
          inArray(backlogJobs.status, [...CLOSURE_LIVE_BACKLOG_JOB_STATUSES]),
          or(sql`${backlogJobs.payload}->>'itemId' = ${target.id}`, eq(backlogJobs.resultItemId, target.id)),
        ),
      )
      .limit(1);
    if (job) return no("backlog_job_alive");
    return { ok: true };
  }
  if (!(OPEN_PROPOSAL as readonly string[]).includes(state.status)) return no("proposal_not_open");
  return { ok: true };
}

/** Lo stato di prima di una task, per «Riapri». */
interface TaskPrevious {
  statusId: string;
  triagedAt: string | null;
  status: string;
  /** Lo stato in cui la chiusura l'ha messa: se non è più quello, qualcuno l'ha toccata. */
  closedStatusId: string;
}
interface RequestPrevious {
  status: string;
}
interface ProposalPrevious {
  status: string;
  outcome: Record<string, unknown> | null;
  /** Le card chiuse dalla chiusura: «Riapri» le rimette aperte. */
  notificationIds: string[];
}

/**
 * Cosa ha fatto l'esecutore di una proposta (3 dic 2026): `executed` = le sue
 * azioni sono girate come «Già fatta» (`results` come li scrive la conferma,
 * `bornClosed` le task e le richieste nate chiuse con l'id della riga
 * `closures` già scelto, perché sta nel payload dell'evento della task);
 * altrimenti il motivo del ripiego (solo un CODICE, mai testo).
 */
export type ProposalExecution =
  | {
      executed: true;
      results: { kind: string; id: string; code: string | null }[];
      bornClosed: { kind: "task" | "request"; id: string; closureId: string }[];
      /** Azioni saltate (solo il recupero: un `update_ticket` su una task toccata dopo). */
      skipped?: { kind: string; id: string; code: string | null }[];
      /** Per ogni azione eseguita, il suo indice fra le azioni della proposta e il risultato (0263). */
      perAction?: { index: number; result: { kind: string; id: string; code: string | null } | null }[];
    }
  | { executed: false; reason: string };

/**
 * L'esecutore delle azioni di una proposta della posta che una mail dice
 * fatta. Sta in `@stubwise/notifications` (`mailProposalCloseExecutor`): `db`
 * non può importarlo (ciclo di dipendenze), quindi chi chiude lo PASSA.
 * Gira dentro un SAVEPOINT della transazione della chiusura.
 */
export type ProposalExecutor = (
  tx: Tx,
  /** `indices`: solo quelle azioni (chiusura per azione, 0263); assente = tutte. */
  input: { proposalId: string; emailMessageId: string; indices?: readonly number[] },
) => Promise<ProposalExecution>;

/**
 * Il segno sulle righe `closures` di ciò che è NATO chiuso dall'esecuzione di
 * una proposta (`source_code` = `proposal:<id della proposta>`): la fonte è la
 * stessa mail della chiusura della proposta, ma non sono chiusure in più.
 */
export function bornClosedSourceCode(proposalId: string): string {
  return `proposal:${proposalId}`;
}

export type ApplyClosureResult =
  | {
      ok: true;
      closureId: string;
      /** Solo per una proposta chiusa con un esecutore: se le azioni sono girate, o perché no (un codice). */
      execution?: { executed: true; bornClosed: number } | { executed: false; reason: string };
    }
  | { ok: false; reason: ClosureRejectReason | "dismissed" | "suggestion_not_open" };

/**
 * APPLICA una chiusura (§4), dentro la transazione del chiamante:
 * - task: `roleUpdate("done")` e `recordTicketStatusChange` con `closureId`
 *   nel payload, attore nullo se automatica, la persona se confermata;
 * - richiesta: `archived` (la vista la dice «Fatta» dalla chiusura);
 * - proposta: `ignored` con `outcome {type: "resolved_by_message",
 *   byEmailMessageId}`, e le sue card chiuse come per una superata. CON un
 *   `executeProposal` (3 dic 2026, decisione del maintainer: il worker lo
 *   passa sempre) la proposta invece ESEGUE le sue azioni come «Già fatta»
 *   ({@link writeExecutedProposal}); se l'esecutore ripiega o fallisce (in un
 *   SAVEPOINT: ciò che aveva creato sparisce), l'esito di prima.
 * Salva `previous` e scrive la riga `applied`.
 *
 * Rifà SEMPRE {@link revalidateTarget} dopo aver preso il lock della voce:
 * nessun chiamante la può saltare. `suggestionId` = la conferma di una card
 * («Chiudi»): quella riga diventa `applied`. Senza, una card già aperta sulla
 * stessa voce si unisce alla chiusura (una riga sola), altrimenti ne nasce una.
 * Una chiusura automatica non tocca una voce per cui qualcuno ha già detto
 * «Lascia aperta» a una card della stessa fonte o della stessa prova
 * ({@link closureDismissedFor}).
 */
export async function applyClosure(
  tx: DbOrTx,
  params: {
    target: ClosureTarget;
    source: ClosureSourceRef;
    auto: boolean;
    actorId: string | null;
    suggestionId?: string;
    /** Il giro del backfill che chiude (0255): il marcatore del suo rollback. Assente fuori dal backfill. */
    backfillRunId?: string;
    /** Per una proposta della posta: esegue le sue azioni come «Già fatta» invece di chiuderla `ignored`. */
    executeProposal?: ProposalExecutor;
  },
): Promise<ApplyClosureResult> {
  const { target, source, auto } = params;
  // Da un rilascio: PER PRIMO il lock dei codici di progetto, condiviso
  // (ordine nella migrazione 0264), prima di bloccare righe di `closures`.
  if (source.kind === "release") await holdProjectCodes(tx);
  const actorId = auto ? null : params.actorId;
  await lockTarget(tx, target);
  const check = await revalidateTarget(tx, target, source, { auto });
  if (!check.ok) return check;
  // Fra thread (0263): la riga lo ricorda, la vista nasconde mittente ed estratto solo per queste.
  const crossThread = await isCrossThreadSource(tx, target, source);
  if (target.kind === "email_proposal" && source.kind !== "email") return { ok: false, reason: "source_mismatch" };

  // Chiusura per azione (0263): quali azioni sono ancora aperte, e se questa
  // chiusura le copre tutte. Una che non le copre è PARZIALE: la proposta resta aperta.
  const plan = target.kind === "email_proposal" ? await proposalClosurePlan(tx, target) : null;
  if (plan && !plan.ok) return { ok: false, reason: "action_closed" };
  if (plan?.ok && plan.partial) {
    if (!params.suggestionId && auto && (await closureDismissedFor(tx, target, source))) return { ok: false, reason: "dismissed" };
    if (!params.executeProposal) return { ok: false, reason: "action_failed" };
    return applyPartialProposalClosure(tx, {
      target,
      emailMessageId: (source as { emailMessageId: string }).emailMessageId,
      source,
      auto,
      actorId,
      plan,
      executor: params.executeProposal,
      backfillRunId: params.backfillRunId,
      crossThread,
    });
  }

  // La riga: la card confermata, quella già aperta sulla voce, o una nuova.
  let existingId: string | null = null;
  if (params.suggestionId) {
    const [row] = await tx
      .select({ id: closures.id, state: closures.state, targetKind: closures.targetKind, targetId: closures.targetId })
      .from(closures)
      .where(eq(closures.id, params.suggestionId))
      .for("update");
    if (!row || row.state !== "suggested" || row.targetKind !== target.kind || row.targetId !== target.id) return { ok: false, reason: "suggestion_not_open" };
    existingId = row.id;
  } else {
    if (auto && (await closureDismissedFor(tx, target, source))) return { ok: false, reason: "dismissed" };
    // Anche la riga `suggested` di un RILASCIO su una proposta (parte C delle
    // proposte superate): la chiusura la porta ad `applied` qui, quindi ogni
    // chiusura da sola di una proposta (posta, rilettura, backfill) chiude la
    // sua indicazione «Sembra fatta» senza un'altra chiamata.
    const [row] = await tx
      .select({ id: closures.id })
      .from(closures)
      .where(and(eq(closures.targetKind, target.kind), eq(closures.targetId, target.id), eq(closures.state, "suggested")))
      .for("update");
    existingId = row?.id ?? null;
  }
  const closureId = existingId ?? randomUUID();

  let previous: TaskPrevious | RequestPrevious | ProposalPrevious;
  let execution: Extract<ApplyClosureResult, { ok: true }>["execution"];
  if (target.kind === "task") {
    const [before] = await tx
      .select({ statusId: tickets.statusId, triagedAt: tickets.triagedAt, status: ticketStatusSql })
      .from(tickets)
      .where(eq(tickets.id, target.id));
    const [after] = await tx
      .update(tickets)
      .set({ ...roleUpdate("done"), updatedAt: sql`now()` })
      .where(eq(tickets.id, target.id))
      .returning({ statusId: tickets.statusId, status: ticketStatusSql });
    await recordTicketStatusChange(tx, { ticketId: target.id, from: before!.status, to: after!.status, actorId, payload: { closureId } });
    previous = { statusId: before!.statusId, triagedAt: before!.triagedAt?.toISOString() ?? null, status: before!.status, closedStatusId: after!.statusId };
  } else if (target.kind === "request") {
    const [before] = await tx.select({ status: backlogItems.status }).from(backlogItems).where(eq(backlogItems.id, target.id));
    await tx.update(backlogItems).set({ status: "archived", updatedAt: sql`now()` }).where(eq(backlogItems.id, target.id));
    previous = { status: before!.status };
  } else {
    const emailMessageId = (source as { emailMessageId: string }).emailMessageId;
    const [before] = await tx
      .select({ status: emailProposals.status, outcome: emailProposals.outcome, proposalNotificationId: emailProposals.proposalNotificationId })
      .from(emailProposals)
      .where(eq(emailProposals.id, target.id));
    const indices = plan?.ok ? plan.runIndices : undefined;
    const run = params.executeProposal ? await runProposalExecutor(tx, params.executeProposal, { proposalId: target.id, emailMessageId, ...(indices ? { indices } : {}) }) : null;
    if (run?.executed) {
      await writeExecutedProposal(tx, {
        proposalId: target.id,
        projectId: target.projectId,
        emailMessageId,
        execution: run,
        priorResults: plan?.ok ? plan.priorResults : [],
        backfillRunId: params.backfillRunId,
        crossThread,
      });
      execution = { executed: true, bornClosed: run.bornClosed.length };
    } else {
      await tx
        .update(emailProposals)
        .set({ status: "ignored", outcome: { type: "resolved_by_message", byEmailMessageId: emailMessageId }, updatedAt: sql`now()` })
        .where(eq(emailProposals.id, target.id));
      if (run) execution = { executed: false, reason: run.reason };
    }
    const notificationIds = await closeProposalCards(tx, { id: target.id, proposalNotificationId: before!.proposalNotificationId }, sql`now()`);
    previous = { status: before!.status, outcome: before!.outcome ?? null, notificationIds };
  }

  const row = {
    state: "applied" as const,
    auto,
    ...sourceColumns(source),
    previous: previous as unknown as Record<string, unknown>,
    decidedByUserId: actorId,
    decidedAt: sql`now()`,
    crossThread,
    ...(params.backfillRunId ? { backfillRunId: params.backfillRunId } : {}),
    // Dopo una chiusura parziale, l'ultima dice quali azioni ha chiuso lei.
    ...(plan?.ok && plan.done.length > 0 ? { actionIndices: [...plan.runIndices!] } : {}),
  };
  if (existingId) {
    await tx.update(closures).set(row).where(eq(closures.id, existingId));
  } else {
    await tx.insert(closures).values({ id: closureId, projectId: target.projectId, targetKind: target.kind, targetId: target.id, ...row });
  }
  return { ok: true, closureId, ...(execution ? { execution } : {}) };
}

type ProposalResult = { kind: string; id: string; code: string | null };
type AutoDoneEntry = NonNullable<(typeof emailProposals.$inferSelect)["autoDone"]>[number];

/** Le azioni di una proposta da chiudere (0263): l'esito di {@link proposalClosurePlan}. */
type ProposalClosurePlan =
  | { ok: false }
  | {
      ok: true;
      /** Gli indici chiusi da soli prima. */
      done: number[];
      /** La chiusura non copre tutte le azioni ancora aperte: la proposta resta aperta. */
      partial: boolean;
      /** Le azioni da eseguire; assente = tutte (nessuna chiusa prima, nessuna indicata). */
      runIndices: number[] | undefined;
      priorResults: ProposalResult[];
      priorAutoDone: AutoDoneEntry[];
    };

/**
 * Chiusura per azione (0263, design chiusure fra thread, parte B): le azioni
 * ancora aperte sono quelle non in `auto_done`. `actionIndices` deve nominare
 * solo azioni aperte (altrimenti `action_closed`); se non le copre tutte la
 * chiusura è PARZIALE. Senza `actionIndices`, la chiusura copre tutte quelle
 * aperte.
 */
async function proposalClosurePlan(tx: DbOrTx, target: ClosureTarget): Promise<ProposalClosurePlan> {
  const [row] = await tx
    .select({ classification: emailProposals.classification, results: emailProposals.results, autoDone: emailProposals.autoDone })
    .from(emailProposals)
    .where(eq(emailProposals.id, target.id));
  const count = Array.isArray((row?.classification as { actions?: unknown } | undefined)?.actions) ? ((row!.classification as { actions: unknown[] }).actions.length) : 0;
  const priorAutoDone = row?.autoDone ?? [];
  const done = priorAutoDone.map((d) => d.index);
  const open = Array.from({ length: count }, (_, i) => i).filter((i) => !done.includes(i));
  const asked = target.actionIndices ? [...new Set(target.actionIndices)].sort((a, b) => a - b) : null;
  if (asked && (asked.length === 0 || asked.some((i) => !open.includes(i)))) return { ok: false };
  return {
    ok: true,
    done,
    partial: asked !== null && open.some((i) => !asked.includes(i)),
    runIndices: asked ?? (done.length > 0 ? open : undefined),
    priorResults: row?.results ?? [],
    priorAutoDone,
  };
}

/**
 * Una chiusura PARZIALE di una proposta (0263): le azioni indicate girano come
 * «Già fatta» (l'esecutore in un SAVEPOINT), la proposta resta aperta col
 * segno in `auto_done` e i `results` accumulati; ciò che nasce chiuso ha la
 * sua riga come sempre, e la riga della proposta porta `action_indices` (non
 * si riapre: si riaprono le voci nate). Un'esecuzione che non riesce risponde
 * `action_failed` senza scrivere niente: nessun ripiego su `ignored`, che
 * nasconderebbe le azioni ancora aperte. Un'indicazione «Sembra fatta» su
 * azioni ora tutte chiuse si cancella (un'uscita automatica).
 */
async function applyPartialProposalClosure(
  tx: DbOrTx,
  params: {
    target: ClosureTarget;
    emailMessageId: string;
    source: ClosureSourceRef;
    auto: boolean;
    actorId: string | null;
    plan: Extract<ProposalClosurePlan, { ok: true }>;
    executor: ProposalExecutor;
    backfillRunId?: string;
    /** La fonte è una mail di un altro thread (`closures.cross_thread`). */
    crossThread: boolean;
  },
): Promise<ApplyClosureResult> {
  const { target, plan } = params;
  const indices = plan.runIndices!;
  const run = await runProposalExecutor(tx, params.executor, { proposalId: target.id, emailMessageId: params.emailMessageId, indices });
  if (!run.executed) return { ok: false, reason: "action_failed" };
  const closureId = randomUUID();
  const at = new Date().toISOString();
  const resultOf = new Map((run.perAction ?? []).map((a) => [a.index, a.result]));
  const added: AutoDoneEntry[] = indices.map((index) => ({ index, byEmailMessageId: params.emailMessageId, at, closureId, result: resultOf.get(index) ?? null }));
  const autoDone = [...plan.priorAutoDone, ...added];
  await tx
    .update(emailProposals)
    .set({ results: [...plan.priorResults, ...run.results], autoDone, updatedAt: sql`now()` })
    .where(eq(emailProposals.id, target.id));
  await writeBornClosed(tx, { proposalId: target.id, projectId: target.projectId, emailMessageId: params.emailMessageId, execution: run, backfillRunId: params.backfillRunId ?? null, crossThread: params.crossThread });
  await tx.insert(closures).values({
    id: closureId,
    projectId: target.projectId,
    targetKind: "email_proposal",
    targetId: target.id,
    state: "applied",
    auto: params.auto,
    ...sourceColumns(params.source),
    previous: { partial: true, actionIndices: indices },
    decidedByUserId: params.actorId,
    decidedAt: sql`now()`,
    crossThread: params.crossThread,
    actionIndices: indices,
    ...(params.backfillRunId ? { backfillRunId: params.backfillRunId } : {}),
  });
  // La card «Sembra fatta» della proposta (review della #201): le azioni appena
  // chiuse escono dalle sue `action_indices`, e senza più azioni si cancella
  // (un'uscita automatica). Una card sulla proposta intera (null) resta.
  const closedNow = new Set(indices);
  const [hint] = await tx
    .select({ id: closures.id, actionIndices: closures.actionIndices })
    .from(closures)
    .where(and(eq(closures.targetKind, "email_proposal"), eq(closures.targetId, target.id), eq(closures.state, "suggested")))
    .for("update");
  if (hint?.actionIndices) {
    const left = hint.actionIndices.filter((i) => !closedNow.has(i));
    if (left.length === 0) await tx.delete(closures).where(eq(closures.id, hint.id));
    else if (left.length !== hint.actionIndices.length) await tx.update(closures).set({ actionIndices: left }).where(eq(closures.id, hint.id));
  }
  return { ok: true, closureId, execution: { executed: true, bornClosed: run.bornClosed.length } };
}

/**
 * Fra thread (0263, design chiusure fra thread parte A): una mail INVIATA dal
 * titolare della casella (l'etichetta `SENT`, controllata da chi chiama) chiude
 * o suggerisce una voce di un ALTRO thread solo se:
 * - il titolare può chiuderla: destinatario di una proposta
 *   (`email_proposal_recipients`), `tickets.edit` per una task, `backlog.edit`
 *   per una richiesta (full admin compresi) → altrimenti `cannot_close`;
 * - la mail è successiva alla nascita della voce (la mail d'origine di una
 *   proposta, la creazione di task e richiesta) → `before_birth`;
 * - il progetto della voce è fra quelli della mail (`scope_project_ids`,
 *   l'attribuzione della classificazione) → `other_project_scope`.
 * Il Message-ID falsificabile qui non conta: `SENT` lo mette Gmail, e solo su
 * ciò che parte da quella casella. `null` = ammessa.
 */
async function crossThreadRejection(
  db: DbOrTx,
  target: ClosureTarget,
  mail: { accountId: string; receivedAt: Date; scopeProjectIds: string[] },
): Promise<"cannot_close" | "before_birth" | "other_project_scope" | null> {
  const [owner] = await db.select({ userId: googleAccounts.userId }).from(googleAccounts).where(eq(googleAccounts.id, mail.accountId));
  if (!owner) return "cannot_close";
  let canClose: boolean;
  let bornAt: Date | undefined;
  if (target.kind === "email_proposal") {
    const [recipient] = await db
      .select({ userId: emailProposalRecipients.userId })
      .from(emailProposalRecipients)
      .where(and(eq(emailProposalRecipients.proposalId, target.id), eq(emailProposalRecipients.userId, owner.userId)));
    canClose = Boolean(recipient);
    const [origin] = await db
      .select({ at: emailMessages.receivedAt })
      .from(emailProposals)
      .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
      .where(eq(emailProposals.id, target.id));
    bornAt = origin?.at;
  } else {
    const permission = target.kind === "task" ? "tickets.edit" : "backlog.edit";
    const [row] = await db.execute<{ ok: boolean }>(sql`select (${userIsFullAdmin(sql`${owner.userId}::uuid`)} or exists (
      select 1 from ${projectAccess}
       where ${projectAccess.projectId} = ${target.projectId} and ${projectAccess.userId} = ${owner.userId} and ${projectAccessRowCounts}
         and ${projectAccessPermissionsSql(projectAccess.projectId, projectAccess.userId)} @> array[${permission}]::text[]
    )) as "ok"`);
    canClose = row?.ok === true;
    const [born] =
      target.kind === "task"
        ? await db.select({ at: tickets.createdAt }).from(tickets).where(eq(tickets.id, target.id))
        : await db.select({ at: backlogItems.createdAt }).from(backlogItems).where(eq(backlogItems.id, target.id));
    bornAt = born?.at;
  }
  if (!canClose) return "cannot_close";
  if (!bornAt || mail.receivedAt <= bornAt) return "before_birth";
  if (!mail.scopeProjectIds.includes(target.projectId)) return "other_project_scope";
  return null;
}

/**
 * La fonte è una mail di un ALTRO thread rispetto alla voce (0263): la voce
 * non è fra quelle del thread della mail. Si chiama DOPO la rivalidazione,
 * per scrivere `closures.cross_thread`; per ogni altra fonte è falso.
 */
async function isCrossThreadSource(db: DbOrTx, target: ClosureTarget, source: ClosureSourceRef): Promise<boolean> {
  if (source.kind !== "email") return false;
  const [message] = await db.select({ accountId: emailMessages.accountId, threadId: emailMessages.threadId }).from(emailMessages).where(eq(emailMessages.id, source.emailMessageId));
  if (!message) return false;
  const inThread = await closureTargetsOfThread(db, { accountId: message.accountId, threadId: message.threadId, projectIds: [target.projectId], excludeEmailMessageId: source.emailMessageId });
  return !inThread.some((t) => t.kind === target.kind && t.id === target.id);
}

/**
 * L'esecutore in un SAVEPOINT: se lancia (un'azione che fallisce, un errore
 * del DB), ciò che aveva creato sparisce e la chiusura ripiega. Il motivo è
 * un codice (`action_failed`, più il codice di un'azione fallita), mai il
 * testo dell'errore.
 */
async function runProposalExecutor(tx: DbOrTx, executor: ProposalExecutor, input: Parameters<ProposalExecutor>[1]): Promise<ProposalExecution> {
  try {
    return await (tx as Db).transaction((sp) => executor(sp, input));
  } catch (err) {
    // Un errore TRANSITORIO (deadlock, serializzazione, statement timeout) non
    // dice niente della proposta: si rilancia, la chiusura non avviene e la
    // proposta resta aperta per una mail successiva o un nuovo giro (revisione
    // della #186). Ripiegare la chiuderebbe `ignored` per sempre.
    if (isTransientDbError(err)) throw err;
    const code = err instanceof Error && /^[a-z_]{1,40}$/.test(err.message) ? `:${err.message}` : "";
    return { executed: false, reason: `action_failed${code}` };
  }
}

/** I codici SQLSTATE di un errore che va ritentato, non ripiegato: deadlock, serializzazione, statement timeout. */
export const TRANSIENT_DB_ERROR_CODES: readonly string[] = ["40P01", "40001", "57014"];

/** L'errore (o la sua causa, se drizzle lo avvolge) ha un codice transitorio. */
export function isTransientDbError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && TRANSIENT_DB_ERROR_CODES.includes(code)) return true;
  }
  return false;
}

/**
 * Una proposta che ha ESEGUITO le sue azioni perché una mail del thread la
 * dice fatta (3 dic 2026, decisione del maintainer):
 * - la proposta diventa `actioned` (la vista la dice «confermata») coi
 *   `results` come dopo «Già fatta», senza persona (`decided_by_user_id`
 *   null), con l'esito `{ type: "already_done", auto: true,
 *   byEmailMessageId }`: «già fatta» per `isAlreadyDoneOutcome`, e `auto` è
 *   il segno «chiusa da sola da una mail» che la vista porta al client;
 * - ogni task e richiesta NATA CHIUSA ha la sua riga `closures` `applied`,
 *   automatica, con la stessa mail come fonte e `source_code`
 *   {@link bornClosedSourceCode} (fuori dai tetti): così sta in «Chiuse da
 *   sole» e la sua vista porta «Riapri», che la rimette nello stato APERTO del
 *   progetto (la task in To do, la richiesta `new`). Nessuna notifica.
 */
async function writeExecutedProposal(
  tx: DbOrTx,
  params: {
    proposalId: string;
    projectId: string;
    emailMessageId: string;
    execution: Extract<ProposalExecution, { executed: true }>;
    /** I risultati delle azioni già chiuse da sole prima (0263): si accumulano. */
    priorResults?: readonly { kind: string; id: string; code: string | null }[];
    backfillRunId?: string | null;
    crossThread?: boolean;
  },
): Promise<void> {
  const { execution } = params;
  await tx
    .update(emailProposals)
    .set({
      status: "actioned",
      decidedByUserId: null,
      decidedAt: sql`now()`,
      confirmedIndices: null,
      results: [...(params.priorResults ?? []), ...execution.results],
      outcome: { type: "already_done", auto: true, byEmailMessageId: params.emailMessageId },
      error: null,
      updatedAt: sql`now()`,
    })
    .where(eq(emailProposals.id, params.proposalId));
  await writeBornClosed(tx, params);
}

/**
 * Le righe `closures` di ciò che l'esecuzione ha fatto NASCERE chiuso (task e
 * richieste): automatiche, fonte la mail, `source_code`
 * {@link bornClosedSourceCode} (fuori dai tetti), con lo stato aperto del
 * progetto in `previous` per «Riapri».
 */
async function writeBornClosed(
  tx: DbOrTx,
  params: { proposalId: string; projectId: string; emailMessageId: string; execution: Extract<ProposalExecution, { executed: true }>; backfillRunId?: string | null; crossThread?: boolean },
): Promise<void> {
  const { execution } = params;
  for (const born of execution.bornClosed) {
    let previous: TaskPrevious | RequestPrevious;
    if (born.kind === "task") {
      const [now] = await tx
        .select({ statusId: tickets.statusId, projectId: tickets.projectId })
        .from(tickets)
        .where(eq(tickets.id, born.id));
      if (!now) continue;
      // Lo stato APERTO del progetto (To do): dove «Riapri» la rimette.
      const [open] = await tx.execute<{ id: string }>(sql`select stubwise_status_for_legacy(${now.projectId}::uuid, 'open', null) as "id"`);
      previous = { statusId: open!.id, triagedAt: null, status: "open", closedStatusId: now.statusId };
    } else {
      previous = { status: "new" };
    }
    await tx.insert(closures).values({
      id: born.closureId,
      projectId: params.projectId,
      targetKind: born.kind,
      targetId: born.id,
      source: "email",
      sourceRef: params.emailMessageId,
      sourceCode: bornClosedSourceCode(params.proposalId),
      state: "applied",
      auto: true,
      crossThread: params.crossThread ?? false,
      previous: previous as unknown as Record<string, unknown>,
      decidedByUserId: null,
      decidedAt: sql`now()`,
      ...(params.backfillRunId ? { backfillRunId: params.backfillRunId } : {}),
    });
  }
}

export type ExecuteResolvedProposalResult =
  | { ok: true; already: true }
  | { ok: true; already: false; results: { kind: string; id: string; code: string | null }[]; skipped: { kind: string; id: string; code: string | null }[]; bornClosed: number }
  | { ok: false; error: "not_found" | "not_resolved" | "no_closure" | string };

/**
 * Il RECUPERO di una proposta chiusa da sola PRIMA del 3 dic 2026 (`ignored`
 * con `resolved_by_message`): le fa lo stesso trattamento di oggi — esegue le
 * azioni come «Già fatta» e scrive le righe di ciò che nasce chiuso — come se
 * la chiusura fosse avvenuta adesso, dentro UNA transazione del chiamante.
 * Idempotente: una proposta già eseguita da una mail (`already_done` con
 * `auto`) risponde `already`, senza scrivere niente. Una che non è chiusa da
 * una mail (`not_resolved`), o di cui non c'è più la chiusura `applied`
 * (`no_closure`: riaperta), non si tocca. Se l'esecutore ripiega o fallisce,
 * l'errore è il suo motivo e la proposta resta com'era.
 * Lo usa lo script `apps/worker/src/closures/execute-resolved.ts`.
 */
export async function executeResolvedProposal(
  tx: DbOrTx,
  params: { proposalId: string; executeProposal: ProposalExecutor },
): Promise<ExecuteResolvedProposalResult> {
  const [proposal] = await tx
    .select({ id: emailProposals.id, projectId: emailProposals.projectId, status: emailProposals.status, outcome: emailProposals.outcome })
    .from(emailProposals)
    .where(eq(emailProposals.id, params.proposalId))
    .for("update");
  if (!proposal) return { ok: false, error: "not_found" };
  const outcome = (proposal.outcome ?? {}) as { type?: unknown; auto?: unknown; byEmailMessageId?: unknown };
  if (proposal.status === "actioned" && outcome.type === "already_done" && outcome.auto === true) return { ok: true, already: true };
  if (proposal.status !== "ignored" || outcome.type !== "resolved_by_message" || typeof outcome.byEmailMessageId !== "string") return { ok: false, error: "not_resolved" };
  const emailMessageId = outcome.byEmailMessageId;
  const [closure] = await tx
    .select({ id: closures.id, backfillRunId: closures.backfillRunId, crossThread: closures.crossThread })
    .from(closures)
    .where(
      and(
        eq(closures.targetKind, "email_proposal"),
        eq(closures.targetId, proposal.id),
        eq(closures.state, "applied"),
        eq(closures.source, "email"),
        eq(closures.sourceRef, emailMessageId),
      ),
    )
    .limit(1);
  if (!closure) return { ok: false, error: "no_closure" };
  const run = await runProposalExecutor(tx, params.executeProposal, { proposalId: proposal.id, emailMessageId });
  if (!run.executed) return { ok: false, error: run.reason };
  // Le voci nate ereditano `cross_thread` dalla chiusura della proposta (review della #201).
  await writeExecutedProposal(tx, { proposalId: proposal.id, projectId: proposal.projectId, emailMessageId, execution: run, backfillRunId: closure.backfillRunId, crossThread: closure.crossThread });
  return { ok: true, already: false, results: run.results, skipped: run.skipped ?? [], bornClosed: run.bornClosed.length };
}

export type SuggestClosureResult =
  | { ok: true; closureId: string; created: boolean }
  | { ok: false; reason: ClosureRejectReason | "dismissed" };

/**
 * La card «Sembra fatta: chiudere?» (§2.4): una riga `suggested`. Idempotente
 * sull'indice unico parziale — una sola card per voce, e la seconda fonte si
 * unisce alla prima (`created: false`, l'id di quella che c'è). Rivalida come
 * ogni chiusura, ma i motivi «occupata» ({@link CLOSURE_BUSY_REASONS}) non la
 * fermano: sono proprio i casi in cui una persona deve decidere. «Lascia
 * aperta» vale per la FONTE (posta, rilasci, backfill) e per la PROVA (un
 * commit e il rilascio che lo contiene): {@link closureDismissedFor}.
 */
export async function suggestClosure(
  tx: DbOrTx,
  params: {
    target: ClosureTarget;
    source: ClosureSourceRef;
    /** Il giro del backfill che propone (0255): solo una card NUOVA lo porta, una unita a una già aperta no. */
    backfillRunId?: string;
  },
): Promise<SuggestClosureResult> {
  const { target, source } = params;
  // Una card da un rilascio: PER PRIMO il lock dei codici di progetto,
  // condiviso (ordine nella migrazione 0264), prima di bloccare righe e di
  // inserire il codice del rilascio.
  if (source.kind === "release") await holdProjectCodes(tx);
  // Una PROPOSTA si blocca prima di rileggerla (proposte superate, parte C):
  // ogni decisione la blocca (FOR UPDATE o UPDATE) e chiude la sua riga nella
  // stessa transazione. Senza il lock una decisione che si incrocia con la
  // card la lascerebbe `suggested` su una proposta già decisa: chi arriva
  // secondo aspetta, e rilegge lo stato vero. Serve una transazione del
  // chiamante (`suggestFromRelease` la apre).
  if (target.kind === "email_proposal") await lockTarget(tx, target);
  const check = await revalidateTarget(tx, target, source);
  if (!check.ok && !CLOSURE_BUSY_REASONS.includes(check.reason)) return check;
  if (await closureDismissedFor(tx, target, source)) return { ok: false, reason: "dismissed" };
  // Chiusura per azione (0263): una card su alcune azioni di una proposta
  // («Sembra fatta» sulla riga dell'azione). Una sola riga `suggested` per
  // voce: le azioni si UNISCONO, e una card sulla proposta intera (null) vince.
  const actionIndices = target.kind === "email_proposal" && target.actionIndices ? [...new Set(target.actionIndices)].sort((a, b) => a - b) : null;
  const [created] = await tx
    .insert(closures)
    .values({
      projectId: target.projectId,
      targetKind: target.kind,
      targetId: target.id,
      ...sourceColumns(source),
      state: "suggested",
      auto: false,
      backfillRunId: params.backfillRunId ?? null,
      actionIndices,
      // Fra thread (0263); su una riga unita resta quello della fonte che c'era.
      crossThread: await isCrossThreadSource(tx, target, source),
    })
    .onConflictDoNothing()
    .returning({ id: closures.id });
  if (created) return { ok: true, closureId: created.id, created: true };
  const [existing] = await tx
    .select({ id: closures.id, actionIndices: closures.actionIndices })
    .from(closures)
    .where(and(eq(closures.targetKind, target.kind), eq(closures.targetId, target.id), eq(closures.state, "suggested")));
  if (target.kind === "email_proposal" && existing!.actionIndices) {
    const merged = actionIndices ? [...new Set([...existing!.actionIndices, ...actionIndices])].sort((a, b) => a - b) : null;
    await tx.update(closures).set({ actionIndices: merged }).where(eq(closures.id, existing!.id));
  }
  return { ok: true, closureId: existing!.id, created: false };
}

/**
 * Chiude la card `suggested` di una PROPOSTA (proposte superate, parte C): una
 * riga di rilascio su una proposta non è una card a sé, la mostra la card
 * della proposta («Sembra fatta · rilascio <codice>»). OGNI uscita della
 * proposta dallo stato aperto la chiama, nella sua transazione: Confirm e
 * Already done → `applied`; le decisioni di una PERSONA (Ignore,
 * spostamento, scelta del progetto) → `dismissed`, e la fonte `release` non
 * la ripropone più ({@link closureDismissedFor}); le uscite che non decide
 * una persona (conferma fallita, `no_recipients`, «nessuna azione
 * pubblicabile», superata nel thread) → `removed`, cioè la riga si CANCELLA:
 * dopo un «Riproponi» un rilascio successivo la può riproporre.
 * Idempotente: senza una riga `suggested` non scrive niente.
 * Ritorna quante righe ha scritto.
 */
export async function settleProposalSuggestion(
  tx: DbOrTx,
  params: { proposalId: string; state: "applied" | "dismissed" | "removed"; actorId: string | null },
): Promise<number> {
  const open = and(eq(closures.targetKind, "email_proposal"), eq(closures.targetId, params.proposalId), eq(closures.state, "suggested"));
  if (params.state === "removed") {
    // Un'uscita che NON decide una persona: la riga sparisce, così un
    // `dismissed` non blocca per sempre i rilasci dopo un «Riproponi».
    return (await tx.delete(closures).where(open).returning({ id: closures.id })).length;
  }
  const rows = await tx
    .update(closures)
    .set({ state: params.state, decidedByUserId: params.actorId, decidedAt: sql`now()` })
    .where(and(eq(closures.targetKind, "email_proposal"), eq(closures.targetId, params.proposalId), eq(closures.state, "suggested")))
    .returning({ id: closures.id });
  return rows.length;
}

export type ReopenClosureResult =
  | { ok: true; target: ClosureTarget }
  | { ok: false; error: "not_found" | "not_applied" | "changed_after" };

/**
 * «Riapri» (§6): rimette `previous` sulla voce, solo se NESSUNO l'ha toccata
 * dopo la chiusura — altrimenti `changed_after`, e la persona la riapre a mano
 * dalla voce. «Toccata»:
 * - task: un `ticket_events` successivo che non sia quello della chiusura, o
 *   uno stato diverso da quello in cui la chiusura l'ha messa;
 * - richiesta: non più `archived`, o aggiornata dopo;
 * - proposta: non più `ignored` con l'esito di questa chiusura.
 * Per una task scrive un `status_changed` con chi riapre (`reopenedClosureId`
 * nel payload, così la storia non lo legge come una chiusura); per una
 * proposta rimette aperte le card che la chiusura aveva chiuso. Nessun
 * registro decisioni (§5), nessun limite di tempo (§10, 8).
 */
export async function reopenClosure(tx: DbOrTx, params: { closureId: string; actorId: string | null }): Promise<ReopenClosureResult> {
  const [row] = await tx.select().from(closures).where(eq(closures.id, params.closureId)).for("update");
  if (!row) return { ok: false, error: "not_found" };
  if (row.state !== "applied" || !row.previous || !row.decidedAt) return { ok: false, error: "not_applied" };
  // Una chiusura PER AZIONE di una proposta (0263) non si riapre dalla proposta:
  // si riaprono le voci nate dalle sue azioni, dalle loro righe.
  if (row.targetKind === "email_proposal" && row.actionIndices) return { ok: false, error: "not_applied" };
  const target: ClosureTarget = { kind: row.targetKind, id: row.targetId, projectId: row.projectId };
  await lockTarget(tx, target);
  const changed = { ok: false as const, error: "changed_after" as const };
  // Il confronto in SQL sulla colonna: un `Date` di JS perde i microsecondi, e
  // un `updated_at` scritto nella stessa transazione della chiusura risulterebbe «dopo».
  const decidedAt = sql`(select c.decided_at from ${closures} c where c.id = ${row.id})`;

  if (target.kind === "task") {
    const previous = row.previous as unknown as TaskPrevious;
    const [now] = await tx
      .select({ statusId: tickets.statusId, projectId: tickets.projectId, status: ticketStatusSql })
      .from(tickets)
      .where(eq(tickets.id, target.id));
    if (!now || now.statusId !== previous.closedStatusId) return changed;
    const [touched] = await tx
      .select({ id: ticketEvents.id })
      .from(ticketEvents)
      .where(
        and(
          eq(ticketEvents.ticketId, target.id),
          sql`${ticketEvents.createdAt} >= ${decidedAt}`,
          sql`coalesce(${ticketEvents.payload}->>'closureId', '') <> ${row.id}`,
        ),
      )
      .limit(1);
    if (touched) return changed;
    // Lo stato di prima deve esistere ancora nel progetto della task.
    const [status] = await tx
      .select({ id: projectStatuses.id })
      .from(projectStatuses)
      .where(and(eq(projectStatuses.id, previous.statusId), eq(projectStatuses.projectId, now.projectId)));
    if (!status) return changed;
    // Sviluppo prodotti, fetta 2 (D4, C5): «Riapri» ANNULLA una chiusura e rimette lo stato che la task aveva già:
    // il blocco vero non lo ferma (docs/invariants/task-blocks.md).
    await allowBlockedTransitions(tx);
    const [after] = await tx
      .update(tickets)
      .set({ statusId: previous.statusId, triagedAt: previous.triagedAt ? new Date(previous.triagedAt) : null, updatedAt: sql`now()` })
      .where(eq(tickets.id, target.id))
      .returning({ status: ticketStatusSql });
    await recordTicketStatusChange(tx, { ticketId: target.id, from: now.status, to: after!.status, actorId: params.actorId, payload: { reopenedClosureId: row.id } });
  } else if (target.kind === "request") {
    const previous = row.previous as unknown as RequestPrevious;
    const [now] = await tx
      .select({ status: backlogItems.status, touched: sql<boolean>`${backlogItems.updatedAt} > ${decidedAt}` })
      .from(backlogItems)
      .where(eq(backlogItems.id, target.id));
    if (!now || now.status !== "archived" || now.touched) return changed;
    await tx
      .update(backlogItems)
      .set({ status: previous.status as (typeof OPEN_REQUEST)[number], updatedAt: sql`now()` })
      .where(eq(backlogItems.id, target.id));
  } else {
    const previous = row.previous as unknown as ProposalPrevious;
    const [now] = await tx.select({ status: emailProposals.status, outcome: emailProposals.outcome }).from(emailProposals).where(eq(emailProposals.id, target.id));
    const outcome = now?.outcome as { type?: unknown; byEmailMessageId?: unknown } | null | undefined;
    if (!now || now.status !== "ignored" || outcome?.type !== "resolved_by_message" || outcome.byEmailMessageId !== row.sourceRef) return changed;
    await tx
      .update(emailProposals)
      .set({ status: previous.status as (typeof OPEN_PROPOSAL)[number], outcome: previous.outcome, updatedAt: sql`now()` })
      .where(eq(emailProposals.id, target.id));
    if (previous.notificationIds.length > 0) {
      await tx
        .update(notifications)
        .set({ status: "open", handledAt: null, handledByUserId: null, handledAction: null })
        .where(and(inArray(notifications.id, previous.notificationIds), eq(notifications.status, "handled")));
    }
  }
  await tx.update(closures).set({ state: "reopened", reopenedByUserId: params.actorId, reopenedAt: sql`now()` }).where(eq(closures.id, row.id));
  return { ok: true, target };
}

/** Il lock della voce, prima di rileggerla: due chiusure della stessa voce non si incrociano. */
async function lockTarget(tx: DbOrTx, target: ClosureTarget): Promise<void> {
  if (target.kind === "task") await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, target.id)).for("update");
  else if (target.kind === "request") await tx.select({ id: backlogItems.id }).from(backlogItems).where(eq(backlogItems.id, target.id)).for("update");
  else await tx.select({ id: emailProposals.id }).from(emailProposals).where(eq(emailProposals.id, target.id)).for("update");
}

/**
 * Qualcuno ha già detto «Lascia aperta» (`dismissed`) a una card di questa
 * voce che vale anche per `source`:
 * - dalla stessa FONTE (posta, rilasci o backfill), qualunque riga: «Questa
 *   fonte non la proporrà più»;
 * - o con la stessa PROVA da un'altra fonte (1 dic 2026, revisione del
 *   backfill): un commit e il rilascio che lo contiene sono la stessa prova.
 *   Una card `release` non rinasce se è stata lasciata aperta una card
 *   `backfill` `commit:<sha>` di un commit del rilascio (il `merge_sha` o uno
 *   dei `commits` della sua nota), e viceversa. Una mail non ha questo legame
 *   con un rilascio o un commit: lì vale solo la stessa fonte.
 * Il confronto dello sha è per PREFISSO (il codice tiene lo sha corto).
 */
export async function closureDismissedFor(db: DbOrTx, target: ClosureTarget, source: ClosureSourceRef): Promise<boolean> {
  const sameTarget = and(eq(closures.targetKind, target.kind), eq(closures.targetId, target.id), eq(closures.state, "dismissed"));
  const [same] = await db
    .select({ id: closures.id })
    .from(closures)
    .where(and(sameTarget, eq(closures.source, source.kind)))
    .limit(1);
  if (same) return true;
  // Lo sha corto di un commit in `commit:<sha>` (il formato di `closureEvidenceCode` di `@stubwise/shared`).
  const commitSha = sql`substring(${closures.sourceCode} from '^commit:([0-9a-f]+)$')`;
  /** `sha` (sql) è un commit del rilascio `releaseId` (sql): il suo merge o uno della sua nota. */
  const inRelease = (releaseId: SQL, sha: SQL) => sql`exists (
    select 1 from ${releases} r_d where r_d.id = ${releaseId} and (
      r_d.merge_sha like ${sha} || '%'
      or exists (select 1 from ${releaseNotesWritten} n_d, unnest(n_d.commits) c_d(sha)
        where n_d.release_id = r_d.id and c_d.sha like ${sha} || '%')
    ))`;
  if (source.kind === "release") {
    const [row] = await db
      .select({ id: closures.id })
      .from(closures)
      .where(and(sameTarget, eq(closures.source, "backfill"), sql`${commitSha} is not null`, inRelease(sql`${source.releaseId}::uuid`, commitSha)))
      .limit(1);
    return row !== undefined;
  }
  const sha = source.kind === "backfill" ? /^commit:([0-9a-f]+)$/.exec(source.code ?? "")?.[1] : undefined;
  if (sha) {
    const [row] = await db
      .select({ id: closures.id })
      .from(closures)
      .where(and(sameTarget, eq(closures.source, "release"), inRelease(sql`${closures.sourceRef}::uuid`, sql`${sha}`)))
      .limit(1);
    return row !== undefined;
  }
  return false;
}
