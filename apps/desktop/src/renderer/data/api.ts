import { openBlockerOf } from "../domain/blocks";
import { matches } from "../domain/filters";
import { describeCustomFieldValue } from "./projectSettings/customFieldValues";
import { DEFAULT_CORRECTION_CAP } from "../domain/releases/prState";
import { itemClosureFor } from "./closures/item";
import type { Stall } from "../domain/stalled";
import { accessState } from "./access/index";
import { isHiddenId, maskedStalled, maskedTask, personMasker } from "./access/hidden";
import { invalid } from "./writer";
import { knownPeopleFor, visiblePeopleFor } from "./access/whoCan";
import { pluginSkillCommand, STUBWISE_COMMANDS } from "./seed/commands";
import { skillsForRun } from "./projectSettings/plugins";
import { withCurrentPrefix } from "./projectCodeAliases";
import { COMMITS } from "./seed/commits";
import {
  canReadDocPage,
  docPageByCode,
  docPageById,
  docsAccess,
  repositoryById,
} from "./docs/reads";
import { driveRow } from "./drive/reads";
import { canSeeDriveFile } from "./drive/visibility";
import { daysFromToday, TODAY } from "./seed/dates";
import { CLAUDE_ID, PEOPLE } from "./seed/people";
import { projectOfRepo, REPO_FILES } from "./seed/repoFiles";
import { NO_SESSION_PERSON_ID } from "./session";
import { can, viewerFor } from "./viewer";
import { presentChatNotification } from "./chat/reads";
import { deliveredTo } from "./alerts/reads";
import { whyReceives } from "./alerts/visibility";
import { prunes } from "../domain/servers/fixPlan";
import { linkAccessHrefOf, pruneWarningOf } from "./servers/visibility";
import { presentProductQuestion, presentProductUpdate } from "./productDocs/claudeReads";
import { productOriginOf } from "./productDocs/backlog";
import { presentProductMention } from "./productDocs/comments";
import { productQuestionDecisions } from "./productDocs/questions";
import {
  productPageByCode,
  productPageById,
  readableProductPages,
} from "./productDocs/reads";
import { knownApiKeyUsers } from "./instance/apiKeys";
import { milestoneDriveFolderOf } from "./drive/milestoneFolders";
import { manualStartBlockFor } from "./instance/blocks";
import { waitingBlockIn } from "./instance/queue";
import { assigneeStatusOf } from "./admin/people";
import {
  canSeeConversation,
  chatKey,
  conversationPermissions,
  conversationRow,
  projectMasker,
  copy,
  eventsOf,
  familyOf,
  filterContext,
  gate,
  hasOpenPr,
  hasRepository,
  openDecisions,
  pulseOf,
  runPreconditions,
  readableLength,
  resetStore,
  slipWeeks,
  stalledTasks,
  state,
  visibleProjectIds,
  visibleTasks,
  waitingClaudeEvents,
  waitingOnMe,
  objectCodeOf,
} from "./store";
import type {
  ActivityEntry,
  AppNotification,
  Viewer,
  CitationRef,
  CitationView,
  ClaudeDecision,
  Conversation,
  ConversationDetail,
  ConversationEvent,
  ConversationFilter,
  ConversationRow,
  ContextRef,
  DailyReport,
  DailyReportView,
  DayArrangement,
  DecisionLogEntry,
  DecisionRequest,
  Department,
  DepartmentHome,
  DepartmentRole,
  DocPage,
  FilterCriteria,
  MentionResult,
  ModelUsage,
  PrFactView,
  Milestone,
  Person,
  PersonDayActivity,
  PersonalHome,
  Project,
  PortfolioEvent,
  ProjectPulse,
  ProjectRequest,
  ProjectStatus,
  SavedFilter,
  SearchResult,
  PullRequestEvent,
  TaskWork,
  TaskWorkSummary,
  SlashCommand,
  Task,
  TimelineEvent,
  TimelinePage,
  UndoView,
  Utterance,
  WeeklyBrief,
} from "./types";
import { undoViewOf } from "./claude/actions";
import { reauthPhraseOf } from "./claude/reauthPhrase";
import { canSeeAutomation } from "./automations/visibility";
import { canSeeAdmin, canSeeAdminSection } from "./adminSections";
import { ADMIN_SECTIONS } from "./routes";
import {
  contextIdFor,
  contextOf,
  presentEventFor,
  withVisibleContext,
  type CodedContextKind,
  type ContextDescription,
} from "./claude/context";
import { suggestionFor, type ClaudeSuggestion, type SuggestionPlace } from "./claude/suggestions";

export type { SearchResult } from "./types";
export type { ClaudeSuggestion, SuggestionPlace } from "./claude/suggestions";
export { suggestionKeyOf } from "./claude/suggestions";
export type { CodedContextKind, ContextDescription } from "./claude/context";
export type { ApiFnName } from "./store";
export {
  failNext,
  onInstanceChange,
  setLatency,
  setStreamLatency,
  slipWeeks,
  visibleProjectIds,
} from "./store";
export * from "./api-mutations";
/** «Elimina task» (area 10a): la vista del dialogo e la scrittura. */
export { deleteTask, getTaskDeletion } from "./taskDelete";
export {
  mergeStreamEvent,
  onConversationChange,
  reconnectDelay,
  runScript,
  simulateDisconnect,
  subscribe,
  whenIdle,
} from "./stream";
export type { ScriptStep, StreamConnection, StreamMode, SubscribeOptions } from "./stream";
/** La Chat (area 4): `api.chat.listChannels()`, `api.chat.sendMessage(…)`… */
export * as chat from "./chat";
/** I Docs (area 5): `api.docs.listDocSpaces(…)`, `api.docs.createManualPage(…)`… */
export * as docs from "./docs";
/** Lo spazio Prodotto (area 11a): `api.productDocs.getProductSpace(…)`, `api.productDocs.saveProductBlocks(…)`… */
export * as productDocs from "./productDocs";
/** Il Drive (area 5): `api.drive.listDriveFiles(…)`, `api.drive.uploadFiles(…)`… */
export * as drive from "./drive";
/** La Posta (area 6): `api.mail.listMailThreads(…)`, `api.mail.syncMailbox(…)`… */
export * as mail from "./mail";
/** Il Calendario (area 6): `api.calendar.listEvents(…)`, `api.calendar.respond(…)`… */
export * as calendar from "./calendar";
/** Le Automations (area 7): `api.automations.listAutomations(…)`, `api.automations.approve(…)`… */
export * as automations from "./automations";
/** Gli avvisi (area 8a): `api.alerts.subscriptionRows()`, `api.alerts.setSubscription(…)`… */
export * as alerts from "./alerts";
/** Rilasci, PR e ambienti (area 8a): `api.releases.listOpenPrs(…)`, `api.releases.mergePr(…)`… */
export * as releases from "./releases";
/** Support (area 8a): `api.support.listSupportConversations(…)`, `api.support.replyToCollaborator(…)`… */
export * as support from "./support";
/** I Server (area 8b): `api.servers.listProjectServers(…)`, `api.servers.createServer(…)`… */
export * as servers from "./servers";
/** Il registro delle modifiche (area 9a): `api.changelog.listChanges(…)`, `api.changelog.listProjectChanges(…)`. */
export * as changelog from "./changelog/reads";
/** «Chi può farlo?» (area 9a): `api.access.whoCan(…)`, `api.access.whatCan(…)`, `api.access.whoCanChoices()`. */
export * as access from "./access/whoCanApi";
/** La riconferma e l'ingresso (area 9a): `api.auth.reauthenticate(…)`, `api.auth.login(…)`… */
export * as auth from "./auth";
/** L'Amministrazione (area 9a): `api.admin.listPeople(…)`, `api.admin.addMember(…)`… */
export * as admin from "./admin";
/** Le workspace (shape `workspaces.md`): `api.workspaces.listWorkspaces()`… */
export * as workspaces from "./workspaces/index";
import { workspacesForSearch } from "./workspaces/index";
/** Le Preferenze personali (area 9a): `api.me.getMySecurity()`, `api.me.createToken(…)`… */
export * as me from "./me";
// Lotto 10: la Cassaforte delle credenziali e la chiave del Mac (shape `vault.md`).
export * as vault from "./vault";
// I risultati aperti di recente nella ⌘K (shape `search-history.md`).
export * as searchHistory from "./searchHistory";
/** L'istanza (area 9b): `api.instance.listProviders()`, `api.instance.getUsage(…)`… */
export * as instance from "./instance";
/** Progetto → Settings (area 9c): `api.projectSettings.getProjectSettings(…)`… */
export * as projectSettings from "./projectSettings";
// Il catalogo delle azioni di Claude (area 10a): solo tipi e dichiarazioni.
export * as claude from "./claude";
// Le proposte del polso (shape `pulse-proposals.md`).
export * as pulse from "./pulse";
// Le chiusure automatiche: «Sembra fatta», «Chiuse da sole», Riapri (design 2026-11-30).
export * as closures from "./closures";
// Design e piano salvati su una task (shape `design-plan-remove.md`).
export { getTaskDesignPlan, removeTaskDesign, removeTaskPlan, type TaskDesignPlan } from "./taskDesign";

/** Ripristina lo stato (sessione, dati, errori iniettati) e porta le task scadute alla settimana corrente. */
export function resetApi(): void {
  resetStore();
  slipWeeks();
}

// --- letture ----------------------------------------------------------------

/**
 * Chi è la sessione (integrazione area 2, fetta 1): nel prototipo la persona
 * «vedi come»; `null` per «nessuno» (dopo l'istanza vuota). Nella build app
 * la dà il server.
 */
export async function getSessionPerson(): Promise<string | null> {
  const me = await gate("getSessionPerson");
  return me === NO_SESSION_PERSON_ID ? null : me;
}

/** I permessi di chi guarda: nel prototipo dallo stato degli accessi, nella build app dal server. */
export async function getViewer(): Promise<Viewer> {
  const me = await gate("getViewer");
  return viewerFor(me);
}

export async function listDepartments(): Promise<Department[]> {
  await gate("listDepartments");
  return state.departments.map(copy);
}

export async function listPeople(): Promise<Person[]> {
  const me = await gate("listPeople");
  // `deactivated` è calcolato dallo stato degli accessi (area 9a): la persona
  // resta nell'elenco (le sue task la nominano) ma non si assegna.
  // Registro, A11 r.1414: solo chi guarda CONOSCE (`knownPeopleFor`: anche
  // disattivati ed ex membri dei progetti visibili), come l'elenco del
  // server. Claude resta: non è una persona da nascondere.
  const known = knownPeopleFor(me);
  const people = PEOPLE.filter((p) => p.id === CLAUDE_ID || known.has(p.id)).map((p) => ({
    ...copy(p),
    deactivated: assigneeStatusOf(p.id) === "deactivated",
  }));
  // Gli utenti di servizio delle chiavi API che chi guarda conosce (fetta 1
  // delle API pubbliche), come `GET /api/people` del server: il registro ne
  // dice il nome. Una chiave revocata è un utente disattivato.
  const keys = knownApiKeyUsers(me).map(
    (k): Person => ({
      id: k.id,
      name: k.name,
      initials: k.name.slice(0, 2).toUpperCase(),
      departmentIds: [],
      isClaude: false,
      isApiKey: true,
      presetRole: "",
      deactivated: k.revoked,
    }),
  );
  return [...people, ...keys];
}

export async function listProjects(): Promise<Project[]> {
  const me = await gate("listProjects");
  const visible = visibleProjectIds(me);
  return state.projects.filter((p) => visible.has(p.id)).map(withSignals);
}

/** Il polso, con Claude che aspetta se c'è lavoro fermo nel progetto (area 9b); senza, invariato. */
function withWaiting(pulse: ProjectPulse): ProjectPulse {
  const block = waitingBlockIn(pulse.projectId);
  return block ? { ...pulse, claudeWaiting: block } : pulse;
}

/** Un progetto per chi guarda, coi segnali di adesso: anche Claude che aspetta (area 9b). */
function withSignals(project: Project): Project {
  const out = copy(project);
  const block = waitingBlockIn(project.id);
  if (block) out.signals = { ...out.signals, claudeWaiting: block };
  return out;
}

/** Un progetto invisibile risponde come uno che non esiste: `null`. */
export async function getProjectByCode(code: string): Promise<Project | null> {
  const me = await gate("getProjectByCode");
  const wanted = withCurrentPrefix(code);
  const project = state.projects.find((p) => p.code === wanted);
  return project && visibleProjectIds(me).has(project.id) ? withSignals(project) : null;
}

/** I fissati di chi guarda, nell'ordine in cui li ha fissati (solo progetti visibili). */
export async function listPinnedProjectIds(): Promise<string[]> {
  const me = await gate("listPinnedProjectIds");
  const visible = visibleProjectIds(me);
  return (state.pinned.get(me) ?? []).filter((id) => visible.has(id));
}

export async function setPinned(projectId: string, isPinned: boolean): Promise<void> {
  const me = await gate("setPinned");
  const mine = state.pinned.get(me) ?? [];
  if (isPinned) {
    if (!mine.includes(projectId) && visibleProjectIds(me).has(projectId)) {
      state.pinned.set(me, [...mine, projectId]);
    }
  } else {
    state.pinned.set(
      me,
      mine.filter((id) => id !== projectId),
    );
  }
}

/** I progetti dove qualcosa aspetta chi guarda (il punto «ti aspetta» delle tessere). */
export async function listWaitingOnMeProjectIds(): Promise<string[]> {
  const me = await gate("listWaitingOnMeProjectIds");
  return [...waitingOnMe(me)];
}

export async function listProjectStatuses(projectId: string): Promise<ProjectStatus[]> {
  const me = await gate("listProjectStatuses");
  if (!visibleProjectIds(me).has(projectId)) return [];
  return state.statuses
    .filter((s) => s.projectId === projectId)
    .sort((a, b) => a.order - b.order)
    .map(copy);
}

export async function listMilestones(projectId?: string): Promise<Milestone[]> {
  const me = await gate("listMilestones");
  const visible = visibleProjectIds(me);
  return state.milestones
    .filter((m) => visible.has(m.projectId) && (!projectId || m.projectId === projectId))
    // Sviluppo prodotti, fetta 5: la cartella Google del traguardo, derivata a lettura (come il server).
    .map((m) => {
      const driveFolder = milestoneDriveFolderOf(m.id);
      return driveFolder ? { ...copy(m), driveFolder } : copy(m);
    });
}

/**
 * Se l'ultima `listTasks` con questi criteri è arrivata troncata (integrazione
 * area 2, fetta 2: il server ne dà al più 2000). Il carico di Planning e La mia
 * settimana lo dice. Nel prototipo la lista è sempre intera.
 */
export function tasksTruncated(criteria?: FilterCriteria): boolean {
  void criteria;
  return false;
}

/**
 * Una task come la legge chi guarda (registro, A11 r.1414): gli id delle
 * persone che non conosce (assegnatario, chi l'ha creata, chi la segue, chi
 * l'ha fermata a mano) sono segnaposti del `mask` della risposta.
 */
const taskView = (t: Task, mask: ReturnType<typeof personMasker>, me: string): Task => ({ ...maskedTask(t, mask), blockedBy: blockedByOf(t, me) });

/**
 * Il blocco vero della task (Sviluppo prodotti, fetta 2, D8), dalla stessa regola delle scritture
 * (`domain/blocks.ts`). Come il server (review della #220, D8): un bloccante o
 * un antenato di un progetto che chi guarda non vede esce null; il blocco resta.
 */
function blockedByOf(task: Task, me: string): Task["blockedBy"] {
  const blocker = openBlockerOf(task.id, state.tasks, (t) => state.statusById.get(t.statusId)?.family);
  if (!blocker) return null;
  const visible = visibleProjectIds(me);
  const seen = (id: string | null) => (id && visible.has(state.tasksById.get(id)?.projectId ?? "") ? id : null);
  return { taskId: seen(blocker.blockerId), viaParentId: seen(blocker.viaId) };
}

/** Le task visibili, filtrate con i criteri (la visibilità viene prima di tutto). */
export async function listTasks(criteria?: FilterCriteria): Promise<Task[]> {
  const me = await gate("listTasks");
  const tasks = visibleTasks(me);
  const mask = personMasker(me);
  if (!criteria) return tasks.map((t) => taskView(t, mask, me));
  const ctx = filterContext(me);
  const real = realCriteria(me, criteria);
  return tasks.filter((t) => matches(t, real, ctx)).map((t) => taskView(t, mask, me));
}

/**
 * Quante task rispondono ai criteri, e se l'elenco si ferma prima (la build
 * app: oltre le 2000 righe). Nel prototipo l'elenco è intero.
 */
export async function countTasks(criteria?: FilterCriteria): Promise<{ count: number; truncated: boolean }> {
  await gate("countTasks");
  return { count: (await listTasks(criteria)).length, truncated: false };
}

export async function getTaskByCode(code: string): Promise<Task | null> {
  const me = await gate("getTaskByCode");
  const wanted = withCurrentPrefix(code);
  const task = state.tasks.find((t) => t.code === wanted);
  if (!task || !visibleProjectIds(me).has(task.projectId)) return null;
  // Aperta dal widget (area 8, F3, S-9): la conversazione da cui è nata, derivata a lettura.
  const conversation = state.supportConversations.find((c) => c.taskId === task.id);
  // Chiusure automatiche: «Riapri» sulla task, finché resta chiusa da una chiusura.
  const closure = familyOf(task) === "closed" ? itemClosureFor(me, "task", task.id) : undefined;
  return {
    ...taskView(task, personMasker(me), me),
    assigneeStatus: assigneeStatusOf(task.assigneeId),
    supportConversationCode: conversation?.code ?? null,
    ...(closure ? { closure } : {}),
  };
}

/** Un nome di persona salvato in una voce: il segnaposto, se è di chi chi guarda non conosce. */
function maskedName<T extends string | null | undefined>(name: T, mask: ReturnType<typeof personMasker>): T | string {
  if (!name) return name;
  const person = PEOPLE.find((p) => p.name === name);
  if (!person) return name;
  const masked = mask(person.id);
  return masked === person.id ? name : masked;
}

export async function listActivity(taskId: string): Promise<ActivityEntry[]> {
  const me = await gate("listActivity");
  const task = state.tasksById.get(taskId);
  if (!task || !visibleProjectIds(me).has(task.projectId)) return [];
  // R.1414: chi ha scritto o eliminato, se chi guarda non lo conosce, segnaposto.
  const mask = personMasker(me);
  return state.activity
    .filter((a) => a.taskId === taskId)
    .map((a) => {
      const out = copy(a);
      out.authorId = mask(a.authorId);
      if (out.deletedById !== undefined) out.deletedById = mask(out.deletedById);
      // Revisione del lotto 2-3 (46): l'assegnatario cambiato è salvato per
      // NOME; uno sconosciuto diventa il suo segnaposto (la pagina: «someone»).
      if (a.field === "assignee") {
        out.from = maskedName(a.from, mask);
        out.to = maskedName(a.to, mask);
      }
      // Sviluppo prodotti, fetta 1c (review della #217, K6): un campo personalizzato si rende a lettura dai valori grezzi.
      if (a.customValue) {
        out.from = describeCustomFieldValue(a.customValue.fieldId, a.customValue.from);
        out.to = describeCustomFieldValue(a.customValue.fieldId, a.customValue.to);
        // Una persona di un campo (Sviluppo prodotti, fetta 1e): il segnaposto se chi guarda non la conosce.
        if (a.fieldType === "person") {
          out.from = mask(out.from);
          out.to = mask(out.to);
        }
        delete out.customValue;
      }
      // I follower sono id separati da virgole.
      if (a.field === "followerIds") {
        const ids = (v: string | null | undefined) => (v ? v.split(", ").map(mask).join(", ") : v);
        out.from = ids(a.from);
        out.to = ids(a.to);
      }
      return out;
    });
}

/**
 * Le domande e i piani di Claude che aspettano chi guarda («Decide» della
 * Home), dal più vecchio: solo dalle conversazioni che vede, la domanda se
 * può rispondere, il piano se ha `plans.approve`. Rispondere passa dalle
 * stesse scritture della conversazione (`answerQuestion`, `decidePlan`).
 * Con loro, le domande di Claude sulla doc di prodotto (11b) per chi le
 * riceve e ha `docs.edit` (`productQuestionDecisions`), a cui si risponde
 * con `productDocs.answerProductQuestion`.
 */
export async function listClaudeDecisions(): Promise<ClaudeDecision[]> {
  const me = await gate("listClaudeDecisions");
  // R.1414 (lotto 3): il titolare che chi guarda non conosce, segnaposto.
  const mask = personMasker(me);
  const fromConversations = waitingClaudeEvents(me).map(
    ({ conversation: c, event }): ClaudeDecision => {
      const base = {
        id: `${c.id}:${event.id}`,
        conversationId: c.id,
        conversationKind: c.kind,
        title: c.title,
        ownerId: mask(c.ownerId),
        projectId: c.projectId,
        taskId: c.taskId,
        requestId: c.requestId,
        objectCode: objectCodeOf(c),
        at: event.at,
      };
      return event.type === "question"
        ? {
            ...base,
            kind: "question",
            questionId: event.questionId,
            text: event.text,
            options: copy(event.options),
          }
        : {
            ...base,
            kind: "plan",
            planId: event.id,
            summary: event.summary,
            // Approvazione spenta (correzione di server): si può solo rifiutare.
            blockedReason: conversationPermissions(me, c).planBlockedReason,
            serverCode: c.serverFix?.serverCode ?? null,
          };
    },
  );
  return [...fromConversations, ...productQuestionDecisions(me)].sort(
    (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
  );
}

export async function listDecisionRequests(filter: {
  taskId?: string;
  askedOfId?: string;
  open?: boolean;
}): Promise<DecisionRequest[]> {
  const me = await gate("listDecisionRequests");
  const visible = visibleProjectIds(me);
  const mask = personMasker(me);
  return state.decisions
    .filter((d) => {
      if (!visible.has(state.tasksById.get(d.taskId)!.projectId)) return false;
      if (filter.taskId && d.taskId !== filter.taskId) return false;
      if (filter.askedOfId && d.askedOfId !== filter.askedOfId) return false;
      if (filter.open !== undefined) {
        const isOpen = d.answer === null && d.withdrawnAt === null;
        if (isOpen !== filter.open) return false;
      }
      return true;
    })
    .map((d) => {
      // R.1414 (lotto 3): chi ha chiesto, a chi, chi ha risposto.
      const out = copy(d);
      // Sviluppo prodotti, fetta 4.2 (D10): «chiesta dall'automazione …», derivato a lettura.
      out.automation = automationOriginOf(d.automationRef);
      out.askedById = mask(d.askedById);
      out.askedOfId = mask(d.askedOfId);
      if (out.answer) out.answer = { ...out.answer, byId: mask(out.answer.byId) };
      return out;
    });
}

export async function listRequests(projectId: string): Promise<ProjectRequest[]> {
  const me = await gate("listRequests");
  if (!visibleProjectIds(me).has(projectId)) return [];
  const mask = personMasker(me);
  return state.requests.filter((r) => r.projectId === projectId).map((r) => requestView(me, r, mask));
}

/**
 * Una richiesta come la legge il client: con i codici delle sue task
 * eliminate (area 10a), derivati da `state.deletedTasks` e mai salvati.
 * Senza task eliminate il campo non c'è.
 */
function requestView(
  me: string,
  request: ProjectRequest,
  // R.1414 (lotto 3): il masker della risposta (un elenco ne ha uno solo).
  mask: ReturnType<typeof personMasker> = personMasker(me),
): ProjectRequest {
  const out = copy(request);
  out.requesterIds = request.requesterIds.map(mask);
  // 11b (P38): «Dalla doc: <pagina>», solo se chi guarda legge la pagina;
  // altrimenti nemmeno l'origine grezza (l'id della pagina dice di cosa parla, R-G5).
  const origin = productOriginOf(me, request);
  if (origin) out.productOrigin = origin;
  else if (out.origin?.kind === "product_doc") delete out.origin;
  const deleted = state.deletedTasks
    .filter((d) => request.taskIds.includes(d.id))
    .map((d) => d.code);
  if (deleted.length > 0) out.deletedTaskCodes = deleted;
  out.taskCount = request.taskIds.length - deleted.length;
  // «Fatta» (chiusure automatiche, design §2.3), derivata a lettura come sul
  // server: convertita con tutte le sue task chiuse, o archiviata da una
  // chiusura (finché non si riapre).
  const live = request.taskIds.flatMap((id) => state.tasksById.get(id) ?? []);
  const doneByTasks = request.status === "converted" && live.length > 0 && live.every((t) => familyOf(t) === "closed");
  const doneByClosure =
    request.status === "archived" &&
    state.closures.some((c) => c.target.kind === "request" && c.target.id === request.id && c.state === "applied");
  if (doneByTasks || doneByClosure) out.done = true;
  // «Riapri» sulla richiesta, finché resta archiviata da una chiusura.
  const closure = request.status === "archived" ? itemClosureFor(me, "request", request.id) : undefined;
  if (closure) out.closure = closure;
  return out;
}

/**
 * Le richieste ancora da trasformare (nuove, in rifinitura, pronte; non
 * fuse) nei progetti dove chi guarda può creare task, dalla più recente.
 */
export async function listRequestsToConvert(): Promise<ProjectRequest[]> {
  const me = await gate("listRequestsToConvert");
  const viewer = viewerFor(me);
  const mask = personMasker(me);
  const visible = visibleProjectIds(me);
  return state.requests
    .filter(
      (r) =>
        (r.status === "new" || r.status === "refining" || r.status === "ready") &&
        r.mergedIntoId === null &&
        visible.has(r.projectId) &&
        can(viewer, "tickets.create", r.projectId),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => requestView(me, r, mask));
}

export async function getRequest(id: string): Promise<ProjectRequest | null> {
  const me = await gate("getRequest");
  const request = state.requests.find((r) => r.id === id);
  return request && visibleProjectIds(me).has(request.projectId) ? requestView(me, request) : null;
}

/** Una richiesta per codice (`STW-R4`); invisibile o inesistente: `null`. */
export async function getRequestByCode(code: string): Promise<ProjectRequest | null> {
  const me = await gate("getRequestByCode");
  const wanted = withCurrentPrefix(code);
  const request = state.requests.find((r) => r.code === wanted);
  return request && visibleProjectIds(me).has(request.projectId) ? requestView(me, request) : null;
}

/**
 * Le pagine dei Docs di un progetto di cui chi guarda legge i Docs (per
 * Claude); un progetto senza il modulo Docs, invisibile o senza `docs.view`
 * non ne ha.
 */
export async function listDocPages(projectId: string): Promise<DocPage[]> {
  const me = await gate("listDocPages");
  if (docsAccess(me, projectId) !== "read") return [];
  return state.docPages.filter((d) => d.projectId === projectId).map(copy);
}

const canSeeFilter = (f: SavedFilter, me: string) => f.visibility === "public" || f.ownerId === me;

/** I miei filtri e i pubblici. */
export async function listSavedFilters(): Promise<SavedFilter[]> {
  const me = await gate("listSavedFilters");
  // R.1414 (lotto 3): il titolare di un filtro pubblico che chi guarda non conosce, segnaposto.
  const mask = personMasker(me);
  return state.filters.filter((f) => canSeeFilter(f, me)).map((f) => filterView(f, mask));
}

/** Un filtro privato di un altro risponde come uno che non esiste: `null`. */
export async function getSavedFilter(id: string): Promise<SavedFilter | null> {
  const me = await gate("getSavedFilter");
  const filter = state.filters.find((f) => f.id === id);
  return filter && canSeeFilter(filter, me) ? filterView(filter, personMasker(me)) : null;
}

/**
 * Un filtro come lo legge chi guarda (r.1414): il titolare e, scelta A di 46,
 * le persone dei criteri che non conosce sono il segnaposto della risposta.
 * Si esegue con `savedFilterId` (`listTasks`), che rimette gli id veri.
 */
function filterView(f: SavedFilter, mask: ReturnType<typeof personMasker>): SavedFilter {
  const out = { ...copy(f), ownerId: mask(f.ownerId) };
  if (f.criteria.assigneeIds)
    out.criteria = { ...out.criteria, assigneeIds: f.criteria.assigneeIds.map((id) => (id === "none" ? id : mask(id))) };
  return out;
}

/**
 * I criteri con gli id veri (r.1414, scelta A di 46): i segnaposto di
 * `assigneeIds` vengono da un filtro salvato, e con `savedFilterId` diventano
 * le persone di quel filtro che chi guarda non conosce (i chip «Someone» non
 * si toccano: sono tutte). Senza un filtro che chi guarda vede, `invalid`.
 */
function realCriteria(me: string, criteria: FilterCriteria): FilterCriteria {
  const ids = criteria.assigneeIds;
  if (!ids?.some(isHiddenId)) return criteria;
  const saved = state.filters.find((f) => f.id === criteria.savedFilterId);
  if (!saved || !canSeeFilter(saved, me)) throw invalid("criteria");
  const mask = personMasker(me);
  const hidden = (saved.criteria.assigneeIds ?? []).filter((id) => id !== "none" && mask(id) !== id);
  return { ...criteria, assigneeIds: [...ids.filter((id) => !isHiddenId(id)), ...hidden] };
}

/** I filtri che chi guarda ha fissato (solo quelli che può ancora vedere), nell'ordine in cui li ha fissati. */
export async function listPinnedFilterIds(): Promise<string[]> {
  const me = await gate("listPinnedFilterIds");
  return (state.pinnedFilters.get(me) ?? []).filter((id) => {
    const f = state.filters.find((x) => x.id === id);
    return f && canSeeFilter(f, me);
  });
}

export async function listDepartmentHomes(): Promise<DepartmentHome[]> {
  await gate("listDepartmentHomes");
  return state.departmentHomes.map(copy);
}

/** La Home personalizzata di chi guarda; `null` se usa quella del reparto. */
export async function getPersonalHome(): Promise<PersonalHome | null> {
  const me = await gate("getPersonalHome");
  const home = state.personalHomes.find((h) => h.personId === me);
  return home ? copy(home) : null;
}

export async function listDepartmentRoles(personId?: string): Promise<DepartmentRole[]> {
  await gate("listDepartmentRoles");
  // Dallo stato degli accessi: chi gestisce la Home di quale reparto.
  return accessState()
    .departments.flatMap((d) =>
      d.homeManagerIds.map(
        (id): DepartmentRole => ({
          personId: id,
          departmentId: d.departmentId,
          permissions: ["department.home.manage"],
        }),
      ),
    )
    .filter((r) => !personId || r.personId === personId);
}

/** Le sistemazioni nei giorni di chi guarda, per quella settimana: sono personali. */
export async function listDayArrangements(week: string): Promise<DayArrangement[]> {
  const me = await gate("listDayArrangements");
  // Solo le task che chi guarda vede: la sistemazione di una task di un
  // progetto archiviato non ne porta fuori l'id (R-G5, area 9c).
  const visible = visibleProjectIds(me);
  return state.arrangements
    .filter((a) => a.personId === me && a.week === week)
    .filter((a) => {
      const task = state.tasksById.get(a.taskId);
      return task !== undefined && visible.has(task.projectId);
    })
    .map(copy);
}

/** Le task ferme visibili (eventualmente filtrate), dalla più vecchia. */
export async function listStalled(
  criteria?: FilterCriteria,
): Promise<{ task: Task; stall: Stall }[]> {
  const me = await gate("listStalled");
  // Revisione del lotto 2-3 (46): la task e «ferma su chi», col masker della risposta.
  const mask = personMasker(me);
  return stalledTasks(me, criteria && realCriteria(me, criteria)).map((r) => maskedStalled(r, mask));
}

/** Il polso di un progetto per chi guarda; `null` se il progetto non è visibile. */
export async function projectPulse(projectId: string): Promise<ProjectPulse | null> {
  const me = await gate("projectPulse");
  const project = state.projectsById.get(projectId);
  if (!project || !visibleProjectIds(me).has(projectId)) return null;
  return withWaiting(pulseOf(me, project, openDecisions()));
}

/**
 * Il polso di ogni progetto visibile (il portafoglio): la stessa formula di
 * `projectPulse`, in una chiamata sola invece di una per riga.
 */
export async function listProjectPulses(): Promise<ProjectPulse[]> {
  const me = await gate("listProjectPulses");
  const visible = visibleProjectIds(me);
  const open = openDecisions();
  // Area 9b: con il lavoro di Claude fermo, il polso dice che aspetta.
  return state.projects
    .filter((p) => visible.has(p.id))
    .map((p) => withWaiting(pulseOf(me, p, open)));
}

/**
 * Cronologia del progetto (la Roadmap del web), dalla più recente: task
 * aperte e chiuse, traguardi (alla loro data, anche futura), decisioni del
 * registro, brief settimanali, report giornalieri, pull request.
 */
export async function listTimeline(projectId: string): Promise<TimelineEvent[]> {
  const me = await gate("listTimeline");
  if (!visibleProjectIds(me).has(projectId)) return [];
  return withNames(me, timelineOf(projectId), projectId);
}

/**
 * Chi ha eliminato una task, per nome, solo se chi guarda lo vede (R-G5). E
 * (lotto 4, regola di 46 del 24 nov 2026) codice e titolo solo a chi ha
 * `tickets.view_all` nel progetto o l'ha eliminata: agli altri l'evento c'è,
 * senza dire quale task.
 */
function withNames<T extends TimelineEvent>(me: string, events: T[], projectId: string): T[] {
  const people = visiblePeopleFor(me);
  const viewsAll = can(viewerFor(me), "tickets.view_all", projectId);
  return events.map((e) => {
    if (e.kind !== "task_deleted") return e;
    const named = {
      ...e,
      byName: people.has(e.byId) ? (PEOPLE.find((p) => p.id === e.byId)?.name ?? null) : null,
    };
    return viewsAll || e.byId === me ? named : { ...named, code: "", title: "", concealed: true as const };
  });
}

/**
 * L'attività di tutti i progetti visibili (la «Activity» del portafoglio),
 * dalla più recente: le stesse voci della cronologia di ogni progetto, con
 * il progetto accanto. Solo ciò che è già successo: i traguardi futuri non
 * sono attività.
 */
export async function listPortfolioActivity(): Promise<PortfolioEvent[]> {
  const me = await gate("listPortfolioActivity");
  const visible = visibleProjectIds(me);
  return state.projects
    .filter((p) => visible.has(p.id))
    .flatMap((p) => withNames(me, timelineOf(p.id), p.id).map((e) => ({ ...e, projectId: p.id })))
    .filter((e) => e.at.slice(0, 10) <= TODAY)
    .sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * Una pagina di cronologia (fetta 4, decisione del maintainer: «Load older»).
 * Sul server vero una pagina copre 28 giorni e `nextBefore` dice dove parte la
 * successiva; il prototipo ha tutta la storia in memoria, quindi una pagina
 * sola, con `nextBefore` null: lì non cambia nulla.
 */
export async function listTimelinePage(
  projectId: string,
  before?: string,
): Promise<TimelinePage<TimelineEvent>> {
  void before;
  return { events: await listTimeline(projectId), nextBefore: null };
}

/** L'attività del portafoglio a pagine: come `listTimelinePage`, una pagina sola nel prototipo. */
export async function listPortfolioActivityPage(before?: string): Promise<TimelinePage<PortfolioEvent>> {
  void before;
  return { events: await listPortfolioActivity(), nextBefore: null };
}

function timelineOf(projectId: string): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const t of state.tasks) {
    if (t.projectId !== projectId) continue;
    events.push({ kind: "task_opened", at: t.createdAt, taskId: t.id });
    if (t.closedAt) events.push({ kind: "task_closed", at: t.closedAt, taskId: t.id });
  }
  // Area 10a: le eliminate, con codice e titolo di allora (la task non c'è più).
  for (const d of state.deletedTasks) {
    if (d.projectId !== projectId) continue;
    events.push({
      kind: "task_deleted",
      at: d.deletedAt,
      taskId: d.id,
      code: d.code,
      title: d.title,
      byId: d.deletedById,
      ...(d.via === "claude" ? { viaClaude: true } : {}),
    });
  }
  for (const m of state.milestones) {
    if (m.projectId === projectId && m.dueDate) {
      events.push({ kind: "milestone", at: m.dueDate, milestoneId: m.id });
    }
  }
  for (const d of state.decisionLog) {
    if (d.projectId !== projectId) continue;
    events.push({ kind: "decision", at: d.decidedAt, decisionId: d.id, title: d.title });
  }
  for (const b of state.briefs) {
    if (b.projectId !== projectId) continue;
    events.push({ kind: "brief", at: b.createdAt, briefId: b.id, headline: b.headline });
  }
  for (const r of state.dailyReports) {
    if (r.projectId !== projectId) continue;
    // Il report di un giorno si colloca a fine giornata.
    events.push({
      kind: "daily_report",
      at: `${r.date}T20:00:00Z`,
      reportId: r.id,
      summary: r.summary,
    });
  }
  for (const pr of state.pullRequests) {
    if (pr.projectId !== projectId) continue;
    events.push({ kind: pr.kind, at: pr.at, prId: pr.id, taskId: pr.taskId, number: pr.number });
  }
  return events.sort((a, b) => b.at.localeCompare(a.at));
}

/** Il registro decisioni del progetto, dalla più recente (superate comprese). */
export async function listDecisionLog(projectId: string): Promise<DecisionLogEntry[]> {
  const me = await gate("listDecisionLog");
  if (!visibleProjectIds(me).has(projectId)) return [];
  return state.decisionLog
    .filter((d) => d.projectId === projectId)
    .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt) || b.id.localeCompare(a.id))
    .map((d) => ({ ...copy(d), automation: automationOriginOf(d.automationRef) }));
}

/** L'automazione e il numero dell'esecuzione (sviluppo prodotti, fetta 4.2), come `automationOriginsOf` del server. */
function automationOriginOf(ref: { automationId: string; runId: string } | null | undefined): { code: string; runNumber: number } | null {
  if (!ref) return null;
  const a = state.automations.find((x) => x.id === ref.automationId);
  const run = state.automationRuns.find((r) => r.id === ref.runId);
  return a && run ? { code: a.code, runNumber: run.n } : null;
}

/** Se il registro letto è arrivato al tetto del server (build app); nel prototipo mai. */
export function decisionLogTruncated(projectId: string): boolean {
  void projectId;
  return false;
}

/** L'ultimo brief settimanale del progetto; `null` se non ce n'è ancora uno. */
export async function getLatestBrief(projectId: string): Promise<WeeklyBrief | null> {
  const me = await gate("getLatestBrief");
  if (!visibleProjectIds(me).has(projectId)) return null;
  const latest = state.briefs
    .filter((b) => b.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .at(0);
  return latest ? copy(latest) : null;
}

/**
 * UN brief per id, anche uno che non è più l'ultimo (ritiro del web vecchio:
 * la card `project.brief` di una settimana fa, la roadmap). `null` se non
 * c'è o è di un progetto che chi guarda non vede: niente contenuto, come il
 * 404 del server.
 */
export async function getBrief(briefId: string): Promise<WeeklyBrief | null> {
  const me = await gate("getBrief");
  const brief = state.briefs.find((b) => b.id === briefId);
  if (!brief || !visibleProjectIds(me).has(brief.projectId)) return null;
  // Come `getLatestBrief`: nel prototipo il brief lo legge chi vede il
  // progetto. Il server chiede anche `tickets.view_all` (le due rotte), e la
  // build app lo rispetta (403 → null): divergenza dichiarata nel registro.
  return copy(brief);
}

/**
 * Le notifiche che arrivano a chi guarda, nei progetti che vede: per i kind
 * del catalogo degli avvisi (area 8a) i destinatari si calcolano adesso
 * (iscrizioni, obbligatori, permessi), per gli altri sono quelli fissi della
 * riga. Letto, archiviato e posticipato sono di chi guarda.
 */
export async function listNotifications(): Promise<AppNotification[]> {
  const me = await gate("listNotifications");
  // Registro, A11 r.1414: i nomi seguono «chi si conosce», gli id di chi non
  // si conosce diventano segnaposti, uno per la risposta intera.
  const known = knownPeopleFor(me);
  const mask = personMasker(me, known);
  const nameIfKnown = (id: string) => (known.has(id) ? (PEOPLE.find((p) => p.id === id)?.name ?? null) : null);
  return state.notifications.flatMap((n) => {
    const delivered = deliveredTo(me, n);
    if (!delivered) return [];
    // Una menzione della Chat si legge dal messaggio di adesso: eliminato o
    // in un canale che non legge più, non c'è.
    if (n.chatMessageId === undefined) {
      // Un avviso di un server senza accesso: «Link SSH access», di adesso.
      const href = linkAccessHrefOf(me, delivered);
      const out = copy(href ? { ...delivered, linkAccessHref: href } : delivered);
      // Area 10a: la task della notifica è stata eliminata; la notifica resta.
      if (taskGone(n)) out.objectGone = true;
      // Area 10a (I2): chi ha scritto, come nome per chi guarda (R-G5);
      // l'id resta nel livello dati.
      if (n.actorId !== undefined) {
        out.actorName = nameIfKnown(n.actorId);
        delete out.actorId;
        // Revisione del lotto 2, I6: il testo salvato porta il nome di chi ha
        // agito; a chi non lo conosce non esce (la pagina lo compone da
        // `actorName`, «Someone»). Gli avvisi `security.*` non hanno
        // `actorId`: il loro testo resta, per scelta (permissions.md).
        if (out.actorName === null) out.body = "";
      }
      // Area 10a: per chi l'ha fatta partire Claude, e chi l'ha annullata;
      // i nomi solo se chi guarda vede quelle persone (R-G5).
      if (n.viaClaude) {
        out.viaClaudeName = nameIfKnown(n.viaClaude.personId);
        out.undoneByName = undoneByNameOf(n.viaClaude.actionId, known);
        out.viaClaude = { ...out.viaClaude!, personId: mask(n.viaClaude.personId) };
      }
      // Area 10b (D4): il nome di adesso del ruolo dato ([SC 15]: eliminato,
      // `null`), e il progetto che chi la riceve non vede più non si apre
      // ([SC 16]).
      if (n.roleId !== undefined)
        out.roleName = accessState().roles.find((r) => r.id === n.roleId)?.name ?? null;
      // D13: la card di chi è entrato in una workspace la nomina (derivata a lettura).
      if (n.workspaceId !== undefined)
        out.workspaceName = accessState().workspaces.find((w) => w.id === n.workspaceId)?.name ?? null;
      // `member.added` a chi gestisce i membri (19 nov 2026): chi è entrato,
      // per nome se chi guarda lo vede (R-G5); a chi è entrato niente.
      if (n.memberId !== undefined) {
        if (n.memberId !== me) out.memberName = nameIfKnown(n.memberId);
        delete out.memberId;
      }
      if (n.projectId && !visibleProjectIds(me).has(n.projectId)) out.notOpenable = true;
      // Lotto 4, D-2.0: una proposta passata già decisa (da chi legge o da un altro).
      if (n.proposalId !== undefined) {
        const decided = state.mailProposals.find((p) => p.id === n.proposalId)?.status !== "handed";
        if (decided) out.proposalDecided = true;
        delete out.proposalId;
      }
      // Area 11a (Q1, P19): una menzione in un commento di prodotto, letta
      // dalla pagina e dal filo di adesso (`objectGone` se non ci sono più).
      presentProductMention(me, out);
      // Area 11b: le card di Claude sulla doc di prodotto, lette per chi riceve.
      presentProductUpdate(me, out);
      presentProductQuestion(me, out);
      out.recipientIds = out.recipientIds.map(mask);
      return [out];
    }
    const shown = presentChatNotification(me, delivered);
    return shown ? [{ ...shown, recipientIds: shown.recipientIds.map(mask) }] : [];
  });
}

/**
 * «Undone by …»: l'azione → il suo `undone.byId` → il nome, a lettura. Chi
 * annulla è sempre chi ha chiesto l'azione (`undoClaudeActions`): se chi
 * guarda non lo vede, la riga non c'è, come il nome nel prefisso (R-G5).
 */
function undoneByNameOf(actionId: string, people: Set<string>): string | null {
  const undone = state.claudeActions.find((r) => r.id === actionId)?.undone;
  if (!undone || !people.has(undone.byId)) return null;
  return PEOPLE.find((p) => p.id === undone.byId)?.name ?? null;
}

/** La notifica parla di una task eliminata (stesso progetto, stesso codice). */
const taskGone = (n: AppNotification): boolean =>
  state.deletedTasks.some((d) => d.projectId === n.projectId && d.code === n.objectCode);

/** Segna una notifica per chi guarda soltanto: che Laura la legga non la segna letta per Marco. */
export async function markNotification(
  id: string,
  change: { read?: boolean; archived?: boolean; snoozedUntil?: string | null },
): Promise<void> {
  const me = await gate("markNotification");
  const n = state.notifications.find((x) => x.id === id);
  if (!n || whyReceives(me, n) === null) return;
  const key = chatKey(me, id);
  state.notificationMarks.set(key, { ...state.notificationMarks.get(key), ...change });
}

/**
 * «Segna tutte come lette» (1 dic 2026): ogni notifica che chi guarda riceve,
 * letta per lui soltanto. Tocca solo `read`: archiviate e rinviate restano
 * dove sono, e le decisioni di Decide non si chiudono. Quante ne ha segnate.
 */
export async function markAllNotificationsRead(): Promise<number> {
  const me = await gate("markAllNotificationsRead");
  let count = 0;
  for (const n of state.notifications) {
    const delivered = deliveredTo(me, n);
    if (!delivered || delivered.read) continue;
    const key = chatKey(me, n.id);
    state.notificationMarks.set(key, { ...state.notificationMarks.get(key), read: true });
    count += 1;
  }
  return count;
}

// --- conversazioni con Claude -----------------------------------------------

const FINISHED_WINDOW_DAYS = 14;

/**
 * Le conversazioni che chi guarda vede, per sezione della destinazione
 * «Claude», dalla più recente. La visibilità (`canSeeConversation`) viene
 * prima di ogni filtro: la posta resta del solo titolare anche qui.
 */
export async function listConversations(filter: ConversationFilter): Promise<ConversationRow[]> {
  const me = await gate("listConversations");
  const mask = personMasker(me);
  const maskProject = projectMasker(me);
  const since = daysFromToday(-FINISHED_WINDOW_DAYS);
  // Il filtro per progetto vale solo per un progetto che chi guarda vede: uno
  // invisibile non trova nulla, come uno che non esiste — altrimenti direbbe
  // quali pubbliche altrui hanno come contesto un progetto che non vede.
  if (filter.projectId && !visibleProjectIds(me).has(filter.projectId)) return [];
  return (
    state.conversations
      .filter((c) => {
        if (!canSeeConversation(me, c)) return false;
        switch (filter.scope) {
          case "live":
            if (c.kind === "free" || c.state === "finished") return false;
            break;
          case "mine":
            if (c.kind !== "free" || c.ownerId !== me) return false;
            if (c.archived !== (filter.archived ?? false)) return false;
            // Una conversazione senza nemmeno un messaggio non è fra le proprie
            // (il primo invio non è riuscito, o non è mai partito), salvo
            // mentre il primo invio è in viaggio.
            if (eventsOf(c.id).length === 0 && !state.sendingTo.has(c.id)) return false;
            break;
          case "public":
            if (c.kind !== "free" || c.visibility !== "public" || c.ownerId === me) return false;
            if (c.archived) return false;
            break;
          case "finished":
            if (c.kind === "free" || c.state !== "finished") return false;
            if (!filter.includeOlder && c.updatedAt.slice(0, 10) < since) return false;
            break;
        }
        if (filter.projectId && (c.projectId ?? c.contextProjectId) !== filter.projectId)
          return false;
        if (filter.kind && c.kind !== filter.kind) return false;
        if (filter.outcome && c.outcome !== filter.outcome) return false;
        if (filter.taskId && c.taskId !== filter.taskId) return false;
        if (filter.requestId && c.requestId !== filter.requestId) return false;
        return true;
      })
      .map((c) => withVisibleContext(me, conversationRow(me, c, mask, maskProject)))
      // Sulla data della riga come la vede chi guarda: il seguito privato di
      // una pubblica non la fa salire per gli altri.
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  );
}

/**
 * Una conversazione con il suo flusso e ciò che chi guarda può farci (i
 * permessi li calcola il livello dati). Invisibile o inesistente: `null`.
 */
export async function getConversation(id: string): Promise<ConversationDetail | null> {
  const me = await gate("getConversation");
  const c = state.conversations.find((x) => x.id === id);
  if (!c || !canSeeConversation(me, c)) return null;
  // R.1414 (lotto 3): un masker per la riga e il flusso.
  const mask = personMasker(me);
  const events = readableEvents(me, c).map((e) => (e.type === "user" ? { ...e, authorId: mask(e.authorId) } : e));
  return {
    ...withVisibleContext(me, conversationRow(me, c, mask)),
    ...conversationPermissions(me, c),
    events,
    planPreApproved: state.preApprovedPlans.has(id),
    serverFixPruneWarning: (() => {
      // Solo per un piano che libera spazio (F4b-8 = c).
      const plan = events.filter((e) => e.type === "plan").at(-1);
      return c.serverFix && c.projectId !== null && plan?.type === "plan" && plan.serverPlan
        ? prunes(plan.serverPlan)
          ? pruneWarningOf(me, c.serverFix.serverCode, c.projectId)
          : null
        : null;
    })(),
    continuesFrom: originOf(me, c),
    undo: undoOfEvents(me, events),
    reauthPhrases: reauthPhrasesOf(me, events),
  };
}

/**
 * Le frasi della riconferma delle schede C aperte di chi guarda (area 10a,
 * M1): una per azione, all'infinito, coi nomi che chi guarda vede.
 */
function reauthPhrasesOf(
  me: string,
  events: ConversationEvent[],
): Record<string, (Utterance | null)[]> {
  const out: Record<string, (Utterance | null)[]> = {};
  for (const e of events) {
    if (e.type === "proposal" && e.status === "open" && e.cls === "C" && e.requesterId === me)
      out[e.proposalId] = e.actions.map((a) => reauthPhraseOf(me, a));
  }
  return out;
}

/**
 * Il chip del riquadro di Claude (area 10a): rilegge il riferimento con la
 * visibilità di chi guarda; `null` = invisibile o inesistente (R-G5).
 */
export async function describeContext(ref: ContextRef): Promise<ContextDescription | null> {
  const me = await gate("describeContext");
  return contextOf(me, ref);
}

/**
 * La riga «Claude can help you…» di una pagina di partenza (area 10b, Task
 * 12), per chi guarda; `null` = nessuna riga. La decide il livello dati.
 */
export async function getClaudeSuggestion(
  place: SuggestionPlace,
): Promise<ClaudeSuggestion | null> {
  const me = await gate("getClaudeSuggestion");
  return suggestionFor(me, place);
}

/**
 * «Not now» della riga (area 10, F7): nel prototipo lo ricorda la riga in
 * `localStorage`, per persona e per oggetto ([SG 7]); nella build app il
 * server (`POST /api/claude/suggestions/dismiss`). Qui non scrive niente.
 */
export async function dismissClaudeSuggestion(
  place: SuggestionPlace,
  kind: ClaudeSuggestion["id"],
): Promise<void> {
  void [place, kind];
  await gate("dismissClaudeSuggestion");
}

/**
 * L'id dell'oggetto che l'indirizzo nomina col codice (`?task=ACQ-3`,
 * `/automations/AUD-A1`), per il riferimento del chip; `null` se chi guarda
 * non lo vede o non esiste.
 */
export async function contextIdOf(kind: CodedContextKind, code: string): Promise<string | null> {
  const me = await gate("contextIdOf");
  return contextIdFor(me, kind, code);
}

/**
 * Quali indirizzi interni (`#/…`, i link delle righe D di Claude) chi guarda
 * può aprire (area 10a, Task 9): il progetto di `#/p/<CODE>/…` (e la task di
 * `?task=`), la conversazione di `#/claude/<id>`, l'automazione di
 * `#/automations/<CODE>`, la voce di `#/admin/<voce>` (`canSeeAdminSection`). Un posto generale (Preferenze, la Posta, le
 * sessioni dal vivo) si apre sempre. La riga D di una pubblica letta da un
 * altro è un link solo dove la meta si vede: altrimenti resta testo.
 */
export async function openRoutes(routes: string[]): Promise<string[]> {
  const me = await gate("openRoutes");
  const visible = visibleProjectIds(me);
  const projectSeen = (code: string) => {
    const project = state.projects.find((p) => p.code === code);
    return !!project && visible.has(project.id);
  };
  return routes.filter((route) => {
    const [path = "", query = ""] = route.replace(/^#/, "").split("?");
    const parts = path.split("/").filter(Boolean);
    if (parts[0] === "p") {
      if (!projectSeen(parts[1] ?? "")) return false;
      const task = new URLSearchParams(query).get("task");
      if (!task) return true;
      const t = state.tasks.find((x) => x.code === task);
      return !!t && visible.has(t.projectId);
    }
    if (parts[0] === "claude" && parts[1]) {
      const c = state.conversations.find((x) => x.id === parts[1]);
      return !!c && canSeeConversation(me, c);
    }
    if (parts[0] === "automations" && parts[1]) {
      const a = state.automations.find((x) => x.code === parts[1]);
      return !!a && canSeeAutomation(me, a);
    }
    // L'Amministrazione: solo la voce che chi legge apre (ruling del controller, T9).
    if (parts[0] === "admin") {
      const viewer = viewerFor(me);
      if (!parts[1]) return canSeeAdmin(viewer);
      const section = ADMIN_SECTIONS.find((s) => s.id === parts[1]);
      return !!section && canSeeAdminSection(viewer, section.id);
    }
    return true;
  });
}

/**
 * Chi chiede può registrare decisioni nel progetto (`decisions.record`)?
 * La riga D di «registra la decisione» lo dice in parole invece di
 * promettere un dialogo che non si aprirebbe (ruling del controller, T6 I1).
 */
export async function canRecordDecisions(projectId: string): Promise<boolean> {
  const me = await gate("canRecordDecisions");
  return can(viewerFor(me), "decisions.record", projectId);
}

/**
 * Lo stato di «Annulla» dei gruppi che chi guarda legge nel flusso (righe
 * `executed` riuscite e schede confermate col loro gruppo), calcolato adesso
 * (area 10a): chi non l'ha chiesta legge `not_yours`.
 */
function undoOfEvents(me: string, events: ConversationEvent[]): Record<string, UndoView> {
  const out: Record<string, UndoView> = {};
  for (const e of events) {
    const groupId =
      e.type === "executed" && e.status === "done"
        ? e.groupId
        : e.type === "proposal" && e.status === "confirmed"
          ? e.groupId
          : undefined;
    if (groupId) out[groupId] = undoViewOf(me, groupId);
  }
  return out;
}

/**
 * Il refine di una richiesta come lo vede chi guarda: quello vivo (al più
 * uno per richiesta), se no il più recente già chiuso; `null` se non ce n'è
 * o chi guarda non lo vede (vederlo chiede `backlog.edit`, come scriverci).
 */
export async function getRefineOf(requestId: string): Promise<ConversationRow | null> {
  const me = await gate("getRefineOf");
  const mine = state.conversations
    .filter((c) => c.kind === "refine" && c.requestId === requestId && canSeeConversation(me, c))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const pick = mine.find((c) => c.state !== "finished") ?? mine[0];
  return pick ? withVisibleContext(me, conversationRow(me, pick)) : null;
}

/**
 * Il lavoro di Claude su una task (la sezione «Claude» del dettaglio): le
 * sessioni di lavoro che chi guarda vede, dalla più vecchia, con il flusso
 * leggibile; le PR della task dalla piattaforma. Task invisibile: `null`.
 */
/**
 * Il lavoro di Claude in breve (build app: `GET /api/tasks/:id/work`). Nel
 * prototipo si ricava dalla task e dalle sue PR; `null` per una task che chi
 * guarda non vede.
 */
export async function getTaskWorkSummary(taskId: string): Promise<TaskWorkSummary | null> {
  const me = await gate("getTaskWorkSummary");
  const task = state.tasksById.get(taskId);
  if (!task || !visibleProjectIds(me).has(task.projectId)) return null;
  const latest = new Map<string, PullRequestEvent>();
  for (const e of state.pullRequests.filter((p) => p.taskId === taskId)) {
    const key = `${e.repo}#${e.number}`;
    const prev = latest.get(key);
    if (!prev || prev.at <= e.at) latest.set(key, e);
  }
  return {
    claude: task.claude,
    pullRequests: [...latest.values()].map((e) => ({
      repo: e.repo,
      number: e.number,
      url: `https://github.com/${e.repo}/pull/${e.number}`,
      state: e.kind === "pr_merged" ? "merged" : e.kind === "pr_closed" ? "closed" : "open",
    })),
  };
}

export async function getTaskWork(taskId: string): Promise<TaskWork | null> {
  const me = await gate("getTaskWork");
  const task = state.tasksById.get(taskId);
  if (!task || !visibleProjectIds(me).has(task.projectId)) return null;
  const runs = state.conversations
    .filter((c) => c.kind === "task_run" && c.taskId === taskId && canSeeConversation(me, c))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((c) => ({
      id: c.id,
      ownerId: c.ownerId,
      createdAt: c.createdAt,
      state: c.state,
      outcome: c.outcome,
      events: readableEvents(me, c),
      provider: c.provider ? copy(c.provider) : null,
      failureSummary:
        c.state === "finished" && c.outcome !== "ok" ? (c.failureSummary ?? null) : null,
      // Sviluppo prodotti, fetta 2 (review della #220, D9): un lavoro non finito di una task bloccata aspetta il
      // bloccante, come il worker al claim (`held_reason = 'blocked'`).
      heldReason: c.state !== "finished" && openBlockerOf(task.id, state.tasks, (t) => state.statusById.get(t.statusId)?.family) ? "blocked" : null,
      model: c.model ?? null,
      waiting: c.waiting ? copy(c.waiting) : null,
      queued: c.queued ? copy(c.queued) : null,
      executionModel: c.executionModel ?? null,
      requiredProvider: c.requiredProvider ? copy(c.requiredProvider) : null,
      skills: c.skills ? copy(c.skills) : null,
    }));
  const software = hasRepository(task.projectId);
  const viewer = viewerFor(me);
  const ready = runPreconditions(task);
  const availability = (stateAllows: boolean, perm: "runs.start" | "corrections.request") =>
    !stateAllows ? "unavailable" : can(viewer, perm, task.projectId) ? "allowed" : "forbidden";
  const latest = state.conversations.find((c) => c.id === runs.at(-1)?.id);
  return {
    runs,
    pullRequests: software
      ? state.pullRequests
          .filter((pr) => pr.taskId === taskId)
          .sort((a, b) => a.at.localeCompare(b.at))
          .map(copy)
      : [],
    software,
    openPr: hasOpenPr(task),
    // Solo se chi guarda vede le sessioni: le decisioni sui piani le raccontano.
    planDecisions:
      runs.length === 0
        ? []
        : state.decisionLog
            .filter((d) => d.taskId === taskId && d.source === "plan_review")
            .sort((a, b) => a.decidedAt.localeCompare(b.decidedAt))
            .map((d) => ({
              decidedById: d.decidedById,
              decidedAt: d.decidedAt,
              decision: d.decision,
              // Le righe del seed (in inglese) non portano l'esito: lo dice il loro testo.
              status: d.planOutcome ?? (/\brejected\b/i.test(d.decision) ? "rejected" : "approved"),
            })),
    waitsOnViewer: latest ? conversationRow(me, latest).waitsOnViewer : false,
    hiddenRuns: state.conversations.some(
      (c) => c.kind === "task_run" && c.taskId === taskId && !canSeeConversation(me, c),
    ),
    actions: {
      start: availability(ready.start, "runs.start"),
      relaunch: availability(ready.relaunch, "runs.start"),
      resume: availability(ready.resume, "corrections.request"),
      requestChanges: availability(ready.requestChanges, "corrections.request"),
      // «Annulla il lavoro»: un lavoro non concluso (le regole di `cancelRun`).
      cancel: availability(!!latest && latest.state !== "finished", "runs.start"),
    },
    prFacts: software
      ? state.prFacts
          .filter((f) => f.taskId === taskId)
          .map(
            (f): PrFactView => ({
              repo: f.repo,
              number: f.number,
              review: f.review ? copy(f.review) : null,
              branchProtected: f.branchProtected,
              queued: f.queued,
            }),
          )
      : [],
    correctionCap: state.projectsById.get(task.projectId)?.correctionCap ?? DEFAULT_CORRECTION_CAP,
    usage: usageOfTask(taskId),
    // Il progetto della task si vede (sopra): budget e pausa si leggono per
    // intero, per chi guarda (D-7.1: chi ha `plans.approve` scavalca il budget).
    blocked: manualStartBlockFor(me, task.projectId),
  };
}

/**
 * I consumi AI di una task per modello, su tutte le sue sessioni di lavoro:
 * come `GET /api/tickets/:id/usage` di oggi, li vede chi vede la task (non
 * chi vede le sessioni), dal costo più alto.
 */
function usageOfTask(taskId: string): ModelUsage[] {
  const byModel = new Map<string, ModelUsage>();
  for (const c of state.conversations) {
    if (c.kind !== "task_run" || c.taskId !== taskId) continue;
    for (const u of c.usage ?? []) {
      const sum = byModel.get(u.model) ?? {
        model: u.model,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
      };
      sum.inputTokens += u.inputTokens;
      sum.outputTokens += u.outputTokens;
      sum.cacheReadTokens += u.cacheReadTokens;
      // Al centesimo: le somme di decimali non lasciano code di virgola mobile.
      sum.costUsd = Math.round((sum.costUsd + u.costUsd) * 100) / 100;
      byModel.set(u.model, sum);
    }
  }
  return [...byModel.values()].sort((a, b) => b.costUsd - a.costUsd);
}

/** Il flusso che una persona può leggere (senza il seguito privato di una pubblica). */
function readableEvents(me: string, c: Conversation) {
  const log = eventsOf(c.id);
  return log.slice(0, readableLength(me, c)).map((_, i) => presentEventFor(me, log, i));
}

/**
 * La pubblica da cui una continuazione parte, letta dal vivo (R-E7): se chi
 * guarda non la vede più, resta solo il suo id e `available: false`.
 */
function originOf(me: string, c: Conversation): ConversationDetail["continuesFrom"] {
  if (!c.continuesFromId) return null;
  const origin = state.conversations.find((x) => x.id === c.continuesFromId);
  if (!origin || !canSeeConversation(me, origin)) {
    return { id: c.continuesFromId, available: false, title: null, ownerId: null, events: [] };
  }
  return {
    id: origin.id,
    available: true,
    title: origin.title,
    ownerId: origin.ownerId,
    events: readableEvents(me, origin),
  };
}

/**
 * I comandi di «/» per il contesto di progetto della conversazione: quelli
 * di Stubwise, poi le skill che entrano nei run del progetto
 * (`skillsForRun`: i plugin `ready` del registro meno le skill spente, e in
 * coda il plugin base). Un progetto che chi guarda non vede vale come
 * nessun contesto: solo i comandi di Stubwise.
 */
export async function listCommands(contextProjectId: string | null): Promise<SlashCommand[]> {
  const me = await gate("listCommands");
  const visible = contextProjectId !== null && visibleProjectIds(me).has(contextProjectId);
  const skills = visible ? skillsForRun(contextProjectId).map(pluginSkillCommand) : [];
  return [...STUBWISE_COMMANDS, ...skills].map(copy);
}

/**
 * La rassegna del giorno per persona (chi ha `people.activity.view`): task
 * chiuse, spostate ed eliminate, commenti, decisioni, richieste create e commit, solo
 * nei progetti che chi guarda vede. Solo eventi di Stubwise: posta e
 * calendario non entrano. Con `departmentId`, solo le persone di quel
 * reparto (gli autori di commit non collegati non ne hanno uno).
 */
export async function listPeopleActivity(
  date: string,
  departmentId?: string,
): Promise<PersonDayActivity[]> {
  const me = await gate("listPeopleActivity");
  if (!can(viewerFor(me), "people.activity.view")) throw new Error("forbidden");
  const visible = visibleProjectIds(me);
  const onDay = (at: string | null | undefined) => !!at && localDay(at) === date;
  const byKey = new Map<string, PersonDayActivity>();
  const row = (personId: string | null, name?: string): PersonDayActivity => {
    const key = personId ?? `unlinked:${name}`;
    let entry = byKey.get(key);
    if (!entry) {
      const person = PEOPLE.find((p) => p.id === personId);
      entry = {
        personId,
        name: person?.name ?? name ?? "",
        departmentIds: person ? [...person.departmentIds] : [],
        tasksClosed: [],
        tasksMoved: [],
        tasksDeleted: [],
        comments: [],
        decisions: [],
        requestsCreated: [],
        commits: [],
      };
      byKey.set(key, entry);
    }
    return entry;
  };
  const taskRef = (taskId: string) => {
    const t = state.tasksById.get(taskId);
    return t && visible.has(t.projectId) ? t : null;
  };

  for (const t of state.tasks) {
    if (!visible.has(t.projectId) || !onDay(t.closedAt)) continue;
    row(t.assigneeId ?? t.createdById).tasksClosed.push({
      taskId: t.id,
      code: t.code,
      title: t.title,
      projectId: t.projectId,
      at: t.closedAt!,
    });
  }
  for (const d of state.deletedTasks) {
    if (!visible.has(d.projectId) || !onDay(d.deletedAt)) continue;
    row(d.deletedById).tasksDeleted.push({
      taskId: d.id,
      code: d.code,
      title: d.title,
      projectId: d.projectId,
      at: d.deletedAt,
      viaClaude: d.via === "claude",
    });
  }
  for (const a of state.activity) {
    if (!onDay(a.at) || a.authorId === null) continue;
    const t = taskRef(a.taskId);
    if (!t) continue;
    if (a.kind === "field_change" && (a.field === "status" || a.field === "week")) {
      row(a.authorId).tasksMoved.push({
        taskId: t.id,
        code: t.code,
        title: t.title,
        projectId: t.projectId,
        field: a.field,
        from: a.from ?? null,
        to: a.to ?? null,
        at: a.at,
        viaClaude: a.via === "claude",
      });
    } else if (a.kind === "comment" && !a.deletedAt) {
      row(a.authorId).comments.push({
        id: a.id,
        taskId: t.id,
        code: t.code,
        projectId: t.projectId,
        body: a.body ?? "",
        at: a.at,
        viaClaude: a.via === "claude",
      });
    }
  }
  for (const d of state.decisionLog) {
    if (!visible.has(d.projectId) || !onDay(d.decidedAt) || d.decidedById === null) continue;
    row(d.decidedById).decisions.push({
      id: d.id,
      source: "log",
      projectId: d.projectId,
      taskId: d.taskId,
      title: d.title,
      at: d.decidedAt,
    });
  }
  for (const d of state.decisions) {
    if (!d.answer || !onDay(d.answer.at)) continue;
    const t = taskRef(d.taskId);
    if (!t) continue;
    row(d.answer.byId).decisions.push({
      id: d.id,
      source: "answer",
      projectId: t.projectId,
      taskId: t.id,
      title: d.question,
      at: d.answer.at,
    });
  }
  for (const r of state.requests) {
    if (!visible.has(r.projectId) || !onDay(r.createdAt) || !r.requesterIds[0]) continue;
    row(r.requesterIds[0]).requestsCreated.push({
      requestId: r.id,
      code: r.code,
      title: r.title,
      projectId: r.projectId,
      at: r.createdAt,
    });
  }
  for (const commit of COMMITS) {
    if (!visible.has(commit.projectId) || !onDay(commit.at)) continue;
    // Un autore collegato dopo il seed («Link a person») passa sotto la persona.
    const authorId = commit.authorId ?? state.commitAuthorLinks.get(commit.authorName) ?? null;
    row(authorId, commit.authorName).commits.push({ ...copy(commit), authorId });
  }

  return [...byKey.values()]
    .filter((p) => !p.personId || !PEOPLE.find((x) => x.id === p.personId)?.isClaude)
    .filter((p) => !departmentId || p.departmentIds.includes(departmentId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Il giorno locale (YYYY-MM-DD) di un istante, nel fuso di chi guarda: la
 * rassegna conta i fatti sulla giornata di chi la legge. Nel prototipo
 * «server» e finestra stanno sulla stessa macchina, quindi è il fuso del
 * processo; il server vero lo riceverà dal client.
 */
function localDay(at: string): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * I report giornalieri di un giorno, dei progetti che chi guarda vede, per la
 * rassegna per persona (stesso permesso). Il report è sul giorno UTC, come
 * oggi: la rassegna lo mostra sul giorno scelto senza ricalcolarlo. Un
 * progetto senza riga non l'ha ancora; `summary: null` è fallito.
 */
export async function listDailyReports(date: string): Promise<DailyReportView[]> {
  const me = await gate("listDailyReports");
  if (!can(viewerFor(me), "people.activity.view")) throw new Error("forbidden");
  const visible = visibleProjectIds(me);
  return state.dailyReports
    .filter((r) => r.date === date && visible.has(r.projectId))
    .sort((a, b) => a.projectId.localeCompare(b.projectId))
    .map((r) => ({ ...copy(r), newCommits: commitsAfterReport(r) }));
}

/**
 * I commit della giornata del report (giorno UTC, come il report) arrivati
 * dopo che è stato scritto: l'avviso «N new commits not included».
 */
function commitsAfterReport(report: DailyReport): number {
  if (report.generatedAt === null || report.summary === null) return 0;
  return COMMITS.filter(
    (c) =>
      c.projectId === report.projectId &&
      c.at.slice(0, 10) === report.date &&
      c.at > report.generatedAt!,
  ).length;
}

export async function search(q: string): Promise<SearchResult[]> {
  const me = await gate("search");
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const has = (...fields: (string | undefined)[]) =>
    fields.some((f) => f?.toLowerCase().includes(needle));
  const visible = visibleProjectIds(me);
  const results: SearchResult[] = [];
  // Shape `workspaces.md`, ⌘K: la workspace come testo minore dei progetti, e
  // il gruppo WORKSPACES che apre All projects filtrato.
  const ws = workspacesForSearch(me);
  for (const p of state.projects) {
    if (visible.has(p.id) && has(p.code, p.name, p.clientName)) {
      const workspaceName = ws.nameOfProject.get(p.id);
      results.push({
        kind: "project",
        id: p.id,
        code: p.code,
        label: p.name,
        route: `#/p/${p.code}`,
        ...(workspaceName ? { detail: workspaceName } : {}),
      });
    }
  }
  for (const w of ws.workspaces) {
    if (has(w.name)) {
      results.push({
        kind: "workspace",
        id: w.id,
        label: w.name,
        route: `#/projects?workspace=${w.slug}`,
        detail: String(w.projectCount),
      });
    }
  }
  for (const t of visibleTasks(me)) {
    if (has(t.code, t.title)) {
      const code = state.projectsById.get(t.projectId)!.code;
      results.push({
        kind: "task",
        id: t.id,
        code: t.code,
        label: t.title,
        route: `#/p/${code}/tasks?task=${t.code}`,
        departmentId: t.departmentId,
      });
    }
  }
  // Le richieste dei progetti visibili, per codice e titolo: aprono il pannello.
  for (const r of state.requests) {
    if (visible.has(r.projectId) && has(r.code, r.title)) {
      const code = state.projectsById.get(r.projectId)!.code;
      results.push({
        kind: "request",
        id: r.id,
        code: r.code,
        label: r.title,
        route: `#/p/${code}/requests?request=${r.id}`,
      });
    }
  }
  // Le persone aprono la loro pagina in People (area 9a: la legge chiunque).
  for (const p of PEOPLE) {
    if (!p.isClaude && has(p.name)) {
      results.push({ kind: "person", id: p.id, label: p.name, route: `#/admin/people/${p.id}` });
    }
  }
  return results;
}

// --- citazioni e menu della casella ------------------------------------------

const projectCodeOf = (projectId: string) => state.projectsById.get(projectId)?.code ?? null;

/**
 * I codici di task, richieste, pagine dei Docs (anche di prodotto) e file del Drive scritti a
 * mano in un testo («AUD-88», «AUD-D12», «AUD-F7») che chi guarda VEDE: codice + nome, apribili. Uno che
 * non vede e uno che non esiste non tornano, e nello stesso modo (R-G5):
 * altrimenti, scrivendo un codice a caso, la differenza direbbe che cosa
 * esiste in un progetto che non si vede. Il codice tenue resta solo per le
 * citazioni registrate sul messaggio.
 */
export async function resolveCodes(codes: string[]): Promise<CitationView[]> {
  const refs = codes.flatMap((code): CitationRef[] => {
    const task = state.tasks.find((t) => t.code === code);
    if (task) return [{ kind: "task", id: task.id }];
    const request = state.requests.find((r) => r.code === code);
    if (request) return [{ kind: "request", id: request.id }];
    const page = docPageByCode(code) ?? productPageByCode(code);
    if (page) return [{ kind: "doc", id: page.id }];
    // Un file del Drive (`AUD-F7`): un nascosto vale come uno che non c'è.
    const file = state.driveFiles.find((f) => f.code === code);
    return file ? [{ kind: "drive", id: file.id, code: file.code }] : [];
  });
  return (await resolveCitations(refs)).filter((v) => v.visible);
}

/**
 * Gli oggetti citati in una conversazione, come li legge chi guarda: per
 * l'anteprima e per aprirli. Quello che non vede arriva con `visible: false`:
 * una task, una richiesta o un progetto col solo codice (R-E9: il testo si
 * legge, il codice non si apre), mai il titolo; pagine, file e il resto
 * senza nulla.
 */
export async function resolveCitations(refs: CitationRef[]): Promise<CitationView[]> {
  const me = await gate("resolveCitations");
  const visible = visibleProjectIds(me);
  const viewer = viewerFor(me);
  // Revisione del lotto 2, I5 (r.1414): una persona che non si conosce è
  // nascosta; l'assegnatario di una task citata passa dal masker.
  const known = knownPeopleFor(me);
  const mask = personMasker(me, known);
  const hidden = (ref: CitationRef): CitationView => ({
    kind: ref.kind,
    id: ref.id,
    visible: false,
    code: null,
    name: null,
    projectCode: null,
    status: null,
    personId: null,
    route: null,
  });
  return refs.map((ref): CitationView => {
    switch (ref.kind) {
      case "task": {
        const t = state.tasksById.get(ref.id);
        if (!t) return hidden(ref);
        // R-E9: chi non vede il progetto legge il codice, mai il titolo.
        if (!visible.has(t.projectId)) return { ...hidden(ref), code: t.code };
        const project = projectCodeOf(t.projectId)!;
        return {
          ...hidden(ref),
          visible: true,
          code: t.code,
          name: t.title,
          projectCode: project,
          status: state.statusById.get(t.statusId)?.name ?? null,
          personId: mask(t.assigneeId),
          route: `#/p/${project}/tasks?task=${t.code}`,
        };
      }
      case "request": {
        const r = state.requests.find((x) => x.id === ref.id);
        if (!r) return hidden(ref);
        if (!visible.has(r.projectId)) return { ...hidden(ref), code: r.code };
        const project = projectCodeOf(r.projectId)!;
        return {
          ...hidden(ref),
          visible: true,
          code: r.code,
          name: r.title,
          projectCode: project,
          status: r.status,
          personId: r.requesterIds[0] ?? null,
          route: `#/p/${project}/requests?request=${r.id}`,
        };
      }
      case "doc": {
        // Una pagina eliminata, o di Docs che chi guarda non legge: niente.
        const d = docPageById(ref.id);
        if (!d) {
          // Una pagina di prodotto (area 11a): stessa regola, la sua route.
          const p = productPageById(ref.id);
          if (!p || docsAccess(me, p.projectId) !== "read") return hidden(ref);
          const project = projectCodeOf(p.projectId)!;
          return {
            ...hidden(ref),
            visible: true,
            code: p.code,
            name: p.title,
            projectCode: project,
            route: `#/p/${project}/docs/product/${p.code}`,
          };
        }
        if (!canReadDocPage(me, d)) return hidden(ref);
        const project = projectCodeOf(d.projectId)!;
        return {
          ...hidden(ref),
          visible: true,
          code: d.code,
          name: d.title,
          projectCode: project,
          status: d.path,
          // La pagina stessa: `#/p/<CODE>/docs/<repository>/<slug>`.
          route: `#/p/${project}/docs/${repositoryById(d.repositoryId)?.name ?? ""}/${d.slug}`,
        };
      }
      case "file": {
        const [repo = "", ...rest] = ref.id.split(":");
        const projectId = projectOfRepo(repo);
        if (!projectId || !visible.has(projectId) || !can(viewer, "repos.view", projectId)) {
          return hidden(ref);
        }
        return {
          ...hidden(ref),
          visible: true,
          code: repo,
          name: rest.join(":"),
          projectCode: projectCodeOf(projectId),
        };
      }
      case "drive": {
        // Un file del Drive: progetto invisibile, nascosto (anche per chi lo
        // gestisce: una citazione non apre i nascosti), tolto o inesistente
        // si leggono identici — niente codice, niente nome (R-E9, R-G5).
        const f = state.driveFiles.find((x) => x.id === ref.id);
        if (!f || !canSeeDriveFile(me, f)) return hidden(ref);
        const row = driveRow(me, f);
        return {
          ...hidden(ref),
          visible: true,
          code: f.code,
          name: f.name,
          projectCode: row.projectCode,
          // Il dettaglio nel Drive del progetto; il clic sul gettone apre il file.
          route: `#/p/${row.projectCode}/drive?file=${f.code}`,
          drive: {
            type: f.type,
            google: f.source === "google",
            summary: f.summary,
            opens90d: row.opens90d,
            unavailable: f.unavailable,
            projectName: state.projectsById.get(f.projectId)!.name,
          },
        };
      }
      case "project": {
        const p = state.projectsById.get(ref.id);
        if (!p) return hidden(ref);
        if (!visible.has(p.id)) return { ...hidden(ref), code: p.code };
        return {
          ...hidden(ref),
          visible: true,
          code: p.code,
          name: p.name,
          projectCode: p.code,
          route: `#/p/${p.code}`,
        };
      }
      case "person": {
        const p = PEOPLE.find((x) => x.id === ref.id);
        if (!p || (p.id !== me && p.id !== CLAUDE_ID && !known.has(p.id))) return hidden(ref);
        return { ...hidden(ref), visible: true, name: p.name, personId: p.id };
      }
      // Le schede degli eventi della Chat (area 4): visibili a chi vede il progetto.
      case "milestone": {
        const m = state.milestones.find((x) => x.id === ref.id);
        if (!m || !visible.has(m.projectId)) return hidden(ref);
        const project = projectCodeOf(m.projectId)!;
        return {
          ...hidden(ref),
          visible: true,
          code: project,
          name: m.name,
          projectCode: project,
          route: `#/p/${project}`,
        };
      }
      case "brief": {
        const b = state.briefs.find((x) => x.id === ref.id);
        if (!b || !visible.has(b.projectId)) return hidden(ref);
        const project = projectCodeOf(b.projectId)!;
        return {
          ...hidden(ref),
          visible: true,
          code: project,
          // La prima frase del «dove siamo»: il brief non ha un titolo.
          name: b.headline.split(/(?<=\.)\s/)[0]!,
          projectCode: project,
          route: `#/p/${project}`,
        };
      }
      case "release": {
        const r = state.releasePages.find((x) => x.id === ref.id);
        if (!r || !visible.has(r.projectId)) return hidden(ref);
        const project = projectCodeOf(r.projectId)!;
        return {
          ...hidden(ref),
          visible: true,
          code: project,
          name: `${r.version} · ${r.title}`,
          projectCode: project,
          personId: r.publishedById,
          // Le note di rilascio stanno nei Docs (come l'avviso `docs.release_note`),
          // non nella sezione Rilasci dell'area 8a.
          route: `#/p/${project}/docs`,
        };
      }
    }
  });
}

/** Quanti risultati per gruppo nei menu «#» e «@». */
export const MENTION_LIMIT = 6;

/**
 * I risultati dei menu della casella, cercando mentre si scrive: «#» task,
 * richieste, pagine dei Docs (anche di prodotto), file del Drive (per nome e codice, mai i
 * nascosti), file dei repository (con `repos.view`) e progetti; «@» le persone. Solo ciò che chi guarda può vedere; al massimo
 * `MENTION_LIMIT` per gruppo.
 */
export async function searchMentions(
  q: string,
  kind: "objects" | "people",
): Promise<MentionResult[]> {
  const me = await gate("searchMentions");
  const needle = q.trim().toLowerCase();
  const has = (...fields: (string | null | undefined)[]) =>
    !needle || fields.some((f) => f?.toLowerCase().includes(needle));
  const take = <T>(list: T[]) => list.slice(0, MENTION_LIMIT);

  if (kind === "people") {
    return take(
      PEOPLE.filter((p) => !p.isClaude && has(p.name)).map<MentionResult>((p) => ({
        ref: { kind: "person", id: p.id },
        code: null,
        label: p.name,
        detail: state.departments.find((d) => d.id === p.departmentIds[0])?.name ?? null,
        projectId: null,
      })),
    );
  }

  const visible = visibleProjectIds(me);
  const viewer = viewerFor(me);
  const projectName = (id: string) => state.projectsById.get(id)?.name ?? null;
  const tasks = visibleTasks(me)
    .filter((t) => has(t.code, t.title))
    .map<MentionResult>((t) => ({
      ref: { kind: "task", id: t.id },
      code: t.code,
      label: t.title,
      detail: projectName(t.projectId),
      projectId: t.projectId,
    }));
  const requests = state.requests
    .filter((r) => visible.has(r.projectId) && r.mergedIntoId === null && has(r.code, r.title))
    .map<MentionResult>((r) => ({
      ref: { kind: "request", id: r.id },
      code: r.code,
      label: r.title,
      detail: projectName(r.projectId),
      projectId: r.projectId,
    }));
  const docs = state.docPages
    .filter((d) => canReadDocPage(me, d) && has(d.code, d.title, d.path))
    .map(
      (d): MentionResult => ({
        ref: { kind: "doc", id: d.id },
        // Il codice della pagina (`AUD-D3`), come una task: è quello che entra nel testo.
        code: d.code,
        label: d.title,
        detail: [projectCodeOf(d.projectId), d.path].filter(Boolean).join(" · "),
        projectId: d.projectId,
      }),
    );
  // Le pagine di prodotto (area 11a) con le altre pagine, per codice e
  // titolo; la riga «ACQ · Product» la compone chi la mostra (`space`).
  const productPages = readableProductPages(me)
    .filter((p) => has(p.code, p.title))
    .map(
      (p): MentionResult => ({
        ref: { kind: "doc", id: p.id },
        code: p.code,
        label: p.title,
        detail: projectCodeOf(p.projectId),
        projectId: p.projectId,
        space: "product",
      }),
    );
  // I file del Drive: per nome e codice, mai per contenuto (il menu è veloce;
  // la ricerca per contenuto è del Drive e di ⌘K). Mai un nascosto.
  const driveFiles = state.driveFiles
    .filter((f) => canSeeDriveFile(me, f) && has(f.code, f.name))
    .map(
      (f): MentionResult => ({
        // Il codice va con la citazione (R-H5): resta anche se il file viene tolto.
        ref: { kind: "drive", id: f.id, code: f.code },
        code: f.code,
        label: f.name,
        detail: projectCodeOf(f.projectId),
        projectId: f.projectId,
        drive: { type: f.type, google: f.source === "google" },
      }),
    );
  const files = REPO_FILES.filter(
    (f) => visible.has(f.projectId) && can(viewer, "repos.view", f.projectId) && has(f.path),
  ).map(
    (f): MentionResult => ({
      ref: { kind: "file", id: f.id },
      code: null,
      label: f.path,
      detail: f.repo,
      projectId: f.projectId,
    }),
  );
  const projects = state.projects
    .filter((p) => visible.has(p.id) && has(p.code, p.name, p.clientName))
    .map<MentionResult>((p) => ({
      ref: { kind: "project", id: p.id },
      code: p.code,
      label: p.name,
      detail: p.clientName ?? null,
      projectId: p.id,
    }));
  return [tasks, requests, [...docs, ...productPages], driveFiles, files, projects].flatMap(take);
}
