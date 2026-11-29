import { randomUUID } from "node:crypto";
import { calendarEvents as calendarEventsTable, type Db } from "@stubwise/db";
import { t, type Language } from "@stubwise/i18n";
import { publishNotification, sharedProposalOptions, type GoogleProposalAction, type GoogleProposalEvent } from "@stubwise/notifications";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  buildMilestoneProposal,
  isReadyForProposal,
  isoDay,
  resolveCalendarProjectId,
  type CalendarMilestoneProposal,
  type CalendarSeriesProposalContext,
} from "./calendar.js";

/**
 * FASE D (fase 6, Task 10): da una riga già trattata alla **proposta** che
 * finisce nell'inbox. Dal 29 nov 2026 (via la classificazione di prima,
 * migrazione 0249) le proposte di posta PER CASELLA e lo smistamento non si
 * costruiscono più: restano le card del calendario per casella (le serie,
 * pubblicate da {@link publishProposal}) e i costruttori delle card CONDIVISE
 * ({@link buildSharedProposalEvent}, {@link buildCalendarChooseEvent}), che
 * pubblicano i loro moduli.
 *
 * ## Due metà, e stanno insieme di proposito
 *
 * {@link buildCalendarProposalEvent} e gli altri costruttori sono
 * PURE: da una riga (più la lingua e i nomi dei progetti) all'evento
 * `google.proposal`, senza toccare il database. {@link publishProposal} è
 * l'unica che scrive, e scrive DUE cose in una transazione sola: la notifica e
 * la chiusura della riga d'origine. Stanno nello stesso modulo perché sono un
 * contratto solo — l'evento che si costruisce è quello che si pubblica — e
 * separarle inviterebbe a costruirne uno e pubblicarne un altro.
 *
 * ## L'invariante: `actions[i]` è ciò che succede scegliendo `options[i]`
 *
 * È la stessa del pulse (`proposals[i] ↔ options[i]`) e si rompe allo stesso
 * modo: in silenzio, eseguendo l'azione sbagliata su una conferma data in buona
 * fede. Qui le due liste nascono **dallo stesso ciclo**, e
 * {@link googleProposalEventSchema} le riconta prima di ogni pubblicazione: un
 * evento disallineato non parte, invece di partire e sbagliare.
 *
 * ## Perché l'opzione «Non fare nulla» esiste come AZIONE
 *
 * Potrebbe sembrare l'assenza di azione, e invece è una variante
 * (`{ type: "ignore" }`) come tutte le altre. Se non lo fosse, l'ultima opzione
 * non avrebbe una `actions[i]` corrispondente e l'invariante di allineamento
 * salterebbe proprio sull'opzione che ogni proposta offre. È anche una
 * decisione vera — "questa email non diventa lavoro" — e come tale va
 * registrata, non fatta sparire.
 */

/** Messaggi/eventi che diventano una proposta in un tick di una casella. */
export const DEFAULT_PROPOSE_MAX_PER_TICK = 20;

/**
 * Permalink al THREAD Gmail dentro la casella giusta.
 *
 * `/mail/u/<email>/` e non `/mail/u/0/`: l'indice numerico è la posizione
 * dell'account nel browser di CHI CLICCA, quindi `u/0` porta chiunque abbia più
 * account Google sulla casella sbagliata (e su un thread che lì non esiste).
 * Con l'indirizzo, Gmail sceglie l'account giusto o chiede di accedere.
 *
 * `#all/` e non `#inbox/`: un thread archiviato — che è la fine normale di una
 * email già trattata — sotto `#inbox` non si trova più.
 */
export function gmailThreadUrl(mailboxEmail: string, threadId: string): string {
  return `https://mail.google.com/mail/u/${encodeURIComponent(mailboxEmail)}/#all/${threadId}`;
}

/**
 * Link alla GIORNATA dell'appuntamento sul calendario della casella.
 *
 * NON è il permalink dell'evento, e la ragione è che non ce l'abbiamo:
 * `htmlLink` esiste nella risposta di `events.list` ma `calendar_events` non ha
 * una colonna dove tenerlo, e la proposta si pubblica leggendo la RIGA, non
 * l'evento appena scaricato. La vista giorno è il ripiego onesto: porta nel
 * punto esatto in cui l'appuntamento si vede, con un clic in più per aprirlo.
 * Chi un domani aggiungesse la colonna `html_link` cambi QUESTA funzione.
 */
export function calendarDayUrl(mailboxEmail: string, startsAt: Date): string {
  const [year, month, day] = isoDay(startsAt).split("-");
  return `https://calendar.google.com/calendar/u/${encodeURIComponent(mailboxEmail)}/r/day/${year}/${Number(month)}/${Number(day)}`;
}

/** Una opzione con la sua azione: nascono e viaggiano insieme, mai separate. */
interface OptionWithAction {
  label: string;
  consequence?: string;
  action: GoogleProposalAction;
}

/** L'ultima opzione di OGNI proposta: non dare seguito è una risposta. */
function ignoreOption(lang: Language): OptionWithAction {
  return {
    label: t(lang, "email.proposal.ignore"),
    consequence: t(lang, "email.proposal.ignoreConsequence"),
    action: { type: "ignore" },
  };
}

/** Assembla l'evento dalle opzioni già decise: l'unico punto che le allinea. */
function assembleEvent(args: {
  proposalId: string;
  source: "email" | "calendar";
  /** Solo per il calendario: `calendar_events.id`, l'ancora del deep link. */
  calendarEventId?: string;
  messageUrl: string;
  projectId?: string;
  projectName?: string;
  signal: GoogleProposalEvent["signal"];
  from: string;
  subject: string;
  receivedAt?: Date | null;
  question: string;
  options: OptionWithAction[];
  recommendedIndex: number;
  /** Fase 7b: `true` per una serie `auto: true` — l'azione è già eseguita. */
  auto?: boolean;
}): GoogleProposalEvent {
  return {
    kind: "google.proposal",
    proposalId: args.proposalId,
    source: args.source,
    ...(args.calendarEventId ? { calendarEventId: args.calendarEventId } : {}),
    messageUrl: args.messageUrl,
    ...(args.projectId ? { projectId: args.projectId } : {}),
    ...(args.projectName ? { projectName: args.projectName } : {}),
    signal: args.signal,
    from: args.from,
    subject: args.subject,
    ...(args.receivedAt ? { receivedAt: args.receivedAt.toISOString() } : {}),
    question: args.question,
    options: args.options.map((option) => ({
      label: option.label,
      ...(option.consequence ? { consequence: option.consequence } : {}),
    })),
    actions: args.options.map((option) => option.action),
    recommendedIndex: args.recommendedIndex,
    allowFreeText: false,
    ...(args.auto ? { auto: true } : {}),
  };
}

/** Un'azione della classificazione nuova (area 6, F2), come la conserva la proposta. */
export interface SharedAction {
  type: string;
  args: Record<string, unknown>;
}

/**
 * La card di una proposta CONDIVISA (area 6, F2, D4): una per destinatario,
 * tutte uguali. Le opzioni vengono dalle azioni rivalidate della
 * classificazione nuova (`classify-v2.ts`), le etichette da template
 * (`mailProposal.action.*`), più «Non fare nulla»; «Quale progetto?» ha
 * un'opzione per progetto incerto. Nessuno «Sposta»: si sposta dalla Posta.
 * `null` se non resta nessuna azione pubblicabile.
 */
export function buildSharedProposalEvent(args: {
  lang: Language;
  proposalId: string;
  projectId: string;
  projectNames: ReadonlyMap<string, string>;
  mailboxEmail: string;
  message: { fromAddress: string; fromName: string | null; subject: string | null; threadId: string; receivedAt: Date };
  actions: readonly SharedAction[];
  choose?: readonly string[];
}): GoogleProposalEvent | null {
  const { lang } = args;
  const projectName = args.projectNames.get(args.projectId);
  if (!projectName) return null;
  const options: OptionWithAction[] = [];
  if (args.choose) {
    for (const id of args.choose) {
      const name = args.projectNames.get(id);
      if (name) options.push({ label: name, action: { type: "choose_project", projectId: id } });
    }
  } else {
    // La mappa azione → opzione, la stessa della card di chi decide una passata (lotto 4, §2).
    options.push(...sharedProposalOptions(lang, args.projectId, args.actions));
  }
  if (options.length === 0) return null;
  const from = args.message.fromName ? `${args.message.fromName} <${args.message.fromAddress}>` : args.message.fromAddress;
  const subject = args.message.subject?.trim() || t(lang, "email.input.none");
  return assembleEvent({
    proposalId: args.proposalId,
    source: "email",
    messageUrl: gmailThreadUrl(args.mailboxEmail, args.message.threadId),
    projectId: args.projectId,
    projectName,
    signal: "request",
    from,
    subject,
    receivedAt: args.message.receivedAt,
    question: args.choose
      ? t(lang, "mailProposal.action.choose_project", {})
      : t(lang, "google.proposal.question.withProject", { project: projectName, from, subject }),
    options: [...options, ignoreOption(lang)],
    recommendedIndex: 0,
  });
}

/** Il minimo di `calendar_events` che serve a comporre una proposta. */
export interface CalendarProposalRow {
  id: string;
  title: string | null;
  startsAt: Date;
  organizer: string | null;
  status: string | null;
  projectId: string | null;
  proposalNotificationId: string | null;
  outcome: Record<string, unknown> | null;
  /** Fase 7b: `null` per un evento singolo, l'id della serie altrimenti. */
  recurringEventId: string | null;
  /**
   * I partecipanti con lo stato di risposta: servono al cancello del
   * RIFIUTO (15 set 2026, §1), che {@link isReadyForProposal} applica qui
   * sotto insieme a `mailboxEmail`. Chi legge righe di `calendar_events` per
   * comporre una proposta deve selezionare anche questa colonna.
   */
  attendees: readonly { email: string; responseStatus: string | null }[];
}

export interface BuildCalendarProposalArgs {
  lang: Language;
  event: CalendarProposalRow;
  mailboxEmail: string;
  projectNames: Map<string, string>;
  proposalId?: string;
  /**
   * Fase 7b: il contesto di serie per il cancello di {@link isReadyForProposal}
   * — SOLO per un'occorrenza di serie (`event.recurringEventId !== null`),
   * ignorato altrimenti. Assente = trattata come serie non configurata
   * (spenta): un chiamante che dimentica di passarlo per un'occorrenza di
   * serie ottiene `null` qui, non una proposta silenziosamente sbagliata.
   */
  seriesContext?: CalendarSeriesProposalContext;
}

/**
 * L'evento `google.proposal` di UN appuntamento pronto, o `null`.
 *
 * Nessuna AI e nessuna scelta: una sola opzione — la milestone che
 * {@link buildMilestoneProposal} compone, che è l'unica definizione di «che
 * proposta farebbe questo evento» — più «Non fare nulla», e la consigliata è
 * per forza la prima. Il segnale è sempre `deadline`, perché è esattamente ciò
 * che un appuntamento è.
 *
 * Il cancello resta {@link isReadyForProposal}, riapplicato qui e non solo
 * nella `where` di chi legge: è il contratto fra la fase 3 e questa, e un
 * chiamante nuovo non deve poterlo aggirare scrivendosi una query sua.
 */
/**
 * L'UNICA opzione di una proposta di calendario, secondo l'azione configurata
 * sulla serie (design fase 7b §4). Un evento SINGOLO (nessuna serie) non ha
 * mai un'azione diversa da `"milestone"`: è il comportamento storico,
 * invariato — {@link buildCalendarProposalEvent} lo passa di default.
 */
function calendarPrimaryOption(
  lang: Language,
  seriesAction: "backlog_item" | "milestone" | "reminder",
  args: { projectId: string; projectName: string; milestone: CalendarMilestoneProposal },
): OptionWithAction {
  const { projectId, projectName, milestone } = args;
  if (seriesAction === "backlog_item") {
    return {
      label: t(lang, "email.proposal.createBacklogItem", { title: milestone.name }),
      consequence: t(lang, "email.proposal.calendarBacklogConsequence", { project: projectName }),
      action: { type: "create_backlog_item", projectId, title: milestone.name },
    };
  }
  if (seriesAction === "reminder") {
    return {
      label: t(lang, "email.proposal.calendarReminder"),
      consequence: t(lang, "email.proposal.calendarReminderConsequence"),
      action: { type: "acknowledge_reminder" },
    };
  }
  return {
    label: t(lang, "email.proposal.createMilestone", { name: milestone.name }),
    consequence: t(lang, "email.proposal.calendarConsequence", { date: milestone.dueDate, project: projectName }),
    action: { type: "create_milestone", projectId, name: milestone.name, dueDate: milestone.dueDate },
  };
}

export function buildCalendarProposalEvent(
  args: BuildCalendarProposalArgs,
): GoogleProposalEvent | null {
  const { lang, event } = args;
  // `mailboxEmail` è già negli argomenti (serve alla card): il cancello lo
  // vuole INSIEME alla riga, perché «è pronta?» è sempre una domanda posta
  // per conto del proprietario di QUELLA casella — vedi il docblock di
  // `isReadyForProposal`.
  if (!isReadyForProposal({ ...event, mailboxEmail: args.mailboxEmail }, args.seriesContext)) {
    return null;
  }
  const milestone = buildMilestoneProposal(lang, event);
  if (!milestone) return null;
  // Fix di review: MAI `event.projectId` da solo — per un'occorrenza di
  // serie è il progetto FISSATO sulla serie, non quello ri-dedotto dal
  // routing su questa riga (vedi `resolveCalendarProjectId`, lo stesso
  // calcolo che `isReadyForProposal` ha già fatto per il cancello: qui va
  // ripetuto perché la card deve sapere QUALE progetto, non solo che uno
  // c'è).
  const projectId = resolveCalendarProjectId(event, args.seriesContext);
  if (!projectId) return null;
  const projectName = args.projectNames.get(projectId);
  if (!projectName) return null;

  // Fase 7b (Task 5): un evento SINGOLO (nessuna serie, `seriesContext`
  // assente) resta sul comportamento storico — sempre "milestone". Solo
  // un'occorrenza di serie CONFIGURATA sceglie l'azione: a questo punto
  // `isReadyForProposal` garantisce già che la serie sia accesa, quindi
  // `series` non è `null`.
  const series = args.seriesContext?.series;
  const seriesAction = series?.action ?? "milestone";
  const auto = series?.auto ?? false;

  const subject = (event.title ?? "").trim();
  return assembleEvent({
    // Resta un `randomUUID()` se il chiamante non ne passa uno, ed è
    // CORRETTO che lo sia: `proposalId` è la chiave di claim, unica per
    // pubblicazione (vedi `publishProposal` qui sotto, che ritrova la
    // notifica appena scritta con `event->>'proposalId' = … limit 1`).
    // L'ancora per aprire l'appuntamento è `calendarEventId`, un campo a sé.
    proposalId: args.proposalId ?? randomUUID(),
    source: "calendar",
    // App M3, Fase D: con questo la card porta ALL'APPUNTAMENTO nella
    // griglia dell'app, non alla sola riga d'inbox (architettura §5 regola
    // 2). Il GIORNO il client ce l'ha già da `receivedAt` qui sotto, che per
    // il calendario è `event.startsAt`: per questo il deep link funziona
    // anche sulle card pubblicate prima di questo campo.
    calendarEventId: event.id,
    messageUrl: calendarDayUrl(args.mailboxEmail, event.startsAt),
    projectId,
    projectName,
    signal: "deadline",
    from: event.organizer ?? args.mailboxEmail,
    subject,
    receivedAt: event.startsAt,
    // Fase 7b: se la serie è `auto`, l'azione è GIÀ eseguita (il chiamante la
    // esegue subito dopo la publish, vedi il poller) — la card lo AFFERMA,
    // non lo chiede.
    question: auto
      ? t(lang, "email.proposal.calendarAutoQuestion", { subject, date: milestone.dueDate })
      : t(lang, "email.proposal.calendarQuestion", { subject, date: milestone.dueDate }),
    options: [calendarPrimaryOption(lang, seriesAction, { projectId, projectName, milestone }), ignoreOption(lang)],
    recommendedIndex: 0,
    auto,
  });
}

/**
 * Lotto 9, voce 2 (a): la card della «Quale progetto?» CONDIVISA di un
 * appuntamento SINGOLO con più progetti candidati, per UN destinatario: un
 * opzione per progetto fra cui LUI può scegliere (`choose`, già filtrati dal
 * chiamante sui progetti in cui può confermare), più «Non fare nulla».
 * `choose_project` qui è la stessa forma della «Quale progetto?» della posta
 * condivisa (`buildSharedProposalEvent`): la decide il suo servizio
 * (`chooseCalendarProposalProject` sul server), MAI `dispatchAction`.
 *
 * Il cancello resta {@link isReadyForProposal}, col primo candidato al posto
 * del progetto (che è proprio ciò che manca): passato, rifiutato, cancellato,
 * già deciso o già legato → `null`.
 */
export function buildCalendarChooseEvent(args: {
  lang: Language;
  event: CalendarProposalRow;
  mailboxEmail: string;
  projectNames: ReadonlyMap<string, string>;
  proposalId: string;
  choose: readonly string[];
}): GoogleProposalEvent | null {
  const { lang, event } = args;
  if (event.recurringEventId !== null) return null;
  const names = args.choose.flatMap((id) => {
    const name = args.projectNames.get(id);
    return name ? [{ id, name }] : [];
  });
  if (names.length === 0) return null;
  if (!isReadyForProposal({ ...event, projectId: names[0]!.id, mailboxEmail: args.mailboxEmail })) return null;
  const milestone = buildMilestoneProposal(lang, event);
  if (!milestone) return null;
  const subject = (event.title ?? "").trim();
  return assembleEvent({
    proposalId: args.proposalId,
    source: "calendar",
    calendarEventId: event.id,
    messageUrl: calendarDayUrl(args.mailboxEmail, event.startsAt),
    // La card sta sotto un progetto che chi la riceve vede (come la posta).
    projectId: names[0]!.id,
    projectName: names[0]!.name,
    signal: "deadline",
    from: event.organizer ?? args.mailboxEmail,
    subject,
    receivedAt: event.startsAt,
    question: t(lang, "email.proposal.calendarChooseQuestion", { subject, date: milestone.dueDate }),
    options: [...names.map((p) => ({ label: p.name, action: { type: "choose_project" as const, projectId: p.id } })), ignoreOption(lang)],
    recommendedIndex: 0,
  });
}

/**
 * L'ULTIMO CANCELLO prima della pubblicazione.
 *
 * Non ripete la validazione di ogni campo (l'evento lo costruiamo noi, non
 * arriva da fuori): controlla le poche cose che, sbagliate, produrrebbero una
 * card DANNOSA invece di una card rotta — l'allineamento fra opzioni e azioni,
 * l'indice consigliato dentro il range, l'ancora presente. Un evento che non
 * passa non viene pubblicato e la riga d'origine resta dov'è, quindi il tick
 * successivo riprova.
 */
export const googleProposalEventSchema = z
  .object({
    kind: z.literal("google.proposal"),
    proposalId: z.uuid(),
    options: z.array(z.object({ label: z.string().min(1) })).min(1),
    actions: z.array(z.object({ type: z.string().min(1) })).min(1),
    recommendedIndex: z.number().int().min(0).optional(),
  })
  .loose()
  .refine((event) => event.options.length === event.actions.length, {
    message: "options e actions devono avere la stessa lunghezza",
  })
  .refine(
    (event) => event.recommendedIndex === undefined || event.recommendedIndex < event.options.length,
    { message: "recommendedIndex fuori dalle opzioni" },
  );

/** Firma della publish iniettabile (default: `publishNotification`). */
export type PublishFn = typeof publishNotification;

export interface PublishProposalArgs {
  event: GoogleProposalEvent;
  /**
   * Quale RIGA D'ORIGINE chiudere dopo la publish. Dal 29 nov 2026 c'è solo
   * il calendario: i rami `"email"` (la riga figlia `email_proposals`) e
   * `"email_triage"` (il padre «da smistare») sono usciti con la
   * classificazione di prima.
   */
  source: "calendar";
  /** `calendar_events.id`. */
  rowId: string;
  /** L'UNICO destinatario: `google_accounts.user_id` (audience `mailbox_owner`). */
  mailboxOwnerUserId: string;
  /** Progetto della notifica, quando risolto. */
  projectId?: string;
  publish?: PublishFn;
}

/**
 * Perché una proposta NON è stata pubblicata.
 *
 * `invalid_event` — non ha passato {@link googleProposalEventSchema};
 * `not_claimable` — la riga non è più proponibile (un altro tick, o un altro
 * worker, è arrivato prima); `no_recipients` — nessuno a cui mandarla
 * (proprietario cancellato, o `publish` fallita: è best-effort e torna 0 in
 * entrambi i casi); `notification_missing` — la riga di inbox non si è
 * ritrovata, cioè qualcosa di davvero anomalo.
 */
export type PublishProposalFailure =
  | "invalid_event"
  | "not_claimable"
  | "no_recipients"
  | "notification_missing";

export type PublishProposalResult =
  | { ok: true; notificationId: string; published: number }
  | { ok: false; reason: PublishProposalFailure };

/** Sentinella per far rientrare la transazione senza inventarsi un errore vero. */
class ProposalAborted extends Error {
  constructor(readonly reason: PublishProposalFailure) {
    super(reason);
    this.name = "ProposalAborted";
  }
}

/**
 * Pubblica la proposta E chiude la riga d'origine, **nella stessa
 * transazione**.
 *
 * ## Perché insieme, e in quest'ordine
 *
 * Le due scritture sono una sola cosa: una notifica senza la riga marcata
 * verrebbe ripubblicata a ogni tick (una card nuova ogni cinque minuti sulla
 * stessa email); una riga marcata senza notifica sarebbe una proposta che non
 * esiste, e nessun poller la ripescherebbe più. Dentro una transazione, un
 * crash a metà non lascia né l'una né l'altra.
 *
 * L'ordine è: **pubblica, ritrova l'id, poi CHIUDI la riga con una `where`
 * guardata**. Non è indifferente. Il claim deve essere l'ULTIMA scrittura
 * perché è l'unica che può dire «ha vinto un altro»: due worker che pubblicano
 * insieme si serializzano sul lock di riga della sorgente, il secondo rilegge
 * la condizione, non trova più niente da aggiornare e fa rientrare tutto — la
 * sua notifica compresa. Se il claim venisse prima, il perdente dovrebbe
 * comunque rientrare, ma avremmo pagato una publish per scoprirlo dopo aver già
 * deciso di vincere.
 *
 * L'id della notifica si RITROVA (`event->>'proposalId'`) invece di farselo
 * restituire: `publishNotification` torna solo quanti destinatari ha raggiunto,
 * e allargarne il contratto per un solo chiamante costerebbe più di questa
 * query — che è esatta perché l'audience `mailbox_owner` scrive una riga sola.
 *
 * NON LANCIA per gli esiti previsti (li porta in `reason`); lascia salire solo
 * gli errori veri del database, che il chiamante tratta come tali.
 */
export async function publishProposal(
  db: Db,
  args: PublishProposalArgs,
): Promise<PublishProposalResult> {
  if (!googleProposalEventSchema.safeParse(args.event).success) {
    return { ok: false, reason: "invalid_event" };
  }
  const publish = args.publish ?? publishNotification;

  try {
    return await db.transaction(async (tx) => {
      const { published, notificationIds } = await publish(tx, args.event, {
        mailboxOwnerUserId: args.mailboxOwnerUserId,
        ...(args.projectId ? { projectId: args.projectId } : {}),
      });
      if (published === 0) throw new ProposalAborted("no_recipients");

      // ⚠️ **L'id viene da CHI HA SCRITTO la riga, non da una ricerca nel
      // jsonb** (fix del 18 set 2026, difetto trovato in produzione).
      //
      // Prima, questa riga ritrovava la notifica appena creata con
      // `event->>'proposalId' = … limit 1` — **senza `order by`**. Per una
      // proposta di POSTA quel valore è `email_proposals.id`, cioè STABILE
      // per riga: ripubblicando la stessa riga («Riproponi», e dalla
      // riattribuzione anche il percorso normale) esistono più notifiche con
      // lo stesso `proposalId`, e il `limit 1` restituiva la PIÙ VECCHIA.
      // `proposal_notification_id` finiva così su una notifica già chiusa,
      // mentre la card visibile restava ORFANA — e siccome `findSourceRow`
      // cerca proprio per quella colonna, quella card non era più
      // confermabile: qualunque scelta rispondeva `proposal_stale`. In
      // produzione: 2 righe, una ancora aperta in inbox.
      //
      // Un `order by created_at desc` avrebbe reso il difetto raro, non
      // impossibile (due publish nello stesso istante restano ambigue).
      // Restituire gli id dalla publish toglie la ricerca del tutto.
      //
      // `[0]` e non una scelta: l'audience di `google.proposal` è
      // `mailbox_owner`, che ha per costruzione UN SOLO destinatario (vedi
      // l'invariante in CLAUDE.md), quindi qui c'è sempre esattamente una
      // riga. Il controllo resta perché un `publish` iniettato nei test
      // potrebbe dire il contrario.
      const notificationId = notificationIds[0];
      if (notificationId === undefined) throw new ProposalAborted("notification_missing");
      const row = { id: notificationId };

      const claimed = await tx
        .update(calendarEventsTable)
        .set({ proposalNotificationId: row.id })
        .where(
          and(
            eq(calendarEventsTable.id, args.rowId),
            isNull(calendarEventsTable.proposalNotificationId),
            isNull(calendarEventsTable.outcome),
          ),
        )
        .returning({ id: calendarEventsTable.id });
      if (claimed.length === 0) throw new ProposalAborted("not_claimable");

      return { ok: true as const, notificationId: row.id, published };
    });
  } catch (err) {
    if (err instanceof ProposalAborted) return { ok: false, reason: err.reason };
    throw err;
  }
}
