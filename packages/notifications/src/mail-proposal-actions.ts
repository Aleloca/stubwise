import { randomUUID } from "node:crypto";
import {
  createMilestone,
  emailMessages,
  emailProposals,
  googleAccounts,
  projects,
  recordDecision,
  ticketEvents,
  tickets,
  type Db,
  type ProposalExecution,
  type ProposalExecutor,
} from "@stubwise/db";
import { t, type Language } from "@stubwise/i18n";
import { ticketPrioritySchema, ticketStatusSchema, type MailProposal, type TicketPriority, type TicketStatus } from "@stubwise/shared";
import { and, eq, gt, inArray } from "drizzle-orm";
import { createMilestoneAlreadyDone, createRequestAlreadyDone, createTaskAlreadyDone } from "./already-done.js";
import { enqueueBacklogIntake } from "./backlog-intake.js";
import { addSystemComment } from "./comment-write.js";
import { projectViewerIds } from "./project-access.js";
import { createTicket } from "./ticket-create.js";
import { patchTicket } from "./ticket-patch.js";

/**
 * L'ESECUTORE DELLE AZIONI DI UNA PROPOSTA DELLA POSTA, uno solo (3 dic 2026).
 *
 * Lo usano tre percorsi, che devono fare la STESSA cosa per ogni azione:
 * - la conferma di una persona (`confirmMailProposal` del server, modo `confirm`);
 * - «Già fatta» di una persona (`alreadyDoneMailProposal`, modo `already_done`):
 *   task, richiesta e traguardo nascono già chiusi (`already-done.ts`);
 * - la CHIUSURA AUTOMATICA di una proposta che una mail del thread dice fatta
 *   ({@link mailProposalCloseExecutor}, iniettato in `applyClosure` dal
 *   worker): come «Già fatta», ma senza una persona (decisione del
 *   maintainer, 3 dic 2026).
 * Stava nel server (`mail-proposals-decide.ts`); il worker non importa dal
 * server, quindi sta qui. Le azioni che non creano niente (`update_ticket`,
 * `comment_ticket`, `record_decision`) girano uguali in ogni modo.
 *
 * Un'azione che non si può eseguire LANCIA {@link MailActionFailed}: il
 * chiamante ha aperto la transazione e decide cosa fare (la conferma segna la
 * proposta `failed`, la chiusura automatica ripiega sull'esito di prima).
 *
 * ⚠️ Nessun esecutore AI, e il registro decisioni si scrive SOLO da template
 * (`decision.email.*`, `decision.meeting.*`): mai titolo o testo del modello.
 * Questo file è elencato in `decisions-never-ai.test.ts`.
 */

type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Un'azione come la salva la classificazione (`email_proposals.classification.actions`). */
export interface StoredMailAction {
  type: string;
  args: Record<string, unknown>;
}

/** Un'azione che non si può eseguire: il messaggio è il codice (`target_gone`, `invalid_action`, `invalid_assignee`). */
export class MailActionFailed extends Error {}

/**
 * La patch di una task, ristretta e validata (review F2, punto 5): solo
 * `status`, `priority` e `assigneeId`, con gli enum delle task. La scrive il
 * MODELLO (o chi modifica la proposta): un campo in più o un valore inventato
 * non arrivano mai a `patchTicket`. `null` = patch non valida o vuota.
 */
export function validTicketPatch(raw: unknown): { status?: TicketStatus; priority?: TicketPriority; assigneeId?: string | null } | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: { status?: TicketStatus; priority?: TicketPriority; assigneeId?: string | null } = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "status") {
      const parsed = ticketStatusSchema.safeParse(value);
      if (!parsed.success) return null;
      out.status = parsed.data;
    } else if (key === "priority") {
      const parsed = ticketPrioritySchema.safeParse(value);
      if (!parsed.success) return null;
      out.priority = parsed.data;
    } else if (key === "assigneeId") {
      if (value !== null && typeof value !== "string") return null;
      out.assigneeId = value;
    } else {
      return null;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** L'incaricato di un'azione, se ne ha uno. */
export function mailActionAssignee(action: StoredMailAction): string | null {
  const raw = action.type === "update_ticket" ? (action.args.patch as Record<string, unknown> | undefined)?.assigneeId : action.args.assigneeId;
  return typeof raw === "string" ? raw : null;
}

export interface MailProposalActionsInput {
  proposal: { id: string; projectId: string; rfcMessageId: string | null; audience: string };
  /** Il codice del progetto, per i codici dei risultati (`MEE-12`). */
  projectCode: string | null;
  /** Le azioni scelte (già modificate), nell'ordine. */
  actions: readonly StoredMailAction[];
  /** L'indice di ognuna fra le azioni della proposta: la chiave del `record_decision`. */
  indices: readonly number[];
  /** `already_done`: ciò che nasce nasce già chiuso. */
  mode: "confirm" | "already_done";
  /** Chi decide: finisce negli eventi e nel registro. Null = nessuna persona (la chiusura automatica). */
  actorId: string | null;
  /** Il richiedente di ciò che nasce (task e richiesta): chi decide, o il titolare della casella. */
  requesterId: string;
  lang: Language;
  /** Il mittente come lo dice il registro (`Nome <indirizzo>`) e l'oggetto della mail. */
  from: string;
  subject: string;
  /** La casella e il thread, per il link del commento (mai per una riunione). */
  mailboxEmail: string;
  threadId: string;
  /** In più nel `sourceRef` del `record_decision` (la chiusura automatica ci mette la mail e `auto`). */
  decisionRef?: Record<string, unknown>;
  /**
   * Solo per la chiusura automatica: l'id della riga `closures` da scrivere
   * per ogni task nata chiusa, nel payload del suo evento (così «Riapri» non lo
   * legge come un tocco). Assente: nessun id.
   */
  closureIdFor?: () => string;
  /**
   * Solo per il recupero di una proposta chiusa giorni fa
   * (`execute-resolved`): un `update_ticket` su una task che una persona ha
   * toccato dopo la proposta si SALTA (finisce in `skipped`), per non
   * sovrascrivere a mano una modifica più recente con una patch vecchia.
   */
  skipUpdateIf?: (ticketId: string) => Promise<boolean>;
}

export interface MailProposalActionsOutput {
  results: MailProposal["results"];
  /** Le azioni saltate da `skipUpdateIf` (solo `ticket_update`), col codice della task. */
  skipped: MailProposal["results"];
  /** Le task e le richieste nate chiuse (solo `already_done`), con l'id della chiusura se richiesto. */
  bornClosed: { kind: "task" | "request"; id: string; closureId: string | null }[];
  /**
   * Per ogni azione eseguita, nell'ordine: il suo indice fra le azioni della
   * proposta (`indices`) e il risultato (null se saltata). Serve alla chiusura
   * per azione (0263), che ricorda cosa è nato da quale azione.
   */
  perAction: { index: number; result: MailProposal["results"][number] | null }[];
}

/**
 * Esegue le azioni, nella transazione del chiamante, tutte o nessuna (una che
 * fallisce lancia, e il chiamante annulla). I risultati nell'ordine delle
 * azioni, come la conferma li ha sempre scritti.
 */
export async function runMailProposalActions(tx: DbOrTx, input: MailProposalActionsInput): Promise<MailProposalActionsOutput> {
  const { proposal, lang, mode } = input;
  const alreadyDone = mode === "already_done";
  const isMeeting = proposal.audience === "meeting_invitees";
  const code = (n: number) => (input.projectCode ? `${input.projectCode}-${n}` : null);
  const results: MailProposal["results"] = [];
  const skipped: MailProposal["results"] = [];
  const bornClosed: MailProposalActionsOutput["bornClosed"] = [];
  const perAction: MailProposalActionsOutput["perAction"] = [];
  for (const [position, action] of input.actions.entries()) {
    const before = results.length;
    await runOne(position, action);
    perAction.push({ index: input.indices[position] ?? position, result: results.length > before ? results[results.length - 1]! : null });
  }
  return { results, skipped, bornClosed, perAction };

  async function runOne(position: number, action: MailProposalActionsInput["actions"][number]): Promise<void> {
    const a = action.args;
    switch (action.type) {
      case "create_task": {
        const ticketInput = {
          projectId: proposal.projectId,
          title: String(a.title),
          body: typeof a.description === "string" ? a.description : "",
          type: "task",
          priority: "medium",
          // Contenuto venuto da fuori: conta per la regola «almeno B».
          source: "email",
          ...(typeof a.assigneeId === "string" ? { assigneeId: a.assigneeId } : {}),
          ...(typeof a.dueDate === "string" ? { dueDate: a.dueDate } : {}),
          requestedByUserId: input.requesterId,
          actorId: input.actorId,
        } as const;
        if (alreadyDone) {
          const closureId = input.closureIdFor?.() ?? null;
          const ticket = await createTaskAlreadyDone(tx, ticketInput, input.actorId, { proposalId: proposal.id, ...(closureId ? { closureId } : {}) });
          bornClosed.push({ kind: "task", id: ticket.id, closureId });
          results.push({ kind: "task", id: ticket.id, code: code(ticket.number) });
        } else {
          const ticket = await createTicket(tx, ticketInput);
          results.push({ kind: "task", id: ticket.id, code: code(ticket.number) });
        }
        break;
      }
      case "create_backlog_item": {
        const body = (typeof a.description === "string" && a.description.trim()) || input.subject;
        if (alreadyDone) {
          // Nata archiviata, senza intake né stima (`already-done.ts`).
          const done = await createRequestAlreadyDone(tx, { projectId: proposal.projectId, title: String(a.title), body, requesterId: input.requesterId });
          if (!done.ok) throw new MailActionFailed("target_gone");
          bornClosed.push({ kind: "request", id: done.id, closureId: input.closureIdFor?.() ?? null });
          results.push({ kind: "request", id: done.id, code: done.code });
          break;
        }
        const r = await enqueueBacklogIntake(tx, {
          projectId: proposal.projectId,
          title: String(a.title),
          body,
          requestedByUserId: input.requesterId,
          externalOrigin: "email",
        });
        if (!r.ok) throw new MailActionFailed("target_gone");
        results.push({ kind: "request", id: r.jobId, code: null });
        break;
      }
      case "create_milestone": {
        const milestoneInput = { projectId: proposal.projectId, name: String(a.name), dueDate: typeof a.dueDate === "string" ? a.dueDate : null };
        const r = alreadyDone ? await createMilestoneAlreadyDone(tx, milestoneInput) : await createMilestone(tx, milestoneInput);
        if (!r.ok && r.error !== "milestone_exists") throw new MailActionFailed("target_gone");
        results.push({ kind: "milestone", id: r.ok ? r.milestone.id : "", code: null });
        break;
      }
      case "update_ticket":
      case "comment_ticket": {
        const ticketId = String(a.ticketId);
        const [ticket] = await tx.select({ id: tickets.id, number: tickets.number }).from(tickets).where(and(eq(tickets.id, ticketId), eq(tickets.projectId, proposal.projectId)));
        if (!ticket) throw new MailActionFailed("target_gone");
        if (action.type === "update_ticket") {
          if (input.skipUpdateIf && (await input.skipUpdateIf(ticketId))) {
            skipped.push({ kind: "ticket_update", id: ticket.id, code: code(ticket.number) });
            break;
          }
          // La patch del modello si rivalida qui: un enum inventato fallisce
          // pulito, invece di far lanciare `patchTicket` (500).
          const patch = validTicketPatch(a.patch);
          if (!patch) throw new MailActionFailed("invalid_action");
          const r = await patchTicket(tx, { ticketId, actorId: input.actorId, patch });
          // Sviluppo prodotti, fetta 2 (D4): con un bloccante aperto lo stato non cambia; l'azione fallisce come le altre rifiutate.
          if (!r.ok) throw new MailActionFailed(r.error === "blocked_by_open" ? "blocked_by_open" : "target_gone");
        } else {
          await addSystemComment(tx, {
            ticketId,
            // Review F5a, punto 6: un commento nato da una RIUNIONE non porta il
            // link alla casella sorgente (indirizzo e thread di un altro), che
            // il commento farebbe vedere a tutto il progetto.
            body: isMeeting
              ? t(lang, "meeting.execution.commentBody", { body: String(a.body) })
              : t(lang, "email.execution.commentBody", {
                  body: String(a.body),
                  link: `https://mail.google.com/mail/u/${encodeURIComponent(input.mailboxEmail)}/#all/${input.threadId}`,
                }),
          });
        }
        results.push({ kind: action.type === "update_ticket" ? "ticket_update" : "comment", id: ticket.id, code: code(ticket.number) });
        break;
      }
      case "record_decision": {
        // ⚠️ MAI titolo e testo del modello: il registro decisioni è scritto da
        // TEMPLATE (`decision.email.*`), come la posta di prima. Anche quando a
        // eseguire è una chiusura automatica (3 dic 2026, decisione del
        // maintainer): la riga nasce senza persona (`decidedByUserId` null) e
        // col segno `auto` nel `sourceRef`, ma il testo resta il template.
        await recordDecision(tx, {
          projectId: proposal.projectId,
          source: "email",
          sourceKey: `email:${proposal.rfcMessageId}#${input.indices[position]}`,
          sourceRef: { proposalId: proposal.id, ...input.decisionRef },
          ...(typeof a.ticketId === "string" ? { ticketId: a.ticketId } : {}),
          // Review F5a, punto 4: da una riunione, SOLO il template — né il
          // titolo della riunione né il testo del modello.
          title: isMeeting ? t(lang, "decision.meeting.title") : t(lang, "decision.email.title", { subject: input.subject }),
          decision: isMeeting
            ? t(lang, "decision.meeting.decision")
            // L'etichetta del solo TIPO d'azione: il `title` dell'azione l'ha
            // scritto il modello (anche se poi una persona l'ha ritoccato), e
            // nel registro non entra (`decisions-never-ai.test.ts`, sul campo).
            : t(lang, "decision.email.decision", { from: input.from, subject: input.subject, option: t(lang, "decision.email.recordDecisionOption") }),
          decidedByUserId: input.actorId,
        });
        results.push({ kind: "decision", id: proposal.id, code: null });
        break;
      }
      default:
        throw new MailActionFailed("invalid_action");
    }
  }
}

/**
 * L'esecutore che il worker passa ad `applyClosure` (`@stubwise/db`) quando
 * una mail del thread dice FATTA una proposta della posta ancora aperta (3 dic
 * 2026, decisione del maintainer): invece di chiuderla `ignored`, la proposta
 * esegue TUTTE le sue azioni come «Già fatta» — task, richiesta e traguardo
 * nascono già chiusi, `update_ticket` e `comment_ticket` girano come nella
 * conferma, `record_decision` scrive nel registro (da template, senza persona).
 *
 * Le regole decise dal maintainer:
 * - **Nessuna persona**: `actorId` null negli eventi (lo `status_changed`
 *   della task nata chiusa compreso) e nel registro. Il richiedente di una
 *   task o di una richiesta è il TITOLARE della casella della mail della
 *   proposta (la conferma usa chi decide; qui nessuno decide, e la proposta
 *   sta nella sua casella).
 * - **Nessuna riga riassuntiva** `decision.alreadyDone.*`: nessuno ha deciso
 *   «già fatta». Le righe del registro sono solo quelle dei `record_decision`.
 * - **Nessuna notifica `closure.applied`** per ciò che nasce chiuso: le task e
 *   le richieste nate chiuse hanno la loro riga `closures` (scritta da
 *   `applyClosure`) e compaiono in «Chiuse da sole», con «Riapri».
 * - **Ripiego** (`executed: false`, la proposta si chiude `ignored` +
 *   `resolved_by_message` come prima): una proposta senza progetto
 *   (`choose_project`), un progetto archiviato, una proposta senza azioni, un
 *   incaricato che non vede il progetto (la conferma risponderebbe
 *   `invalid_assignee`), o un'azione che fallisce ({@link MailActionFailed}
 *   o un errore del DB, che `applyClosure` contiene in un SAVEPOINT).
 * - La lingua dei template (commento, registro) è quella dei contenuti
 *   dell'istanza: nessuna persona di cui usare la lingua.
 */
export function mailProposalCloseExecutor(
  lang: Language,
  opts: {
    /**
     * Il recupero (`execute-resolved`) di una proposta chiusa giorni fa: salta
     * l'`update_ticket` di una task con un `ticket_events` successivo alla
     * proposta (qualcuno ci ha messo mano). Commenti e decisioni restano: si
     * aggiungono, non sovrascrivono.
     */
    skipUpdatesTouchedSinceProposal?: boolean;
  } = {},
): ProposalExecutor {
  return async (tx, { proposalId, emailMessageId, indices }): Promise<ProposalExecution> => {
    const [row] = await tx
      .select({
        proposal: emailProposals,
        projectCode: projects.code,
        archivedAt: projects.archivedAt,
        fromName: emailMessages.fromName,
        fromAddress: emailMessages.fromAddress,
        subject: emailMessages.subject,
        threadId: emailMessages.threadId,
        mailboxEmail: googleAccounts.email,
        mailboxOwnerId: googleAccounts.userId,
      })
      .from(emailProposals)
      .innerJoin(projects, eq(projects.id, emailProposals.projectId))
      .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
      .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
      .where(eq(emailProposals.id, proposalId));
    if (!row) return { executed: false, reason: "not_found" };
    if (row.archivedAt) return { executed: false, reason: "project_archived" };
    const stored = row.proposal.classification as { actions?: StoredMailAction[]; choose?: unknown };
    if (stored.choose) return { executed: false, reason: "choose_project" };
    const all = (stored.actions ?? []).map((a) => ({ type: a.type, args: (a.args ?? {}) as Record<string, unknown> }));
    // Chiusura per azione (0263): solo le azioni indicate, con il loro indice
    // fra quelle della proposta (la chiave del `record_decision` resta quella).
    const chosen = indices ? indices.filter((i) => i >= 0 && i < all.length) : all.map((_, i) => i);
    const actions = chosen.map((i) => all[i]!);
    if (actions.length === 0) return { executed: false, reason: "no_actions" };
    // Un incaricato che non vede il progetto: la conferma lo rifiuterebbe
    // (`invalid_assignee`) e chiederebbe a una persona. Qui nessuno può scegliere.
    const assignees = actions.map(mailActionAssignee).filter((a): a is string => a !== null);
    if (assignees.length > 0) {
      const viewers = new Set(await projectViewerIds(tx, row.proposal.projectId));
      if (assignees.some((a) => !viewers.has(a))) return { executed: false, reason: "invalid_assignee" };
    }
    // «Toccata dopo la proposta» si fotografa UNA volta, prima di eseguire: un
    // primo `update_ticket` della stessa proposta scrive un evento, e non deve
    // far saltare il secondo sulla stessa task (seconda review della #186).
    const touchedSinceProposal = new Set<string>();
    if (opts.skipUpdatesTouchedSinceProposal) {
      const updated = [...new Set(actions.filter((a) => a.type === "update_ticket" && typeof a.args.ticketId === "string").map((a) => a.args.ticketId as string))];
      if (updated.length > 0) {
        const rows = await tx
          .selectDistinct({ ticketId: ticketEvents.ticketId })
          .from(ticketEvents)
          .where(and(inArray(ticketEvents.ticketId, updated), gt(ticketEvents.createdAt, row.proposal.createdAt)));
        for (const r of rows) touchedSinceProposal.add(r.ticketId);
      }
    }
    const out = await runMailProposalActions(tx, {
      proposal: row.proposal,
      projectCode: row.projectCode,
      actions,
      indices: chosen,
      mode: "already_done",
      actorId: null,
      requesterId: row.mailboxOwnerId,
      lang,
      from: row.fromName ? `${row.fromName} <${row.fromAddress}>` : row.fromAddress,
      subject: row.subject ?? t(lang, "email.input.none"),
      mailboxEmail: row.mailboxEmail,
      threadId: row.threadId,
      decisionRef: { auto: true, byEmailMessageId: emailMessageId },
      closureIdFor: () => randomUUID(),
      ...(opts.skipUpdatesTouchedSinceProposal ? { skipUpdateIf: async (ticketId: string) => touchedSinceProposal.has(ticketId) } : {}),
    });
    return {
      executed: true,
      results: out.results.map((r) => ({ kind: r.kind, id: r.id, code: r.code })),
      skipped: out.skipped.map((r) => ({ kind: r.kind, id: r.id, code: r.code })),
      bornClosed: out.bornClosed.map((b) => ({ kind: b.kind, id: b.id, closureId: b.closureId! })),
      perAction: out.perAction.map((a) => ({ index: a.index, result: a.result ? { kind: a.result.kind, id: a.result.id, code: a.result.code } : null })),
    };
  };
}
