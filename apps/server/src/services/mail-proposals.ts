import {
  closures,
  emailMessages,
  emailProposalRecipients,
  emailProposals,
  googleAccounts,
  projects,
  releases,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { t } from "@stubwise/i18n";
import { canSeeMeeting, permissionForMailAction, permissionForMailAlreadyDone, projectPermissionsOfUser, projectViewerIds, resolveRecipientUserIds } from "@stubwise/notifications";
import type { Language, MailProposal, MailProposalAction, MailProposalStatus, ProjectPermission } from "@stubwise/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { coversAll } from "./mail-proposals-decide.js";
import { latestAppliedClosures } from "./closures.js";
import { proposalSourcesOf, type ProposalDates } from "./mail-proposal-sources.js";
import { calendarParticipantIds, listCalendarProposals } from "./mail-proposals-calendar.js";
import { closedUndecided, legacyRows, legacyView } from "./mail-proposals-legacy.js";
import { isAlreadyDoneOutcome, isAutoClosedOutcome } from "./already-done.js";
import { meetingOriginFor } from "./meetings.js";
import { hiddenFor } from "./people-known.js";
import type { SessionUser } from "../auth/session.js";

/**
 * LE PROPOSTE CONDIVISE DELLA POSTA, IN LETTURA (area 6, fetta 2, D4).
 *
 * Chi le vede: SOLO i destinatari registrati in `email_proposal_recipients`
 * (i destinatari dell'email che sono persone di Stubwise e membri del progetto,
 * scritti dal publish), e solo finché il progetto gli è visibile. Non c'è un
 * ramo per gli admin: un admin non destinatario non è in quella tabella, e la
 * proposta per lui non esiste (404, come una che non c'è).
 *
 * I campi che il client usa per decidere (`canConfirm`, `canHand`,
 * `canReassign`, `blockedIndices`, `outsiders`) si calcolano QUI, coi permessi
 * veri di chi guarda nel progetto (`projectPermissionsFor`): il client li
 * legge, non li deduce. Lo stato della decisione («Confermata da X», «2 di 3»,
 * i codici nati) si deriva dalla riga, mai dalla notifica.
 *
 * Solo le proposte `audience = mail_recipients` (la classificazione nuova):
 * quelle di prima restano nella loro card di `/api/inbox` *(O)*.
 */

/** I tipi che si possono SPOSTARE su un altro progetto (il prototipo). */
const PORTABLE_TYPES = new Set(["create_task", "create_backlog_item", "record_decision", "create_milestone"]);

/** La classificazione v2 come la conserva `email_proposals.classification`. */
interface StoredV2 {
  version?: number;
  summary?: string;
  actions?: { type: string; args?: Record<string, unknown> }[];
  choose?: { projectIds?: string[] };
}

/** Il riassunto conservato, se è una stringa non vuota (le righe vecchie possono non averlo). */
function summaryOf(stored: StoredV2 | null): string | null {
  const summary = stored?.summary;
  return typeof summary === "string" && summary.trim() !== "" ? summary.trim() : null;
}

/** Chi guarda: basta l'id, i permessi si leggono dal DB (anche dall'inbox). */
type Viewer = { id: string };

/** Il nome di una persona, mai la sua email intera. */
const personName = sql<string>`coalesce(${users.displayName}, split_part(${users.email}, '@', 1))`;

export interface MailProposalFilter {
  /** `email_messages.id` di un messaggio della casella di chi guarda. */
  messageId?: string | undefined;
  /** Una proposta sola. */
  id?: string | undefined;
  /** Una conversazione di una casella di chi guarda (thread Gmail + casella). */
  thread?: { threadId: string; accountId: string } | undefined;
  status?: MailProposalStatus | undefined;
  /** F3b: col flag della dottrina nuova anche le proposte del calendario (della casella di chi guarda). */
  includeCalendar?: boolean | undefined;
}

/** Lo stato pubblico di una riga. */
export function publicStatus(row: { status: string; handedAt: Date | null; outcome?: unknown }): MailProposalStatus {
  if (row.status === "actioned") return "confirmed";
  if (row.status === "ignored") return closedUndecided(row.outcome) ? "expired" : "ignored";
  if (row.status === "failed") return "failed";
  return row.handedAt ? "handed" : "open";
}

/**
 * Le proposte condivise che chi guarda può vedere, filtrate. Elenco vuoto per
 * un messaggio non suo o per un filtro che non trova niente: nessuna
 * distinzione fra «non esiste» e «non è tua».
 */
export async function listMailProposals(
  db: Db,
  viewer: Viewer,
  filter: MailProposalFilter,
  lang: Language,
): Promise<MailProposal[]> {
  const conditions = [
    // F5a: anche le proposte di una riunione registrata (le stesse regole, i destinatari sono gli invitati).
    inArray(emailProposals.audience, ["mail_recipients", "meeting_invitees"]),
    // Destinatario, o una proposta PASSATA (chi ha i permessi di ogni azione
    // nel progetto la vede: il controllo vero è riga per riga, sotto).
    // F5a (review, punto 9): una proposta di riunione la vede chi vede la
    // riunione, derivato a lettura qui sotto (`canSeeMeeting`).
    sql`(${emailProposalRecipients.userId} is not null or ${emailProposals.handedAt} is not null or ${emailProposals.audience} = 'meeting_invitees')`,
  ];
  if (filter.id) conditions.push(eq(emailProposals.id, filter.id));
  if (filter.messageId) {
    // Il messaggio deve essere nella casella di chi guarda; da lì la chiave.
    // F5a: sotto l'email di Gemini, anche le proposte della SUA riunione.
    conditions.push(
      sql`(${emailProposals.rfcMessageId} = (
        select coalesce(m.rfc_message_id, 'gmail:' || m.account_id || ':' || m.gmail_message_id)
        from ${emailMessages} m join ${googleAccounts} a on a.id = m.account_id
        where m.id = ${filter.messageId} and a.user_id = ${viewer.id}
      ) or ${emailProposals.meetingNoteId} in (
        select n.id from meeting_notes n join ${emailMessages} m on m.rfc_message_id = n.rfc_message_id join ${googleAccounts} a on a.id = m.account_id
        where m.id = ${filter.messageId} and a.user_id = ${viewer.id}
      ))`,
    );
  }
  if (filter.thread) {
    // I messaggi di quella conversazione, nella casella di chi guarda; da lì le chiavi.
    conditions.push(
      sql`(${emailProposals.rfcMessageId} in (
        select coalesce(m.rfc_message_id, 'gmail:' || m.account_id || ':' || m.gmail_message_id)
        from ${emailMessages} m join ${googleAccounts} a on a.id = m.account_id
        where m.thread_id = ${filter.thread.threadId} and m.account_id = ${filter.thread.accountId} and a.user_id = ${viewer.id}
      ) or ${emailProposals.meetingNoteId} in (
        select n.id from meeting_notes n join ${emailMessages} m on m.rfc_message_id = n.rfc_message_id join ${googleAccounts} a on a.id = m.account_id
        where m.thread_id = ${filter.thread.threadId} and m.account_id = ${filter.thread.accountId} and a.user_id = ${viewer.id}
      ))`,
    );
  }
  const rows = await db
    .select({ proposal: emailProposals, excerpt: emailMessages.textExcerpt, recipient: emailProposalRecipients.userId })
    .from(emailProposals)
    .leftJoin(
      emailProposalRecipients,
      and(eq(emailProposalRecipients.proposalId, emailProposals.id), eq(emailProposalRecipients.userId, viewer.id)),
    )
    .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
    .where(and(...conditions))
    .orderBy(emailProposals.createdAt);
  // Prima chi guarda può vedere (e lo stato chiesto), POI date e fonti solo per
  // quelle righe: le passate decise dell'istanza non costano query (review #203, 3).
  const visible: { proposal: (typeof rows)[number]["proposal"]; excerpt: string | null; recipientRow: string | null; recipient: boolean; permissions: ReadonlySet<ProjectPermission> }[] = [];
  for (const { proposal, excerpt, recipient: recipientRow } of rows) {
    // Il progetto deve essere visibile ADESSO (la revoca vale a lettura).
    const permissions = await proposalPermissionsOf(db, viewer.id, proposal);
    if (!permissions) continue;
    // F5a: per una proposta di riunione «destinatario» è chi vede la riunione
    // ADESSO (derivato: un invitato aggiunto dopo c'è, uno tolto no).
    const meeting = proposal.audience === "meeting_invitees";
    const recipient = meeting ? Boolean(proposal.meetingNoteId && (await canSeeMeeting(db, proposal.meetingNoteId, viewer.id))) : recipientRow !== null;
    // Un non destinatario vede solo una proposta passata di cui può decidere
    // OGNI azione (la stessa regola di `mail-proposals-decide.ts`).
    if (!recipient && !(proposal.handedAt && coversAll(proposal, permissions))) continue;
    if (filter.status && publicStatus(proposal) !== filter.status) continue;
    visible.push({ proposal, excerpt, recipientRow, recipient, permissions });
  }
  // «Sembra fatta» (parte C, 0263): una query per pagina, più due per ogni riga da una mail (vedi `seemsDoneByOf`).
  const openVisible = visible.filter((v) => OPEN_STATUSES.has(v.proposal.status));
  const seemsDone = await seemsDoneByOf(
    db,
    openVisible.map((v) => v.proposal.id),
    viewer.id,
    new Set(openVisible.filter((v) => v.recipientRow !== null).map((v) => v.proposal.id)),
  );
  // Date e fonti (10 dic 2026): una volta per pagina (`mail-proposal-sources.ts`); le proposte di una riunione restano con la loro origine.
  const dates = await proposalSourcesOf(
    db,
    visible
      .filter((v) => v.proposal.audience === "mail_recipients")
      .map((v) => ({ ...v.proposal, open: OPEN_STATUSES.has(v.proposal.status), viewerIsRecipient: v.recipientRow !== null })),
    viewer.id,
  );

  const out: MailProposal[] = [];
  for (const { proposal, excerpt, recipientRow, recipient, permissions } of visible) {
    // Review F5a, punto 6: l'estratto è dell'email di Gemini di UNA casella;
    // per una riunione lo vede solo chi ne ha la sua copia (`buildView`).
    const view = await buildView(db, viewer, proposal, recipient ? excerpt : "", permissions, lang, recipientRow !== null, seemsDone.get(proposal.id) ?? null, dates.get(proposal.id), recipient);
    if (filter.status && view.status !== filter.status) continue;
    out.push(view);
  }
  // Le proposte di PRIMA (per casella), nella stessa forma: UNA fonte sola.
  for (const row of await legacyRows(db, viewer.id, { id: filter.id, messageId: filter.messageId, thread: filter.thread })) {
    const view = await legacyView(db, viewer.id, row);
    if (!view || (filter.status && view.status !== filter.status)) continue;
    out.push(view);
  }
  // F3b: le proposte del calendario, una fonte sola per «Da decidere». Non
  // hanno un messaggio né una conversazione: i filtri per email le escludono.
  if (filter.includeCalendar && !filter.messageId && !filter.thread) {
    for (const view of await listCalendarProposals(db, viewer.id, { id: filter.id })) {
      if (filter.status && view.status !== filter.status) continue;
      out.push(view);
    }
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Gli stati di una proposta ancora da decidere. */
const OPEN_STATUSES = new Set(["classified", "proposed"]);

/**
 * «Sembra fatta» (proposte superate, parte C; chiusure fra thread e per
 * azione, Task 10): per ogni proposta di `ids`, la sua riga `closures`
 * `suggested` più recente con fonte `release` (il rilascio, se esiste ancora)
 * o `email` (una mail incerta, anche di un altro thread: se ne mostra solo
 * l'OGGETTO, mai il corpo, se la mail esiste ancora), con gli indici delle
 * azioni (`action_indices`; null = la proposta intera, `[]`). Una query per
 * le righe, più le due di `resolveRecipientUserIds` per ogni riga da una mail
 * di un ALTRO thread (poche per pagina: le aperte con un «Sembra fatta ·
 * mail» fra thread). Si
 * DERIVA a lettura, mai scritto nel jsonb della notifica (CLAUDE.md, i campi
 * delle card). Chi chiama passa solo le proposte APERTE: su una decisa il
 * campo è null anche se la riga fosse rimasta `suggested`. Più righe aperte
 * sulla stessa proposta non ci sono (l'indice unico parziale ne ammette una
 * `suggested` per voce): per difesa vince la più recente.
 *
 * ⚠️ FRA THREAD (`closures.cross_thread`, scelta del maintainer del 9 dic
 * 2026) l'OGGETTO e l'id della mail M li vede solo chi è fra i suoi indirizzi
 * (mittente, to, cc, la casella: `resolveRecipientUserIds`, la stessa regola
 * del pubblico delle card fra thread, `closureAudience`): M ha altri
 * destinatari, e chi vede la proposta ma non M ha «Sembra fatta · mail» senza
 * oggetto né id. Nello STESSO thread vale la Scelta 7 per i DESTINATARI della
 * proposta (`recipientOf`); chi la vede da non destinatario (passata, un full
 * admin) ha la regola fra thread, come le fonti (review della #203).
 */
export async function seemsDoneByOf(
  db: Db,
  ids: readonly string[],
  viewerId: string,
  /** Le proposte di cui chi guarda è DESTINATARIO: solo per loro vale la Scelta 7 nello stesso thread. */
  recipientOf: ReadonlySet<string>,
): Promise<Map<string, NonNullable<MailProposal["seemsDoneBy"]>>> {
  const out = new Map<string, NonNullable<MailProposal["seemsDoneBy"]>>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      proposalId: closures.targetId,
      source: closures.source,
      actionIndices: closures.actionIndices,
      crossThread: closures.crossThread,
      releaseId: releases.id,
      code: sql<string | null>`coalesce(${closures.sourceCode}, ${releases.code})`,
      emailMessageId: emailMessages.id,
      subject: emailMessages.subject,
      fromAddress: emailMessages.fromAddress,
      toAddresses: emailMessages.toAddresses,
      ccAddresses: emailMessages.ccAddresses,
      mailbox: googleAccounts.email,
    })
    .from(closures)
    .leftJoin(releases, and(eq(closures.source, "release"), sql`${releases.id} = ${closures.sourceRef}`))
    .leftJoin(emailMessages, and(eq(closures.source, "email"), sql`${emailMessages.id} = ${closures.sourceRef}`))
    .leftJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .where(
      and(
        eq(closures.targetKind, "email_proposal"),
        eq(closures.state, "suggested"),
        inArray(closures.source, ["release", "email"]),
        inArray(closures.targetId, [...ids]),
      ),
    )
    .orderBy(desc(closures.createdAt));
  for (const r of rows) {
    if (out.has(r.proposalId)) continue;
    const actionIndices = [...(r.actionIndices ?? [])].sort((a, b) => a - b);
    if (r.source === "release" && r.releaseId) {
      out.set(r.proposalId, { kind: "release", releaseId: r.releaseId, code: r.code, emailMessageId: null, subject: null, actionIndices });
    } else if (r.source === "email" && r.emailMessageId) {
      // La regola delle fonti (`mail-proposal-sources.ts`): un destinatario nello stesso
      // thread; altrimenti (fra thread, o un non destinatario: proposta passata, full
      // admin) solo chi è fra gli indirizzi della mail.
      const onMail = (recipientOf.has(r.proposalId) && !r.crossThread) || (await resolveRecipientUserIds(db, [r.fromAddress, ...(r.toAddresses ?? []), ...(r.ccAddresses ?? []), r.mailbox])).includes(viewerId);
      out.set(r.proposalId, { kind: "mail", releaseId: null, code: null, emailMessageId: onMail ? r.emailMessageId : null, subject: onMail ? r.subject : null, actionIndices });
    }
  }
  return out;
}

async function buildView(
  db: Db,
  viewer: Viewer,
  proposal: typeof emailProposals.$inferSelect,
  excerpt: string | null,
  permissions: ReadonlySet<ProjectPermission>,
  lang: Language,
  /** Chi guarda è fra i destinatari (`email_proposal_recipients`): il «permesso» di riaprire una proposta. */
  isRecipient = false,
  /** «Sembra fatta» da {@link seemsDoneByOf}: solo su una proposta aperta. */
  seemsDoneBy: MailProposal["seemsDoneBy"] = null,
  /** Date e fonti da {@link proposalSourcesOf}; senza, la nascita della riga e niente fonti. */
  dates?: ProposalDates,
  /**
   * Chi guarda è fra chi vede la mail (destinatario, o invitato per una
   * riunione): la condizione dell'estratto, e quindi del riassunto. Un non
   * destinatario che vede una proposta passata non riceve né l'uno né l'altro.
   */
  seesMail = true,
): Promise<MailProposal> {
  const stored = proposal.classification as StoredV2;
  const status = publicStatus(proposal);
  // «Quale progetto?»: solo i progetti incerti che chi guarda vede (review F2, punto 7).
  const choose = stored.choose?.projectIds ? await seenOf(db, viewer.id, stored.choose.projectIds) : undefined;
  const rawActions = choose ? [{ type: "choose_project", args: { projectIds: choose } }] : (stored.actions ?? []);
  // Il riassunto (10 dic 2026) esce SOLO su una «Quale progetto?», dove non ci sono
  // azioni a descrivere la mail. Nasce da un prompt con task e membri dei progetti
  // di TUTTI i destinatari: lo riceve solo chi vede tutti i candidati, e alle
  // condizioni dell'estratto (invariante «La proposta CONDIVISA»,
  // docs/invariants/mail-calendar.md).
  const seesAllCandidates = choose !== undefined && new Set(choose).size === new Set(stored.choose?.projectIds ?? []).size;

  // I codici delle task nominate, in una query.
  const ticketIds = rawActions.map((a) => a.args?.ticketId).filter((id): id is string => typeof id === "string");
  const codes = new Map<string, string>();
  if (ticketIds.length > 0) {
    const rows = await db
      .select({ id: tickets.id, number: tickets.number, code: projects.code })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(inArray(tickets.id, ticketIds));
    for (const row of rows) codes.set(row.id, row.code ? `${row.code}-${row.number}` : `#${row.number}`);
  }
  const actions: MailProposalAction[] = rawActions.map((a) => ({
    type: a.type as MailProposalAction["type"],
    args: a.args ?? {},
    label: t(lang, `mailProposal.action.${a.type}`, {
      title: String(a.args?.title ?? ""),
      name: String(a.args?.name ?? ""),
      ticket: codes.get(String(a.args?.ticketId ?? "")) ?? "",
    }),
  }));

  const open = status === "open";
  // Chiusura per azione (0263, Task 10): le azioni chiuse DA SOLE, dalla riga
  // della proposta (mai dal jsonb della notifica). Stanno in `blockedIndices`
  // come quelle senza permesso, ma «Conferma» e «Già fatta» si calcolano sul
  // RESTO: un'azione chiusa non blocca la conferma delle altre.
  const autoDone = choose ? [] : (proposal.autoDone ?? []).filter((r) => r.index >= 0 && r.index < actions.length);
  const closedIndices = new Set(autoDone.map((r) => r.index));
  const permissionBlocked = choose
    ? []
    : actions.flatMap((a, index) => {
        const needed = permissionForMailAction(a.type);
        return needed && !permissions.has(needed) ? [index] : [];
      });
  const blockedIndices = [...new Set([...permissionBlocked, ...closedIndices])].sort((a, b) => a - b);
  const openActions = actions.filter((_, index) => !closedIndices.has(index));
  // Una proposta PASSATA resta da decidere: la conferma chi ha i permessi.
  const decidable = open || status === "handed";
  const canConfirm = decidable && !choose && openActions.length > 0 && permissionBlocked.every((index) => closedIndices.has(index));

  // Solo le azioni ancora aperte: un incaricato di un'azione chiusa da sola non si aggiunge più (0263).
  const outside = await outsiderIdsOf(db, proposal.projectId, rawActions.filter((_, index) => !closedIndices.has(index)));
  const outsiders: { userId: string; name: string }[] = outside.length > 0 ? await peopleByIds(db, outside) : [];

  const recipients = await db
    .select({ userId: emailProposalRecipients.userId })
    .from(emailProposalRecipients)
    .where(eq(emailProposalRecipients.proposalId, proposal.id));
  const sharedWith = await peopleByIds(
    db,
    recipients.map((r) => r.userId).filter((id) => id !== viewer.id),
  );
  const [decidedBy] = proposal.decidedByUserId ? await peopleByIds(db, [proposal.decidedByUserId]) : [];
  const [handedBy] = proposal.handedByUserId ? await peopleByIds(db, [proposal.handedByUserId]) : [];

  // La riga d'origine: il messaggio nella casella di chi guarda, se ce l'ha.
  const [own] = await db
    .select({
      id: emailMessages.id,
      threadId: emailMessages.threadId,
      accountId: emailMessages.accountId,
      fromAddress: emailMessages.fromAddress,
      fromName: emailMessages.fromName,
      subject: emailMessages.subject,
    })
    .from(emailMessages)
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .where(
      and(
        eq(googleAccounts.userId, viewer.id),
        sql`coalesce(${emailMessages.rfcMessageId}, 'gmail:' || ${emailMessages.accountId} || ':' || ${emailMessages.gmailMessageId}) = ${proposal.rfcMessageId}`,
      ),
    )
    .limit(1);

  // F5a: una proposta di riunione dice da QUALE riunione viene; il messaggio è
  // la MIA copia dell'email di Gemini, se l'ho (mai la copia di un altro).
  const meeting = proposal.audience === "meeting_invitees" && proposal.meetingNoteId ? await meetingOriginFor(db, viewer.id, proposal.meetingNoteId) : null;
  const summaryVisible = seesMail && seesAllCandidates && !(meeting && !meeting.ownMessageId);
  // Chiusure automatiche: una proposta risolta da una mail del thread porta la
  // sua chiusura, con «Riapri» per i destinatari (`authorize` di `closures.ts`).
  const resolved = proposal.status === "ignored" && (proposal.outcome as { type?: unknown } | null)?.type === "resolved_by_message";
  const closure = resolved ? (await latestAppliedClosures(db, "email_proposal", [proposal.id])).get(proposal.id) : undefined;
  // Il ripiego `ignored` dopo una chiusura parziale porta `action_indices`: quella
  // riga non si riapre dalla proposta (`reopenClosure` → `not_applied`), «Riapri» sta sulle voci nate.
  const perAction = closure
    ? (await db.select({ actionIndices: closures.actionIndices }).from(closures).where(eq(closures.id, closure.id)))[0]?.actionIndices != null
    : false;
  return {
    ...(closure ? { closure: { ...closure, canReopen: isRecipient && !perAction } } : {}),
    id: proposal.id,
    seemsDoneBy: OPEN_STATUSES.has(proposal.status) ? seemsDoneBy : null,
    // Chiusura per azione (0263): derivato da `auto_done`, quindi lo vede anche una card vecchia.
    autoDone: autoDone.map((r) => ({
      index: r.index,
      result: r.result ? { kind: r.result.kind as MailProposal["results"][number]["kind"], id: r.result.id, code: r.result.code } : null,
      at: r.at,
    })),
    kind: meeting ? "meeting" : "email",
    calendarOrigin: null,
    meetingOrigin: meeting?.origin ?? null,
    messageId: meeting ? meeting.ownMessageId : (own?.id ?? proposal.emailMessageId),
    // Un «Quale progetto?» sta sotto un progetto che chi guarda vede.
    projectId: choose?.[0] ?? proposal.projectId,
    status,
    // La riga: l'ordine di «Da decidere» la segue (una riproposta resta in alto); la catena a parte.
    createdAt: proposal.createdAt.toISOString(),
    chainCreatedAt: dates?.chainCreatedAt ?? null,
    updatedAt: dates?.updatedAt ?? null,
    sources: dates?.sources ?? [],
    excerpt: meeting && !meeting.ownMessageId ? "" : (excerpt ?? "").slice(0, 500),
    // Il riassunto del modello: dove l'estratto è nascosto, lo è anche lui.
    summary: summaryVisible ? summaryOf(stored) : null,
    actions,
    canConfirm,
    // «Già fatta» (1 dic 2026): la regola della conferma, con `backlog.edit`
    // per una richiesta (nasce archiviata, M3: `permissionForMailAlreadyDone`).
    canAlreadyDone: canConfirm && openActions.every((a) => {
      const needed = permissionForMailAlreadyDone(a.type);
      return !needed || permissions.has(needed);
    }),
    // Niente da passare se tutte le azioni sono già chiuse da sole (0263).
    canHand: open && !choose && !canConfirm && openActions.length > 0,
    // Una proposta eseguita in parte non si sposta: separerebbe le voci nate dalla loro proposta (design B3).
    canReassign: open && !choose && actions.length > 0 && closedIndices.size === 0 && actions.every((a) => PORTABLE_TYPES.has(a.type)),
    editable: canConfirm,
    blockedIndices,
    outsiders,
    decidedBy: decidedBy ?? null,
    decidedAt: proposal.decidedAt?.toISOString() ?? null,
    confirmedIndices: proposal.confirmedIndices ?? [],
    results: (proposal.results ?? []).map((r) => ({ kind: r.kind as MailProposal["results"][number]["kind"], id: r.id, code: r.code })),
    alreadyDone: status === "confirmed" && isAlreadyDoneOutcome(proposal.outcome),
    // Eseguita da sola da una mail del thread (3 dic 2026): `applyClosure` con l'esecutore.
    closedByMessage: status === "confirmed" && isAutoClosedOutcome(proposal.outcome),
    error: proposal.error,
    handedAt: proposal.handedAt?.toISOString() ?? null,
    handedBy: handedBy ?? null,
    sharedWith,
    origin: own
      ? {
          threadId: own.threadId,
          accountId: own.accountId,
          from: own.fromName ? `${own.fromName} <${own.fromAddress}>` : own.fromAddress,
          subject: own.subject,
        }
      : null,
  };
}

async function peopleByIds(db: Db, ids: readonly string[]): Promise<{ userId: string; name: string }[]> {
  if (ids.length === 0) return [];
  const rows = await db.select({ userId: users.id, name: personName }).from(users).where(inArray(users.id, [...ids]));
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Gli incaricati proposti che NON vedono il progetto: membri espliciti E full
 * admin impliciti (`projectViewerIds`), la stessa regola che la decisione
 * accetta — un full admin incaricato non è un esterno (review renderer F2).
 * È anche l'unico elenco che «aggiungi come Contributor» può toccare.
 */
export async function outsiderIdsOf(db: Db, projectId: string, actions: readonly { type: string; args?: Record<string, unknown> }[]): Promise<string[]> {
  const assignees = assigneeIdsOf(actions);
  if (assignees.length === 0) return [];
  const viewers = new Set(await projectViewerIds(db, projectId));
  return [...new Set(assignees.filter((id) => !viewers.has(id)))];
}

/** Gli incaricati proposti dalle azioni (create_task, la patch di update_ticket). */
export function assigneeIdsOf(actions: readonly { type: string; args?: Record<string, unknown> }[]): string[] {
  return [
    ...new Set(
      actions
        .map((a) => (a.type === "update_ticket" ? (a.args?.patch as Record<string, unknown> | undefined)?.assigneeId : a.args?.assigneeId))
        .filter((id): id is string => typeof id === "string"),
    ),
  ];
}

async function seenOf(db: Db, userId: string, projectIds: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of projectIds) if (await projectPermissionsOfUser(db, userId, id)) out.push(id);
  return out;
}

/**
 * I permessi con cui chi guarda vede una proposta condivisa: quelli del suo
 * progetto — o, per un «Quale progetto?», del primo progetto incerto che vede
 * (la domanda arriva a chi ne vede ALMENO UNO, review F2, punto 7). `null` =
 * non la vede.
 */
export async function proposalPermissionsOf(
  db: Db,
  userId: string,
  proposal: { projectId: string; classification: unknown },
): Promise<ReadonlySet<ProjectPermission> | null> {
  const choose = (proposal.classification as { choose?: { projectIds?: string[] } } | null)?.choose?.projectIds;
  if (!choose) return projectPermissionsOfUser(db, userId, proposal.projectId);
  for (const id of choose) {
    const permissions = await projectPermissionsOfUser(db, userId, id);
    if (permissions) return permissions;
  }
  return null;
}


type Decider = { userId: string; name: string } | null | undefined;

/**
 * Registro, A11 r.1414, la posta: in una risposta di `/api/me/mail/proposals`
 * (una proposta, un elenco, il 409 `already_handled`) chi ha deciso o passato
 * la proposta e che chi guarda non conosce diventa `hidden-<n>` col nome
 * vuoto. Chi compare nell'email (mittente, to, cc) o fra gli invitati è
 * conosciuto per quella proposta (decisione di 46 del 23 nov 2026): gli
 * altri destinatari (`sharedWith`) e gli incaricati (`outsiders`, gli
 * argomenti delle azioni) restano veri, e chi è fra loro resta vero anche
 * come `decidedBy`/`handedBy`. Senza decisori diversi da chi guarda, nessuna query.
 */
/** Le risposte già mascherate (il 409 `already_handled`, M-2): l'hook della rotta non le rifà. */
const masked_ = new WeakSet<object>();
export const alreadyMasked = (payload: unknown): boolean => typeof payload === "object" && payload !== null && masked_.has(payload);

/**
 * Revisione 3bbe2ddc6..444b8b773, M-2: chi la mail di una proposta nomina (gli
 * altri destinatari, gli incaricati fuori dal progetto). È ciò che nella vista
 * sta in `sharedWith` e `outsiders`, per il 409 `already_handled`, che non li porta.
 */
export async function mailParticipantIds(db: Db, proposalId: string): Promise<string[]> {
  const [row] = await db.select({ projectId: emailProposals.projectId, classification: emailProposals.classification }).from(emailProposals).where(eq(emailProposals.id, proposalId));
  // Lotto 9, voce 2 (d): una proposta del calendario CONDIVISA nomina i suoi destinatari.
  if (!row) return calendarParticipantIds(db, proposalId);
  const recipients = await db.select({ userId: emailProposalRecipients.userId }).from(emailProposalRecipients).where(eq(emailProposalRecipients.proposalId, proposalId));
  const outside = row.projectId ? await outsiderIdsOf(db, row.projectId, (row.classification as StoredV2 | null)?.actions ?? []) : [];
  return [...recipients.map((r) => r.userId), ...outside];
}

export async function maskMailDeciders<T>(db: Db, viewer: Pick<SessionUser, "id" | "instancePermissions">, payload: T, opts?: { inMail: readonly string[] }): Promise<T> {
  if (payload === null || typeof payload !== "object") return payload;
  const list = (payload as { items?: unknown }).items;
  const items: Record<string, unknown>[] = Array.isArray(list) ? (list as Record<string, unknown>[]) : [payload as Record<string, unknown>];
  const deciders = (item: Record<string, unknown>) => [item.decidedBy as Decider, item.handedBy as Decider];
  if (!items.some((i) => deciders(i).some((d) => d && d.userId !== viewer.id))) return payload;
  const hidden = await hiddenFor(db, viewer, items.flatMap((i) => deciders(i).map((d) => d?.userId)));
  const masked = items.map((item) => {
    const inMail = new Set<string>(opts?.inMail ?? []);
    for (const key of ["sharedWith", "outsiders"] as const) {
      for (const p of (item[key] as { userId: string }[] | undefined) ?? []) inMail.add(p.userId);
    }
    const mask = (d: Decider): Decider => (d && !inMail.has(d.userId) && !hidden.knows(d.userId) ? { userId: hidden.person(d.userId), name: "" } : d);
    const out = { ...item };
    if ("decidedBy" in item) out.decidedBy = mask(item.decidedBy as Decider);
    if ("handedBy" in item) out.handedBy = mask(item.handedBy as Decider);
    return out;
  });
  const out = (Array.isArray(list) ? { ...payload, items: masked } : masked[0]) as T;
  if (opts && out && typeof out === "object") masked_.add(out);
  return out;
}

/**
 * Rimandi, lotto 4 (§4): quante proposte CONDIVISE aperte ha ogni conversazione
 * di una pagina, con la regola di `listMailProposals({ thread })` (una regola,
 * due letture: il badge della riga è il numero che si trova aprendola). Una
 * proposta conta se la sua chiave è un messaggio del thread nella casella di
 * chi guarda, OPPURE (riunione) la sua nota è di quei messaggi; aperta e non
 * passata; col progetto visibile ADESSO; e chi guarda ne è destinatario (per
 * una riunione: chi la vede ora, `canSeeMeeting`). Una volta per thread.
 * Le proposte di prima (`mailbox_owner`) le conta il chiamante.
 */
export async function openSharedProposalsByThread(db: Db, viewerId: string, threadIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (threadIds.length === 0) return out;
  const rows = await db
    .selectDistinct({ threadId: emailMessages.threadId, proposal: emailProposals, recipient: emailProposalRecipients.userId })
    .from(emailMessages)
    .innerJoin(googleAccounts, eq(googleAccounts.id, emailMessages.accountId))
    .innerJoin(
      emailProposals,
      sql`(${emailProposals.rfcMessageId} = coalesce(${emailMessages.rfcMessageId}, 'gmail:' || ${emailMessages.accountId} || ':' || ${emailMessages.gmailMessageId})
        or ${emailProposals.meetingNoteId} in (select n.id from meeting_notes n where n.rfc_message_id = ${emailMessages.rfcMessageId}))
        and ${emailProposals.audience} in ('mail_recipients', 'meeting_invitees')
        and ${emailProposals.status} in ('classified', 'proposed') and ${emailProposals.handedAt} is null`,
    )
    .leftJoin(emailProposalRecipients, and(eq(emailProposalRecipients.proposalId, emailProposals.id), eq(emailProposalRecipients.userId, viewerId)))
    .where(and(eq(googleAccounts.userId, viewerId), inArray(emailMessages.threadId, [...threadIds])));
  const counted = new Set<string>();
  for (const { threadId, proposal, recipient } of rows) {
    const key = `${threadId}:${proposal.id}`;
    if (counted.has(key)) continue;
    if (!(await proposalPermissionsOf(db, viewerId, proposal))) continue;
    const isRecipient =
      proposal.audience === "meeting_invitees" ? Boolean(proposal.meetingNoteId && (await canSeeMeeting(db, proposal.meetingNoteId, viewerId))) : recipient !== null;
    if (!isRecipient) continue;
    counted.add(key);
    out.set(threadId, (out.get(threadId) ?? 0) + 1);
  }
  return out;
}
