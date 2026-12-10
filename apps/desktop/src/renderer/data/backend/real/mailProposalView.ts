import type { MailProposal as ServerProposal, MailProposalActionType } from "@stubwise/shared";
import type { MailProposal, MailProposalAutoDone, MailProposalSeemsDone, MailProposalSourceRef, MailProposalView, ProposedAction } from "../../types";
import { threadKey } from "./mailKeys";
import { itemClosureOf } from "./itemClosure";

// Una proposta della F2 (`MailProposal` di `@stubwise/shared`, la rotta
// `/api/me/mail/proposals`) come la legge la Posta del prototipo. Le azioni
// prendono i nomi e gli argomenti del prototipo (la scheda le dice a parole e
// le modifica sul posto), con la frase del server come riassunto. Permessi,
// incaricati fuori dal progetto, condivisione e origine li calcola il
// server: qui non si deducono.

type Args = Record<string, unknown>;

/** Il tipo del server, la funzione del prototipo e i suoi argomenti. */
const ACTION_OF: Record<
  MailProposalActionType,
  (args: Args) => { fn: ProposedAction["fn"]; args: Args }
> = {
  create_task: (a) => ({ fn: "createTask", args: a }),
  create_backlog_item: (a) => ({ fn: "createRequest", args: a }),
  update_ticket: ({ ticketId, ...rest }) => ({ fn: "updateTask", args: { id: ticketId, ...rest } }),
  comment_ticket: ({ ticketId, ...rest }) => ({
    fn: "addComment",
    args: { taskId: ticketId, ...rest },
  }),
  create_milestone: (a) => ({ fn: "createMilestone", args: a }),
  record_decision: ({ ticketId, ...rest }) => ({
    fn: "recordDecision",
    args: ticketId === undefined ? rest : { taskId: ticketId, ...rest },
  }),
  choose_project: (a) => ({ fn: "chooseProject", args: a }),
  // F3b: il promemoria di una serie del calendario, «Visto» (non crea nulla).
  acknowledge_reminder: (a) => ({ fn: "acknowledgeReminder", args: a }),
};

const person = (p: { userId: string; name: string }) => ({ personId: p.userId, name: p.name });

/**
 * F3b (task 7 di 72): le proposte del calendario nella stessa lista, con
 * `kind: "calendar"`, `messageId` null e l'origine dell'evento in
 * `calendarOrigin`. Un server di prima non manda `kind` (default «email»);
 * la build web non parsa (`as`), quindi `?? null` qui.
 */
function calendarOriginOf(
  origin: ServerProposal["calendarOrigin"] | undefined,
): MailProposalView["origin"] {
  if (!origin) return null;
  return {
    kind: "calendar",
    eventId: origin.eventId,
    title: origin.title ?? "",
    startsAt: origin.startsAt,
    allDay: origin.allDay === true,
  };
}

/**
 * F5 (bozza del piano): una proposta di una riunione registrata, con
 * `kind: "meeting"` e l'origine in `meetingOrigin` (a parte, come
 * `calendarOrigin`). Finché lo schema non la porta si legge cruda: il tipo
 * apre `kind` e il campo nuovo.
 */
type MeetingOrigin = {
  /** F5a (72): la riunione; tutto il resto è di CHI GUARDA. */
  noteId?: string;
  eventId: string | null;
  accountId?: string | null;
  /** La MIA copia dell'email di Gemini; null all'invitato che non l'ha (Q-A = a). */
  threadId: string | null;
  title?: string | null;
  at: string;
};
function meetingOriginOf(o: MeetingOrigin | null | undefined): MailProposalView["origin"] {
  if (!o) return null;
  return {
    kind: "meeting",
    ...(o.noteId ? { noteId: o.noteId } : {}),
    eventId: o.eventId ?? null,
    // La conversazione dell'email di Gemini, come chiave dell'app (casella + thread).
    threadId:
      o.threadId === null ? null : o.accountId ? threadKey(o.accountId, o.threadId) : o.threadId,
    title: o.title ?? "",
    at: o.at,
  };
}

/**
 * «Sembra fatta» com'è arrivato, letto con difesa (la build web non parsa):
 * senza `kind` è un rilascio, gli indici mancanti valgono la proposta intera.
 * Null per un rilascio senza id. Una mail può arrivare senza id né oggetto:
 * chi guarda non è fra i suoi indirizzi (il server non glieli manda).
 */
export function seemsDoneOf(raw: unknown): MailProposalSeemsDone | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const kind = r.kind === "mail" ? "mail" : "release";
  const seems: MailProposalSeemsDone = {
    kind,
    releaseId: str(r.releaseId),
    code: str(r.code),
    emailMessageId: str(r.emailMessageId),
    subject: str(r.subject),
    actionIndices: Array.isArray(r.actionIndices) ? r.actionIndices.filter((i): i is number => Number.isInteger(i)) : [],
  };
  // Una mail senza id è legittima: chi non è fra gli indirizzi della mail non ne riceve né id né oggetto.
  if (kind === "release" && !seems.releaseId) return null;
  return seems;
}

/** Le azioni chiuse da sole com'erano nella risposta; [] se il campo manca o è storto. */
export function autoDoneOf(raw: unknown): MailProposalAutoDone[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const r = x as Record<string, unknown>;
    if (!Number.isInteger(r.index) || typeof r.at !== "string") return [];
    const res = r.result as Record<string, unknown> | null | undefined;
    const result =
      res && typeof res === "object" && typeof res.kind === "string" && typeof res.id === "string"
        ? { kind: res.kind, id: res.id, code: typeof res.code === "string" ? res.code : null }
        : null;
    return [{ index: r.index as number, result, at: r.at }];
  });
}

const SOURCE_ROLES = new Set<MailProposalSourceRef["role"]>(["origin", "superseded", "auto_done", "closure", "seems_done"]);

/**
 * Le fonti com'erano nella risposta (date e fonti, 10 dic 2026); [] se il
 * campo manca (un server di prima: la build web non parsa) o è storto. Un
 * ruolo che questo client non conosce si salta.
 */
export function sourcesOf(raw: unknown): MailProposalSourceRef[] {
  if (!Array.isArray(raw)) return [];
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return raw.flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const r = x as Record<string, unknown>;
    if (!SOURCE_ROLES.has(r.role as MailProposalSourceRef["role"])) return [];
    const kind = r.kind === "release" ? "release" : "email";
    const thread = r.thread as Record<string, unknown> | null | undefined;
    const threadId = thread && typeof thread.accountId === "string" && typeof thread.threadId === "string" ? threadKey(thread.accountId, thread.threadId) : null;
    return [
      {
        kind,
        role: r.role as MailProposalSourceRef["role"],
        at: str(r.at),
        from: str(r.from),
        subject: str(r.subject),
        threadId,
        messageId: threadId ? str(r.messageId) : null,
        releaseCode: str(r.releaseCode),
        actionIndices: Array.isArray(r.actionIndices) ? r.actionIndices.filter((i): i is number => Number.isInteger(i)) : [],
      },
    ];
  });
}

export function proposalViewOf(raw: ServerProposal): MailProposalView {
  const p = raw as Omit<ServerProposal, "kind"> & {
    kind?: string;
    meetingOrigin?: MeetingOrigin | null;
  };
  const fromMeeting = p.kind === "meeting";
  const fromCalendar = p.kind === "calendar";
  const calendarOrigin = fromCalendar ? calendarOriginOf(p.calendarOrigin ?? null) : null;
  const actions = p.actions.flatMap<ProposedAction>((a) => {
    const map = ACTION_OF[a.type];
    // Un tipo che questo client non conosce (`readerSchema`): non lo propone.
    if (!map) return [];
    return [{ ...map({ ...a.args }), summary: a.label }];
  });
  const proposal: MailProposal = {
    id: p.id,
    // Una riunione: la sorgente è la trascrizione, e il messaggio è l'email di Gemini.
    source: fromCalendar ? "calendar" : fromMeeting ? "transcript" : "email",
    // Il messaggio d'origine (`email_messages.id`): è il `messageId` dei messaggi della Posta;
    // per il calendario, l'evento.
    sourceId: fromCalendar ? (p.calendarOrigin?.eventId ?? "") : (p.messageId ?? ""),
    projectId: p.projectId,
    actions,
    excerpt: p.excerpt,
    createdAt: p.createdAt,
    status: p.status,
    decidedById: p.decidedBy?.userId ?? null,
    decidedAt: p.decidedAt,
    resultCodes: p.results.flatMap((r) => (r.code ? [r.code] : [])),
    error: p.error,
    handedAt: p.handedAt,
    handedById: p.handedBy?.userId ?? null,
  };
  if (p.confirmedIndices.length > 0) proposal.confirmedActions = [...p.confirmedIndices];
  // Il riassunto (10 dic 2026): la build web non parsa, un server di prima non lo manda.
  const summary = p.summary ?? null;
  if (summary !== null && summary.trim() !== "") proposal.summary = summary;
  // «Già fatta» (1 dic 2026): la build web non parsa (`as`), quindi un server
  // di prima arriva senza i campi: assenti = no.
  if (p.alreadyDone === true) proposal.alreadyDone = true;
  // Chiusa da sola da una mail (3 dic 2026): campo nuovo, stessa difesa.
  if ((p.closedByMessage ?? false) === true) proposal.closedByMessage = true;
  // «Sembra fatta» (proposte superate, parte C; chiusure fra thread, 0263): campo
  // nuovo, stessa difesa. La forma di prima (`{ releaseId, code }`) è un rilascio
  // sulla proposta intera; ogni campo nuovo può mancare.
  const seems = seemsDoneOf((p as { seemsDoneBy?: unknown }).seemsDoneBy);
  if (seems) proposal.seemsDoneBy = seems;
  // Chiusura per azione (0263): le azioni chiuse da sole. Un server di prima non lo manda.
  const autoDone = autoDoneOf((p as { autoDone?: unknown }).autoDone);
  if (autoDone.length > 0) proposal.autoDone = autoDone;
  // Date e fonti (10 dic 2026): campi nuovi, stessa difesa (assenti = mai cambiata, nessuna fonte).
  const updatedAt = (p as { updatedAt?: unknown }).updatedAt;
  if (typeof updatedAt === "string") proposal.updatedAt = updatedAt;
  const chainCreatedAt = (p as { chainCreatedAt?: unknown }).chainCreatedAt;
  if (typeof chainCreatedAt === "string") proposal.chainCreatedAt = chainCreatedAt;
  const sources = sourcesOf((p as { sources?: unknown }).sources);
  if (sources.length > 0) proposal.sources = sources;
  return {
    proposal,
    canConfirm: p.canConfirm,
    canAlreadyDone: p.canAlreadyDone ?? false,
    canHand: p.canHand,
    canReassign: p.canReassign,
    outsiders: p.outsiders.map(person),
    decidedBy: p.decidedBy ? person(p.decidedBy) : null,
    sharedWith: p.sharedWith.map(person),
    editable: p.editable,
    // Chiusure automatiche: risolta da una mail del thread, con «Riapri» per i destinatari.
    ...itemClosureOf(p.closure),
    origin: fromCalendar
      ? calendarOrigin
      : fromMeeting
        ? meetingOriginOf(p.meetingOrigin)
        : p.origin
          ? {
              kind: "email",
              threadId: threadKey(p.origin.accountId, p.origin.threadId),
              from: p.origin.from,
              subject: p.origin.subject ?? "",
            }
          : null,
  };
}
