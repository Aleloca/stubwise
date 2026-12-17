/**
 * Servizio INBOX: cosa un utente vede nella sua lista di notifiche, quali
 * azioni può compiere su ciascuna e cosa succede quando ne compie una.
 *
 * È il gemello di `./jobs.ts` sul lato "notifiche": le rotte `/api/inbox`
 * (Task 8) e le interazioni Slack (Task 10) passano tutte di qui invece di
 * scrivere `notifications` a mano, così le due superfici applicano le stesse
 * regole di permesso, la stessa propagazione di `handled` e gli stessi errori.
 *
 * Il catalogo delle azioni è CALCOLATO, mai persistito: dipende dal `kind`
 * della notifica, dallo stato ATTUALE dell'ultimo job del ticket e dal ruolo di
 * chi guarda. Persisterlo vorrebbe dire riscriverlo a ogni transizione di stato
 * del job (e sbagliarlo).
 *
 * DOVE VIVE IL CATALOGO (Task 9): `actionsFor` e i suoi predicati sono PURI e
 * non toccano il DB. Da quando il poller delle consegne compone i bottoni Block
 * Kit del DM Slack servono anche al worker — che NON può importare da
 * `apps/server` — quindi stanno in `@stubwise/notifications`
 * (`src/actions.ts`, coi loro test) e questo modulo li ri-esporta: gli import
 * dei suoi consumatori (rotte, test) restano validi.
 */
import { hiddenFor } from "./people-known.js";
import { automationOriginsOf } from "./automation-origin.js";
import type { SessionUser } from "../auth/session.js";
import { chatMentionsFor } from "../chat/service.js";
import {
  aiJobs,
  changeLog,
  roles,
  automationRuns,
  automations,
  calendarEvents,
  calendarProposalRecipients,
  calendarProposals,
  decisionRequests,
  deletedTickets,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  comments,
  notifications,
  prReviews,
  projectAccess,
  projectAccessRowCounts,
  projects,
  workspaceProjects,
  workspaces,
  serverFixes,
  servers,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { scopeIncludes, visibleProjectIds } from "../auth/access.js";
import { personName } from "./people.js";
import { visiblePersonIds } from "./people-visibility.js";
import { t, type Language } from "@stubwise/i18n";
import { productClaudeCardsFor } from "./product-claude-cards.js";
import { productDocCardsFor, type ProductDocCard } from "./product-comments.js";
import {
  actionsFor,
  actorAllows,
  formatNotificationText,
  isReviewFailedEvent,
  kindOffers,
  notificationVisibleToRecipient,
  linkContextsFor,
  type CardLinkContext,
  cardPermissions,
  cardPermissionsOf,
  reviewOutcomeOf,
  KINDS_WITH_OPTIONS,
  openUrl,
  permissionForProposalAction,
  stateAllows,
  type ActionId,
  type ActionableNotification,
  type NotificationEvent,
  type NotificationKind,
  type SnoozeUntil,
  userIsFullAdmin,
  instancePermissionsOfUser,
} from "@stubwise/notifications";
import {
  inboxGoogleSchema,
  inboxPulseSchema,
  inboxQuestionSchema,
  type InboxGoogle,
  type InboxGoogleDecision,
  type InboxPulse,
  type DecisionAutomation,
  type InboxQuestion,
  type InboxReviewOutcome,
  type ProjectPermission,
  multiSelectableIndices,
  SNOOZE_MAX_DAYS,
  snoozeTargetSchema,
} from "@stubwise/shared";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { calendarStatusCaseSql } from "../routes/calendar-status.js";
import { answerGoogleProposal, retiredMailSource } from "./google-proposal.js";
import { projectActorForTicket, resolvePlan, startRun, type Actor } from "./jobs.js";
import { propagateDecision } from "./notifications-propagation.js";
import { proceedWithProposal } from "./pulse.js";
import { answerQuestion, type AnswerInput } from "./questions.js";
import { excerpt } from "./task-notify.js";
import { loadViaClaude, type ViaClaudeFields } from "./via-claude.js";
import { getContentLanguage } from "../settings.js";
import { decidersOf as automationDecidersOf } from "../automations/runs.js";
import { chooseMailProposalProject, confirmMailProposal, handedSharedProposalsOf, ignoreMailProposal, sharedProposalOfNotification } from "./mail-proposals-decide.js";
import { calendarChooseOfNotification, chooseCalendarProposalProject, ignoreCalendarChoose } from "./mail-proposals-calendar.js";
import { listMailProposals } from "./mail-proposals.js";

// Catalogo delle azioni: implementazione in `@stubwise/notifications/actions`
// (condivisa col worker), ri-esportata qui per i consumatori del servizio.
export { actionsFor, openUrl };
export type { ActionId, ActionableNotification, SnoozeUntil };

/** Stato di una riga d'inbox (speculare all'enum DB `notification_status`). */
export type InboxStatus = "open" | "handled" | "snoozed";

/** Chi ha chiuso una notifica: l'id per la UI, l'email per dirlo a parole. */
export interface HandledBy {
  id: string;
  email: string;
}

/** Errori tipizzati di {@link executeAction}, mappati a HTTP dalle rotte. */
export type ExecuteActionError =
  | "not_found"
  | "forbidden"
  | "invalid_action"
  | "already_handled"
  | "job_in_flight"
  // Rimandi, lotto 4 (D-7.1): budget mensile finito per chi non ha `plans.approve`.
  | "budget_exhausted"
  | "plan_not_pending"
  // Errori di `answerQuestion` che non hanno un gemello fra i precedenti: la
  // risposta non regge contro la domanda persistita, oppure non c'è (più) una
  // domanda a cui rispondere.
  | "invalid_answer"
  | "question_not_pending"
  // «Quale progetto?» della posta: la mail ha già una proposta su quel
  // progetto (`chooseMailProposalProject`, 4 dic 2026).
  | "already_in_project"
  // Lo snooze a un istante (10 dic 2026): nel passato o oltre `SNOOZE_MAX_DAYS`.
  | "invalid_until"
  // Errori del "Procedi" del pulse (`proceedWithProposal`): la proposta non è
  // più prendibile, oppure il ticket è nato ma il run non è partito.
  | "proposal_stale"
  | "run_not_started"
  // Errori dell'esecuzione di una proposta Google (`answerGoogleProposal`,
  // fase 6, Task 11): il referente dietro l'azione (progetto, ticket) non
  // esiste più, oppure un imprevisto DOPO il claim ha lasciato la riga
  // sorgente `failed` — riproponibile, ma non da qui.
  | "target_gone"
  | "action_failed"
  // 17 set 2026, solo per `reassign_project`: sul progetto scelto c'è già una
  // proposta aperta per questo messaggio. Non è un guasto — la card che si
  // voleva creare esiste già — ed è un'informazione da MOSTRARE.
  | "already_proposed"
  // Sviluppo prodotti, fetta 2 (review della #220, B7): la task ha un bloccante aperto, il lavoro non riparte.
  | "blocked_by_open";

/**
 * Esito di {@link executeAction}. Il ramo di successo porta abbastanza contesto
 * da permettere al chiamante di aggiornare le ALTRE superfici senza rileggere
 * nulla: il Task 10 deve ritoccare i DM Slack di tutte le copie chiuse (i loro
 * `ts` stanno in `notification_deliveries.external_ref`), e per farlo gli servono
 * il `kind`, la chiave `notificationJobId` e la lista delle righe toccate.
 */
export type ExecuteActionResult =
  | {
      ok: true;
      action: ActionId;
      /**
       * Kind della notifica su cui si è agito. Viene dalla COLONNA enum, non dal
       * jsonb `event`: è il dato di cui ci si può fidare.
       */
      kind: NotificationKind;
      /**
       * `notifications.job_id` della riga — la metà "job" della chiave di
       * propagazione. Distinto da `jobId`, che è l'id del job AI restituito dal
       * servizio: oggi coincidono (il rilancio riusa la riga del job) ma sono
       * due concetti diversi e un domani `startRun` potrebbe accodarne uno nuovo.
       */
      notificationJobId: string | null;
      /**
       * Righe d'inbox il cui stato è cambiato per effetto di questa azione: le
       * copie chiuse dalla propagazione, oppure la sola riga propria per le
       * azioni personali (snooze/handled). Vuoto se non ha cambiato nulla
       * (qualcuno ha chiuso tutto nel frattempo).
       */
      changedNotificationIds: string[];
      /** Id del job AI toccato da `resolvePlan`/`startRun`, se l'azione ne ha toccato uno. */
      jobId?: string;
      /**
       * Ticket NATO dall'azione: solo il "Procedi" del pulse ne crea uno (la
       * proposta scelta diventa un ticket `task`). Alle superfici serve per
       * linkarlo subito — "▶️ Avviato: #42" — senza rileggere nulla.
       */
      ticketId?: string;
      ticketNumber?: number;
      /**
       * Come è nato il run del "Procedi": `awaiting_plan_approval` se il piano
       * ereditato dalla voce l'ha già fermato sul gate, `queued` se la
       * pianificazione deve ancora partire (e si fermerà dopo). Sono due
       * esperienze diverse e le superfici le dicono con parole diverse, invece
       * di promettere uno stato che l'utente non vedrà subito.
       */
      runStatus?: "queued" | "awaiting_plan_approval";
      snoozedUntil?: Date;
      /**
       * Rifiuto senza istruzioni: il lavoro si è fermato e il ticket è
       * libero. Le richieste in fila le promuove la ROTTA dopo il commit (un
       * modulo raggiunto dal catalogo di Claude non esce da solo).
       */
      stoppedTicketId?: string;
    }
  | {
      ok: false;
      error: ExecuteActionError;
      handledBy?: HandledBy;
      /** Su `already_handled`: una card della posta di prima, non più decidibile (revisione della #164). */
      retired?: true;
      jobStatus?: string;
      /** Solo su `run_not_started`: il ticket c'è comunque, e si può aprire. */
      ticketId?: string;
      ticketNumber?: number;
    };

export interface ExecuteActionInput {
  notificationId: string;
  action: ActionId;
  actor: Actor;
  /**
   * Parametri dell'azione: `until` per lo snooze, `instructions` per il rifiuto,
   * `answer` per la risposta a una domanda dell'agente.
   */
  payload?: {
    /** Una durata (`1h`, `tomorrow`, `3d`) o un istante ISO (`snoozeTargetSchema`). */
    until?: string;
    instructions?: string;
    /**
     * `optionIndices` (26 set 2026) vale SOLO su `google.proposal`: più azioni
     * della stessa proposta confermate insieme. Il pulse e le domande
     * dell'agente lo RIFIUTANO (`invalid_answer`), non lo ignorano.
     */
    answer?: AnswerInput & { optionIndices?: number[] };
    /**
     * 17 set 2026, `google.proposal` + azione `reassign_project`: il progetto
     * di destinazione, scelto alla conferma. È l'unico dato di payload che
     * viaggia dal client in questa superficie, e le tre condizioni che lo
     * tengono stretto vivono in `answerGoogleProposal` (dove sta anche il
     * ragionamento su perché non incrina l'invariante dell'indice-solo).
     */
    projectId?: string;
  };
  /** PUBLIC_URL, inoltrato a `startRun` per i link nelle notifiche che emette. */
  publicUrl?: string;
}

/**
 * Scadenze dello snooze per DURATA, calcolate dall'orologio del DB (una sola
 * sorgente di tempo).
 * "Domani" = +24h, non le 09:00 di domani: il server non sa il fuso di chi
 * guarda, e un'ora fissa sarebbe giusta solo per chi sta nel fuso del server,
 * mentre +24h significa la stessa cosa ovunque. Un client che sa il fuso
 * (l'app, dal 10 dic 2026) manda invece l'ISTANTE delle 9 di chi guarda
 * (`snoozeTargetSchema`), controllato da `snoozeInstant`: le durate restano per
 * Slack, l'MCP e i client che conoscono solo quelle.
 */
const SNOOZE_DEADLINE: Record<SnoozeUntil, SQL> = {
  // Rinvio breve: "riprovo dopo pranzo".
  "1h": sql`now() + interval '1 hour'`,
  tomorrow: sql`now() + interval '24 hours'`,
  "3d": sql`now() + interval '3 days'`,
};

/**
 * Vero se l'istante di uno snooze è nel futuro ed entro `SNOOZE_MAX_DAYS`
 * giorni, misurati con l'orologio del DB come le durate. La forma ISO col fuso
 * l'ha già controllata lo schema della rotta.
 */
async function snoozeInstantInRange(db: Db, at: Date): Promise<boolean> {
  const rows = await db.execute<{ ok: boolean }>(
    sql`select (${at.toISOString()}::timestamptz > now()
      and ${at.toISOString()}::timestamptz <= now() + make_interval(days => ${SNOOZE_MAX_DAYS})) as ok`,
  );
  return rows[0]?.ok === true;
}

/** True se la stringa è una durata di snooze ammessa. */
function isSnoozeUntil(value: string | undefined): value is SnoozeUntil {
  return value === "1h" || value === "tomorrow" || value === "3d";
}

/**
 * Esegue un'azione dell'inbox per conto di `actor`.
 *
 * Regole trasversali:
 *  - la notifica DEVE essere dell'utente: quella di un altro risponde
 *    `not_found`, mai `forbidden` (non se ne rivela nemmeno l'esistenza);
 *  - `open` non è eseguibile lato server (è un link): `invalid_action`;
 *  - `snooze`/`handled` toccano SOLO la propria riga — sono igiene personale;
 *  - le azioni DECISIONALI (`approve_plan`, `reject_plan`, `relaunch`) passano
 *    dai servizi di `./jobs.ts` e, se vanno a buon fine, chiudono in blocco
 *    tutte le copie della stessa notifica (stesso `jobId` + `kind`), anche
 *    quelle di altri utenti: la decisione è una sola per tutti.
 *
 * ORDINE (anti doppia esecuzione): prima si esegue il servizio del job — che ha
 * già la sua guardia sullo stato (UPDATE condizionato in `resolvePlan`, lock
 * advisory + guardia in `startRun`), quindi in una corsa vince UNA sola
 * chiamata — e SOLO se ha successo si propaga `handled`. L'inverso lascerebbe
 * notifiche chiuse con il job intatto.
 */
export async function executeAction(
  db: Db,
  input: ExecuteActionInput,
): Promise<ExecuteActionResult> {
  const { notificationId, action, actor } = input;

  const [row] = await db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      status: notifications.status,
      ticketId: notifications.ticketId,
      jobId: notifications.jobId,
      projectId: notifications.projectId,
      // Chi ha chiesto il run dietro la notifica: è un permesso, non un dato di
      // visualizzazione (`answer` la può compiere lui oltre ai maintainer).
      // LEFT JOIN e non una query a parte: `notifications.job_id` è nullo sugli
      // eventi d'istanza, e una riga in più nella SELECT costa nulla.
      requestedByUserId: aiJobs.requestedByUserId,
    })
    .from(notifications)
    .leftJoin(aiJobs, eq(aiJobs.id, notifications.jobId))
    .where(
      and(
        eq(notifications.id, notificationId),
        eq(notifications.userId, actor.id),
        // Una card di un progetto che non vede più è, per lui, inesistente.
        notificationVisibleToRecipient(),
      ),
    );
  if (!row) return { ok: false, error: "not_found" };

  if (action === "open") return { ok: false, error: "invalid_action" };

  // «Passa al progetto» (ruling R36): passava una proposta di POSTA di prima
  // ai decisori del progetto. Dal 29 nov 2026 quella posta non si decide più
  // e il calendario non si passa, quindi nessuna card la offre: resta solo
  // la risposta di un'azione fuori catalogo, perché un client vecchio può
  // ancora mandarla (l'id resta nell'enum delle azioni).
  if (action === "hand_to_project") return { ok: false, error: "invalid_action" };

  // `answer` NON scivola nel ramo delle decisioni sul piano (`runDecision` non
  // saprebbe cosa farne): ha un servizio suo per ciascun kind che la offre — la
  // sede unica di quella risposta — e qui si delega e basta. Permessi,
  // validazione, transizione e propagazione vivono là, perché ci arrivano anche
  // le superfici che una notifica in mano non ce l'hanno (la pagina ticket) e i
  // bottoni Slack.
  if (action === "answer") {
    // Il kind deve offrirla: `answer` su un `job.failed` è una richiesta senza
    // senso (400), non un permesso mancante (403). È la stessa guardia che le
    // decisioni fanno più sotto, anticipata perché qui si esce subito.
    if (!kindOffers(row.kind, action)) return { ok: false, error: "invalid_action" };
    // DISPATCH PER KIND: la stessa azione agisce su cose diverse. Sulla domanda
    // dell'agente scrive la risposta e fa ripartire il job (`answerQuestion`);
    // sul pulse converte la proposta scelta in ticket e ne lancia la
    // pianificazione (`proceedWithProposal`).
    const optionIndices = input.payload?.answer?.optionIndices;
    const isMailProposal = row.kind === "google.proposal" || row.kind === "google.proposal_handed";
    if (optionIndices !== undefined && !isMailProposal) {
      return { ok: false, error: "invalid_answer" };
    }
    if (row.kind === "project.pulse") {
      // Il pulse non ha un job dietro: `optionIndex` è l'indice della PROPOSTA,
      // e un corpo a testo libero (che il pulse non ammette) arriva qui senza
      // indice — il servizio lo rifiuta con `invalid_answer`.
      const proceeded = await proceedWithProposal(db, {
        notificationId: row.id,
        actor,
        ...(input.payload?.answer?.optionIndex === undefined
          ? {}
          : { optionIndex: input.payload.answer.optionIndex }),
        ...(input.publicUrl ? { publicUrl: input.publicUrl } : {}),
      });
      if (!proceeded.ok) {
        return {
          ok: false,
          error: proceeded.error,
          ...(proceeded.handledBy ? { handledBy: proceeded.handledBy } : {}),
          // `run_not_started` porta il ticket: l'azione è riuscita a metà, e
          // dirlo senza il ticket lascerebbe l'utente senza il pezzo che c'è.
          ...(proceeded.ticketId === undefined ? {} : { ticketId: proceeded.ticketId }),
          ...(proceeded.ticketNumber === undefined ? {} : { ticketNumber: proceeded.ticketNumber }),
        };
      }
      return {
        ok: true,
        action,
        kind: row.kind,
        notificationJobId: row.jobId,
        // Le copie le ha già chiuse `proceedWithProposal` (il claim del pulse
        // sta là, prima della conversione): qui si riferiscono soltanto.
        changedNotificationIds: proceeded.changedNotificationIds,
        jobId: proceeded.jobId,
        ticketId: proceeded.ticketId,
        ticketNumber: proceeded.ticketNumber,
        runStatus: proceeded.status,
      };
    }
    // Area 6, F2: la card di una proposta CONDIVISA si decide dal suo servizio
    // (`mail-proposals-decide.ts`), mai dall'esecutore di prima. Le opzioni
    // della card sono le azioni nell'ordine, più «Non fare nulla» per ultima.
    const sharedProposalId = isMailProposal ? await sharedProposalOfNotification(db, actor.id, row.id) : null;
    if (sharedProposalId) {
      const picked = input.payload?.answer?.optionIndices ?? (input.payload?.answer?.optionIndex === undefined ? [] : [input.payload.answer.optionIndex]);
      // «Quale progetto?»: la card ha un'opzione per progetto incerto e poi
      // «Non fare nulla». La mappa opzione → progetto è quella che la card
      // MOSTRA (`event.actions`, allineata a `options` alla pubblicazione):
      // un progetto senza nome alla pubblicazione non c'è, e ricalcolarla
      // dalla classificazione sposterebbe gli indici (review F2, punto 2).
      const [card] = await db.select({ event: notifications.event }).from(notifications).where(eq(notifications.id, row.id));
      const cardActions = ((card?.event as { actions?: { type?: string; projectId?: string }[] } | null)?.actions ?? []).filter(Boolean);
      if (cardActions.some((a) => a.type === "choose_project")) {
        if (picked.length !== 1) return { ok: false, error: "invalid_answer" };
        const chosen = cardActions[picked[0]!];
        if (!chosen) return { ok: false, error: "invalid_answer" };
        const decided =
          chosen.type === "ignore"
            ? await ignoreMailProposal(db, { id: actor.id }, sharedProposalId)
            : chosen.type === "choose_project" && chosen.projectId
              ? await chooseMailProposalProject(db, { id: actor.id }, sharedProposalId, chosen.projectId)
              : null;
        if (!decided) return { ok: false, error: "invalid_answer" };
        if (!decided.ok) {
          if (decided.error === "already_handled") return { ok: false, error: "already_handled" };
          if (decided.error === "already_in_project") return { ok: false, error: "already_in_project" };
          return { ok: false, error: decided.error === "not_found" ? "not_found" : decided.error === "forbidden" ? "forbidden" : "invalid_answer" };
        }
        return { ok: true, action, kind: row.kind, notificationJobId: row.jobId, changedNotificationIds: [row.id] };
      }
      const proposal = await listMailProposals(db, { id: actor.id }, { id: sharedProposalId }, "it");
      const actionCount = proposal[0]?.actions.length ?? 0;
      if (picked.length === 0 || picked.some((i) => i > actionCount)) return { ok: false, error: "invalid_answer" };
      const decided =
        picked.length === 1 && picked[0] === actionCount
          ? await ignoreMailProposal(db, { id: actor.id }, sharedProposalId)
          : picked.includes(actionCount)
            ? null
            : await confirmMailProposal(db, { id: actor.id }, sharedProposalId, { indices: picked }, await getContentLanguage(db));
      if (!decided) return { ok: false, error: "invalid_answer" };
      if (!decided.ok) {
        if (decided.error === "already_handled") {
          const [by] = decided.decidedBy
            ? await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, decided.decidedBy.userId))
            : [];
          return { ok: false, error: "already_handled", ...(by ? { handledBy: by } : {}) };
        }
        return { ok: false, error: decided.error === "not_found" ? "not_found" : decided.error === "forbidden" ? "forbidden" : "invalid_answer" };
      }
      return { ok: true, action, kind: row.kind, notificationJobId: row.jobId, changedNotificationIds: [row.id] };
    }
    // Lotto 9, voce 2 (a): la «Quale progetto?» condivisa del CALENDARIO si
    // decide dal suo servizio (`mail-proposals-calendar.ts`), mai
    // dall'esecutore di prima (che su una proposta del calendario rifiuta
    // `choose_project`). La mappa opzione → progetto è quella che la card
    // MOSTRA (`event.actions`), come per la posta qui sopra.
    const calendarChooseId = isMailProposal ? await calendarChooseOfNotification(db, actor.id, row.id) : null;
    if (calendarChooseId) {
      const picked = input.payload?.answer?.optionIndices ?? (input.payload?.answer?.optionIndex === undefined ? [] : [input.payload.answer.optionIndex]);
      if (picked.length !== 1) return { ok: false, error: "invalid_answer" };
      const [card] = await db.select({ event: notifications.event }).from(notifications).where(eq(notifications.id, row.id));
      const cardActions = ((card?.event as { actions?: { type?: string; projectId?: string }[] } | null)?.actions ?? []).filter(Boolean);
      const chosen = cardActions[picked[0]!];
      if (!chosen) return { ok: false, error: "invalid_answer" };
      const decided =
        chosen.type === "ignore"
          ? await ignoreCalendarChoose(db, actor.id, calendarChooseId)
          : chosen.type === "choose_project" && chosen.projectId
            ? await chooseCalendarProposalProject(db, actor.id, calendarChooseId, chosen.projectId)
            : null;
      if (!decided) return { ok: false, error: "invalid_answer" };
      if (!decided.ok) {
        if (decided.error === "already_handled") {
          const [by] = decided.decidedBy
            ? await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, decided.decidedBy.userId))
            : [];
          return { ok: false, error: "already_handled", ...(by ? { handledBy: by } : {}) };
        }
        return { ok: false, error: decided.error === "not_found" ? "not_found" : decided.error === "forbidden" ? "forbidden" : "invalid_answer" };
      }
      return { ok: true, action, kind: row.kind, notificationJobId: row.jobId, changedNotificationIds: [row.id] };
    }
    if (isMailProposal) {
      // Stessa forma del pulse qui sopra: nessun job dietro, `optionIndex` è
      // l'indice dell'AZIONE scelta, e il servizio ha già chiuso le copie (il
      // claim sta là, prima del dispatch) — qui si riferiscono soltanto.
      const answered = await answerGoogleProposal(db, {
        notificationId: row.id,
        actor,
        ...(input.payload?.answer?.optionIndex === undefined
          ? {}
          : { optionIndex: input.payload.answer.optionIndex }),
        ...(optionIndices === undefined ? {} : { optionIndices }),
        // Inoltrato GREZZO: è `answerGoogleProposal` a decidere se quell'azione
        // lo ammette — qui rifiutarlo sarebbe una seconda copia della regola.
        ...(input.payload?.projectId === undefined ? {} : { projectId: input.payload.projectId }),
      });
      if (!answered.ok) {
        return {
          ok: false,
          error: answered.error,
          ...(answered.handledBy ? { handledBy: answered.handledBy } : {}),
          ...(answered.retired ? { retired: true as const } : {}),
        };
      }
      return {
        ok: true,
        action,
        kind: row.kind,
        notificationJobId: row.jobId,
        changedNotificationIds: answered.changedNotificationIds,
      };
    }
    const outcome = await answerQuestion(db, {
      notificationId: row.id,
      actor,
      answer: {
        ...(input.payload?.answer?.optionIndex === undefined ? {} : { optionIndex: input.payload.answer.optionIndex }),
        ...(input.payload?.answer?.text === undefined ? {} : { text: input.payload.answer.text }),
      },
    });
    if (!outcome.ok) {
      return {
        ok: false,
        error: outcome.error,
        // `answeredBy` ha la stessa forma di `handledBy`: alle superfici serve
        // dire "ha già risposto X", che è l'informazione che chiedono al 409.
        ...(outcome.answeredBy ? { handledBy: outcome.answeredBy } : {}),
      };
    }
    return {
      ok: true,
      action,
      kind: row.kind,
      notificationJobId: row.jobId,
      // Le copie le ha già chiuse `answerQuestion` (propagazione nel servizio,
      // così la ottiene anche chi risponde dalla pagina ticket): qui si
      // riferiscono soltanto.
      changedNotificationIds: outcome.changedNotificationIds,
      jobId: outcome.jobId,
    };
  }

  if (action === "snooze") {
    const until = input.payload?.until;
    let deadline: SQL | Date;
    if (isSnoozeUntil(until)) deadline = SNOOZE_DEADLINE[until];
    else {
      // Né una durata né un istante: la rotta non lo lascia passare, ma il
      // servizio non si fida di chi lo chiama.
      // Lo stesso schema della rotta: `new Date` da solo accetterebbe anche
      // «2026-12-11» o un istante senza fuso (review della #206).
      const parsed = snoozeTargetSchema.safeParse(until);
      if (!parsed.success) return { ok: false, error: "invalid_action" };
      const at = new Date(parsed.data);
      if (!(await snoozeInstantInRange(db, at))) return { ok: false, error: "invalid_until" };
      deadline = at;
    }
    const updated = await db
      .update(notifications)
      .set({ status: "snoozed", snoozedUntil: deadline })
      .where(and(eq(notifications.id, row.id), ne(notifications.status, "handled")))
      .returning({ snoozedUntil: notifications.snoozedUntil });
    // 0 righe = la notifica è già stata chiusa nel frattempo: rinviare una
    // decisione già presa non ha senso, e riaprirla cancellerebbe `handledAt`
    // (che il CHECK `handled ⇔ handled_at` lega allo stato).
    if (updated.length === 0) return alreadyHandled(db, row.id);
    const snoozedUntil = updated[0]!.snoozedUntil ?? undefined;
    // Il rinvio non "gestisce" nulla, ma il DM Slack della riga va comunque
    // ritoccato (i bottoni spariscono fino alla scadenza) — anche quando a
    // rinviare è stata l'inbox web, che di Slack non sa nulla.
    return {
      ok: true,
      action,
      kind: row.kind,
      notificationJobId: row.jobId,
      // Elenca le righe il cui STATO è cambiato: qui solo la propria.
      changedNotificationIds: [row.id],
      ...(snoozedUntil ? { snoozedUntil } : {}),
    };
  }

  if (action === "handled") {
    // L'archiviazione NON è offerta da tutti i kind: su una domanda dell'agente
    // il catalogo la nega (`archivable: false`), perché archiviarla lascerebbe
    // il job parcheggiato in `awaiting_input` senza che nessuno lo aspetti più.
    // È un invariante di COMPORTAMENTO, non di presentazione: va difeso qui —
    // dove l'archiviazione ha effetto — e non solo non disegnando il bottone,
    // altrimenti basterebbe una chiamata diretta alla rotta per aggirarlo.
    if (!kindOffers(row.kind, action)) return { ok: false, error: "invalid_action" };
    const updated = await db
      .update(notifications)
      .set({
        status: "handled",
        handledAt: sql`now()`,
        handledByUserId: actor.id,
        snoozedUntil: null,
        // Area 9, F1 (0186): un'ARCHIVIAZIONE, la sola che «Restore» riapre.
        handledAction: "archive",
      })
      .where(and(eq(notifications.id, row.id), ne(notifications.status, "handled")))
      .returning({ id: notifications.id });
    if (updated.length === 0) return alreadyHandled(db, row.id);
    return {
      ok: true,
      action,
      kind: row.kind,
      notificationJobId: row.jobId,
      // Archiviazione personale: chiude SOLO la propria riga, mai le copie.
      changedNotificationIds: [row.id],
    };
  }

  // --- Azioni decisionali ---

  // Azione fuori dal catalogo del kind (`approve_plan` su un `job.failed`): non
  // è un permesso mancante, è una richiesta senza senso.
  if (!kindOffers(row.kind, action)) return { ok: false, error: "invalid_action" };
  // I permessi di chi agisce nel progetto DELLA CARD: le decisioni li
  // chiedono lì (`plans.approve` per il piano, `runs.start` per il rilancio).
  // Card vecchie senza `project_id`: il progetto è quello del ticket (R34).
  const permissions = await cardPermissionsOf(db, actor.id, {
    projectId: row.projectId,
    ticketId: row.ticketId,
  });
  if (
    !actorAllows(
      { kind: row.kind, requestedByUserId: row.requestedByUserId },
      action,
      { id: actor.id, permissions },
    )
  ) {
    return { ok: false, error: "forbidden" };
  }
  // Una decisione sul job ha bisogno di un ticket dietro: gli eventi d'istanza
  // (docs/monitor) non arrivano qui, ma una riga con `ticket_id` nullo sì.
  if (!row.ticketId) return { ok: false, error: "invalid_action" };

  // Già chiusa (da noi o da un collega): il messaggio giusto è "l'ha fatto X",
  // non "il piano non è più pendente". Va controllato PRIMA dello stato del job,
  // che dopo la decisione è per forza cambiato.
  if (row.status === "handled") return alreadyHandled(db, row.id);

  const jobStatus = await latestJobStatus(db, row.ticketId);
  if (!stateAllows(row.kind, action, jobStatus)) {
    return action === "relaunch"
      ? { ok: false, error: "job_in_flight", ...(jobStatus ? { jobStatus } : {}) }
      : { ok: false, error: "plan_not_pending" };
  }

  const outcome = await runDecision(db, row.ticketId, action, input);
  if (!outcome.ok) {
    // `plan_not_pending` può voler dire due cose: nessuno ha ancora deciso e il
    // job è semplicemente andato avanti, oppure qualcuno ha appena deciso da
    // un'altra superficie — la pagina ticket, un altro DM — e la propagazione di
    // `resolvePlan` ci ha già chiuso la riga. Si guarda la riga per rispondere
    // la verità.
    if (outcome.error === "plan_not_pending") {
      const handled = await handledByOf(db, row.id);
      if (handled) return { ok: false, error: "already_handled", handledBy: handled };
    }
    return outcome;
  }

  // Approve/reject: la chiusura delle copie e il rispecchiamento Slack li ha
  // già fatti `resolvePlan` — è lì che devono stare, perché li ottenga anche chi
  // decide dalla pagina ticket. Qui si riferiscono soltanto.
  // Relaunch: `startRun` NON propaga (non decide nulla, crea o riprende un run),
  // quindi la chiusura delle copie resta compito nostro.
  const changedNotificationIds =
    outcome.changedNotificationIds ??
    (await propagateDecision(db, {
      target: row.jobId ? { jobId: row.jobId, kind: row.kind } : { notificationId: row.id },
      actorId: actor.id,
    }));
  // Rete di sicurezza: `resolvePlan` chiude per (job risolto, kind), quindi una
  // riga senza `job_id` — anomala, ma il tipo la ammette — resterebbe aperta
  // sotto gli occhi di chi ha appena deciso. Nel caso normale la propria riga è
  // già nell'elenco e non si esegue nulla.
  if (!changedNotificationIds.includes(row.id)) {
    changedNotificationIds.push(
      ...(await propagateDecision(db, {
        target: { notificationId: row.id },
        actorId: actor.id,
      })),
    );
  }
  return {
    ok: true,
    action,
    kind: row.kind,
    notificationJobId: row.jobId,
    changedNotificationIds,
    jobId: outcome.jobId,
    ...(outcome.stoppedTicketId ? { stoppedTicketId: outcome.stoppedTicketId } : {}),
  };
}

/** Esegue l'azione decisionale sul servizio dei job e ne normalizza l'esito. */
async function runDecision(
  db: Db,
  ticketId: string,
  action: "approve_plan" | "reject_plan" | "relaunch",
  input: ExecuteActionInput,
): Promise<
  | {
      ok: true;
      jobId: string;
      /**
       * Righe già chiuse dal servizio dei job. Presente SOLO per approve/reject
       * (`resolvePlan` propaga); assente per il relaunch, che lascia la
       * propagazione al chiamante.
       */
      changedNotificationIds?: string[];
      /** Il rifiuto ha fermato il lavoro di questo ticket (vedi `stoppedTicketId` dell'esito). */
      stoppedTicketId?: string;
    }
  | { ok: false; error: ExecuteActionError; jobStatus?: string }
> {
  // I servizi dei job decidono sui permessi nel progetto del ticket.
  const actor = await projectActorForTicket(db, input.actor.id, ticketId);
  if (action === "relaunch") {
    const result = await startRun(db, {
      ticketId,
      actor,
      ...(input.publicUrl ? { publicUrl: input.publicUrl } : {}),
    });
    if (result.ok) return { ok: true, jobId: result.jobId };
    if (result.error === "needs_maintainer" || result.error === "forbidden") {
      return { ok: false, error: "forbidden" };
    }
    // Irraggiungibile: il relaunch dall'inbox non passa `resumeCorrectionJobId`
    // (è il «Riprendi» della riga del ciclo, G5). Se un giorno lo passasse, il
    // significato più vicino è «lo stato è cambiato sotto di te» → 409.
    if (result.error === "correction_not_held") return { ok: false, error: "job_in_flight" };
    // Un ticket review (la PR adottata): un fix non parte. Il significato più
    // vicino fra gli esiti dell'inbox è «non è un'azione che puoi fare qui».
    if (result.error === "review_ticket_not_runnable") return { ok: false, error: "forbidden" };
    // La correzione ferma di una PR adottata col branch protetto: non è
    // un'azione possibile, per nessuno, finché il branch resta protetto.
    if (result.error === "adopted_branch_protected") return { ok: false, error: "forbidden" };
    if (result.error === "colleague_analysis_only") return { ok: false, error: "forbidden" };
    if (result.error === "budget_exhausted") return { ok: false, error: "budget_exhausted" };
    // Sviluppo prodotti, fetta 2 (D5; review della #220, B7): una task bloccata non riparte finché il bloccante è
    // aperto: un 409 col suo codice, non un permesso che manca.
    if (result.error === "blocked_by_open") return { ok: false, error: "blocked_by_open" };
    return result.error === "ticket_not_found"
      ? { ok: false, error: "not_found" }
      : {
          ok: false,
          error: "job_in_flight",
          ...(result.jobStatus ? { jobStatus: result.jobStatus } : {}),
        };
  }

  const instructions = input.payload?.instructions?.trim();
  const result = await resolvePlan(db, {
    ticketId,
    actor,
    mode: action === "approve_plan" ? "execute" : "fix",
    ...(action === "reject_plan" && instructions ? { instructions } : {}),
  });
  if (result.ok) {
    // `resolvePlan` ha già chiuso le copie e accodato gli aggiornamenti Slack:
    // gli id risalgono al chiamante perché li riferisca, non perché li rifaccia.
    return {
      ok: true,
      jobId: result.jobId,
      changedNotificationIds: result.changedNotificationIds,
      ...(result.stopped ? { stoppedTicketId: ticketId } : {}),
    };
  }
  return {
    ok: false,
    // `plan_changed` non arriva da qui (l'inbox non manda il digest): per tipo, è un piano non più in attesa.
    error: result.error === "ticket_not_found" ? "not_found" : result.error === "plan_changed" ? "plan_not_pending" : result.error,
  };
}

/** Esito "già gestita", completo di chi l'ha gestita (se lo sappiamo). */
async function alreadyHandled(db: Db, notificationId: string): Promise<ExecuteActionResult> {
  const handledBy = await handledByOf(db, notificationId);
  return { ok: false, error: "already_handled", ...(handledBy ? { handledBy } : {}) };
}

/**
 * Chi ha chiuso la notifica, o `undefined` se non è chiusa (o l'ha chiusa il
 * sistema: `handled_by_user_id` è nullo quando a chiudere è stato un evento).
 */
async function handledByOf(db: Db, notificationId: string): Promise<HandledBy | undefined> {
  const [row] = await db
    .select({ id: users.id, email: users.email })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.handledByUserId))
    .where(and(eq(notifications.id, notificationId), eq(notifications.status, "handled")));
  return row ?? undefined;
}

/** Stato dell'ultimo job del ticket (per createdAt, id come spareggio). */
async function latestJobStatus(db: Db, ticketId: string): Promise<string | null> {
  const [row] = await db
    .select({ status: aiJobs.status })
    .from(aiJobs)
    .where(eq(aiJobs.ticketId, ticketId))
    .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id))
    .limit(1);
  return row?.status ?? null;
}

/** Una riga d'inbox pronta per la UI: testo già localizzato e azioni calcolate. */
export interface InboxItem extends ViaClaudeFields {
  id: string;
  kind: NotificationKind;
  status: InboxStatus;
  /**
   * Frase localizzata senza markup, dalla stessa fonte dei webhook. Se il
   * payload `event` è irrecuperabile ripiega sul `kind`: vedi {@link renderItem}.
   */
  text: string;
  /**
   * Dove porta l'azione `open`. ASSENTE se il payload non contiene un URL
   * utilizzabile: la UI mostra la card senza il link invece di portare l'utente
   * su `undefined`.
   */
  url?: string;
  actions: ActionId[];
  /**
   * La domanda dell'agente, sul solo kind `job.awaiting_input`: è ciò che
   * permette alla card di offrire i bottoni delle opzioni. ASSENTE se il
   * payload non la contiene in forma leggibile — vedi {@link renderItem}.
   */
  question?: InboxQuestion;
  /**
   * Riassunto "in breve" (fase 5): due o tre frasi non tecniche sui kind che ne
   * hanno uno — piano da approvare, PR aperta, review completata. NON viene dal
   * payload `event` ma dalle colonne (`ai_jobs.plan_summary`,
   * `pr_reviews.pr_summary`), caricate in batch per pagina: così una card
   * mostra il riassunto anche quando è arrivato DOPO la notifica. ASSENTE, mai
   * `null`, quando non c'è — vedi {@link summaryForItem}.
   */
  summary?: string;
  /**
   * L'esito della review sul solo kind `review.completed` (`null` altrove e su
   * un payload illeggibile): ciò da cui i client decidono il tono della card.
   * Derivato a lettura dall'evento — vedi {@link reviewOutcomeForItem}.
   */
  reviewOutcome: InboxReviewOutcome | null;
  /**
   * Il contorno del pulse (progetto, giorni di fermo, voci di backlog dietro le
   * opzioni), sul solo kind `project.pulse`. ASSENTE se il payload non lo porta
   * in forma leggibile, o se non è ALLINEATO alle opzioni — vedi
   * {@link readPulse}.
   */
  pulse?: InboxPulse;
  /**
   * Il contorno della proposta Google (mittente, oggetto, data, segnale, tipi
   * delle azioni), sul solo kind `google.proposal`. ASSENTE se il payload non
   * lo porta in forma leggibile, o se le azioni non sono ALLINEATE alle
   * opzioni — vedi {@link readGoogle}.
   */
  google?: InboxGoogle;
  projectId: string | null;
  ticketId: string | null;
  /** `<CODICE>-<number>` del ticket, derivato a lettura (integrazione area 2); null senza ticket. */
  taskCode: string | null;
  /** La task della card è stata eliminata (dalla lapide, a lettura). */
  objectGone: boolean;
  /** Area 8, F2: il motivo per cui l'avviso arriva a chi legge da obbligatorio (dalla SUA card), o null. */
  alertMandatory: string | null;
  /** Area 8, F4a/F4b: `monitor.*` e `server.diagnosis_ready`, il codice del server derivato a lettura (`serverCodesByNotification`), o null. */
  serverCode: string | null;
  /** Area 10, F5: chi ha annullato l'ingresso di una card `member.added` («Undone by»), derivato a lettura, o null. */
  undoneBy: { id: string; name: string } | null;
  /** Area 10, F5: i pezzi delle frasi di una card `member.added`, derivati a lettura (R-G5), o null. */
  memberAdded: {
    addedUserId: string;
    addedName: string | null;
    roleName: string | null;
    actorName: string | null;
    workspaceId: string | null;
    workspaceName: string | null;
    projectIds: string[];
  } | null;
  /** Area 4, Chat: solo `chat.mention` e `chat.question`, il messaggio come lo vede chi legge (`readChatMention`). */
  chat?: {
    channelId: string;
    channelName: string;
    messageId: string;
    threadRootId: string | null;
    authorId: string | null;
    authorName: string;
    excerpt: string;
    group: string | null;
  } | null;
  /** Area 7: solo `automation.*`, lo stato dell'esecuzione per chi legge (`automationCardsFor`). */
  automation?: InboxAutomation | null;
  /** Area 11, F2: solo `product_doc.*`, la pagina e il commento come li vede chi legge (`productDocCardsFor`). */
  productDoc?: ProductDocCard | null;
  /** Revisione del lotto 1 della parità MCP (I2): la richiesta di una card `decision.requested`, a lettura. */
  decisionRequest?: { decisionId: string; question: string; options: string[]; open: boolean } | null;
  jobId: string | null;
  createdAt: Date;
  readAt: Date | null;
  snoozedUntil: Date | null;
  handledAt: Date | null;
  handledBy: HandledBy | null;
}

export interface ListInboxInput {
  userId: string;
  /** Default `open`: l'inbox è la lista di ciò che resta da smaltire. */
  status?: InboxStatus;
  projectId?: string;
  /**
   * Filtra per TIPO di evento. Assente = tutti i kind (comportamento storico
   * della lista): serve a chi vuole un taglio solo dell'inbox, come le sole
   * proposte del pulse (`kind: "project.pulse"`). È un AND con gli altri
   * filtri, e non tocca l'ordinamento né il cursore — che scorre le sole righe
   * filtrate, perché la condizione entra nella STESSA query.
   */
  kind?: NotificationKind;
  limit?: number;
  /** Cursore keyset opaco restituito dalla pagina precedente. */
  cursor?: string;
  /** Lingua in cui rendere i testi (di norma `users.language` del destinatario). */
  lang: Language;
  /**
   * PUBLIC_URL, per i link che si DERIVANO a lettura invece di stare
   * nell'evento (`openUrl`: l'avviso di sicurezza). Assente = nessun link.
   */
  publicUrl?: string;
}

export interface ListInboxResult {
  items: InboxItem[];
  nextCursor: string | null;
  /**
   * Quante notifiche soddisfano i filtri, cursore ESCLUSO — vedi il docblock
   * di `inboxPageSchema.total`. Assente sui due ritorni anticipati (cursore
   * malformato, utente sparito), che non sono una pagina ma un non-risultato.
   */
  total?: number;
  /** Presente solo se il cursore ricevuto era malformato (→ 400 lato rotta). */
  invalidCursor?: true;
}

/** Quante notifiche per pagina se il chiamante non lo dice, e il tetto massimo. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/**
 * Pagina dell'inbox di un utente, dalla più recente.
 *
 * PRIMA della lettura riapre gli snooze scaduti (UPDATE lazy): non c'è un job
 * che li risveglia, quindi la sveglia è il primo che guarda l'inbox. È un
 * UPDATE mirato sull'utente e sull'indice `(user_id, status, created_at, id)`.
 *
 * Le azioni hanno bisogno dello stato dell'ultimo job di ogni ticket: si
 * risolve con UNA query sul batch di ticket della pagina (niente N+1), come per
 * gli utenti che hanno chiuso le notifiche.
 */
export async function listInbox(db: Db, input: ListInboxInput): Promise<ListInboxResult> {
  const { userId, lang } = input;
  const status = input.status ?? "open";
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);

  const cursor = input.cursor === undefined ? null : decodeCursor(input.cursor);
  if (input.cursor !== undefined && !cursor) {
    return { items: [], nextCursor: null, invalidCursor: true };
  }

  await reopenExpiredSnoozes(db, userId);
  // Registro, A11 r.1414 (revisione del lotto 2, M1): UNA numerazione dei segnaposto per pagina.
  // `hiddenFor` ne tiene una per oggetto «chi guarda»: lo stesso per tutta la pagina.
  let pageViewer: Promise<Pick<SessionUser, "id" | "instancePermissions">> | null = null;
  const viewerOfPage = () => (pageViewer ??= instancePermissionsOfUser(db, userId).then((instancePermissions) => ({ id: userId, instancePermissions })));

  const conditions = [
    eq(notifications.userId, userId),
    eq(notifications.status, status),
    // Revoca a lettura: le card di un progetto che non vede più non si
    // elencano né si contano (la riga resta com'è).
    notificationVisibleToRecipient(),
  ];
  if (input.projectId) conditions.push(eq(notifications.projectId, input.projectId));
  // Sulla COLONNA enum, non sul jsonb `event`: è il dato di cui ci si può
  // fidare (il payload storico può portare un `kind` diverso o non portarlo).
  if (input.kind) conditions.push(eq(notifications.kind, input.kind));

  // Le condizioni di FILTRO, senza il cursore: sono queste — e solo queste —
  // che determinano `total`. Vedi il gemello in `routes/tickets.ts`.
  const filterConditions = [...conditions];

  if (cursor) {
    conditions.push(
      sql`(${notifications.createdAt}, ${notifications.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
    );
  }

  const rows = await db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      status: notifications.status,
      event: notifications.event,
      projectId: notifications.projectId,
      ticketId: notifications.ticketId,
      jobId: notifications.jobId,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
      snoozedUntil: notifications.snoozedUntil,
      handledAt: notifications.handledAt,
      handledByUserId: notifications.handledByUserId,
      viaClaudeActionId: notifications.viaClaudeActionId,
      // `::text` preserva i microsecondi: il cursore deve poter puntare
      // esattamente alla riga letta.
      cursorTimestamp: sql<string>`${notifications.createdAt}::text`,
    })
    .from(notifications)
    .where(and(...conditions))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    // Una riga in più del limite: se arriva, esiste una pagina successiva.
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? encodeCursor({ createdAt: last.cursorTimestamp, id: last.id })
      : null;

  const [totalRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(...filterConditions));
  const total = totalRow?.count ?? 0;

  // I permessi del destinatario nei progetti della pagina decidono metà del
  // catalogo azioni: una query per pagina, non una per card.
  const permissionsByCard = await cardPermissions(
    db,
    userId,
    page.map((r) => ({ id: r.id, projectId: r.projectId, ticketId: r.ticketId })),
  );
  const { latestStatusByTicket, requesterByJob, planSummaryByJob } = await jobsOfTickets(
    db,
    page.map((r) => r.ticketId),
  );
  const prSummaryByTicketAndUrl = await prSummariesOfTickets(
    db,
    page.map((r) => r.ticketId),
  );
  const handledByUser = await usersById(
    db,
    page.map((r) => r.handledByUserId),
  );
  // «via Claude» (chat, fetta 3): derivato a lettura, UNA query per pagina.
  const via = await loadViaClaude(
    db,
    page.map((r) => r.viaClaudeActionId),
  );
  // Il codice della task (integrazione area 2): derivato a lettura, UNA query
  // per pagina, come `usersById`.
  const taskCodes = await taskCodesByTicket(
    db,
    page.map((r) => r.ticketId),
  );
  // Ritiro del web vecchio: i codici per il link della nuova app di ogni card
  // (progetto, task, repository, server), poche query per pagina.
  const linkContexts = await linkContextsFor(
    db,
    page.map((r) => ({ id: r.id, kind: r.kind, projectId: r.projectId, ticketId: r.ticketId, event: r.event })),
    { taskCodes },
  );
  // Le task ELIMINATE nominate dalle card («Elimina task»): dalla lapide, UNA
  // query per pagina. Il jsonb porta ancora l'id; la colonna è già nulla.
  const goneTickets = await deletedTicketIdsOf(
    db,
    page.flatMap((r) => {
      const id = (r.event as { ticketId?: unknown }).ticketId;
      return r.ticketId === null && typeof id === "string" ? [id] : [];
    }),
  );
  // L'estratto di un commento su una task seguita (integrazione area 2): MAI
  // dal jsonb (che porta solo `commentId`), dal commento — così un commento
  // eliminato non ha più testo nemmeno nell'inbox. UNA query per pagina.
  const commentsById = await commentsForActivity(
    db,
    page.flatMap((r) => {
      const id = r.kind === "ticket.activity" ? (r.event as { commentId?: unknown }).commentId : undefined;
      return typeof id === "string" ? [id] : [];
    }),
  );
  // Area 8, F4a: il codice del server delle card `monitor.*`.
  const serverCodes = await serverCodesByNotification(db, page);
  // Area 10, F5: «Undone by» delle card `member.added`, dal registro (UNA query per pagina).
  const undoneBy = await undoneByOfMemberAdded(db, userId, page.filter((r) => r.kind === "member.added"));
  const memberAdded = await memberAddedPartsOf(db, userId, page.filter((r) => r.kind === "member.added"));
  // Solo per le card di posta: le altre non hanno una riga `email_proposals` e
  // la mappa resta vuota per loro.
  const sourceProposalIds = await sourceProposalIdsByNotification(
    db,
    userId,
    page.filter((r) => r.kind === "google.proposal").map((r) => r.id),
  );
  // Revisione del lotto 6 della parità MCP (I1): l'id delle proposte condivise del calendario.
  const calendarProposalIds = await calendarProposalIdsByNotification(db, userId, page.filter((r) => r.kind === "google.proposal").map((r) => r.id));
  // Revisione del lotto 1 della parità MCP (I2): la richiesta di decisione delle card `decision.requested`, a lettura.
  const decisionRequestCards = await decisionRequestsOfCards(db, page.filter((r) => r.kind === "decision.requested"));
  // Rimandi, lotto 4 (§2): la card di chi decide una condivisa passata porta la
  // sua proposta, chi l'ha passata e se l'ha già decisa qualcuno (a lettura).
  const handedShared = await handedSharedProposalsOf(
    db,
    userId,
    page.filter((r) => r.kind === "google.proposal_handed").map((r) => r.id),
  );
  for (const [notificationId, proposalId] of handedShared) sourceProposalIds.set(notificationId, proposalId);
  // Le card delle proposte CONDIVISE (la classificazione nuova, anche passate):
  // hanno `source: "email"` come quelle di prima ma si decidono, dal loro
  // servizio (`executeAction` → `mail-proposals-decide.ts`). Non sono «posta di prima».
  const sharedCards = new Set([
    ...(await sharedRecipientCardIds(db, userId, page.filter((r) => r.kind === "google.proposal").map((r) => r.id))),
    ...handedShared.keys(),
  ]);
  const handedFacts = await handedFactsOf(db, [...new Set(handedShared.values())]);
  // Solo per le proposte GESTITE: su un'aperta non c'è niente di deciso.
  const decisionRows = await decisionRowsByNotification(
    db,
    userId,
    page.filter((r) => r.kind === "google.proposal" && r.status === "handled").map((r) => r.id),
  );
  // Fase permessi: quali proposte del proprietario sono state PASSATE al
  // progetto. Derivato dalle card `google.proposal_handed` della stessa riga,
  // mai scritto nell'evento: vale anche per una card passata dopo la publish.
  const handedProposalIds = await handedProposalIdsOf(
    db,
    page.filter((r) => r.kind === "google.proposal" && r.status === "handled").flatMap((r) => {
      const id = sourceProposalIds.get(r.id);
      return id ? [id] : [];
    }),
  );

  // Area 4, Chat: le card `chat.mention` e `chat.question` derivate a lettura (il messaggio
  // com'è adesso, per chi legge; null = eliminato o canale non più visibile).
  const chatCards = await chatMentionsFor(
    db,
    userId,
    page.filter((r) => r.kind === "chat.mention" || r.kind === "chat.question"),
  );

  // Area 11, F2: le card della doc di prodotto derivate a lettura (la pagina di adesso, per chi legge;
  // null = pagina o commento tolti, o Docs del progetto che chi legge non legge più).
  const isProductDocKind = (kind: string) => kind === "product_doc.mention" || kind === "product_doc.updated" || kind === "product_doc.question";
  const productDocCards = await productDocCardsFor(db, userId, page.filter((r) => isProductDocKind(r.kind)));
  // F5: le card di Claude (`updated`, `question`): quello che dicono, di adesso. Senza la revisione o la domanda: `objectGone`.
  for (const [id, claude] of await productClaudeCardsFor(db, userId, page.filter((r) => isProductDocKind(r.kind)))) {
    const card = productDocCards.get(id);
    if (!card) continue;
    // Una domanda apre la pagina sul suo filo: il commento-domanda (una radice).
    const question = claude?.question ? (page.find((r) => r.id === id)?.event as { questionId?: string } | undefined)?.questionId ?? null : null;
    productDocCards.set(id, claude ? { ...card, claude, ...(question ? { commentId: question, threadRootId: question } : {}) } : null);
  }

  // Registro, A11 r.1414: chi ha scritto un commento della doc e chi legge non conosce → segnaposto.
  // Il predicato solo se c'è un autore diverso da chi legge (le pagine senza card della doc non pagano niente).
  if ([...productDocCards.values()].some((c) => c?.authorId && c.authorId !== userId)) {
    const hidden = await hiddenFor(db, await viewerOfPage(), [...productDocCards.values()].map((c) => c?.authorId));
    for (const [id, card] of productDocCards) {
      if (card?.authorId) productDocCards.set(id, { ...card, authorId: hidden.person(card.authorId) });
    }
  }

  // Area 7: le card `automation.*` derivate a lettura (l'esecuzione com'è adesso, per chi legge).
  const automationCards = await automationCardsFor(db, userId, page.filter((r) => isAutomationKind(r.kind)));

  const items = page.map((r): InboxItem => {
    // La resa dal jsonb è l'unica parte che può esplodere: sta dentro il suo
    // recinto (vedi `renderItem`).
    const productDoc = isProductDocKind(r.kind) ? (productDocCards.get(r.id) ?? null) : null;
    const rendered = renderItem(
      // La frase con i dati di ADESSO (il codice, chi ha scritto se chi legge lo vede): mai dal jsonb.
      productDoc
        ? { ...r.event, pageCode: productDoc.pageCode, projectCode: productDoc.projectCode, ...(r.kind === "product_doc.mention" ? { authorName: productDoc.authorName ?? "" } : {}) }
        : withCommentExcerpt(r.event, commentsById),
      r.kind,
      lang,
      sourceProposalIds.get(r.id) ?? null,
      decisionRows.get(r.id),
      {
        permissions: permissionsByCard.get(r.id) ?? null,
        handed: handedProposalIds.has(sourceProposalIds.get(r.id) ?? ""),
      },
      input.publicUrl,
      // Ritiro del web vecchio: il link della card nella nuova app, derivato a lettura.
      linkContexts.get(r.id) ?? {},
    );
    const baseActions = actionsFor(
      {
        kind: r.kind,
        // Il richiedente è quello del job DELLA NOTIFICA (chi ha avviato il
        // run che ha posto la domanda), non quello dell'ultimo job del
        // ticket: è a lui che la domanda è rivolta.
        requestedByUserId: r.jobId ? (requesterByJob.get(r.jobId) ?? null) : null,
      },
      r.ticketId ? (latestStatusByTicket.get(r.ticketId) ?? null) : null,
      {
        id: userId,
        permissions: permissionsByCard.get(r.id) ?? null,
      },
    );
    // Una card della posta di PRIMA non si decide più (revisione della #164):
    // la lettura segue il cancello di `answerGoogleProposal`, con la stessa regola.
    // ⚠️ Solo le card della posta di PRIMA: una condivisa ha anche lei
    // `source: "email"`, e si decide (non è il caso di `answerGoogleProposal`,
    // che `executeAction` raggiunge solo DOPO il ramo delle condivise).
    const retired =
      (r.kind === "google.proposal" || r.kind === "google.proposal_handed") &&
      !sharedCards.has(r.id) &&
      retiredMailSource((r.event as { source?: unknown }).source);
    const actions: ActionId[] = retired ? baseActions.filter((a) => a !== "answer") : baseActions;
    const eventTicketId = (r.event as { ticketId?: unknown }).ticketId;
    const isChat = r.kind === "chat.mention" || r.kind === "chat.question";
    const chat = isChat ? (chatCards.get(r.id) ?? null) : null;
    const automation = isAutomationKind(r.kind) ? (automationCards.get(r.id) ?? null) : null;
    const objectGone =
      (r.ticketId === null && typeof eventTicketId === "string" && goneTickets.has(eventTicketId)) ||
      (isChat && chat === null) ||
      (isAutomationKind(r.kind) && automation === null) ||
      (isProductDocKind(r.kind) && productDoc === null);
    // Una task eliminata non si apre: niente link alla sua pagina.
    const { url: _url, ...withoutUrl } = rendered;
    void _url;
    return {
      id: r.id,
      kind: r.kind,
      status: r.status,
      ...(objectGone ? withoutUrl : rendered),
      // Area 11, F2: una pagina che chi legge non vede non dice né codice né chi ha scritto (R-G5).
      ...(objectGone && isProductDocKind(r.kind) ? { text: t(lang, "notify.productDocGone") } : {}),
      // Registro, A4 r.169: una card del gruppo dice quale, letto dal messaggio di adesso.
      ...(chat?.group
        ? { text: t(lang, chat.channelName === "" ? "notify.chatMention.group.dm" : "notify.chatMention.group", { author: chat.authorName, group: chat.group, channel: chat.channelName }) }
        : {}),
      objectGone,
      chat,
      ...(rendered.google && (handedShared.has(r.id) || calendarProposalIds.has(r.id))
        ? {
            google: {
              ...rendered.google,
              ...(handedShared.has(r.id) ? (handedFacts.get(handedShared.get(r.id)!) ?? { handedByUser: null, proposalDecided: false }) : {}),
              ...(calendarProposalIds.has(r.id) ? { calendarProposalId: calendarProposalIds.get(r.id)! } : {}),
            },
          }
        : {}),
      ...(isProductDocKind(r.kind) ? { productDoc } : {}),
      ...(isAutomationKind(r.kind) ? { automation } : {}),
      ...(r.kind === "decision.requested" ? { decisionRequest: decisionRequestCards.get(r.id) ?? null } : {}),
      // Il riassunto NON passa dal jsonb dell'evento: viene dalle colonne
      // (`ai_jobs.plan_summary`, `pr_reviews.pr_summary`) caricate in batch
      // sopra. Così una card mostra il riassunto anche quando è arrivato DOPO
      // la notifica — è il caso di `job.pr_opened`, pubblicata all'apertura
      // della PR, quando la review non è ancora girata.
      ...(() => {
        const summary = summaryForItem(r, r.event, planSummaryByJob, prSummaryByTicketAndUrl);
        return summary !== undefined ? { summary } : {};
      })(),
      // L'esito della review, per il TONO della card (F8 del ciclo di
      // correzione): derivato a lettura dall'evento, anche per le card vecchie.
      reviewOutcome: reviewOutcomeForItem(r.kind, r.event),
      // Area 8, F2: il motivo per cui l'avviso arriva a chi legge (scritto sulla SUA card).
      alertMandatory: typeof (r.event as { alertMandatory?: unknown }).alertMandatory === "string" ? (r.event as { alertMandatory: string }).alertMandatory : null,
      // Area 8, F4a: il codice del server, dalla riga del server (mai dal jsonb).
      serverCode: serverCodes.get(r.id) ?? null,
      undoneBy: undoneBy.get(r.id) ?? null,
      memberAdded: memberAdded.get(r.id) ?? null,
      // Le azioni NON passano dal jsonb: la chiave del catalogo è la colonna
      // enum `kind`, che il DB garantisce valida. Una card col testo degradato
      // resta quindi azionabile.
      actions,
      projectId: r.projectId,
      ticketId: r.ticketId,
      // Una task eliminata: il codice dalla lapide (in testo, senza link).
      taskCode: r.ticketId
        ? (taskCodes.get(r.ticketId) ?? null)
        : objectGone
          ? (goneTickets.get(eventTicketId as string) ?? null)
          : null,
      jobId: r.jobId,
      createdAt: r.createdAt,
      readAt: r.readAt,
      snoozedUntil: r.snoozedUntil,
      handledAt: r.handledAt,
      handledBy: (r.handledByUserId && handledByUser.get(r.handledByUserId)) || null,
      ...via(r.viaClaudeActionId),
    };
  });

  return { items: await withoutStrangers(db, userId, viewerOfPage, items, permissionsByCard), nextCursor, total };
}

/**
 * Registro, A11 r.1414: nelle card, chi legge non riceve l'id di chi non
 * conosce né di un progetto che non vede: per conto di chi ha agito Claude, chi
 * è entrato, chi ha annullato, chi ha gestito la card (anche l'email), e il
 * progetto di una card che non si apre più. Segnaposto `hidden-<n>` /
 * `hidden-project-<n>`, stabili nella pagina; nessuna query se la pagina non
 * ha niente da guardare.
 */
async function withoutStrangers(
  db: Db,
  userId: string,
  viewerOfPage: () => Promise<Pick<SessionUser, "id" | "instancePermissions">>,
  items: InboxItem[],
  permissionsByCard: ReadonlyMap<string, ReadonlySet<string> | null>,
): Promise<InboxItem[]> {
  const people = new Set<string>();
  for (const i of items) {
    for (const id of [i.viaClaudeRequesterId, i.memberAdded?.addedUserId, i.undoneBy?.id, i.handledBy?.id, i.google?.handedByUser?.id]) if (id && id !== userId) people.add(id);
  }
  // I progetti delle card senza permessi di chi legge (già letti per le azioni): fra questi,
  // un archiviato di cui è membro si legge ancora; gli altri non li vede.
  const unseen = [...new Set(items.flatMap((i) => (i.projectId && !permissionsByCard.get(i.id) ? [i.projectId] : [])))];
  const stillMember = new Set(
    unseen.length > 0
      ? // Membro esplicito o di workspace (0239).
        (
          await db
            .selectDistinct({ id: projectAccess.projectId })
            .from(projectAccess)
            .where(and(eq(projectAccess.userId, userId), inArray(projectAccess.projectId, unseen), projectAccessRowCounts))
        ).map((r) => r.id)
      : [],
  );
  const invisible = new Set(unseen.filter((p) => !stillMember.has(p)));
  if (people.size === 0 && invisible.size === 0) return items;
  const sees = (projectId: string) => !invisible.has(projectId);
  const hidden = await hiddenFor(db, await viewerOfPage(), people);
  // M2: il nome accanto a un id mascherato non esce nemmeno lui.
  return items.map((i) => ({
    ...i,
    viaClaudeRequesterId: hidden.person(i.viaClaudeRequesterId ?? null),
    memberAdded:
      i.memberAdded && !hidden.knows(i.memberAdded.addedUserId)
        ? { ...i.memberAdded, addedUserId: hidden.person(i.memberAdded.addedUserId), addedName: null }
        : i.memberAdded,
    undoneBy: i.undoneBy && !hidden.knows(i.undoneBy.id) ? { id: hidden.person(i.undoneBy.id), name: "" } : i.undoneBy,
    handledBy: i.handledBy && !hidden.knows(i.handledBy.id) ? { id: hidden.person(i.handledBy.id), email: "" } : i.handledBy,
    // Lotto 4 (§2): chi ha passato la proposta, se chi legge non lo conosce.
    ...(i.google?.handedByUser && !hidden.knows(i.google.handedByUser.id) ? { google: { ...i.google, handedByUser: { id: hidden.person(i.google.handedByUser.id), name: null } } } : {}),
    projectId: i.projectId ? hidden.project(i.projectId, sees(i.projectId)) : i.projectId,
  }));
}

/** Le task eliminate fra questi id, col loro codice (la lapide). UNA query. */
async function deletedTicketIdsOf(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: deletedTickets.id, number: deletedTickets.number, code: projects.code })
    .from(deletedTickets)
    .innerJoin(projects, eq(projects.id, deletedTickets.projectId))
    .where(inArray(deletedTickets.id, unique));
  return new Map(rows.map((r) => [r.id, `${r.code}-${r.number}`] as const));
}

/**
 * Estrae dal payload grezzo la DOMANDA A OPZIONI, per i soli kind che ne hanno
 * una ({@link KINDS_WITH_OPTIONS}). `undefined` quando il kind non ne prevede o
 * quando il jsonb non la regge più: è ciò che fa degradare la card a testo.
 *
 * Il PULSE non ha una riga `agent_questions` dietro, quindi nemmeno un
 * `questionId`: al suo posto va il `pulseId`, che è un uuid per-istanza del
 * ping. Non è un adattamento cosmetico — è la difesa contro la SCELTA STALE. Un
 * pulse nuovo sostituisce il precedente sullo stesso progetto, e le sue opzioni
 * sono proposte DIVERSE agli stessi indici: `QuestionPanel` si rimonta sul
 * `questionId` proprio per non lasciare selezionato l'indice scelto su un'altra
 * lista. Col `pulseId` lì dentro quella rimonta continua a scattare; lasciare il
 * campo vuoto la disattiverebbe esattamente dove serve.
 *
 * La mappatura sta QUI e non nell'evento: `renderItem` è già il posto dove un
 * payload per-kind diventa la forma comune che la card consuma, e duplicare il
 * `pulseId` in un secondo campo dell'evento lascerebbe due verità da tenere
 * allineate.
 */
const QUESTION_ID_FIELD: Partial<Record<NotificationKind, string>> = {
  // Il pulse non ha una riga `agent_questions`: la sua ancora è il `pulseId`.
  "project.pulse": "pulseId",
  // La proposta dalla posta nemmeno: la sua è il `proposalId`, che ha lo stesso
  // ruolo — identifica QUESTA proposta fra tutte le copie e fa rimontare il
  // pannello quando la proposta cambia sotto le stesse opzioni.
  "google.proposal": "proposalId",
  // La proposta passata ai decisori: stessa ancora (`email_proposals.id`).
  "google.proposal_handed": "proposalId",
};

function readQuestion(
  rawEvent: Record<string, unknown>,
  kind: NotificationKind,
): InboxQuestion | undefined {
  if (!KINDS_WITH_OPTIONS.has(kind)) return undefined;
  const idField = QUESTION_ID_FIELD[kind];
  const candidate = idField ? { ...rawEvent, questionId: rawEvent[idField] } : rawEvent;
  const parsed = inboxQuestionSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Estrae dal payload grezzo IL CONTORNO DEL PULSE — progetto, giorni di fermo e
 * voci di backlog dietro le opzioni — per il solo kind che ne ha uno.
 * `undefined` quando il kind non è il pulse, quando il jsonb non regge più la
 * validazione, o quando le proposte NON sono allineate alle opzioni.
 *
 * ⚠️ L'ALLINEAMENTO È IL PUNTO. L'indice che l'utente sceglie viaggia su
 * `question.options` (è la lista che le superfici disegnano) e agisce su
 * `proposals` (è la lista che `proceedWithProposal` indicizza per trovare la
 * voce da convertire). Le due liste nascono allineate in `buildPulseEvent`, ma
 * qui arrivano da un jsonb scritto mesi fa: se le lunghezze non coincidono, il
 * blocco viene OMESSO invece di accostare l'i-esima proposta all'i-esima
 * opzione. È la stessa disciplina del bail-out sugli indici di `QuestionPanel`:
 * meglio nessun contorno — la card resta scegliibile, e il servizio valida
 * comunque l'indice sulle proposte persistite — che un contorno che attribuisce
 * a una scelta la voce sbagliata.
 *
 * Prende la domanda GIÀ estratta (non la ri-legge): è l'unico modo perché il
 * confronto avvenga sulle opzioni che la card mostrerà davvero.
 */
function readPulse(
  rawEvent: Record<string, unknown>,
  kind: NotificationKind,
  question: InboxQuestion | undefined,
): InboxPulse | undefined {
  if (kind !== "project.pulse") return undefined;
  // Senza domanda leggibile non c'è nessuna lista di opzioni con cui allinearsi,
  // e la card non offre scelte: il contorno non avrebbe a cosa riferirsi.
  if (!question) return undefined;
  const parsed = inboxPulseSchema.safeParse(rawEvent);
  if (!parsed.success) return undefined;
  if (parsed.data.proposals.length !== question.options.length) return undefined;
  return parsed.data;
}

/**
 * Estrae dal payload grezzo IL CONTORNO DELLA PROPOSTA GOOGLE — mittente,
 * oggetto, data, segnale e il TIPO di ciascuna azione — per il solo kind che ne
 * ha uno. Gemella di {@link readPulse}, con la stessa disciplina e per la
 * stessa ragione.
 *
 * ⚠️ L'ALLINEAMENTO È IL PUNTO, e qui più che sul pulse. L'indice che l'utente
 * conferma viaggia su `question.options` (è la lista che la card disegna) e
 * agisce su `actions` (è la lista che il servizio indicizza per sapere COSA
 * eseguire). Le due nascono allineate in `buildProposalEvent`, ma qui arrivano
 * da un jsonb scritto chissà quando: se le lunghezze non coincidono il blocco
 * viene OMESSO, perché mostrare "commenta il ticket" sotto un'opzione che crea
 * una milestone è peggio che non mostrare niente. La card resta confermabile —
 * il servizio rivalida comunque l'indice sulle azioni persistite — e semplicemente
 * senza contorno.
 *
 * NON LANCIA MAI: `safeParse` su ogni pezzo, `undefined` a ogni dubbio. È il
 * requisito di tutto ciò che legge `notifications.event`, che è un jsonb senza
 * nessun CHECK sulla forma.
 */
function readGoogle(
  rawEvent: Record<string, unknown>,
  kind: NotificationKind,
  question: InboxQuestion | undefined,
  sourceProposalId: string | null,
  decisionRow: DecisionRow | undefined,
  viewer: GoogleViewer,
): InboxGoogle | undefined {
  if (kind !== "google.proposal" && kind !== "google.proposal_handed") return undefined;
  // Senza domanda leggibile non c'è nessuna lista di opzioni con cui
  // allinearsi, e la card non offre scelte: il contorno non avrebbe a cosa
  // riferirsi.
  if (!question) return undefined;
  const parsed = inboxGoogleSchema.safeParse(rawEvent);
  if (!parsed.success) return undefined;
  if (parsed.data.actions.length !== question.options.length) return undefined;
  // ⚠️ L'id della FONTE arriva da fuori — dal database, non dal jsonb — e
  // SOVRASCRIVE qualunque cosa il payload dicesse. Vedi il docblock del campo
  // in `@stubwise/shared`: derivarlo a lettura è ciò che lo fa funzionare
  // anche sulle card pubblicate mesi fa. Il `safeParse` qui sopra ha già
  // messo `null` di default, quindi questa riga è l'UNICA sorgente del valore.
  //
  // Stessa regola per `multiSelectIndices` («una mail, più azioni e più
  // progetti», 26 set 2026): quali opzioni si sommano lo dicono le `actions`,
  // con la STESSA funzione che il server usa per accettare la risposta
  // (`multiSelectableIndices`), e scavalca qualunque valore stesse nel jsonb.
  return {
    ...parsed.data,
    sourceProposalId,
    multiSelectIndices: multiSelectableIndices(parsed.data.source, parsed.data.actions),
    // «Una proposta decisa mostra la decisione» (27 set 2026): stessa regola,
    // dall'esito in colonna — sovrascrive qualunque cosa il jsonb dicesse.
    decision: decisionRow ? decisionFrom(decisionRow, question.options) : null,
    // Fase permessi: le opzioni che CHI GUARDA non può confermare, coi suoi
    // permessi di ora nel progetto della card — la stessa mappa con cui il
    // servizio risponde 403 (`permissionForProposalAction`). Il client la
    // legge e non deduce la regola.
    //
    // Un'opzione «Passa al progetto» scritta nell'evento da una versione
    // precedente è sempre spenta: il gesto è l'AZIONE derivata
    // `hand_to_project` (ruling R36), che la scavalca.
    blockedIndices: parsed.data.actions.flatMap((action, index) =>
      action.type === "hand_to_project" || permissionBlocked(action, viewer.permissions) ? [index] : [],
    ),
    handed: kind === "google.proposal" && viewer.handed,
  };
}

/** L'azione chiede un permesso che chi guarda non ha nel progetto della card. */
function permissionBlocked(
  action: { type: string },
  permissions: ReadonlySet<ProjectPermission> | null,
): boolean {
  const permission = permissionForProposalAction(action.type);
  return permission !== null && !(permissions?.has(permission) ?? false);
}

/** Chi guarda la card di posta: i suoi permessi nel progetto e se l'ha passata. */
interface GoogleViewer {
  permissions: ReadonlySet<ProjectPermission> | null;
  /** Solo sulla card del proprietario: esiste una card passata per la stessa riga. */
  handed: boolean;
}

/**
 * Gli `email_proposals.id` (fra quelli dati) per cui esiste una card
 * `google.proposal_handed`: la proposta è stata passata al progetto. UNA
 * query per pagina, sull'indice di `event->>'proposalId'`.
 */
async function handedProposalIdsOf(db: Db, proposalIds: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(proposalIds)];
  if (unique.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ proposalId: sql<string>`${notifications.event}->>'proposalId'` })
    .from(notifications)
    .where(
      and(
        eq(notifications.kind, "google.proposal_handed"),
        inArray(sql`${notifications.event}->>'proposalId'`, unique),
      ),
    );
  return new Set(rows.map((row) => row.proposalId));
}

/** L'esito della riga che possiede una proposta, come lo legge {@link decisionRowsByNotification}. */
interface DecisionRow {
  status: string;
  outcome: Record<string, unknown> | null;
  error: string | null;
}

/**
 * Compone la DECISIONE di una proposta gestita dal suo esito in colonna.
 *
 * Le etichette si prendono dalle `options` dell'evento per indice: l'evento è
 * persistito e immutabile, quindi `chosenIndices` punta sempre alla stessa
 * etichetta. Un indice che non cade dentro le opzioni viene SCARTATO, non
 * tradotto in un'etichetta inventata. Senza `chosenIndices` — le proposte
 * decise prima del 27 set 2026 — `chosen` resta vuoto e lo stato c'è lo
 * stesso: i client mostrano solo chi e quando.
 *
 * Uno stato che non è una decisione (una riga tornata in coda, uno
 * smistamento riattribuito) dà `null`: non c'è niente da dire.
 */
function decisionFrom(row: DecisionRow, options: readonly { label: string }[]): InboxGoogleDecision | null {
  if (row.status !== "actioned" && row.status !== "ignored" && row.status !== "failed") return null;
  const raw = row.outcome?.chosenIndices;
  const chosen = Array.isArray(raw)
    ? raw.flatMap((index: unknown) =>
        typeof index === "number" && Number.isInteger(index) && index >= 0 && index < options.length
          ? [options[index]!.label]
          : [],
      )
    : [];
  // L'errore sta in colonna per la posta e nell'esito per il calendario, che
  // una colonna `error` non ce l'ha.
  const outcomeError = typeof row.outcome?.error === "string" ? row.outcome.error : null;
  return {
    status: row.status,
    chosen,
    error: row.status === "failed" ? (row.error ?? outcomeError) : null,
  };
}

/**
 * RECINTO attorno alla resa del singolo item.
 *
 * `notifications.event` è un jsonb scritto da chi ha pubblicato l'evento, anche
 * mesi fa e da una versione precedente del codice: il cast a `NotificationEvent`
 * è una promessa che il DB non fa rispettare (nessun CHECK sulla forma del
 * payload). Un `kind` che non esiste più, un campo url sparito, un `limitUsd`
 * arrivato come stringa fanno lanciare `formatNotificationText`/`openUrl` — e
 * senza recinto UNA riga marcia manderebbe in 500 la lista INTERA, cioè
 * l'inbox dell'utente diventerebbe inaccessibile finché qualcuno non va a
 * pulire il DB a mano.
 *
 * Qui la riga degrada e basta: `text` ripiega sul `kind` (la colonna enum, di
 * cui ci si può fidare) e `url` viene omesso. La card resta visibile e — visto
 * che le azioni si calcolano dalla colonna, non dal jsonb — resta anche
 * azionabile: si può approvare un piano di cui non sappiamo più scrivere il
 * titolo.
 *
 * Non è solo un try/catch: un payload malformato può anche NON lanciare e
 * restituire `undefined` (`openUrl` su un kind sconosciuto esce dallo switch),
 * quindi l'esito viene comunque validato prima di uscire.
 *
 * Stesso recinto per la DOMANDA A OPZIONI ({@link readQuestion}): si estrae dal
 * payload con un `safeParse`, quindi una riga con opzioni malformate perde i
 * bottoni ma resta una card leggibile — e nel caso della domanda dell'agente
 * resta comunque rispondibile dalla pagina ticket, che la legge da
 * `agent_questions`.
 */
function renderItem(
  rawEvent: Record<string, unknown>,
  kind: NotificationKind,
  lang: Language,
  sourceProposalId: string | null,
  decisionRow?: DecisionRow,
  viewer: GoogleViewer = { permissions: null, handed: false },
  publicUrl?: string,
  linkContext: CardLinkContext = {},
): { text: string; url?: string; question?: InboxQuestion; pulse?: InboxPulse; google?: InboxGoogle } {
  const question = readQuestion(rawEvent, kind);
  const pulse = readPulse(rawEvent, kind, question);
  const google = readGoogle(rawEvent, kind, question, sourceProposalId, decisionRow, viewer);
  // I blocchi opzionali della card, insieme: degradano tutti ad assenti e
  // nessuno di loro deve poter far saltare la resa del testo.
  const optionsPart = {
    ...(question ? { question } : {}),
    ...(pulse ? { pulse } : {}),
    ...(google ? { google } : {}),
  };
  try {
    const event = rawEvent as unknown as NotificationEvent;
    const text = formatNotificationText(event, lang);
    const url: unknown = openUrl(event, publicUrl, linkContext);
    return {
      text: typeof text === "string" && text.trim() !== "" ? text : kind,
      ...(typeof url === "string" && url !== "" ? { url } : {}),
      ...optionsPart,
    };
  } catch {
    return { text: kind, ...optionsPart };
  }
}

/**
 * Riporta a `open` gli snooze scaduti dell'utente. Idempotente e limitato alla
 * sua inbox: due richieste concorrenti fanno la stessa cosa, la seconda su zero
 * righe. `snoozed_until` va azzerato (fuori dallo stato `snoozed` non
 * significherebbe più nulla, e la scadenza vecchia confonderebbe la UI).
 */
async function reopenExpiredSnoozes(db: Db, userId: string): Promise<void> {
  await db
    .update(notifications)
    .set({ status: "open", snoozedUntil: null })
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.status, "snoozed"),
        sql`${notifications.snoozedUntil} <= now()`,
      ),
    );
}

/**
 * I job dei ticket del batch, in UNA query, nei due tagli che servono al
 * catalogo delle azioni:
 *
 *  - `latestStatusByTicket` — lo stato dell'ULTIMO job del ticket, che decide
 *    quali azioni lo stato ammette (`stateAllows`);
 *  - `requesterByJob` — il richiedente di CIASCUN job, che decide chi può
 *    rispondere alla domanda posta da quel job (`actorAllows` su `answer`).
 *
 * Due mappe da una sola query, e non due query: il job di una notifica è per
 * forza uno dei job del suo ticket, quindi le righe lette qui li contengono già
 * tutti. I job di un ticket sono pochissimi (il rilancio RIUSA la riga esistente
 * invece di accodarne una nuova), quindi si leggono ordinati e si tiene il primo
 * per ticket invece di pagare una `distinct on` per pagina.
 */
async function jobsOfTickets(
  db: Db,
  ticketIds: (string | null)[],
): Promise<{
  latestStatusByTicket: Map<string, string>;
  requesterByJob: Map<string, string | null>;
  planSummaryByJob: Map<string, string>;
}> {
  const ids = [...new Set(ticketIds.filter((id): id is string => id !== null))];
  const latestStatusByTicket = new Map<string, string>();
  const requesterByJob = new Map<string, string | null>();
  // Riassunto "in breve" del piano, per ID DI JOB e non per ticket: la card di
  // `job.plan_review` deve mostrare il piano del job della NOTIFICA, non
  // dell'ultimo job del ticket. Un replan crea una notifica nuova con un job
  // nuovo, e la card vecchia deve continuare a descrivere la sua decisione.
  const planSummaryByJob = new Map<string, string>();
  if (ids.length === 0) return { latestStatusByTicket, requesterByJob, planSummaryByJob };
  const rows = await db
    .select({
      id: aiJobs.id,
      ticketId: aiJobs.ticketId,
      status: aiJobs.status,
      requestedByUserId: aiJobs.requestedByUserId,
      planSummary: aiJobs.planSummary,
    })
    .from(aiJobs)
    .where(inArray(aiJobs.ticketId, ids))
    .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id));
  for (const row of rows) {
    if (!latestStatusByTicket.has(row.ticketId)) latestStatusByTicket.set(row.ticketId, row.status);
    requesterByJob.set(row.id, row.requestedByUserId);
    if (row.planSummary !== null) planSummaryByJob.set(row.id, row.planSummary);
  }
  return { latestStatusByTicket, requesterByJob, planSummaryByJob };
}

/**
 * Riassunti "in breve" delle PR revisionate dei ticket della pagina, in UNA
 * query: chiave `<ticketId>|<prUrl>`, perché un ticket può avere più PR (fix
 * multi-repo) e la card deve prendere quella del proprio evento.
 *
 * Solo righe con un riassunto: una review senza `pr_summary` non deve occupare
 * la chiave e far credere che il riassunto sia vuoto. A parità di chiave vince
 * la più recente (la review si rifà ad ogni push sulla PR).
 */
async function prSummariesOfTickets(
  db: Db,
  ticketIds: (string | null)[],
): Promise<Map<string, string>> {
  const ids = [...new Set(ticketIds.filter((id): id is string => id !== null))];
  const byTicketAndUrl = new Map<string, string>();
  if (ids.length === 0) return byTicketAndUrl;
  const rows = await db
    .select({
      ticketId: prReviews.ticketId,
      prUrl: prReviews.prUrl,
      prSummary: prReviews.prSummary,
    })
    .from(prReviews)
    .where(and(inArray(prReviews.ticketId, ids), isNotNull(prReviews.prSummary)))
    .orderBy(desc(prReviews.createdAt), desc(prReviews.id));
  for (const row of rows) {
    if (row.ticketId === null || row.prSummary === null) continue;
    const key = `${row.ticketId}|${row.prUrl}`;
    if (!byTicketAndUrl.has(key)) byTicketAndUrl.set(key, row.prSummary);
  }
  return byTicketAndUrl;
}

/** I kind la cui card porta il riassunto della PR (e non quello del piano). */
const PR_SUMMARY_KINDS = new Set<NotificationKind>(["job.pr_opened", "review.completed"]);

/**
 * Riassunto "in breve" da mostrare su UNA card, dalle mappe già caricate per la
 * pagina. `undefined` quando il kind non ne ha uno, quando il riassunto non è
 * stato generato o quando l'evento non porta un `prUrl` leggibile: la card si
 * mostra senza, mai con un `null` da interpretare.
 */
function summaryForItem(
  row: { kind: NotificationKind; jobId: string | null; ticketId: string | null },
  rawEvent: Record<string, unknown>,
  planSummaryByJob: Map<string, string>,
  prSummaryByTicketAndUrl: Map<string, string>,
): string | undefined {
  if (row.kind === "job.plan_review") {
    return row.jobId ? planSummaryByJob.get(row.jobId) : undefined;
  }
  if (!PR_SUMMARY_KINDS.has(row.kind) || row.ticketId === null) return undefined;
  // Review FALLITA dentro una serie automatica (C10b del ciclo di correzione,
  // `isReviewFailedEvent`: verdetto nullo o `stoppedReason: "review_failed"`):
  // non ha prodotto nessun riassunto. Quello che la mappa troverebbe è il
  // riassunto di una review PRECEDENTE della stessa PR (per esempio «la review
  // approva»): mostrarlo sotto «la review non è riuscita» lo contraddirebbe.
  // Il predicato è lo stesso che sceglie la frase: le due cose non divergono.
  if (row.kind === "review.completed" && isReviewFailedEvent({ ...rawEvent, kind: row.kind } as unknown as NotificationEvent)) {
    return undefined;
  }
  const prUrl = rawEvent.prUrl;
  if (typeof prUrl !== "string" || prUrl === "") return undefined;
  return prSummaryByTicketAndUrl.get(`${row.ticketId}|${prUrl}`);
}

/**
 * `InboxItem.reviewOutcome`: l'esito di una `review.completed`, `null` per ogni
 * altro kind. Il kind è la COLONNA (il DB lo garantisce valido), non quello del
 * jsonb — come in {@link summaryForItem}. Il predicato è quello della frase
 * (`reviewOutcomeOf`, che usa `isReviewFailedEvent`), quindi sugli eventi
 * reali tono e testo dicono la stessa cosa. Su un jsonb anomalo (un `verdict`
 * illeggibile) la frase ripiega su «modifiche richieste» mentre l'esito è
 * `null`, cioè il tono di prima: divergenza accettata, mai un tono più
 * allarmante del testo. Recintato come `renderItem`: un jsonb anomalo non deve
 * far saltare la pagina.
 */
function reviewOutcomeForItem(kind: NotificationKind, rawEvent: Record<string, unknown>): InboxReviewOutcome | null {
  if (kind !== "review.completed") return null;
  try {
    return reviewOutcomeOf({ ...rawEvent, kind } as unknown as NotificationEvent);
  } catch {
    return null;
  }
}

/**
 * Notifica → `email_proposals.id` della riga che la possiede, per il batch, in
 * UNA query (stessa forma di {@link usersById}: l'inbox non fa una query per
 * card).
 *
 * È la derivazione a lettura di `InboxGoogle.sourceProposalId` — il perché sta
 * nel docblock di quel campo in `@stubwise/shared`, e in breve: scriverlo nel
 * jsonb alla publish lo darebbe solo alle card future.
 *
 * ⚠️ **Il filtro su `google_accounts.user_id` è difesa in profondità, e va
 * tenuto.** A rigore è ridondante — `listInbox` seleziona già le sole notifiche
 * di `userId`, quindi una card di un altro non arriva qui — ma è proprio il
 * controllo che questo batch potrebbe far saltare: se un domani questa
 * derivazione venisse riusata da un percorso che NON ha già ristretto le
 * notifiche, senza il join l'id di un messaggio altrui uscirebbe. Il testo di
 * un'email è privato del proprietario della casella (audience
 * `mailbox_owner`), e lì nessun ruolo scavalca — nemmeno un admin. C'è un test
 * negativo che lo presidia.
 *
 * Le notifiche senza riga corrispondente — calendario, smistamento, card
 * pubblicate quando la tabella non esisteva — semplicemente non compaiono
 * nella mappa, e il chiamante legge `null`.
 */
/**
 * Area 10, F5 (richiesta di 94): i pezzi delle frasi di una card
 * `member.added`, per chi legge. Le persone coi nomi di adesso, solo se chi
 * legge le vede (R-G5, la regola di `GET /api/people`); il ruolo col nome di
 * adesso dal `roleId` dell'evento (null se non c'è più; una card senza
 * `roleId` tiene il nome scritto). Tre query per pagina al più.
 */
async function memberAddedPartsOf(
  db: Db,
  viewerId: string,
  rows: { id: string; event: unknown }[],
): Promise<Map<string, NonNullable<InboxItem["memberAdded"]>>> {
  type Ev = { addedUserId?: unknown; actorUserId?: unknown; roleId?: unknown; roleName?: unknown; workspaceId?: unknown };
  const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
  const evs = rows.flatMap((r) => {
    const e = (r.event ?? {}) as Ev;
    return isId(e.addedUserId) ? [{ id: r.id, e, added: e.addedUserId }] : [];
  });
  if (evs.length === 0) return new Map();
  const personIds = [...new Set(evs.flatMap(({ e, added }) => [added, ...(isId(e.actorUserId) ? [e.actorUserId] : [])]))];
  const roleIds = [...new Set(evs.flatMap(({ e }) => (isId(e.roleId) ? [e.roleId] : [])))];
  const visible = await visiblePersonIds(db, { id: viewerId, instancePermissions: await instancePermissionsOfUser(db, viewerId) });
  const sees = (id: string) => visible === "all" || visible.includes(id);
  const names = new Map(
    (await db.select({ id: users.id, email: users.email, displayName: users.displayName }).from(users).where(inArray(users.id, personIds))).map((u) => [u.id, personName(u)]),
  );
  const roleNames = new Map(
    roleIds.length > 0 ? (await db.select({ id: roles.id, name: roles.name }).from(roles).where(inArray(roles.id, roleIds))).map((r) => [r.id, r.name]) : [],
  );
  const nameOf = (id: unknown) => (isId(id) && sees(id) ? (names.get(id) ?? null) : null);
  // Workspace (lotto 3): il nome di ADESSO e i suoi progetti che chi legge vede.
  const workspaceIds = [...new Set(evs.flatMap(({ e }) => (isId(e.workspaceId) ? [e.workspaceId] : [])))];
  const wsNames = new Map(
    workspaceIds.length > 0 ? (await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, workspaceIds))).map((w) => [w.id, w.name]) : [],
  );
  const wsProjects = workspaceIds.length > 0 ? await db.select({ workspaceId: workspaceProjects.workspaceId, projectId: workspaceProjects.projectId }).from(workspaceProjects).where(inArray(workspaceProjects.workspaceId, workspaceIds)) : [];
  const seenProjects = workspaceIds.length > 0 ? await visibleProjectIds(db, { id: viewerId, instancePermissions: await instancePermissionsOfUser(db, viewerId) }) : [];
  return new Map(
    evs.map(({ id, e, added }) => {
      const wsId = isId(e.workspaceId) && wsNames.has(e.workspaceId) ? e.workspaceId : null;
      return [
        id,
        {
          addedUserId: added,
          addedName: nameOf(added),
          roleName: isId(e.roleId) ? (roleNames.get(e.roleId) ?? null) : typeof e.roleName === "string" ? e.roleName : null,
          actorName: nameOf(e.actorUserId),
          workspaceId: wsId,
          workspaceName: wsId ? (wsNames.get(wsId) ?? null) : null,
          projectIds: wsId ? wsProjects.filter((p) => p.workspaceId === wsId && scopeIncludes(seenProjects, p.projectId)).map((p) => p.projectId) : [],
        },
      ];
    }),
  );
}

/**
 * Area 10, F5 (D-11 = b): chi ha ANNULLATO l'ingresso di una card
 * `member.added`. Dalla voce d'ingresso (`changeLogEntryId`, scritto alla
 * publish) alla sua azione di Claude (`via_claude_action_id`), e da lì alla
 * voce che annulla quell'azione (`undo_of_action_id`): il suo autore. Una card
 * vecchia senza `changeLogEntryId`, un ingresso fatto a mano o tolto a mano:
 * nessun «Undone by». Due query per pagina, mai una per card.
 */
async function undoneByOfMemberAdded(db: Db, viewerId: string, rows: { id: string; event: unknown }[]): Promise<Map<string, { id: string; name: string }>> {
  const entryOf = new Map<string, string>();
  for (const r of rows) {
    const id = (r.event as { changeLogEntryId?: unknown } | null)?.changeLogEntryId;
    if (typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) entryOf.set(r.id, id);
  }
  if (entryOf.size === 0) return new Map();
  const entries = await db
    .select({ id: changeLog.id, actionId: changeLog.viaClaudeActionId })
    .from(changeLog)
    .where(inArray(changeLog.id, [...new Set(entryOf.values())]));
  const actionOf = new Map(entries.flatMap((e) => (e.actionId ? [[e.id, e.actionId] as const] : [])));
  if (actionOf.size === 0) return new Map();
  const undos = await db
    .select({ undoOf: changeLog.undoOfActionId, by: changeLog.actorUserId, email: users.email, displayName: users.displayName })
    .from(changeLog)
    .leftJoin(users, eq(users.id, changeLog.actorUserId))
    .where(inArray(changeLog.undoOfActionId, [...new Set(actionOf.values())]));
  const byAction = new Map(undos.flatMap((u) => (u.undoOf && u.by && u.email ? [[u.undoOf, { id: u.by, name: personName({ email: u.email, displayName: u.displayName }) }] as const] : [])));
  // Review di F3–F8 (M3): R-G5, come `memberAdded`. Chi ha annullato e chi
  // guarda non si vedono: niente «Undone by» (il nome è la sola cosa da dire).
  const visible = await visiblePersonIds(db, { id: viewerId, instancePermissions: await instancePermissionsOfUser(db, viewerId) });
  const sees = (id: string) => visible === "all" || visible.includes(id);
  const out = new Map<string, { id: string; name: string }>();
  for (const [cardId, entryId] of entryOf) {
    const action = actionOf.get(entryId);
    const who = action ? byAction.get(action) : undefined;
    if (who && sees(who.id)) out.set(cardId, who);
  }
  return out;
}

/**
 * Area 8, F4a: il codice `SRV-<n>` del server di ogni card `monitor.*`, dal
 * `serverId` dell'evento (o, per le card di prima, dal suo id nel link del web
 * vecchio `…/monitor/servers/<id>`), in UNA query per pagina. Un server tolto non c'è: nessuna voce.
 */
async function serverCodesByNotification(
  db: Db,
  rows: readonly { id: string; kind: string; event: unknown; ticketId: string | null }[],
): Promise<Map<string, string>> {
  const idByCard = new Map<string, string>();
  // Area 8, F4b: la card della diagnosi, dal suo ticket (server_fixes), mai dall'evento.
  const diagnosis = rows.filter((r) => r.kind === "server.diagnosis_ready" && r.ticketId !== null);
  if (diagnosis.length > 0) {
    const fixes = await db
      .select({ taskId: serverFixes.taskId, serverId: serverFixes.serverId })
      .from(serverFixes)
      .where(inArray(serverFixes.taskId, [...new Set(diagnosis.map((r) => r.ticketId!))]));
    const serverByTask = new Map(fixes.map((f) => [f.taskId, f.serverId]));
    for (const r of diagnosis) {
      const serverId = serverByTask.get(r.ticketId!);
      if (serverId) idByCard.set(r.id, serverId);
    }
  }
  for (const r of rows) {
    if (r.kind !== "monitor.alert" && r.kind !== "monitor.recovered") continue;
    // Ritiro del web vecchio: `serverId` nell'evento (le card nuove, il cui
    // link è quello della nuova app); l'id nel link del web vecchio per quelle
    // di prima.
    const serverId = (r.event as { serverId?: unknown }).serverId;
    if (typeof serverId === "string") {
      idByCard.set(r.id, serverId.toLowerCase());
      continue;
    }
    const url = (r.event as { url?: unknown }).url;
    const m = typeof url === "string" ? /\/monitor\/servers\/([0-9a-f-]{36})(?:[/?#]|$)/i.exec(url) : null;
    if (m) idByCard.set(r.id, m[1]!.toLowerCase());
  }
  const out = new Map<string, string>();
  if (idByCard.size === 0) return out;
  const found = await db
    .select({ id: servers.id, number: servers.number })
    .from(servers)
    .where(inArray(servers.id, [...new Set(idByCard.values())]));
  const numberById = new Map(found.map((s) => [s.id, s.number]));
  for (const [cardId, serverId] of idByCard) {
    const n = numberById.get(serverId);
    if (n !== undefined) out.set(cardId, `SRV-${n}`);
  }
  return out;
}

/**
 * Rimandi, lotto 4 (§2): di una proposta condivisa passata, chi l'ha passata
 * (nome vero: lo maschera `withoutStrangers`) e se non è più aperta. UNA query
 * per pagina.
 */
async function handedFactsOf(db: Db, proposalIds: readonly string[]): Promise<Map<string, { handedByUser: { id: string; name: string | null } | null; proposalDecided: boolean }>> {
  const out = new Map<string, { handedByUser: { id: string; name: string | null } | null; proposalDecided: boolean }>();
  if (proposalIds.length === 0) return out;
  const rows = await db
    .select({ id: emailProposals.id, status: emailProposals.status, handedById: emailProposals.handedByUserId, displayName: users.displayName, email: users.email })
    .from(emailProposals)
    .leftJoin(users, eq(users.id, emailProposals.handedByUserId))
    .where(inArray(emailProposals.id, [...proposalIds]));
  for (const r of rows) {
    out.set(r.id, {
      handedByUser: r.handedById ? { id: r.handedById, name: r.displayName ?? r.email?.split("@")[0] ?? null } : null,
      proposalDecided: r.status !== "classified" && r.status !== "proposed",
    });
  }
  return out;
}

/**
 * La richiesta di decisione di ciascuna card `decision.requested` della
 * pagina, com'è ADESSO: UNA query. L'id viene dall'evento (scritto alla
 * publish), il resto dalla riga.
 */
async function decisionRequestsOfCards(
  db: Db,
  rows: readonly { id: string; event: unknown }[],
): Promise<Map<string, { decisionId: string; question: string; options: string[]; open: boolean; automation: DecisionAutomation | null }>> {
  const out = new Map<string, { decisionId: string; question: string; options: string[]; open: boolean; automation: DecisionAutomation | null }>();
  const byDecision = new Map<string, string[]>();
  for (const r of rows) {
    const id = (r.event as { decisionId?: unknown }).decisionId;
    if (typeof id === "string" && z.uuid().safeParse(id).success) byDecision.set(id, [...(byDecision.get(id) ?? []), r.id]);
  }
  if (byDecision.size === 0) return out;
  const found = await db
    .select({ id: decisionRequests.id, question: decisionRequests.question, options: decisionRequests.options, answeredAt: decisionRequests.answeredAt, withdrawnAt: decisionRequests.withdrawnAt, automationRunId: decisionRequests.automationRunId })
    .from(decisionRequests)
    .where(inArray(decisionRequests.id, [...byDecision.keys()]));
  // Sviluppo prodotti, fetta 4.2 (D10): «chiesta dall'automazione …», a lettura (anche le card di prima).
  const origins = await automationOriginsOf(db, found.map((d) => d.automationRunId));
  for (const d of found) {
    for (const cardId of byDecision.get(d.id) ?? []) {
      out.set(cardId, {
        decisionId: d.id,
        question: d.question,
        options: d.options,
        open: d.answeredAt === null && d.withdrawnAt === null,
        automation: d.automationRunId ? (origins.get(d.automationRunId) ?? null) : null,
      });
    }
  }
  return out;
}

/** Fra le card date, quelle di chi è DESTINATARIO di una proposta condivisa (UNA query per pagina). */
async function sharedRecipientCardIds(db: Db, userId: string, notificationIds: string[]): Promise<string[]> {
  if (notificationIds.length === 0) return [];
  const rows = await db
    .select({ notificationId: emailProposalRecipients.notificationId })
    .from(emailProposalRecipients)
    .where(and(inArray(emailProposalRecipients.notificationId, notificationIds), eq(emailProposalRecipients.userId, userId)));
  return rows.flatMap((r) => (r.notificationId ? [r.notificationId] : []));
}

async function sourceProposalIdsByNotification(
  db: Db,
  userId: string,
  notificationIds: string[],
): Promise<Map<string, string>> {
  const byNotification = new Map<string, string>();
  if (notificationIds.length === 0) return byNotification;
  const rows = await db
    .select({
      notificationId: emailProposals.proposalNotificationId,
      proposalId: emailProposals.id,
    })
    .from(emailProposals)
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .where(
      and(
        inArray(emailProposals.proposalNotificationId, notificationIds),
        eq(googleAccounts.userId, userId),
      ),
    );
  for (const row of rows) {
    if (row.notificationId !== null) byNotification.set(row.notificationId, row.proposalId);
  }
  // Area 6, F2: le proposte CONDIVISE hanno una card per destinatario, scritta
  // in `email_proposal_recipients` (non in `proposal_notification_id`).
  const shared = await db
    .select({ notificationId: emailProposalRecipients.notificationId, proposalId: emailProposalRecipients.proposalId })
    .from(emailProposalRecipients)
    .where(and(inArray(emailProposalRecipients.notificationId, notificationIds), eq(emailProposalRecipients.userId, userId)));
  for (const row of shared) {
    if (row.notificationId !== null) byNotification.set(row.notificationId, row.proposalId);
  }
  return byNotification;
}

/**
 * Revisione del lotto 6 della parità MCP (I1): la proposta CONDIVISA del
 * calendario (lotto 9) ha una card per destinatario in
 * `calendar_proposal_recipients`, e si decide per `calendar_proposals.id`,
 * non per la copia dell'evento di chi riceve (che può non averla). Un campo
 * a sé, `google.calendarProposalId`: `sourceProposalId` resta `null` per il
 * calendario, perché il web lo usa per aprire il dettaglio di una MAIL.
 */
async function calendarProposalIdsByNotification(db: Db, userId: string, notificationIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (notificationIds.length === 0) return out;
  const rows = await db
    .select({ notificationId: calendarProposalRecipients.notificationId, proposalId: calendarProposalRecipients.proposalId })
    .from(calendarProposalRecipients)
    .where(and(inArray(calendarProposalRecipients.notificationId, notificationIds), eq(calendarProposalRecipients.userId, userId)));
  for (const row of rows) if (row.notificationId !== null) out.set(row.notificationId, row.proposalId);
  return out;
}

/**
 * L'esito della riga che possiede ciascuna proposta GESTITA della pagina
 * («una proposta decisa mostra la decisione», 27 set 2026): UNA query per
 * tabella, non una per card — posta (`email_proposals`), smistamento (il
 * padre `email_messages`) e calendario (`calendar_events`).
 *
 * Stesso filtro sul PROPRIETARIO della casella di
 * {@link sourceProposalIdsByNotification}, per la stessa ragione: l'esito di
 * una proposta sta sulla posta di qualcuno, e nessun ruolo scavalca.
 *
 * Il calendario non ha una colonna `status`: lo stato lo dà la stessa CASE che
 * lo normalizza per le pagine Posta e Calendario (`calendarStatusCaseSql`),
 * non una seconda copia della regola.
 */
async function decisionRowsByNotification(
  db: Db,
  userId: string,
  notificationIds: string[],
): Promise<Map<string, DecisionRow>> {
  const byNotification = new Map<string, DecisionRow>();
  if (notificationIds.length === 0) return byNotification;

  const emailRows = await db
    .select({
      notificationId: emailProposals.proposalNotificationId,
      status: emailProposals.status,
      outcome: emailProposals.outcome,
      error: emailProposals.error,
    })
    .from(emailProposals)
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .where(and(inArray(emailProposals.proposalNotificationId, notificationIds), eq(googleAccounts.userId, userId)));

  const triageRows = await db
    .select({
      notificationId: emailMessages.proposalNotificationId,
      status: emailMessages.status,
      outcome: emailMessages.outcome,
      error: emailMessages.error,
    })
    .from(emailMessages)
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .where(and(inArray(emailMessages.proposalNotificationId, notificationIds), eq(googleAccounts.userId, userId)));

  const calendarRows = await db
    .select({
      notificationId: calendarEvents.proposalNotificationId,
      status: calendarStatusCaseSql(),
      outcome: calendarEvents.outcome,
    })
    .from(calendarEvents)
    .innerJoin(googleAccounts, eq(googleAccounts.id, calendarEvents.accountId))
    .where(and(inArray(calendarEvents.proposalNotificationId, notificationIds), eq(googleAccounts.userId, userId)));

  // Il FIGLIO vince sul padre: una riga legacy pre-6b può avere l'id della
  // notifica anche sul padre, ma dalla 6b lo stato di una proposta di posta
  // lo dice `email_proposals`, mai `email_messages` (invariante della 6b).
  for (const row of [...triageRows, ...emailRows]) {
    if (row.notificationId === null) continue;
    byNotification.set(row.notificationId, {
      status: row.status,
      outcome: (row.outcome as Record<string, unknown> | null) ?? null,
      error: row.error ?? null,
    });
  }
  for (const row of calendarRows) {
    if (row.notificationId === null) continue;
    byNotification.set(row.notificationId, {
      status: row.status,
      outcome: (row.outcome as Record<string, unknown> | null) ?? null,
      error: null,
    });
  }
  // Lotto 9, voce 2 (d): la card di un destinatario di una proposta del
  // calendario CONDIVISA. L'esito sta sulla proposta, la card è sua.
  const sharedCalendarRows = await db
    .select({
      notificationId: calendarProposalRecipients.notificationId,
      status: calendarProposals.status,
      outcome: calendarProposals.outcome,
      error: calendarProposals.error,
    })
    .from(calendarProposalRecipients)
    .innerJoin(calendarProposals, eq(calendarProposals.id, calendarProposalRecipients.proposalId))
    .where(and(inArray(calendarProposalRecipients.notificationId, notificationIds), eq(calendarProposalRecipients.userId, userId)));
  for (const row of sharedCalendarRows) {
    if (row.notificationId === null) continue;
    byNotification.set(row.notificationId, {
      status: row.status,
      outcome: (row.outcome as Record<string, unknown> | null) ?? null,
      error: row.error ?? null,
    });
  }
  return byNotification;
}

/** Id → { id, email } per gli utenti del batch, in UNA query. */
async function usersById(db: Db, userIds: (string | null)[]): Promise<Map<string, HandledBy>> {
  const ids = [...new Set(userIds.filter((id): id is string => id !== null))];
  const byId = new Map<string, HandledBy>();
  if (ids.length === 0) return byId;
  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.id, ids));
  for (const row of rows) byId.set(row.id, row);
  return byId;
}

/**
 * Quante notifiche l'utente ha ancora da smaltire: è il numero sulla campanella.
 *
 * L'implementazione è in `@stubwise/notifications` (`src/unread.ts`, col suo
 * docblock): dalla fase 4 lo stesso numero è il `badge` di ogni push, e a
 * calcolarlo è il WORKER, che non può importare da `apps/server`. Qui resta la
 * ri-esportazione, così gli import dei consumatori (rotte, test) restano validi
 * — stessa scelta di `actionsFor`.
 */
export { unreadCount } from "@stubwise/notifications";

/**
 * Segna la notifica come letta, se non lo era già. Idempotente: `read_at` è il
 * momento della PRIMA apertura, quindi una seconda chiamata lo conserva.
 * Notifica inesistente o di un altro utente → `not_found`.
 *
 * `changedNotificationIds` è vuoto quando la riga era GIÀ letta: come per
 * {@link executeAction}, elenca le righe il cui stato è cambiato davvero, così
 * il chiamante sa se c'è qualcosa da rispecchiare altrove.
 */
/**
 * Area 9, F1 (design 1.8): i passaggi personali di una card, solo sulle
 * proprie (`not_found` altrimenti, come se non esistesse):
 * - `restore`: da `handled` torna `open`, senza la chiusura — SOLO una card
 *   che chi chiama ha ARCHIVIATO (`handled_action = 'archive'`, review di F1,
 *   I3): una chiusa da una decisione, sua o di un altro, riarmerebbe azioni il
 *   cui unico claim è lo stato della notifica (un secondo «Procedi»);
 * - `move_to_new`: da `snoozed` torna `open`, senza il rinvio;
 * - `unread`: `read_at` torna null, in qualunque stato (idempotente).
 * Uno stato da cui il passaggio non ha senso: `invalid_state`. Il conteggio
 * della campanella conta lo stato (`unreadCount`), quindi segue da sé.
 */
export type InboxTransition = "restore" | "move_to_new" | "unread";

export async function transitionNotification(
  db: Db,
  args: { notificationId: string; userId: string; transition: InboxTransition },
): Promise<{ ok: true } | { ok: false; error: "not_found" | "invalid_state" }> {
  const own = and(eq(notifications.id, args.notificationId), eq(notifications.userId, args.userId), notificationVisibleToRecipient());
  const [row] = await db.select({ id: notifications.id, status: notifications.status }).from(notifications).where(own);
  if (!row) return { ok: false, error: "not_found" };
  if (args.transition === "unread") {
    await db.update(notifications).set({ readAt: null }).where(eq(notifications.id, row.id));
    return { ok: true };
  }
  const fromState =
    args.transition === "restore"
      ? and(
          eq(notifications.status, "handled"),
          eq(notifications.handledAction, "archive"),
          eq(notifications.handledByUserId, args.userId),
        )
      : eq(notifications.status, "snoozed");
  // La WHERE sullo stato chiude la corsa con un altro passaggio concorrente.
  const updated = await db
    .update(notifications)
    .set({ status: "open", handledAt: null, handledByUserId: null, handledAction: null, snoozedUntil: null })
    .where(and(eq(notifications.id, row.id), fromState))
    .returning({ id: notifications.id });
  return updated.length > 0 ? { ok: true } : { ok: false, error: "invalid_state" };
}

export async function markRead(
  db: Db,
  args: { notificationId: string; userId: string },
): Promise<{ ok: true; changedNotificationIds: string[] } | { ok: false; error: "not_found" }> {
  const updated = await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(notifications.id, args.notificationId),
        eq(notifications.userId, args.userId),
        isNull(notifications.readAt),
        notificationVisibleToRecipient(),
      ),
    )
    .returning({ id: notifications.id });
  if (updated.length > 0) return { ok: true, changedNotificationIds: [updated[0]!.id] };

  // 0 righe: o la notifica non è sua (→ not_found), o era già letta (→ ok).
  const [row] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.id, args.notificationId),
        eq(notifications.userId, args.userId),
        notificationVisibleToRecipient(),
      ),
    );
  return row ? { ok: true, changedNotificationIds: [] } : { ok: false, error: "not_found" };
}

/**
 * «Segna tutte come lette» (1 dic 2026): `read_at` su TUTTE le notifiche non
 * lette di chi chiede, in UN'UNICA UPDATE, con gli stessi filtri facoltativi
 * della lista (`projectId`, `kind`); senza filtri, tutte. Tocca SOLO `read_at`:
 * «letto» non vuol dire «gestito», quindi stato, `handled_*` e rinvio restano
 * come sono e le card di Decide restano aperte. Solo le proprie e solo quelle
 * che il destinatario vede ancora (`notificationVisibleToRecipient`, come
 * `markRead`). Restituisce quante ne ha cambiate.
 */
export async function markAllRead(
  db: Db,
  args: { userId: string; projectId?: string; kind?: NotificationKind },
): Promise<{ count: number }> {
  const conditions = [eq(notifications.userId, args.userId), isNull(notifications.readAt), notificationVisibleToRecipient()];
  if (args.projectId) conditions.push(eq(notifications.projectId, args.projectId));
  if (args.kind) conditions.push(eq(notifications.kind, args.kind));
  const updated = await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(...conditions))
    .returning({ id: notifications.id });
  return { count: updated.length };
}

// --- Cursore keyset ---
//
// Stessa forma delle liste esistenti (`routes/tickets.ts`, `routes/backlog.ts`):
// base64url di `createdAt|id`, ordinamento `(created_at, id)` DESC.

interface Cursor {
  createdAt: string;
  id: string;
}

/** Formato testuale di `timestamptz::text` di Postgres. */
const CURSOR_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}(:\d{2})?$/;

/** Formato di un UUID (l'id della notifica nel cursore). */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Codifica il cursore opaco: base64url di `createdAt|id`. */
function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`, "utf8").toString("base64url");
}

/** Decodifica e valida il cursore; `null` se malformato (il chiamante fa 400). */
function decodeCursor(raw: string): Cursor | null {
  const decoded = Buffer.from(raw, "base64url").toString("utf8");
  const separator = decoded.lastIndexOf("|");
  if (separator === -1) return null;
  const createdAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (!CURSOR_TIMESTAMP_PATTERN.test(createdAt)) return null;
  if (!UUID_PATTERN.test(id)) return null;
  return { createdAt, id };
}

/**
 * `<projects.code>-<number>` dei ticket della pagina, in UNA query
 * (integrazione area 2). Mai dal jsonb dell'evento: vale per le card vecchie
 * e segue un codice di progetto cambiato.
 */
async function taskCodesByTicket(db: Db, ticketIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(ticketIds.filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: tickets.id, number: tickets.number, code: projects.code })
    .from(tickets)
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(inArray(tickets.id, ids));
  return new Map(rows.map((r) => [r.id, `${r.code}-${r.number}`]));
}

/** I commenti citati dalle card `ticket.activity` della pagina: estratto e se sono eliminati. */
async function commentsForActivity(
  db: Db,
  ids: string[],
): Promise<Map<string, { text: string; deleted: boolean }>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: comments.id, body: comments.body, deletedAt: comments.deletedAt })
    .from(comments)
    .where(inArray(comments.id, unique));
  return new Map(rows.map((r) => [r.id, { text: excerpt(r.body), deleted: r.deletedAt !== null }]));
}

/**
 * L'evento da rendere con l'estratto DERIVATO del commento (`commentText`,
 * `commentDeleted`): solo per la resa, il jsonb non cambia. Un commento che
 * non esiste più (ticket cancellato) si legge come eliminato.
 */
function withCommentExcerpt(
  event: Record<string, unknown>,
  commentsById: Map<string, { text: string; deleted: boolean }>,
): Record<string, unknown> {
  if (event.kind !== "ticket.activity" || typeof event.commentId !== "string") return event;
  const comment = commentsById.get(event.commentId);
  if (!comment || comment.deleted) return { ...event, commentDeleted: true };
  return { ...event, commentText: comment.text };
}

// --- area 7: le card delle Automations, derivate a lettura ---------------------------

export interface InboxAutomation {
  automationCode: string;
  automationName: string;
  runCode: string | null;
  runStatus: string | null;
  waitingOnYou: boolean;
  decided: boolean;
}

const isAutomationKind = (kind: string): boolean => kind.startsWith("automation.");

/**
 * Lo stato di ogni card `automation.*` della pagina, com'è ADESSO per chi
 * legge (la regola delle card d'inbox: niente dal jsonb oltre agli id e al
 * passo). `null` = l'automazione non c'è più, o chi legge non la vede e non
 * deve decidere niente. Per un'approvazione: `waitingOnYou` se l'esecuzione
 * aspetta ancora quel passo e chi legge è fra chi decide ADESSO; `decided` se
 * non lo aspetta più (qualcuno ha deciso, o è finita).
 */
async function automationCardsFor(db: Db, userId: string, rows: { id: string; kind: string; event: unknown }[]): Promise<Map<string, InboxAutomation | null>> {
  const out = new Map<string, InboxAutomation | null>();
  if (rows.length === 0) return out;
  const events = rows.map((r) => ({ id: r.id, kind: r.kind, e: (r.event ?? {}) as { automationId?: string; runId?: string | null; path?: string } }));
  const automationIds = [...new Set(events.map((x) => x.e.automationId).filter((v): v is string => typeof v === "string"))];
  const runIds = [...new Set(events.map((x) => x.e.runId).filter((v): v is string => typeof v === "string"))];
  const autoRows = automationIds.length ? await db.select().from(automations).where(inArray(automations.id, automationIds)) : [];
  const runRows = runIds.length ? await db.select().from(automationRuns).where(inArray(automationRuns.id, runIds)) : [];
  const [admin] = await db.select({ yes: sql<boolean>`${userIsFullAdmin(sql`${userId}::uuid`)}` }).from(sql`(select 1) as one`);
  // Membro esplicito o di workspace (0239).
  const memberOf = new Set(
    (await db.selectDistinct({ projectId: projectAccess.projectId }).from(projectAccess).where(and(eq(projectAccess.userId, userId), projectAccessRowCounts))).map((m) => m.projectId),
  );
  const sees = (projectId: string) => admin?.yes === true || memberOf.has(projectId);
  // Area 7, F4: una generale la vede solo chi ha il permesso d'istanza delle generali (R-G5).
  const seesGeneral = autoRows.some((a) => a.projectId === null)
    ? (await instancePermissionsOfUser(db, userId)).has("automations.general.manage")
    : false;
  for (const { id, kind, e } of events) {
    const a = autoRows.find((x) => x.id === e.automationId);
    const run = runRows.find((x) => x.id === e.runId) ?? null;
    if (!a) {
      out.set(id, null);
      continue;
    }
    const deciders = run ? await automationDecidersOf(db, run, a) : [];
    if (!(a.projectId === null ? seesGeneral : sees(a.projectId)) && !deciders.includes(userId)) {
      out.set(id, null);
      continue;
    }
    const path = (run?.cursor as { path?: string | null } | null)?.path ?? null;
    const waitingHere = kind === "automation.approval" && run?.status === "waiting_approval" && (e.path === undefined || e.path === path);
    out.set(id, {
      automationCode: a.code,
      automationName: a.name,
      runCode: run ? `${a.code} #${run.n}` : null,
      runStatus: run?.status ?? null,
      waitingOnYou: waitingHere && deciders.includes(userId),
      decided: kind === "automation.approval" && !waitingHere,
    });
  }
  return out;
}
