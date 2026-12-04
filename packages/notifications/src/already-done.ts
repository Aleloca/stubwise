import {
  backlogItems,
  createMilestone,
  createRequestItem,
  projects,
  recordDecision,
  recordTicketStatusChange,
  type CreateMilestoneResult,
  type Db,
  type Ticket,
} from "@stubwise/db";
import { t, type Language } from "@stubwise/i18n";
import { createTicket, type CreateTicketInput } from "./ticket-create.js";
import type { MailProposal } from "@stubwise/shared";
import { eq, sql } from "drizzle-orm";

/**
 * «GIÀ FATTA» (1 dic 2026, decisione del maintainer «crea già chiuso»):
 * eseguire le azioni di una proposta della posta o del calendario come la
 * conferma, ma creandone il risultato GIÀ nello stato finale. Piano e tabella
 * degli stati finali: `docs/plans/2026-12-01-gia-fatta.md`; le regole in
 * `docs/invariants/mail-calendar.md`.
 *
 * QUI c'è l'UNICA implementazione del «nasce già chiuso» per ogni azione che
 * crea qualcosa, usata da entrambi i percorsi: le proposte condivise della
 * posta (`mail-proposals-decide.ts`) e quelle del calendario
 * (`google-proposal.ts`, per casella e condivise). Le azioni che non creano
 * niente (commento, patch della task, decisione, promemoria) non passano da
 * qui: sono già un fatto compiuto, e girano come nella conferma.
 *
 * Dal 3 dic 2026 sta in `@stubwise/notifications` (il server lo ri-esporta da
 * `apps/server/src/services/already-done.ts`): lo usa anche il worker, quando
 * una mail dice fatta una proposta e la proposta si chiude ESEGUENDO le sue
 * azioni come «Già fatta» (`mail-proposal-actions.ts`, decisione del
 * maintainer). Lì non c'è una persona: `actorId` è null.
 *
 * ⚠️ Nessun esecutore AI: il registro decisioni si scrive da TEMPLATE
 * (`decision.alreadyDone.*`). Questo file è elencato in
 * `decisions-never-ai.test.ts`.
 */

/** `Db` o una transazione drizzle già aperta dal chiamante. */
type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Una task nata CHIUSA: `createTicket` la inserisce DIRETTAMENTE nello stato
 * «done» del progetto (`stubwise_status_for_legacy(progetto, 'done', NULL)`,
 * la regola di 0108; il trigger `tickets_state` le mette `closed_at`), senza
 * passare da uno stato aperto. Così, per la 0256, i trigger la riconoscono
 * dallo STATO della riga all'INSERT: niente `task_created` delle automazioni
 * (una task nata chiusa non è da fare), e nessun UPDATE che entri in «closed»,
 * quindi niente `task_closed` né messaggio della Chat (decisione del
 * maintainer: nulla di ciò che nasce già fatto accende automazioni o Chat).
 * Né `task.assigned`: `createTicket` non avvisa per una task nata chiusa
 * (`docs/invariants/tasks.md`).
 *
 * La doc di prodotto invece SI aggiorna (la funzionalità esiste davvero), ma
 * `tickets_product_doc_closed` scatta solo sull'UPDATE: la accodiamo qui,
 * con la STESSA funzione SQL del trigger (`product_doc_enqueue`: solo se il
 * progetto ha una doc di prodotto, una volta sola).
 *
 * L'evento `status_changed` (da `open`, il ruolo che la task avrebbe avuto
 * con la conferma, a `done`) dice CHI l'ha chiusa (null: una chiusura
 * automatica, nessuna persona): è ciò che la storia della
 * task (`buildTicketHistory`, l'attività della task) mostra come chiusura,
 * con l'autore. `alreadyDone` e `proposalId` nel payload sono un dato per
 * chi indaga sul DB, e basta: OGGI NESSUN LETTORE LI MOSTRA (storia e
 * attività leggono `from`, `to`, gli id di stato e l'autore). Chi vuole far
 * dire alla task «segnata già fatta da una proposta» deve aggiungere quel
 * lettore, non supporre che ci sia.
 */
export async function createTaskAlreadyDone(
  tx: DbOrTx,
  input: CreateTicketInput,
  actorId: string | null,
  /**
   * `closureId`: la riga `closures` che la chiusura automatica scrive per la
   * task (`applyClosure`), nel payload dell'evento come per ogni chiusura —
   * così «Riapri» (`reopenClosure`) non legge questo evento come un «tocco»
   * successivo.
   */
  ref: { proposalId: string; closureId?: string },
): Promise<Ticket> {
  const [closed] = await tx.execute<{ id: string }>(sql`select stubwise_status_for_legacy(${input.projectId}::uuid, 'done', null) as "id"`);
  const ticket = await createTicket(tx, { ...input, statusId: closed!.id });
  await recordTicketStatusChange(tx, {
    ticketId: ticket.id,
    from: "open",
    to: ticket.status,
    actorId,
    payload: { alreadyDone: true, proposalId: ref.proposalId, ...(ref.closureId ? { closureId: ref.closureId } : {}) },
  });
  await tx.execute(sql`select product_doc_enqueue(${input.projectId}::uuid, 'task', ${ticket.id}::uuid)`);
  return ticket;
}

/**
 * Una richiesta nata ARCHIVIATA. NON passa dall'intake (`backlog_jobs`
 * `intake`, che nel worker deduplica, può fondere in una voce aperta e fa
 * scrivere titolo, documento e stime al modello): una cosa già fatta non va
 * stimata né fusa. La crea `createRequestItem` di `@stubwise/db` (lo scrittore
 * delle richieste nate da una persona) col testo della proposta, SENZA job di
 * stima e con `status: "archived"`, sincrona: il risultato ha subito il suo
 * codice, non l'id di un job.
 */
export async function createRequestAlreadyDone(
  tx: DbOrTx,
  input: { projectId: string; title: string; body: string; requesterId: string },
): Promise<{ ok: true; id: string; code: string | null } | { ok: false }> {
  const [project] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) return { ok: false };
  const id = await createRequestItem(tx, {
    projectId: input.projectId,
    title: input.title,
    document: input.body,
    requesterId: input.requesterId,
    estimate: false,
    status: "archived",
    externalOrigin: "email",
  });
  const [item] = await tx.select({ number: backlogItems.number }).from(backlogItems).where(eq(backlogItems.id, id));
  return { ok: true, id, code: project.code && item ? `${project.code}-R${item.number}` : null };
}

/**
 * Un traguardo nato COMPLETATO (`status: "closed"`, con `closedAt`: lo fa
 * `createMilestone`). Uno con lo stesso nome che c'è già NON si tocca — come
 * nella conferma, `milestone_exists` è un successo — perché potrebbe essere di
 * qualcun altro e ancora aperto per buone ragioni.
 */
export function createMilestoneAlreadyDone(
  tx: DbOrTx,
  input: { projectId: string; name: string; dueDate: string | null },
): Promise<CreateMilestoneResult> {
  return createMilestone(tx, { ...input, status: "closed" });
}

/**
 * Un esito che dice «già fatta»: quello delle condivise della posta
 * (`email_proposals.outcome`, `{ type: "already_done" }`) o quello del
 * calendario (`alreadyDone: true` accanto al `type` del risultato, che il
 * vocabolario degli esiti continua a leggere).
 */
export function isAlreadyDoneOutcome(outcome: unknown): boolean {
  if (typeof outcome !== "object" || outcome === null) return false;
  const o = outcome as Record<string, unknown>;
  return o.type === "already_done" || o.alreadyDone === true;
}

/**
 * Un esito di una proposta della posta che ha eseguito le sue azioni DA SOLA,
 * perché una mail del thread la dice fatta (3 dic 2026: `{ type:
 * "already_done", auto: true, byEmailMessageId }`, scritto da `applyClosure`
 * di `@stubwise/db`). È anche «già fatta» per {@link isAlreadyDoneOutcome}.
 */
export function isAutoClosedOutcome(outcome: unknown): boolean {
  if (typeof outcome !== "object" || outcome === null) return false;
  const o = outcome as Record<string, unknown>;
  return o.type === "already_done" && o.auto === true;
}

/** Un risultato di «Già fatta», per il testo del registro. */
export type AlreadyDoneResult = MailProposal["results"][number] | { kind: "milestone_exists" } | { kind: "reminder" };

/** Le parole dei risultati, da template: solo il tipo e il codice. */
function resultWords(lang: Language, results: readonly AlreadyDoneResult[]): string {
  const words = results.map((r) => {
    switch (r.kind) {
      case "task":
      case "request":
      case "comment":
      case "ticket_update":
        return t(lang, `decision.alreadyDone.result.${r.kind}`, { code: ("code" in r && r.code) || "—" });
      case "milestone_exists":
        return t(lang, "decision.alreadyDone.result.milestoneExists");
      default:
        return t(lang, `decision.alreadyDone.result.${r.kind}`);
    }
  });
  return words.join(", ");
}

/**
 * La riga del registro decisioni di una «Già fatta», nella transazione della
 * decisione. Origine `email` (la conferma di una proposta della posta o del
 * calendario, `DecisionSource`), chiave `<origine>:already_done:<id>`: un
 * replay non aggiunge righe. Il testo è SOLO template + dati strutturati.
 */
export async function recordAlreadyDoneDecision(
  tx: DbOrTx,
  params: {
    projectId: string;
    lang: Language;
    decidedByUserId: string;
    results: readonly AlreadyDoneResult[];
    sourceRef: Record<string, unknown>;
    origin:
      | { kind: "email"; proposalId: string; from: string; subject: string }
      | { kind: "meeting"; proposalId: string }
      | { kind: "calendar"; rowId: string; date: string };
  },
): Promise<void> {
  const { lang, origin } = params;
  const results = resultWords(lang, params.results);
  const text =
    origin.kind === "email"
      ? { title: t(lang, "decision.alreadyDone.title", { subject: origin.subject }), decision: t(lang, "decision.alreadyDone.decision", { from: origin.from, results }) }
      : origin.kind === "meeting"
        ? { title: t(lang, "decision.alreadyDone.meetingTitle"), decision: t(lang, "decision.alreadyDone.meetingDecision", { results }) }
        : { title: t(lang, "decision.alreadyDone.calendarTitle", { date: origin.date }), decision: t(lang, "decision.alreadyDone.calendarDecision", { results }) };
  await recordDecision(tx, {
    projectId: params.projectId,
    source: "email",
    sourceKey: origin.kind === "calendar" ? `calendar:already_done:${origin.rowId}` : `email:already_done:${origin.proposalId}`,
    sourceRef: { ...params.sourceRef, alreadyDone: true },
    title: text.title,
    decision: text.decision,
    decidedByUserId: params.decidedByUserId,
  });
}
