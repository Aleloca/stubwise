import i18n from "../../i18n";
import { applyActions } from "../api-mutations";
import { noteMailSource, noteProductSource } from "../productDocs/sourceEvents";
import { PEOPLE } from "../seed/people";
import { isHiddenId, personMasker } from "../access/hidden";
import { copy, gate, newId, now, state, visibleProjectIds } from "../store";
import { forbidden, invalid, notFound, writer } from "../writer";
import { canReadEvent } from "../calendar/visibility";
import type {
  MailMessage,
  MailProposal,
  MailProposalFilters,
  MailProposalOrigin,
  MailProposalView,
  ProposedAction,
} from "../types";
import { can, viewerFor } from "../viewer";
import { roleIdOf } from "../access/index";
import { judgeJoin, writeJoin } from "../admin/members";
import type { AdminRefusal } from "../admin/types";
import { requireReauth } from "../auth/reauth";
import {
  calendarParticipants,
  canDoActions,
  canSeeMessage,
  calendarChoices,
  canSeeMailProposal,
  canSeeTranscript,
  isProjectMember,
  isProposalRecipient,
} from "./visibility";

// Le proposte della posta (area 6): una per email (Message-ID) e progetto,
// condivisa fra i destinatari membri del progetto. Chi la vede lo decide
// `canSeeMailProposal` (visibility.ts); una proposta che chi agisce non vede
// è `not_found`, come una che non esiste (R-G5).
//
// Chi decide per primo la chiude per tutti: dopo `gate()` ogni scrittura
// controlla lo stato e lo cambia senza altre attese, quindi la seconda di due
// decisioni quasi insieme trova la proposta già chiusa (`already_handled`,
// con chi l'ha decisa). Una proposta passata al progetto (`handed`) resta da
// decidere, ma solo per chi ha il permesso (come `google.proposal_handed`).
// «Passa al progetto» è di chi NON può confermarla: chi ha il permesso di
// ogni azione conferma o ignora, e un suo «Passa» è `invalid_action` (la UI
// non glielo offre: `canHand` è falso).
// La conferma esegue le azioni con `applyActions` di `api-mutations.ts`, lo
// stesso «tutto o niente» delle proposte di Claude.

const invalidAction = () => new Error("invalid_action");

/**
 * Una persona di una proposta come la legge chi guarda (r.1414): vera se la
 * conosce o se sta nelle intestazioni dell'email o fra gli invitati
 * dell'evento (scelta di 46), altrimenti il segnaposto di `mask`.
 */
function personOfProposal(me: string, p: MailProposal, mask = personMasker(me)) {
  const headers = new Set(sharersOf(p));
  return <T extends string | null | undefined>(id: T): T =>
    typeof id === "string" && headers.has(id) ? id : mask(id);
}

/** Già decisa: `byId` è chi l'ha decisa, col segnaposto se chi guarda non lo conosce. */
function alreadyHandled(me: string, p: MailProposal, byId = p.decidedById): Error {
  return Object.assign(new Error("already_handled"), { byId: personOfProposal(me, p)(byId) });
}

/** Le funzioni che una proposta della posta può eseguire. */
const MAIL_FNS: ReadonlySet<ProposedAction["fn"]> = new Set([
  "createTask",
  "updateTask",
  "addComment",
  "createRequest",
  "recordDecision",
  "createMilestone",
  "acknowledgeReminder",
]);

/** Quelle che si spostano su un altro progetto (non puntano a oggetti del progetto). */
const PORTABLE_FNS: ReadonlySet<ProposedAction["fn"]> = new Set([
  "createTask",
  "createRequest",
  "recordDecision",
  "createMilestone",
]);

/**
 * Campi che chi conferma non cambia: il progetto, l'oggetto toccato e
 * l'origine. Il testo di una decisione lo rifà comunque il template.
 */
const FIXED_ARGS = new Set(["projectId", "id", "taskId", "source"]);

/** Le azioni che nascono nel progetto della proposta (`args.projectId`). */
const CREATING_FNS: ReadonlySet<ProposedAction["fn"]> = PORTABLE_FNS;

const personName = (id: string) => PEOPLE.find((p) => p.id === id)?.name ?? id;

const isChoosing = (p: MailProposal) => p.actions.some((a) => a.fn === "chooseProject");

/** Ancora da decidere: aperta, o passata al progetto (per chi ha il permesso). */
const isPending = (p: MailProposal) => p.status === "open" || p.status === "handed";

const canDo = canDoActions;

const isPerson = (id: unknown): boolean => PEOPLE.some((p) => p.id === id);

/** L'incaricato di un'azione (creare o aggiornare una task), se ne ha uno. */
function assigneeOf(a: ProposedAction): unknown {
  if (a.fn === "createTask") return a.args.assigneeId;
  if (a.fn === "updateTask")
    return (a.args.patch as Record<string, unknown> | undefined)?.assigneeId;
  return undefined;
}

/** Gli incaricati delle azioni che non sono nel progetto. */
function outsidersOf(p: MailProposal, actions: ProposedAction[]): string[] {
  const ids = new Set<string>();
  for (const a of actions) {
    const assignee = assigneeOf(a);
    if (typeof assignee === "string" && !isProjectMember(assignee, p.projectId)) ids.add(assignee);
  }
  return [...ids];
}

/**
 * La regola di `reassignMailProposal`, senza il progetto di arrivo: aperta,
 * non di calendario né da scegliere, da un'email che chi guarda riceve, con
 * sole azioni portabili.
 */
/** Gli indici delle azioni chiuse DA SOLE (0263): i bottoni agiscono sul resto. */
function closedIndexes(p: MailProposal): Set<number> {
  return new Set((p.autoDone ?? []).map((d) => d.index));
}

/** Le azioni ancora aperte (non chiuse da sole). */
function openActions(p: MailProposal): ProposedAction[] {
  const closed = closedIndexes(p);
  return p.actions.filter((_, i) => !closed.has(i));
}

function reassignable(me: string, p: MailProposal): boolean {
  return (
    p.status === "open" &&
    // Eseguita in parte (0263): spostarla separerebbe le voci nate dalla loro proposta.
    closedIndexes(p).size === 0 &&
    p.source !== "calendar" &&
    !isChoosing(p) &&
    isProposalRecipient(me, p) &&
    p.actions.every((a) => PORTABLE_FNS.has(a.fn))
  );
}

function canConfirmNow(me: string, p: MailProposal): boolean {
  const rest = openActions(p);
  return isPending(p) && !isChoosing(p) && rest.length > 0 && canDo(me, p, rest);
}

/**
 * «Già fatta» chiede ciò che chiede la conferma e, per una richiesta, anche
 * `backlog.edit`: la richiesta nasce ARCHIVIATA, un atto da chi cura il
 * backlog (come il server, `permissionForMailAlreadyDone`, revisione M3).
 */
function canMarkAlreadyDone(me: string, p: MailProposal, actions: ProposedAction[]): boolean {
  return (
    canDo(me, p, actions) &&
    (!actions.some((a) => a.fn === "createRequest") || can(viewerFor(me), "backlog.edit", p.projectId))
  );
}

/**
 * La proposta come la vede chi guarda. Di una `chooseProject` restano solo
 * i progetti di cui è membro (e le loro azioni): gli altri non li nomina.
 */
function viewOf(
  me: string,
  p: MailProposal,
  mask: ReturnType<typeof personMasker> = personMasker(me),
): MailProposalView {
  const proposal = copy(p);
  // R.1414, scelta di 46 (lotto 3): chi sta nelle intestazioni dell'email (o
  // fra gli invitati dell'evento) è conosciuto per QUESTA proposta; chi l'ha
  // decisa, passata o ha scelto il progetto, se chi guarda non lo conosce, è
  // il segnaposto della risposta, senza nome. Gli incaricati delle azioni e
  // `outsiders` restano veri, come sul server (72): li chiede il gesto
  // «Aggiungere come Contributor?», e vengono dall'email.
  const hide = personOfProposal(me, p, mask);
  const nameFor = (id: string) => (isHiddenId(hide(id)) ? "" : personName(id));
  proposal.decidedById = hide(proposal.decidedById);
  proposal.handedById = hide(proposal.handedById);
  if (proposal.projectChosenById !== undefined)
    proposal.projectChosenById = hide(proposal.projectChosenById);
  // Il riassunto (10 dic 2026), come il server: su una «Quale progetto?» solo a
  // chi vede TUTTI i candidati (potrebbe parlare degli altri).
  let seesAllCandidates = true;
  for (const a of proposal.actions) {
    if (a.fn !== "chooseProject") continue;
    // Del calendario (lotto 9, voce 2 (a)): solo i candidati in cui chi guarda può confermare.
    const ids =
      p.source === "calendar"
        ? calendarChoices(me, p)
        : ((a.args.projectIds as string[] | undefined) ?? []).filter((id) => isProjectMember(me, id));
    if (ids.length < new Set((a.args.projectIds as string[] | undefined) ?? []).size) seesAllCandidates = false;
    const byProject = (a.args.actionsByProject ?? {}) as Record<string, ProposedAction[]>;
    a.args = {
      ...a.args,
      projectIds: ids,
      actionsByProject: Object.fromEntries(ids.map((id) => [id, byProject[id] ?? []])),
    };
  }
  // Di una riunione l'estratto è il riassunto: a chi non c'era (una
  // proposta passata) restano solo le azioni (R-I24).
  const recipient = isProposalRecipient(me, p);
  // E, come il server della F5a (fix di review di 72), l'estratto lo legge solo
  // chi ha una SUA copia dell'email di Gemini: un invitato senza l'email decide
  // la proposta (decisione M, Q1) ma non legge l'estratto.
  const ownCopy = state.mailMessages.some(
    (m) => m.messageId === p.sourceId && canSeeMessage(me, m),
  );
  if (p.source === "transcript" && (!recipient || !ownCopy)) proposal.excerpt = "";
  // E alle condizioni dell'estratto: chi non vede la mail non legge nemmeno il riassunto.
  // Solo su una «Quale progetto?» (le altre hanno le azioni), come il server.
  if (!recipient || (p.source === "transcript" && !ownCopy) || !isChoosing(p) || !seesAllCandidates) delete proposal.summary;
  const canConfirm = canConfirmNow(me, p);
  const shared = recipient || p.source === "calendar" ? sharersOf(p) : [];
  return {
    proposal,
    canConfirm,
    // «Già fatta»: la regola della conferma, con `backlog.edit` per una richiesta (come il server).
    canAlreadyDone: canConfirm && canMarkAlreadyDone(me, p, openActions(p)),
    canHand: p.status === "open" && p.source !== "calendar" && !isChoosing(p) && !canConfirm,
    // Come il server: un progetto di arrivo che chi guarda VEDE (anche da full admin), non solo di cui è membro.
    canReassign: reassignable(me, p) && [...visibleProjectIds(me)].some((id) => id !== p.projectId),
    outsiders: outsidersOf(p, p.actions).map((personId) => ({
      personId,
      name: personName(personId),
    })),
    decidedBy: p.decidedById ? { personId: hide(p.decidedById), name: nameFor(p.decidedById) } : null,
    sharedWith: shared
      .filter((id) => id !== me && canSeeMailProposal(id, p))
      .map((personId) => ({ personId, name: personName(personId) })),
  };
}

/**
 * Chi potrebbe condividerla: le persone nelle intestazioni dell'email
 * (mittente, `to`, `cc`; le caselle no, rivelerebbero i ccn) o i
 * partecipanti dell'evento. In ordine di intestazione, senza doppioni.
 */
function sharersOf(p: MailProposal): string[] {
  if (p.source === "calendar") return calendarParticipants.of(p.sourceId);
  const ids: string[] = [];
  for (const m of state.mailMessages) {
    if (m.messageId !== p.sourceId) continue;
    for (const a of [m.from, ...m.to, ...(m.cc ?? [])]) {
      if (a.personId && !ids.includes(a.personId)) ids.push(a.personId);
    }
  }
  return ids;
}

function proposalFor(me: string, id: string): MailProposal {
  const p = state.mailProposals.find((x) => x.id === id);
  if (!p || !canSeeMailProposal(me, p)) throw notFound();
  return p;
}

function decide(p: MailProposal, me: string, status: MailProposal["status"]): void {
  p.status = status;
  p.decidedById = me;
  p.decidedAt = now();
  // «Sembra fatta» (proposte superate, parte C): come sul server, ogni uscita
  // dallo stato aperto chiude l'indicazione. Passarla non è un'uscita.
  if (status !== "handed") delete p.seemsDoneBy;
}

// --- letture ------------------------------------------------------------------

/** Le proposte che chi guarda vede, dalla più recente; per email (`sourceId`) e stato. */
export async function listMailProposals(
  filters: MailProposalFilters = {},
): Promise<MailProposalView[]> {
  const me = await gate("mail.listMailProposals");
  const mask = personMasker(me);
  // Una conversazione: i Message-ID dei suoi messaggi.
  const inThread =
    filters.threadId === undefined
      ? null
      : new Set(state.mailMessages.filter((m) => m.threadId === filters.threadId).map((m) => m.messageId));
  return state.mailProposals
    .filter(
      (p) =>
        (filters.sourceId === undefined || p.sourceId === filters.sourceId) &&
        (inThread === null || inThread.has(p.sourceId)) &&
        (filters.status === undefined || p.status === filters.status) &&
        canSeeMailProposal(me, p),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((p) => viewOf(me, p, mask));
}

/** Una proposta. Invisibile o inesistente → `not_found`. */
export async function getMailProposal(id: string): Promise<MailProposalView> {
  const me = await gate("mail.getMailProposal");
  return viewOf(me, proposalFor(me, id));
}

/**
 * Le proposte che aspettano chi guarda («Da decidere» della Home): le aperte
 * che vede, e le passate al progetto che può confermare. Dalla più vecchia.
 */
export async function listMailDecisions(): Promise<MailProposalView[]> {
  const me = await gate("mail.listMailDecisions");
  const mask = personMasker(me);
  return state.mailProposals
    .filter(
      (p) =>
        canSeeMailProposal(me, p) &&
        (p.status === "open" || (p.status === "handed" && canConfirmNow(me, p))),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((p) => ({ ...viewOf(me, p, mask), origin: originFor(me, p) }));
}

/**
 * Da dove viene una proposta, per chi guarda: l'email (mittente, oggetto)
 * solo se la vede; la riunione col titolo dell'evento se lo legge,
 * altrimenti con l'oggetto dell'email di Gemini; l'evento del calendario.
 * Niente se chi guarda non vede l'origine (una proposta passata).
 */
function originFor(me: string, p: MailProposal): MailProposalOrigin | null {
  if (p.source === "calendar") {
    const e = state.calendarEvents.find((x) => x.id === p.sourceId);
    if (!e || !canReadEvent(me, e)) return null;
    return { kind: "calendar", eventId: e.id, title: e.title, startsAt: e.startsAt, allDay: e.allDay };
  }
  const m = state.mailMessages
    .filter((x) => x.messageId === p.sourceId && canSeeMessage(me, x))
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (p.source === "transcript") return meetingOriginFor(me, p, m);
  if (!m) return null;
  return { kind: "email", threadId: m.threadId, from: m.from.name || m.from.email, subject: m.subject };
}

/**
 * L'origine di una proposta di riunione: la riunione (`noteId`) per ogni
 * invitato che la vede; la conversazione solo se ha l'email (Q-A = a).
 */
function meetingOriginFor(
  me: string,
  p: MailProposal,
  mine: MailMessage | undefined,
): MailProposalOrigin | null {
  const copies = state.mailMessages.filter((x) => x.messageId === p.sourceId);
  const transcript = state.meetingTranscripts.find((t) => copies.some((x) => x.id === t.messageId));
  if (!mine && !(transcript && canSeeTranscript(me, transcript))) return null;
  const e = transcript?.eventId
    ? state.calendarEvents.find((x) => x.id === transcript.eventId)
    : undefined;
  const event = e && canReadEvent(me, e) ? e : undefined;
  const first = copies.sort((a, b) => a.at.localeCompare(b.at))[0];
  return {
    kind: "meeting",
    eventId: event?.id ?? null,
    threadId: mine?.threadId ?? null,
    ...(transcript ? { noteId: transcript.messageId } : {}),
    title: event?.title ?? mine?.subject ?? first?.subject ?? "",
    at: event?.startsAt ?? mine?.at ?? first?.at ?? "",
  };
}

// --- scritture ----------------------------------------------------------------

/** L'esito di una conferma: i codici di ciò che è nato, o il motivo per cui non è stata eseguita. */
export type MailProposalOutcome =
  | { status: "confirmed"; resultCodes: string[] }
  | { status: "failed"; error: string }
  /**
   * Non confermata, e niente è cambiato: chi andava aggiunto al progetto non
   * passa la regola di Members, o manca la riconferma (che `useReauth`
   * riconosce da `ok: false, error: "reauth_required"`).
   */
  | ({ status: "refused" } & AdminRefusal);

export interface ConfirmMailProposalInput {
  /** Le azioni da eseguire (conferma parziale); senza, tutte. */
  actionIndexes?: number[];
  /** I campi cambiati prima di confermare, per indice d'azione. */
  edits?: Record<number, Partial<Record<string, unknown>>>;
  /** Gli incaricati fuori dal progetto da aggiungere come Contributor (`project.members.manage`). */
  addOutsiders?: string[];
}

/** Le azioni scelte, con le modifiche applicate. Ogni errore prima di toccare lo stato. */
function chosenActions(
  p: MailProposal,
  input: ConfirmMailProposalInput,
): { actions: ProposedAction[]; indexes: number[] | null } {
  // Come il server (0263): le azioni chiuse da sole non si rifanno; senza indici, il resto.
  const closed = closedIndexes(p);
  const all = p.actions.map((_, i) => i).filter((i) => !closed.has(i));
  const indexes =
    input.actionIndexes === undefined
      ? all
      : [...new Set(input.actionIndexes)].sort((a, b) => a - b);
  if (indexes.length === 0 || indexes.some((i) => !Number.isInteger(i) || !p.actions[i] || closed.has(i))) {
    throw invalid("selection");
  }
  const isRecord = (x: unknown): x is Record<string, unknown> =>
    typeof x === "object" && x !== null && !Array.isArray(x);
  const edits: unknown = input.edits ?? {};
  if (!isRecord(edits)) throw invalid("edits");
  for (const [key, edit] of Object.entries(edits)) {
    if (!indexes.includes(Number(key)) || !isRecord(edit)) throw invalid("edits");
    if (Object.keys(edit).some((k) => FIXED_ARGS.has(k))) throw invalid("edits");
    if ("patch" in edit && !isRecord(edit.patch)) throw invalid("edits");
  }
  const actions = indexes.map((i) => {
    const action = copy(p.actions[i]!);
    action.args = { ...action.args, ...((edits[i] as Record<string, unknown>) ?? {}) };
    // Ciò che nasce, nasce nel progetto della proposta; ciò che si tocca, è suo.
    if (CREATING_FNS.has(action.fn)) action.args.projectId = p.projectId;
    const target =
      action.fn === "updateTask"
        ? action.args.id
        : action.fn === "addComment"
          ? action.args.taskId
          : null;
    if (target !== null && state.tasksById.get(target as string)?.projectId !== p.projectId) {
      throw invalid("target");
    }
    const assignee = assigneeOf(action);
    if (assignee !== undefined && assignee !== null && !isPerson(assignee)) {
      throw invalid("assignee");
    }
    return action;
  });
  // Gli indici confermati: quelli chiusi da soli più gli scelti (null = tutte, come prima).
  const confirmed = [...new Set([...closed, ...indexes])].sort((a, b) => a - b);
  return { actions, indexes: confirmed.length === p.actions.length ? null : confirmed };
}

/** I codici di ciò che è nato: quelli delle azioni chiuse da sole, poi quelli di adesso (come il server accumula). */
function accumulatedCodes(p: MailProposal, codes: string[]): string[] {
  return [...(p.autoDone ?? []).flatMap((d) => (d.result?.code ? [d.result.code] : [])), ...codes];
}

/**
 * Il testo del registro per una decisione dalla posta: un TEMPLATE con
 * oggetto, mittente ed estratto, letti dal messaggio e dalla proposta — mai
 * titolo o testo degli argomenti del modello. Da una riunione mai l'estratto
 * (è il riassunto, solo dei partecipanti): una riga da template. Origine
 * `email`.
 */
function withEmailWords(p: MailProposal, actions: ProposedAction[]): ProposedAction[] {
  const message = state.mailMessages.find((m) => m.messageId === p.sourceId);
  return actions.map((a) =>
    a.fn === "recordDecision"
      ? {
          ...a,
          args: {
            projectId: p.projectId,
            ...(a.args.taskId !== undefined ? { taskId: a.args.taskId } : {}),
            source: "email",
            title: i18n.t("claude.decisionLog.emailTitle", { subject: message?.subject ?? "" }),
            // Da una riunione l'estratto è il riassunto, che vedono solo i
            // partecipanti: nel registro (di tutto il progetto) una riga neutra.
            decision:
              p.source === "transcript"
                ? i18n.t("claude.decisionLog.meetingDecision")
                : i18n.t("claude.decisionLog.emailDecision", {
                    sender: message?.from.name ?? "",
                    excerpt: p.excerpt,
                  }),
          },
        }
      : a,
  );
}

/**
 * Conferma una proposta: chi ha nel progetto il permesso di ogni azione
 * scelta (altrimenti `forbidden`), finché è aperta o passata al progetto
 * (altrimenti `already_handled`, con chi l'ha decisa). Si può confermarne
 * solo una parte e cambiarne i campi. Un incaricato fuori dal progetto va
 * aggiunto (`addOutsiders`, con `project.members.manage`: entra come
 * Contributor) o tolto con una modifica, altrimenti `invalid: assignee`.
 * Le azioni girano tutte o nessuna; le persone si aggiungono solo se tutte
 * sono riuscite.
 */
export async function confirmMailProposal(
  id: string,
  input: ConfirmMailProposalInput = {},
): Promise<MailProposalOutcome> {
  const me = await writer("mail.confirmProposal");
  const p = proposalFor(me, id);
  if (!isPending(p)) throw alreadyHandled(me, p);
  if (p.actions.some((a) => !MAIL_FNS.has(a.fn))) throw invalidAction();
  const { actions, indexes } = chosenActions(p, input);
  if (!canDo(me, p, actions)) throw forbidden();
  const outsiders = outsidersOf(p, actions);
  const adding = [...new Set(input.addOutsiders ?? [])];
  if (adding.some((x) => !isPerson(x))) throw invalid("assignee");
  if (adding.some((x) => !outsiders.includes(x))) throw invalid("addOutsiders");
  if (outsiders.some((x) => !adding.includes(x))) throw invalid("assignee");
  if (adding.length > 0 && !can(viewerFor(me), "project.members.manage", p.projectId)) {
    throw forbidden();
  }
  // Chi entra passa dalla STESSA regola di Members (`judgeJoin`: attivo, non
  // full admin, escalation su ruolo e reparto in quel progetto) e dalla sua
  // riconferma: tutti giudicati prima di eseguire qualunque azione.
  const contributor = roleIdOf("contributor");
  for (const personId of adding) {
    const refusal = judgeJoin(me, p.projectId, personId, contributor);
    if (refusal) return { status: "refused", ...refusal };
  }
  if (adding.length > 0 && requireReauth(me, "admin.addMember"))
    return { status: "refused", ok: false, error: "reauth_required" };
  const result = applyActions(me, withEmailWords(p, actions), { existingMilestoneOk: true });
  if (!result.ok) {
    decide(p, me, "failed");
    p.error = result.code;
    return { status: "failed", error: result.code };
  }
  // Entrare nel progetto è un'appartenenza, con la sua voce nel registro.
  for (const personId of adding) writeJoin(me, p.projectId, personId, contributor);
  decide(p, me, "confirmed");
  p.resultCodes = accumulatedCodes(p, result.codes);
  if (indexes) p.confirmedActions = indexes;
  return { status: "confirmed", resultCodes: [...result.codes] };
}

/** «Già fatta»: le azioni da eseguire e i campi cambiati, come la conferma (senza chi aggiungere). */
export type AlreadyDoneMailProposalInput = Pick<ConfirmMailProposalInput, "actionIndexes" | "edits">;

/** Il primo stato della famiglia «closed» del progetto: dove nasce una task già fatta. */
function closedStatusOf(projectId: string): string | undefined {
  return state.statuses
    .filter((s) => s.projectId === projectId && s.family === "closed")
    .sort((a, b) => a.order - b.order)[0]?.id;
}

/**
 * «Già fatta» (1 dic 2026, come il server: `docs/plans/2026-12-01-gia-fatta.md`):
 * la conferma, con le stesse regole (permessi di ogni azione scelta, indici,
 * campi cambiati, il primo che decide chiude per tutti), ma ciò che nasce
 * nasce GIÀ CHIUSO — la task nel primo stato «closed» del progetto, la
 * richiesta archiviata, il traguardo completato — e il registro prende una
 * riga da template («Già fatta: …»), mai un testo del modello. Un incaricato
 * fuori dal progetto non si aggiunge qui (`invalid: assignee`): si sceglie
 * un altro o si lascia senza, come sul server.
 */
export async function alreadyDoneMailProposal(
  id: string,
  input: AlreadyDoneMailProposalInput = {},
): Promise<MailProposalOutcome> {
  const me = await writer("mail.alreadyDoneProposal");
  const p = proposalFor(me, id);
  if (!isPending(p)) throw alreadyHandled(me, p);
  if (p.actions.some((a) => !MAIL_FNS.has(a.fn))) throw invalidAction();
  const { actions, indexes } = chosenActions(p, input);
  if (!canMarkAlreadyDone(me, p, actions)) throw forbidden();
  if (outsidersOf(p, actions).length > 0) throw invalid("assignee");
  // Ciò che nasce, nasce GIÀ nel suo stato finale — non ci arriva dopo: gli
  // scrittori riconoscono lo stato alla nascita e non pubblicano niente
  // (0256: niente `task_created`, `request_created`, `request_new`, né le
  // chiusure). Un traguardo che c'è già col nome non si tocca.
  const closed = closedStatusOf(p.projectId);
  const born = actions.map((a) =>
    a.fn === "createTask" && closed
      ? { ...a, args: { ...a.args, statusId: closed } }
      : a.fn === "createRequest" || a.fn === "createMilestone"
        ? { ...a, args: { ...a.args, alreadyDone: true } }
        : a,
  );
  const result = applyActions(me, withEmailWords(p, born), { existingMilestoneOk: true });
  if (!result.ok) {
    decide(p, me, "failed");
    p.error = result.code;
    return { status: "failed", error: result.code };
  }
  // La doc di prodotto SI aggiorna (la funzionalità esiste davvero): la task
  // non ENTRA in «closed», quindi la fonte la porta questa scrittura, come
  // `createTaskAlreadyDone` sul server accoda `product_doc_enqueue`.
  // Solo le task NATE qui (un `updateTask` ha anche lui la sua task fra gli oggetti).
  result.catalogRuns.forEach((run, i) => {
    if (born[i]?.fn !== "createTask") return;
    for (const object of run?.objects ?? []) {
      const task = object.kind === "task" ? state.tasksById.get(object.id) : undefined;
      if (task) noteProductSource({ kind: "task", id: task.id }, [task.projectId]);
    }
  });
  state.decisionLog.push({
    id: newId("dec"),
    projectId: p.projectId,
    source: "email",
    taskId: null,
    title: alreadyDoneTitle(p),
    context: null,
    decision: i18n.t("claude.decisionLog.alreadyDoneDecision", {
      codes: result.codes.join(", ") || "—",
    }),
    decidedById: me,
    decidedAt: now(),
    supersededById: null,
  });
  decide(p, me, "confirmed");
  p.alreadyDone = true;
  p.resultCodes = accumulatedCodes(p, result.codes);
  if (indexes) p.confirmedActions = indexes;
  return { status: "confirmed", resultCodes: [...result.codes] };
}

/** Il titolo della riga del registro: l'oggetto dell'email; mai il titolo di una riunione o di un evento. */
function alreadyDoneTitle(p: MailProposal): string {
  if (p.source === "calendar") {
    const e = state.calendarEvents.find((x) => x.id === p.sourceId);
    return i18n.t("claude.decisionLog.alreadyDoneCalendarTitle", { date: e?.startsAt.slice(0, 10) ?? "" });
  }
  if (p.source === "transcript") return i18n.t("claude.decisionLog.alreadyDoneMeetingTitle");
  const message = state.mailMessages.find((m) => m.messageId === p.sourceId);
  return i18n.t("claude.decisionLog.alreadyDoneTitle", { subject: message?.subject ?? "" });
}

/**
 * Ignora una proposta, per tutti: aperta, chi la vede; passata al progetto,
 * solo chi potrebbe confermarla.
 */
export async function ignoreMailProposal(id: string): Promise<void> {
  const me = await writer("mail.ignoreProposal");
  const p = proposalFor(me, id);
  if (!isPending(p)) throw alreadyHandled(me, p);
  if (p.status === "handed" && !canConfirmNow(me, p)) throw forbidden();
  decide(p, me, "ignored");
}

/**
 * «Passa al progetto»: chi non può confermarla la affida a chi ha il
 * permesso nel progetto, che la vede con l'estratto (non il messaggio). Le
 * proposte di calendario e le scelte di progetto non si passano.
 */
export async function handMailProposal(id: string): Promise<void> {
  const me = await writer("mail.handProposal");
  const p = proposalFor(me, id);
  if (p.source === "calendar" || isChoosing(p)) throw invalidAction();
  if (p.status !== "open") throw alreadyHandled(me, p);
  if (canConfirmNow(me, p)) throw invalidAction();
  decide(p, me, "handed");
  p.handedAt = p.decidedAt;
  p.handedById = me;
  publishHandedNotice(me, p);
}

/**
 * Lotto 4, D-2.0 (decisione del maintainer, 23 nov 2026): chi riceve una
 * proposta passata lo sa da una notifica, che apre la Home (in «Da decidere»
 * la proposta resta). Destinatari fissi, calcolati adesso: i membri del
 * progetto che possono confermarla, tranne chi l'ha passata e chi ne è già
 * destinatario (la vede già). Nessuno da avvisare, nessuna notifica.
 */
function publishHandedNotice(me: string, p: MailProposal): void {
  const recipientIds = PEOPLE.filter(
    (person) =>
      !person.isClaude &&
      person.id !== me &&
      isProjectMember(person.id, p.projectId) &&
      canDo(person.id, p, p.actions) &&
      !isProposalRecipient(person.id, p),
  ).map((person) => person.id);
  if (recipientIds.length === 0) return;
  state.notifications.push({
    id: newId("n-handed"),
    kind: "google.proposal_handed",
    projectId: p.projectId,
    objectCode: state.projectsById.get(p.projectId)?.code ?? "",
    departmentId: null,
    recipientIds,
    // Il testo lo compone la card nella lingua di chi legge (`actorName`).
    title: "",
    body: "",
    createdAt: now(),
    read: false,
    archived: false,
    snoozedUntil: null,
    link: "#/home",
    actorId: me,
    proposalId: p.id,
  });
}

/** Una proposta per email e progetto: un'altra sullo stesso progetto non nasce. */
function checkUnique(p: MailProposal, projectId: string): void {
  const taken = state.mailProposals.some(
    (x) => x !== p && x.sourceId === p.sourceId && x.projectId === projectId,
  );
  if (taken) throw invalid("duplicate");
}

/** L'email ora appartiene (anche) al progetto `projectId`. */
function labelMessage(p: MailProposal, projectId: string, drop: string | null): void {
  for (const m of state.mailMessages) {
    if (m.messageId !== p.sourceId || m.classification.state !== "done") continue;
    const c = m.classification;
    const keep = drop
      ? state.mailProposals.some(
          (x) => x !== p && x.sourceId === p.sourceId && x.projectId === drop,
        )
      : true;
    const ids = c.projectIds.filter((id) => keep || id !== drop);
    if (!ids.includes(projectId)) ids.push(projectId);
    m.classification = { ...c, projectIds: ids, uncertainProjectIds: [] };
    // Attribuita a mano: la doc di prodotto di quel progetto (11b). Una fonte
    // già passata da lì (spostata e riportata) non riscrive niente.
    noteMailSource(m, [projectId]);
  }
}

/**
 * Sceglie il progetto di un'email incerta: la proposta `chooseProject`
 * diventa quella del progetto scelto (le azioni già pronte per lui), e
 * l'email ne prende l'etichetta. Un candidato di cui chi sceglie è membro,
 * o (posta, 4 dic 2026) un altro progetto che vede; la seconda scelta è
 * `already_handled`.
 */
export async function chooseProjectFor(id: string, projectId: string): Promise<void> {
  const me = await writer("mail.chooseProject");
  const p = proposalFor(me, id);
  if (p.status !== "open") throw alreadyHandled(me, p);
  const choose = p.actions.find((a) => a.fn === "chooseProject");
  if (!choose) {
    throw alreadyHandled(me, p, p.projectChosenById ?? null);
  }
  const candidates = (choose.args.projectIds as string[] | undefined) ?? [];
  // 4 dic 2026 (decisione del maintainer): della posta, anche un progetto
  // fuori dai candidati, purché chi sceglie lo veda. Come il server, la
  // domanda se ne va e l'email torna in analisi per QUEL progetto: le azioni
  // le scriverà la classificazione (nel prototipo l'analisi resta in corso).
  if (p.source !== "calendar" && !candidates.includes(projectId)) {
    if (!visibleProjectIds(me).has(projectId)) throw notFound();
    // Come il server (#190): se la mail ha già una proposta lì, in qualunque
    // stato e in qualunque copia (stesso Message-ID), la domanda resta.
    if (state.mailProposals.some((x) => x !== p && x.sourceId === p.sourceId && x.projectId === projectId))
      throw new Error("already_in_project");
    state.mailProposals = state.mailProposals.filter((x) => x !== p);
    for (const m of state.mailMessages)
      if (m.messageId === p.sourceId) m.classification = { state: "pending" };
    return;
  }
  if (!isProjectMember(me, projectId)) throw notFound();
  if (!candidates.includes(projectId)) throw invalid("project");
  // Del calendario: serve il permesso di confermare lì (il server: `forbidden`).
  if (p.source === "calendar" && !calendarChoices(me, p).includes(projectId)) throw forbidden();
  const byProject = (choose.args.actionsByProject ?? {}) as Record<string, ProposedAction[]>;
  const actions = byProject[projectId] ?? [];
  if (actions.length === 0) throw invalid("project");
  checkUnique(p, projectId);
  p.projectId = projectId;
  p.actions = copy(actions);
  p.projectChosenById = me;
  // Il rilascio era dell'altro progetto: l'indicazione non segue la scelta.
  delete p.seemsDoneBy;
  if (p.source === "calendar") {
    // L'appuntamento prende il progetto scelto, per tutti (come le copie sul server).
    const e = state.calendarEvents.find((x) => x.id === p.sourceId);
    if (e) {
      e.projectId = projectId;
      e.projectBy = "manual";
    }
    return;
  }
  labelMessage(p, projectId, null);
}

/**
 * Sposta una proposta aperta su un altro progetto che chi la sposta vede
 * (solo un destinatario dell'email; un full admin vede ogni progetto): task, richieste, decisioni e
 * traguardi nascono lì. Una proposta che tocca oggetti del progetto
 * (aggiornare o commentare una task) non si sposta.
 */
export async function reassignMailProposal(id: string, projectId: string): Promise<void> {
  const me = await writer("mail.reassignProposal");
  const p = proposalFor(me, id);
  if (p.source === "calendar" || isChoosing(p)) throw invalidAction();
  if (p.status !== "open") throw alreadyHandled(me, p);
  if (!isProposalRecipient(me, p)) throw forbidden();
  if (!visibleProjectIds(me).has(projectId)) throw notFound();
  if (projectId === p.projectId) throw invalid("project");
  if (!reassignable(me, p)) throw invalidAction();
  checkUnique(p, projectId);
  const from = p.projectId;
  p.projectId = projectId;
  // Come sul server: l'indicazione «Sembra fatta» non passa al progetto nuovo.
  delete p.seemsDoneBy;
  for (const a of p.actions) a.args = { ...a.args, projectId };
  labelMessage(p, projectId, from);
}
