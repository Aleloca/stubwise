/**
 * ESECUZIONE DI UNA PROPOSTA GOOGLE (fase 6, Task 11): dalla conferma di
 * un'opzione (`google.proposal`) all'azione vera — voce di backlog,
 * milestone, promemoria preso in carico o «non fare nulla».
 *
 * ⚠️ Dal 29 nov 2026 (revisione della #164) le sole card che questo modulo
 * decide sono quelle del CALENDARIO per casella (`source: "calendar"`, righe
 * `calendar_events`, o la proposta CONDIVISA fra gli invitati,
 * `calendar_proposals`). Le card della POSTA di prima (`email`,
 * `email_triage`) e le card PASSATE (`google.proposal_handed`, nate solo dalla
 * posta: il calendario non si passa) non si decidono più: rispondono
 * `already_handled` con `retired: true` ({@link retiredMailSource}), e i rami
 * che le eseguivano (riattribuzione, smistamento, «Passa al progetto», più
 * azioni insieme, azioni sui ticket e sul registro decisioni) sono usciti con
 * loro.
 *
 * È il gemello di `./pulse.ts`: stessa disciplina — `actorAllows`, pre-check
 * ottimistico, **claim** (`propagateHandled`) PRIMA di agire, poi l'unico
 * esecutore rimasto dispatcha per tipo, ciascuno verso il proprio servizio
 * (`enqueueBacklogIntake`, `createMilestone`) o verso il solo esito.
 *
 * ⚠️ QUESTO MODULO NON IMPORTA ESECUTORI AI, e non deve MAI farlo: la
 * conferma è di una persona. Vedi `decisions-never-ai.test.ts`, che elenca
 * anche questo file.
 *
 * ## Chi può eseguire QUESTA proposta
 *
 * L'audience `mailbox_owner` (`@stubwise/notifications/routing.ts`) consegna
 * `google.proposal` a UN SOLO destinatario: il proprietario della casella
 * (sulle condivise, ciascun invitato ha la SUA card).
 * `notifications.user_id` su questa riga È quella persona. Il controllo che
 * conta è perciò il `WHERE` sull'utente nella lettura qui sotto: un
 * `notificationId` valido ma di un altro utente (admin incluso) non trova la
 * riga → `not_found` (404), mai `forbidden` — non se ne rivela l'esistenza.
 * `actorAllows` si richiama comunque (come fa `proceedWithProposal` per il
 * pulse): oggi risponde sempre sì per questo kind (`KINDS_WITHOUT_JOB`), ma
 * se la regola cambiasse un domani questo servizio la seguirebbe.
 *
 * Fase permessi (22 ott 2026): ricevere la card non basta a darle QUALUNQUE
 * seguito. Confermare un'azione chiede il permesso pertinente nel suo
 * progetto (`confirmationAllowed`, prima del claim: un 403 non chiude niente).
 *
 * ## Lettura TOLLERANTE, ed è voluta
 *
 * `notifications.event` è un jsonb senza CHECK sulla forma, scritto da una
 * versione del codice che può non essere quella che lo rilegge. Un payload
 * che non regge più la validazione (evento intero, o la singola azione
 * all'indice scelto — compreso un tipo che il calendario non porta) è
 * trattato come `proposal_stale` — la stessa risposta di una proposta presa
 * da qualcun altro: per chi guarda la card è la stessa notizia, "questa non
 * si può più confermare".
 *
 * ## `target_gone` vs `action_failed`
 *
 * `target_gone` è un esito ATTESO: il servizio a valle ha già un errore
 * tipizzato per "il referente non c'è più" (progetto) — non è un crash, è la
 * ri-validazione che l'invariante di `GoogleProposalAction` promette («fra la
 * proposta e la conferma passano ore»). `action_failed` è per l'IMPREVISTO —
 * un'eccezione che nessuno dei casi tipizzati si aspettava. Entrambi, dopo il
 * claim, marcano la riga sorgente `failed`: nessuno dei due lascia la riga
 * sospesa fra "proposta" e "gestita".
 *
 * ⚠️ Nessuna azione ha un secondo passo che possa riuscire a metà: ognuna è
 * UNA chiamata a un servizio (o un singolo UPDATE), scritta insieme alla
 * chiusura della riga sorgente dentro la transazione di {@link dispatchAction}.
 */
import {
  calendarEvents,
  calendarProposalRecipients,
  calendarProposals,
  notifications,
  projects,
  users,
  type Db,
} from "@stubwise/db";
import { actorAllows, permissionForProposalAction, projectPermissionsOfUser } from "@stubwise/notifications";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getContentLanguage } from "../settings.js";
import { createMilestoneAlreadyDone, createRequestAlreadyDone, recordAlreadyDoneDecision, type AlreadyDoneResult } from "./already-done.js";
import { enqueueBacklogIntake } from "./backlog-intake.js";
import type { Actor } from "./jobs.js";
import { createMilestone } from "./milestones.js";
import { propagateHandled } from "./notifications-propagation.js";

/** `Db` o una transazione drizzle già aperta (stessa forma dei servizi del Task 3). */
type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Chi ha già chiuso la riga: l'id per la UI, l'email per dirlo a parole. */
export interface HandledBy {
  id: string;
  email: string;
}

/**
 * Errori tipizzati di {@link answerGoogleProposal}, mappati a HTTP dalle rotte
 * (`routes/inbox.ts`, `sendActionError`).
 */
export type AnswerGoogleProposalError =
  | "not_found"
  /** Manca il permesso dell'azione nel suo progetto (fase permessi). */
  | "forbidden"
  | "invalid_answer"
  | "already_handled"
  /**
   * L'evento persistito (o l'azione all'indice scelto) non regge più la
   * validazione — un jsonb scritto da una versione precedente — oppure la
   * riga sorgente (`calendar_events`/`calendar_proposals`) non si ritrova più.
   * Per chi guarda la card è la stessa notizia di "già presa da qualcun
   * altro": la proposta non si può più confermare.
   */
  | "proposal_stale"
  /** Il progetto dietro l'azione non esiste più. */
  | "target_gone"
  /** Un imprevisto DOPO il claim: la riga sorgente è `failed`, riproponibile. */
  | "action_failed";

export type AnswerGoogleProposalResult =
  | { ok: true; changedNotificationIds: string[] }
  | {
      ok: false;
      error: AnswerGoogleProposalError;
      handledBy?: HandledBy;
      /**
       * Su `already_handled`: la card è della posta di PRIMA, che non si decide
       * più (revisione della #164). Nessun `handledBy`: nessuno l'ha gestita.
       */
      retired?: true;
    };

export interface AnswerGoogleProposalInput {
  notificationId: string;
  actor: Actor;
  /** Indice dell'opzione confermata, validato contro le AZIONI persistite. */
  optionIndex?: number;
  /**
   * Più opzioni confermate INSIEME: le caselle le aveva solo la posta
   * (`multiSelectableIndices` di `@stubwise/shared`), che non si decide più.
   * Sul calendario è sempre fuori contratto → `invalid_answer`, prima di
   * qualunque claim. Resta nel contratto perché i client possono ancora
   * mandarlo.
   */
  optionIndices?: number[];
  /**
   * Il progetto di destinazione, che serviva solo a `reassign_project` (una
   * proposta di posta). Su ogni azione del calendario è RIFIUTATO — non
   * ignorato — con `invalid_answer`: ignorarlo ne farebbe una porta di
   * servizio. Resta nel contratto perché i client possono ancora mandarlo.
   */
  projectId?: string;
  /**
   * «Già fatta» (1 dic 2026): l'azione si esegue come la conferma, ma ciò che
   * nasce nasce già chiuso (`already-done.ts`), l'esito porta
   * `alreadyDone: true` e il registro decisioni una riga da template. Su
   * «Non fare nulla» è fuori contratto (`invalid_answer`, prima del claim).
   */
  alreadyDone?: boolean;
}

/**
 * UNA azione della proposta come persistita nel jsonb, ridichiarata come
 * SCHEMA runtime (non basta il tipo `GoogleProposalAction`: qui arriva un
 * `unknown` da un jsonb scritto forse mesi fa). Solo i tipi che il worker
 * mette su una card del calendario (`buildCalendarProposalEvent`,
 * `buildCalendarChooseEvent` in `apps/worker/src/google/proposal.ts`): un
 * tipo diverso non regge il parse → `proposal_stale`, come un tipo ignoto.
 */
const storedActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create_backlog_item"),
    projectId: z.string().min(1),
    title: z.string().min(1),
    body: z.string().optional(),
  }),
  z.object({
    type: z.literal("create_milestone"),
    projectId: z.string().min(1),
    name: z.string().min(1),
    dueDate: z.string().optional(),
  }),
  /**
   * La «Quale progetto?» del calendario: la decide il suo servizio
   * (`chooseCalendarProposalProject`), mai {@link dispatchAction} — vedi il
   * case lì.
   */
  z.object({ type: z.literal("choose_project"), projectId: z.string().min(1) }),
  /** Fase 7b: l'occorrenza di una serie con `action: "reminder"`. Nessun payload. */
  z.object({ type: z.literal("acknowledge_reminder") }),
  z.object({ type: z.literal("ignore") }),
]);
type StoredAction = z.infer<typeof storedActionSchema>;

/**
 * Quel poco del payload persistito che serve a eseguire: l'ancora
 * (`proposalId`), la fonte (il cancello della posta di prima), le AZIONI
 * (indicizzate da `optionIndex`), le opzioni (l'etichetta della scelta) e
 * `subject` (NON fidato, solo un ripiego per il corpo della voce). Volutamente
 * PARZIALE, come `pulsePayloadSchema` in `./pulse.ts`: un evento scritto da
 * una versione precedente deve restare azionabile finché porta ciò che conta.
 */
const storedEventSchema = z.object({
  proposalId: z.string().min(1),
  /** `"calendar"` per le sole card ancora decidibili; un valore illeggibile è della posta di prima. */
  source: z.string().catch(""),
  subject: z.string().catch(""),
  /** Il progetto della card: il registro di «Già fatta» per un promemoria, che non ne porta uno nell'azione. */
  projectId: z.string().optional().catch(undefined),
  options: z.array(z.object({ label: z.string().min(1) })).min(1),
  actions: z.array(z.unknown()).min(1),
});

/**
 * Dove sta la riga d'origine: `calendar_events.id` per la card del
 * proprietario della casella, `calendar_proposals.id` per la card di un
 * invitato a una proposta CONDIVISA.
 */
interface ProposalSource {
  rowId: string;
  /** L'inizio dell'appuntamento: la data nel registro di «Già fatta» (mai il titolo). */
  startsAt: Date;
  /**
   * Il progetto della RIGA (`calendar_proposals.project_id`, sempre presente
   * qui; `calendar_events.project_id`, che può mancare): il progetto del
   * registro di «Già fatta» quando la card non lo dice (un promemoria).
   */
  projectId: string | null;
  /**
   * Lotto 9, voce 2 (d): la proposta del calendario CONDIVISA fra gli
   * invitati (`calendar_proposals`, `rowId` è il suo id). Per le azioni è un
   * appuntamento come gli altri, ma l'esito si scrive sulla proposta
   * condivisa, mai su una riga `calendar_events`, e chi decide è chi ha la
   * card (`deciderId`).
   */
  calendarShared?: { deciderId: string };
}

/**
 * Ritrova la riga d'origine dalla notifica: prima la proposta CONDIVISA
 * (`calendar_proposal_recipients`, una card per destinatario), poi
 * `calendar_events` (`proposal_notification_id`). Le due condizioni sono a
 * somma esclusiva per costruzione: al più una delle due SELECT torna una riga.
 */
async function findSourceRow(db: DbOrTx, notificationId: string): Promise<ProposalSource | null> {
  const [sharedRow] = await db
    .select({ id: calendarProposals.id, projectId: calendarProposals.projectId, userId: calendarProposalRecipients.userId, startsAt: calendarProposals.startsAt })
    .from(calendarProposalRecipients)
    .innerJoin(calendarProposals, eq(calendarProposals.id, calendarProposalRecipients.proposalId))
    .where(eq(calendarProposalRecipients.notificationId, notificationId));
  if (sharedRow) {
    // Lotto 9, voce 2 (a): la «Quale progetto?» del calendario (nessun
    // progetto) non si esegue da qui — ha il suo servizio
    // (`chooseCalendarProposalProject`, `mail-proposals-calendar.ts`). Senza
    // riga d'origine il chiamante risponde `proposal_stale` PRIMA del claim:
    // niente si chiude.
    if (sharedRow.projectId === null) return null;
    return { rowId: sharedRow.id, startsAt: sharedRow.startsAt, projectId: sharedRow.projectId, calendarShared: { deciderId: sharedRow.userId } };
  }

  const [calendarRow] = await db
    .select({ id: calendarEvents.id, startsAt: calendarEvents.startsAt, projectId: calendarEvents.projectId })
    .from(calendarEvents)
    .where(eq(calendarEvents.proposalNotificationId, notificationId));
  return calendarRow ? { rowId: calendarRow.id, startsAt: calendarRow.startsAt, projectId: calendarRow.projectId } : null;
}

/**
 * IL PERMESSO DI CONFERMARE (fase permessi, 22 ott 2026): chi conferma
 * un'azione deve avere, nel progetto dell'azione, il permesso pertinente
 * (`permissionForProposalAction` di `@stubwise/notifications`, l'unica copia
 * della mappa). La proposta non è una porta laterale.
 *
 * Un progetto che non si ritrova più non si giudica qui: lo dirà
 * `target_gone` l'esecuzione, come prima.
 *
 * `forbidden` (403) e non `not_found`: la card è di chi la guarda (la sua
 * riga d'inbox), quindi la proposta per lui esiste — gli manca il permesso
 * di darle quel seguito.
 */
async function confirmationAllowed(db: DbOrTx, actorId: string, action: StoredAction): Promise<boolean> {
  const permission = permissionForProposalAction(action.type);
  if (permission === null) return true;
  let projectId: string;
  switch (action.type) {
    case "create_backlog_item":
    case "create_milestone":
      projectId = action.projectId;
      break;
    default:
      // Tipo con un permesso ma senza progetto: non esiste oggi (la mappa
      // chiede permessi solo alle azioni sopra). Chiuso per prudenza.
      return false;
  }
  const permissions = await projectPermissionsOfUser(db, actorId, projectId);
  if (permissions !== null) return permissions.has(permission);
  // Nessun permesso: o il progetto non lo vede, o non esiste più. Il secondo
  // caso non è un permesso mancante — lo dice `target_gone` l'esecuzione,
  // com'era prima della fase permessi.
  const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
  return !project;
}

/**
 * Chiude la riga sorgente con un ESITO riuscito (o ignorato).
 *
 * `calendar_events` non ha uno stato nostro: la sua `status` è quella di
 * GOOGLE (`confirmed`/`tentative`/`cancelled`, sotto un CHECK che
 * rifiuterebbe `actioned`) — quindi lì il solo `outcome` jsonb distingue
 * "ancora da proporre" (`null`, vedi `isReadyForProposal`) da "chiusa". La
 * proposta CONDIVISA ha invece il suo stato ({@link closeSharedCalendarProposal}).
 */
async function markSourceOutcome(
  tx: DbOrTx,
  source: ProposalSource,
  outcome: { status: "actioned" | "ignored"; detail: Record<string, unknown> },
  /**
   * QUALI opzioni della card sono state confermate (27 set 2026, «una
   * proposta decisa mostra la decisione», design §2): finiscono DENTRO
   * l'esito, accanto a `type`, perché la card decisa possa dire cosa è stato
   * scelto. Obbligatorio apposta: un chiamante che lo dimentica non compila.
   * Il vocabolario degli esiti (`closed-reason.ts`) guarda solo `type`.
   */
  chosenIndices: readonly number[],
): Promise<void> {
  const detail = { ...outcome.detail, chosenIndices: [...chosenIndices] };
  if (source.calendarShared) {
    await closeSharedCalendarProposal(tx, source.rowId, source.calendarShared.deciderId, { status: outcome.status, outcome: detail, error: null });
    return;
  }
  await tx.update(calendarEvents).set({ outcome: detail }).where(eq(calendarEvents.id, source.rowId));
}

/**
 * Lotto 9, voce 2 (d): chiude una proposta del calendario CONDIVISA, per
 * tutti. La riga si blocca (`FOR UPDATE`) e lo stato si ricontrolla: la
 * prima decisione vince (il claim delle card l'ha già fatto, questa è la
 * difesa sulla riga), poi si chiudono le card di TUTTI i destinatari, come
 * `closeCards` per le condivise della posta.
 */
async function closeSharedCalendarProposal(
  tx: DbOrTx,
  proposalId: string,
  deciderId: string,
  write: { status: "actioned" | "ignored" | "failed"; outcome: Record<string, unknown>; error: string | null },
): Promise<void> {
  const [locked] = await tx.select({ status: calendarProposals.status }).from(calendarProposals).where(eq(calendarProposals.id, proposalId)).for("update");
  if (!locked || locked.status !== "proposed") return;
  await tx
    .update(calendarProposals)
    .set({ status: write.status, outcome: write.outcome, error: write.error, decidedByUserId: deciderId, decidedAt: new Date() })
    .where(and(eq(calendarProposals.id, proposalId), eq(calendarProposals.status, "proposed")));
  const cards = await tx
    .select({ id: calendarProposalRecipients.notificationId })
    .from(calendarProposalRecipients)
    .where(eq(calendarProposalRecipients.proposalId, proposalId));
  const ids = cards.flatMap((c) => (c.id ? [c.id] : []));
  if (ids.length > 0) {
    await tx
      .update(notifications)
      .set({ status: "handled", handledAt: new Date() })
      .where(and(inArray(notifications.id, ids), eq(notifications.status, "open")));
  }
}

/** Il tetto di caratteri del messaggio d'errore scritto nell'esito. */
const MAX_ERROR_CHARS = 500;

/** Riduce un errore qualunque a un messaggio TECNICO corto. */
function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.length > MAX_ERROR_CHARS ? `${message.slice(0, MAX_ERROR_CHARS)}…` : message;
}

/**
 * Chiude la riga sorgente su un FALLIMENTO (dopo il claim): riproponibile.
 * Chiamata FUORI dalla transazione di {@link dispatchAction} — dopo un
 * `target_gone` o un'eccezione che l'ha fatta rientrare.
 */
async function markSourceFailed(
  db: Db,
  source: ProposalSource,
  error: string,
  /** Le opzioni che si è PROVATO a confermare (design §2): la card fallita dice cosa non è riuscito. */
  chosenIndices: readonly number[],
): Promise<void> {
  const truncated = errorMessage(error);
  const tried = { chosenIndices: [...chosenIndices] };
  if (source.calendarShared) {
    const deciderId = source.calendarShared.deciderId;
    await db.transaction((tx) => closeSharedCalendarProposal(tx, source.rowId, deciderId, { status: "failed", outcome: tried, error: truncated }));
    return;
  }
  await db
    .update(calendarEvents)
    .set({ outcome: { type: "failed", error: truncated, ...tried } })
    .where(eq(calendarEvents.id, source.rowId));
}

/** L'esito del dispatch: `target_gone` è il solo errore tipizzato che può risalire da qui. */
type DispatchResult = { ok: true } | { ok: false; error: "target_gone" };

/**
 * Esegue l'AZIONE dentro una transazione propria: o l'azione e la chiusura
 * della riga sorgente sono scritte insieme, o non lo è nessuna delle due (un
 * `target_gone` non ha scritto nulla — si ritorna PRIMA di ogni mutazione — e
 * un'eccezione fa rientrare la transazione, lasciando il richiamante libero di
 * marcare `failed` con una scrittura separata).
 */
async function dispatchAction(
  db: Db,
  args: {
    action: StoredAction;
    source: ProposalSource;
    subject: string;
    optionLabel: string;
    /** Le opzioni confermate, da scrivere nell'esito (vedi `markSourceOutcome`). */
    chosenIndices: readonly number[];
    /** «Già fatta»: chi decide e il progetto della card (per il registro). Assente = la conferma. */
    alreadyDone?: { actorId: string; cardProjectId: string | undefined };
  },
): Promise<DispatchResult> {
  const done = args.alreadyDone;
  // La riga del registro di «Già fatta», nella STESSA transazione dell'azione.
  const recordDone = async (tx: DbOrTx, projectId: string | undefined, result: AlreadyDoneResult) => {
    if (!done || !projectId) return;
    await recordAlreadyDoneDecision(tx, {
      projectId,
      lang: await getContentLanguage(tx as Db),
      decidedByUserId: done.actorId,
      results: [result],
      sourceRef: args.source.calendarShared ? { calendarProposalId: args.source.rowId } : { calendarEventId: args.source.rowId },
      origin: { kind: "calendar", rowId: args.source.rowId, date: args.source.startsAt.toISOString().slice(0, 10) },
    });
  };
  const flag = done ? { alreadyDone: true } : {};
  return db.transaction(async (tx) => {
    switch (args.action.type) {
      case "create_backlog_item": {
        if (done) {
          // Nata archiviata, senza intake né stima (`already-done.ts`).
          const created = await createRequestAlreadyDone(tx, {
            projectId: args.action.projectId,
            title: args.action.title,
            body: nonEmpty(args.action.body, args.subject, args.optionLabel),
            requesterId: done.actorId,
          });
          if (!created.ok) return { ok: false, error: "target_gone" };
          await markSourceOutcome(tx, args.source, { status: "actioned", detail: { type: "backlog_item", itemId: created.id, ...flag } }, args.chosenIndices);
          await recordDone(tx, args.action.projectId, { kind: "request", id: created.id, code: created.code });
          return { ok: true };
        }
        const result = await enqueueBacklogIntake(tx, {
          projectId: args.action.projectId,
          title: args.action.title,
          // Il payload d'intake vuole un corpo NON VUOTO: se la proposta non
          // ne aveva uno, si ripiega sull'oggetto e, in ultima istanza,
          // sull'etichetta dell'opzione — mai una stringa fissa senza contesto.
          body: nonEmpty(args.action.body, args.subject, args.optionLabel),
          // Il testo viene da fuori (l'invito): contenuto non fidato per Claude (review della F3).
          externalOrigin: "email",
        });
        if (!result.ok) return { ok: false, error: "target_gone" };
        await markSourceOutcome(tx, args.source, { status: "actioned", detail: { type: "backlog_item", jobId: result.jobId } }, args.chosenIndices);
        return { ok: true };
      }
      case "create_milestone": {
        const input = { projectId: args.action.projectId, name: args.action.name, dueDate: args.action.dueDate ?? null };
        // «Già fatta»: nato completato (uno che c'era già non si tocca).
        const result = done ? await createMilestoneAlreadyDone(tx, input) : await createMilestone(tx, input);
        let detail: Record<string, unknown>;
        if (result.ok) detail = { type: "milestone", milestoneId: result.milestone.id };
        // NON è un errore per chi ha confermato: voleva quella milestone, e
        // già esiste. Esito di successo, non `target_gone`.
        else if (result.error === "milestone_exists") detail = { type: "exists" };
        else return { ok: false, error: "target_gone" };
        await markSourceOutcome(tx, args.source, { status: "actioned", detail: { ...detail, ...flag } }, args.chosenIndices);
        await recordDone(tx, args.action.projectId, result.ok ? { kind: "milestone", id: result.milestone.id, code: null } : { kind: "milestone_exists" });
        return { ok: true };
      }
      case "choose_project":
        // La «Quale progetto?» del calendario la decide il suo servizio
        // (`chooseCalendarProposalProject`, instradato da `executeAction` prima
        // di arrivare qui), e `findSourceRow` non trova la riga di una proposta
        // senza progetto. Arrivarci è un'anomalia del jsonb, non un
        // `target_gone`: si lascia rientrare la transazione con un'eccezione,
        // che il chiamante marca `action_failed`.
        throw new Error("choose_project non è prevista su una proposta da calendario");
      case "ignore":
        await markSourceOutcome(tx, args.source, { status: "ignored", detail: { type: "ignored" } }, args.chosenIndices);
        return { ok: true };
      case "acknowledge_reminder":
        // Fase 7b: l'occorrenza di una serie con `action: "reminder"`. Nessun
        // oggetto creato — la card STESSA è il promemoria — quindi nessun
        // servizio da chiamare: solo l'esito, distinguibile in lettura da un
        // `ignore` generico (l'utente ha detto "sì, ricordamelo", non
        // "questo non mi interessa").
        await markSourceOutcome(tx, args.source, { status: "actioned", detail: { type: "reminder", ...flag } }, args.chosenIndices);
        // Il promemoria non ha un progetto suo: quello della card, se no quello
        // della riga del calendario. ⚠️ Un appuntamento senza progetto né
        // sull'una né sull'altra NON scrive il registro — il registro è di un
        // progetto, e non ce n'è uno a cui darlo —: l'esito `alreadyDone` resta
        // sulla riga, ed è l'unica eccezione (revisione della PR #172, M2).
        await recordDone(tx, done?.cardProjectId ?? args.source.projectId ?? undefined, { kind: "reminder" });
        return { ok: true };
    }
  });
}

/** Il primo valore non vuoto (spazi compresi) della lista, per i fallback dei testi generati. */
function nonEmpty(...candidates: (string | undefined)[]): string {
  for (const candidate of candidates) {
    if (candidate && candidate.trim() !== "") return candidate;
  }
  // Irraggiungibile in pratica: `optionLabel` (l'ultimo candidato passato dai
  // chiamanti) è sempre non vuoto — è validato `min(1)` alla pubblicazione.
  return "—";
}

/**
 * Le card che questo servizio legge: quella del proprietario
 * (`google.proposal`) e quella PASSATA (`google.proposal_handed`), che nasceva
 * solo dalla posta e oggi risponde sempre `retired`.
 */
type ProposalCardKind = "google.proposal" | "google.proposal_handed";

/** L'etichetta di `propagateHandled` (`eventKey.kind`) della card del proprietario. */
const CLAIM_KEY = "google_proposal";

/**
 * LA REGOLA, in un posto (revisione della #164): una card `google.proposal` o
 * `google.proposal_handed` che non viene dal calendario è della posta di PRIMA
 * (`email`, `email_triage`), uscita il 29 nov 2026: non si decide più. La usano
 * il cancello qui e la lettura dell'inbox (`listInbox`), che non offre azioni
 * che il servizio rifiuterebbe.
 */
export function retiredMailSource(source: unknown): boolean {
  return source !== "calendar";
}

/**
 * Chi ha già gestito la riga (se lo sappiamo): stessa forma di `./pulse.ts`.
 *
 * Sulla card del proprietario non serve leggere `handled_by_user_id` —
 * `google.proposal` ha UN SOLO destinatario possibile (`notifications.user_id`,
 * l'audience `mailbox_owner`), quindi "chi l'ha gestita" è per forza lui.
 */
async function handledByOf(db: Db, notificationId: string): Promise<{ handledBy?: HandledBy }> {
  // Lotto 9, voce 2 (d): su una proposta del calendario CONDIVISA chi l'ha
  // chiusa è chi l'ha DECISA (la riga), non chi ha la card.
  const [shared] = await db
    .select({ id: users.id, email: users.email })
    .from(calendarProposalRecipients)
    .innerJoin(calendarProposals, eq(calendarProposals.id, calendarProposalRecipients.proposalId))
    .innerJoin(users, eq(users.id, calendarProposals.decidedByUserId))
    .where(eq(calendarProposalRecipients.notificationId, notificationId));
  if (shared) return { handledBy: { id: shared.id, email: shared.email } };
  const [row] = await db
    .select({ id: users.id, email: users.email })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .where(eq(notifications.id, notificationId));
  return row ? { handledBy: { id: row.id, email: row.email } } : {};
}

/**
 * Conferma UN'opzione di una proposta Google del calendario: dalla lettura al
 * claim, dal claim al dispatch dell'azione, per la sola persona a cui la
 * proposta è rivolta. Vedi il docblock del modulo per l'ordine delle
 * operazioni e il perché di ciascuna.
 */
export async function answerGoogleProposal(
  db: Db,
  input: AnswerGoogleProposalInput,
): Promise<AnswerGoogleProposalResult> {
  const { actor } = input;

  const [row] = await db
    .select({ status: notifications.status, event: notifications.event, kind: notifications.kind })
    .from(notifications)
    .where(
      and(
        eq(notifications.id, input.notificationId),
        // Anche la card PASSATA: deve rispondere `retired`, non `not_found`.
        inArray(notifications.kind, ["google.proposal", "google.proposal_handed"]),
        // IL controllo che conta — vedi il docblock del modulo. Una notifica
        // di un altro utente (admin incluso) non produce riga: `not_found`.
        eq(notifications.userId, actor.id),
      ),
    );
  if (!row) return { ok: false, error: "not_found" };
  const kind = row.kind as ProposalCardKind;

  // La card non chiede un permesso unico (`permission: null` nel catalogo):
  // la decide chi la riceve. I permessi nel progetto dell'azione scelta li
  // verifica {@link confirmationAllowed}, prima del claim.
  if (!actorAllows({ kind, requestedByUserId: null }, "answer", { id: actor.id, permissions: null })) {
    return { ok: false, error: "forbidden" };
  }

  const parsedEvent = storedEventSchema.safeParse(row.event);
  if (!parsedEvent.success) return { ok: false, error: "proposal_stale" };
  // Revisione della #164: le card della POSTA (`email`, `email_triage`) sono
  // della classificazione di prima, uscita il 29 nov 2026 (la 0249 le ha chiuse
  // scadute): non si decidono più. Restano le card del calendario per casella.
  // Una card PASSATA viene sempre dalla posta: risponde qui.
  if (retiredMailSource(parsedEvent.data.source)) return { ok: false, error: "already_handled", retired: true };
  const { proposalId, subject, actions, options, projectId: cardProjectId } = parsedEvent.data;

  // PIÙ OPZIONI INSIEME: le caselle le aveva solo la posta
  // (`multiSelectableIndices` non dichiara sommabile nessuna opzione del
  // calendario), quindi qui la richiesta è sempre fuori contratto, prima di
  // qualunque claim: una richiesta così non chiude niente.
  if (input.optionIndices !== undefined) return { ok: false, error: "invalid_answer" };

  // Validazione di MERITO dell'indice (400): è la richiesta del client a
  // essere fuori range, non il payload persistito a essere malato.
  const index = input.optionIndex;
  if (
    index === undefined ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= actions.length ||
    index >= options.length
  ) {
    return { ok: false, error: "invalid_answer" };
  }

  // Da qui in poi un fallimento del parse è il payload a essere malato, non
  // la richiesta: `proposal_stale`, come l'evento intero sopra.
  const parsedAction = storedActionSchema.safeParse(actions[index]);
  if (!parsedAction.success) return { ok: false, error: "proposal_stale" };
  const action = parsedAction.data;
  const optionLabel = options[index]!.label;
  // «Già fatta» su «Non fare nulla» (o sulla «Quale progetto?») non ha senso:
  // fuori contratto, prima di qualunque claim.
  if (input.alreadyDone && (action.type === "ignore" || action.type === "choose_project")) return { ok: false, error: "invalid_answer" };

  // ⚠️ `projectId` serviva solo a `reassign_project` (posta): su ogni azione
  // del calendario è RIFIUTATO — non ignorato. È la richiesta del client a
  // essere fuori contratto, non il payload persistito: `invalid_answer` (400).
  if (input.projectId !== undefined) return { ok: false, error: "invalid_answer" };

  // Pre-check OTTIMISTICO, prima del claim: una riga non `open` non è
  // azionabile. Il claim sotto è quello che decide DAVVERO sotto concorrenza
  // (stesso schema di `proceedWithProposal`).
  if (row.status !== "open") {
    return { ok: false, error: "already_handled", ...(await handledByOf(db, input.notificationId)) };
  }

  // La riga sorgente non si ritrova più (anomalia: la publish la lega sempre
  // alla notifica nella STESSA transazione). Trattata come il payload malato
  // qui sopra: non c'è nessun claim da fare o disfare, quindi si esce PRIMA
  // del claim.
  const source = await findSourceRow(db, input.notificationId);
  if (!source) return { ok: false, error: "proposal_stale" };

  // Il permesso pertinente nel progetto dell'azione, PRIMA del claim: un
  // rifiuto non chiude niente (fase permessi).
  if (!(await confirmationAllowed(db, actor.id, action))) return { ok: false, error: "forbidden" };

  // CLAIM: da qui in poi, se riesce, siamo l'UNICO esecutore.
  const changedNotificationIds = await propagateHandled(
    db,
    { eventKey: { kind: CLAIM_KEY, field: "proposalId", value: proposalId } },
    actor.id,
  );
  if (changedNotificationIds.length === 0) {
    // Claim perso: qualcun altro ha deciso questa proposta fra il pre-check e
    // ora.
    return { ok: false, error: "already_handled", ...(await handledByOf(db, input.notificationId)) };
  }

  const chosenIndices = [index];

  try {
    const dispatched = await dispatchAction(db, {
      action,
      source,
      subject,
      optionLabel,
      chosenIndices,
      ...(input.alreadyDone ? { alreadyDone: { actorId: actor.id, cardProjectId } } : {}),
    });
    if (!dispatched.ok) {
      await markSourceFailed(db, source, `google.proposal: ${dispatched.error} (${action.type})`, chosenIndices);
      return { ok: false, error: dispatched.error };
    }
  } catch (err) {
    // Fallimento IMPREVISTO dopo il claim: la riga resta riproponibile, la
    // notifica resta chiusa (nessun secondo tentativo automatico).
    await markSourceFailed(db, source, errorMessage(err), chosenIndices);
    return { ok: false, error: "action_failed" };
  }

  return { ok: true, changedNotificationIds };
}
