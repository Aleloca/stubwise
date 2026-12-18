import { entersGuardedFamily, linksHaveCycle, openBlockerOf, selfAndAncestors } from "../domain/blocks";
import { simulateAnalysis } from "./projectSettings/analysisSim";
import { CLAUDE_ID } from "./ids";
import { isHiddenId, personMasker } from "./access/hidden";
import { clientName, isLiveClientOf } from "./projectSettings/clientRefs";
import { isLiveTaskTypeOf, taskTypeName } from "./projectSettings/taskTypeRefs";
import { planNewMilestoneValues } from "./projectSettings/customFieldValues";
import { MAX_CONVERSATION_CONTEXTS, sameContext, withContext } from "../domain/claude/contexts";
import { wouldCycle } from "../domain/decisionLog";
import { assignedRecipientOf as sharedAssignedRecipientOf, claudePageOutcomeMoveAllowed, planRecipientsOf as sharedPlanRecipientsOf } from "@stubwise/shared";
import { findSimilarRequest } from "../domain/requests";
import { TEMPLATE_MODULES, TEMPLATE_STATUSES } from "../domain/templates";
import type { PageState } from "../domain/claude/context";
import { respond, type ReadApi, type T } from "../domain/claude/intents";
import { labelled, resulted } from "../domain/claude/answers";
import {
  driveRef,
  fileQuestion,
  filesFoundText,
  findInFiles,
} from "../domain/claude/intents/files";
import i18n from "../i18n";
import { readStoredPreference } from "../theme/theme";
import { recordChange } from "./changelog/index";
import { changedFields } from "./changelog/settingValues";
// Per effetto: registra i tipi di voce di progetto (`recordChange` lancia su uno ignoto).
import "./projectSettings/changeTypes";
import { issueIngestionKey, type IngestionKeyOnce } from "./projectSettings/integration";
import { skillsForRun } from "./projectSettings/plugins";
import { linkIdentityAs } from "./admin/people";
// Le letture servono al motore di intenti (a nome di chi conversa): si usano
// solo dentro le funzioni, quindi l'import circolare con `api.ts` è innocuo.
import * as reads from "./api";
import * as scripts from "./conversation-scripts";
import { publishChatEvent } from "./chat/events";
import { currentVia, runAsClaude, silencedByUndo, type ViaClaude } from "./claude/via";
import { classOfGroup } from "./claude/classes";
import {
  confirmUndoProposal,
  executeGroup,
  failureOf,
  prepareExecuted,
  reauthMissing,
} from "./claude/actions";
// La prova delle bozze di Claude (area 10b): esempi e prova senza effetti.
import {
  archiveCandidatesFor,
  canGrantRoleFor,
  canInvitePeopleFor,
  findPeopleFor,
  memberRoleIdFor,
  projectRolesOf,
  spendThisMonthFor,
  stalledProjectsFor,
} from "./claude/answersData";
import { prepareTrials } from "./claude/trial";
import { DEFAULT_PUBLISHED_EVENTS } from "./seed/chat";
import { COMMITS } from "./seed/commits";
import { TODAY } from "./seed/dates";
import { docPageById } from "./docs/reads";
import { driveFilesForClaude } from "./drive/reads";
import { PEOPLE } from "./seed/people";
import { accessState, isDeactivated, roleIdOf, writeAccess } from "./access/index";
// Il catalogo delle azioni di Claude (area 10a): le sue voci chiamano le
// forme `…As` di qui, usate solo dentro le funzioni, quindi l'import
// circolare è innocuo.
import { CLAUDE_CATALOG, isCatalogFn, type CatalogRun } from "./claude/catalog";
import type { BusyReason } from "./projectSettings/types";
import type { TaskBusyReason } from "./taskDelete";
// I blocchi d'istanza (area 9b): la foglia dei blocchi, la fila dei lavori
// fermi e i modelli. Usati solo dentro le funzioni.
import type { AiOperation } from "@stubwise/shared";
import { aiBlockFor, manualStartBlockFor, pickProvider, requiredProviderOf } from "./instance/blocks";
import { modelIdFor } from "./instance/models";
import { recordChatTurnUsage } from "./instance/usage";
import { contextIdFor, contextOf } from "./claude/context";
import { mailDraftFor, taskDescriptionDraftFor } from "./claude/drafts";
import { releaseNotesDraftFor } from "./releases/notes";
import { dropHeld, holdJob, type JobKind } from "./instance/queue";
import { getSessionPersonId, setSessionPersonId } from "./session";
import {
  canSeeConversation,
  conversationPermissions,
  copy,
  currentPhase,
  eventsOf,
  familyOf,
  gate,
  hasOpenPr,
  hasRepository,
  holdAutomationSignals,
  lastEvent,
  latestOpenPrOf,
  latestRunOf,
  newId,
  nextSeq,
  noteWrite,
  runPreconditions,
  now,
  objectCodeOf,
  onStoreReset,
  pendingPlan,
  serverFixBlock,
  proposalExpired,
  reindex,
  signalAutomations,
  state,
  notifyInstanceChange,
  storeGeneration,
  syncTaskClaude,
  visibleProjectIds,
} from "./store";
import {
  appendUserMessage,
  interruptScripts,
  notifyConversationChange,
  releaseHeld,
  runScript,
} from "./stream";
import type {
  ActivityEntry,
  AttachmentDownloadResult,
  AiBlock,
  AppNotification,
  Attachment,
  Conversation,
  ConversationEvent,
  ContextRef,
  DailyReport,
  DecisionDraft,
  DecisionLogEntry,
  DecisionRequest,
  EventPatch,
  ExecutedFailure,
  HomeBlockRef,
  Milestone,
  MilestoneInput,
  MilestonePatch,
  NewProjectInput,
  NewTaskInput,
  PersonalHome,
  Project,
  ProjectRequest,
  ProjectStatus,
  ProposedAction,
  RequestLevel,
  RequestPatch,
  SavedFilter,
  FilterCriteria,
  PrRef,
  ScriptStep,
  SetVisibilityResult,
  StatusFamily,
  StatusInput,
  StoredLinkKind,
  Task,
  TaskPatch,
  TaskSize,
  ProductDocOrigin,
} from "./types";
import { supportState } from "../domain/support/state";
import { answerProductQuestionWithRequest, checkProductDocOrigin } from "./productDocs/questions";
import {
  firstVersionPlanFor,
  productBacklogDraftFor,
  productPanelPagesFor,
  productQuestionRequestFor,
  productUpdatePreviewFor,
  productWeekChangesFor,
} from "./productDocs/claudePanel";
import { productPageById } from "./productDocs/reads";
import { publishAlert } from "./alerts/publish";
import { overStubwiseCap } from "./releases/visibility";
// La correzione dei server (area 8b): usata solo dentro le funzioni, quindi
// l'import circolare (fix.ts apre le sessioni da qui) è innocuo.
import {
  executeServerFix,
  replanServerFix,
  serverPlanStillFits,
  stopAndReplanServerFixAs,
  stopServerFixAs,
} from "./servers/fix";
// Members (area 9a): usato solo dentro `createProject`, quindi l'import circolare
// (members.ts legge lo store) è innocuo.
import { writeJoin } from "./admin/members";
import { holdProductSources, noteProductSource } from "./productDocs/sourceEvents";
import { projectCodeTaken } from "./projectCodeAliases";
import { can, canInDepartment, viewerFor, type Permission } from "./viewer";

// Le scritture del «server» finto. Ognuna passa da `gate()` (quindi `failNext`
// la fa fallire), legge chi agisce dalla sessione e verifica il permesso come
// farebbe il server — con `can()` sul viewer della persona, non fidandosi
// della UI — rifiutando con `Error("forbidden")`. Un oggetto che la persona
// non vede è `Error("not_found")`. Ogni controllo precede ogni scrittura:
// dopo un rifiuto lo stato è intatto.

const forbidden = () => new Error("forbidden");
const notFound = () => new Error("not_found");
/** Un rifiuto col codice del server (Sviluppo prodotti, fetta 2): le pagine leggono `code` come da un `ApiError`. */
const refusal = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(code), { code, ...extra });
const invalid = (what: string) => new Error(`invalid: ${what}`);

function need(me: string, perm: Permission, projectId?: string): void {
  if (!can(viewerFor(me), perm, projectId)) throw forbidden();
}

const isFullAdmin = (me: string) =>
  viewerFor(me).instancePermissions.includes("instance.full_admin");

function taskFor(me: string, id: string): Task {
  const task = state.tasksById.get(id);
  if (!task || !visibleProjectIds(me).has(task.projectId)) throw notFound();
  return task;
}

function requestFor(me: string, id: string): ProjectRequest {
  const request = state.requests.find((r) => r.id === id);
  if (!request || !visibleProjectIds(me).has(request.projectId)) throw notFound();
  return request;
}

function filterFor(me: string, id: string): SavedFilter {
  const filter = state.filters.find((f) => f.id === id);
  if (!filter || (filter.visibility !== "public" && filter.ownerId !== me)) throw notFound();
  return filter;
}

function projectFor(me: string, id: string): Project {
  const project = state.projectsById.get(id);
  if (!project || !visibleProjectIds(me).has(id)) throw notFound();
  return project;
}

/**
 * Il segno «per conto di» di ciò che `me` scrive adesso (area 10a, Task 3):
 * `via` e l'azione di Claude, solo dentro `runAsClaude`. Si sparge sulle
 * righe d'attività.
 */
function viaMark(): Pick<ActivityEntry, "via" | "claudeActionId"> {
  const via = currentVia();
  return via ? { via: "claude", claudeActionId: via.actionId } : {};
}

/**
 * Il segno e l'ordine di una riga d'attività nuova: `seq` dice al «com'era»
 * di «Annulla» che cosa è venuto dopo un'azione di Claude (P4).
 */
const activityMark = (): Pick<ActivityEntry, "via" | "claudeActionId" | "seq"> => ({
  ...viaMark(),
  seq: nextSeq(),
});

/** Una scrittura su una richiesta o un traguardo, col segno di Claude se c'è (Task 5). */
const wrote = (kind: "request" | "milestone", id: string, me: string): void =>
  noteWrite(kind, id, me, currentVia()?.actionId);

/**
 * Una notifica diretta a `recipientId` per una scrittura di `me`. Dentro
 * `runAsClaude` porta `viaClaude` (vero solo adesso: si scrive nell'evento);
 * dentro un «Annulla» non si scrive affatto, l'avviso c'era già.
 * Un «Annulla» confermato da una scheda invece avvisa: la scheda lo ha detto (I1).
 */
function publish(
  me: string,
  kind: string,
  task: Task,
  recipientId: string,
  title: string,
  body: string,
  extra: Pick<AppNotification, "plannedWeek"> = {},
): void {
  const via = currentVia();
  if (silencedByUndo(via)) return;
  const project = state.projectsById.get(task.projectId)!;
  state.notifications.push({
    id: newId("n"),
    kind,
    projectId: task.projectId,
    objectCode: task.code,
    departmentId: task.departmentId,
    recipientIds: [recipientId],
    title,
    body,
    createdAt: now(),
    read: false,
    archived: false,
    snoozedUntil: null,
    // Apre la task stessa, non solo l'elenco del progetto.
    link: `#/p/${project.code}/tasks?task=${task.code}`,
    // Chi ha scritto, come valore stabile: la frase si compone a lettura (I2).
    actorId: me,
    ...(via ? { viaClaude: { personId: me, actionId: via.actionId } } : {}),
    ...extra,
  });
}

/**
 * `task.assigned` (decisione del maintainer, 2 nov 2026): chi riceve una
 * task (nata assegnata o riassegnata) lo sa; chi se la assegna da solo no,
 * né Claude, che non riceve avvisi (R-K5).
 */
function publishAssigned(me: string, task: Task): void {
  const assigneeId = assignedRecipientOf(me, task.assigneeId);
  if (assigneeId === null) return;
  publish(
    me,
    "task.assigned",
    task,
    assigneeId,
    `You've been assigned ${task.code}`,
    `${task.code} · ${task.title}: ${personName(me)} assigned it to you.`,
  );
}

/**
 * Chi riceve `task.assigned` quando `me` dà una task ad `assigneeId`: la
 * regola di `publishAssigned`, letta anche dalla classe calcolata di Claude
 * (`claude/classes.ts`), così «Notifies» dice ciò che la scrittura fa.
 */
export function assignedRecipientOf(me: string, assigneeId: string | null): string | null {
  // La regola sta in `@stubwise/shared`: la usa anche il server, all'UPDATE e
  // alla nascita della task. Qui il solo «chi è un agente» del seme.
  return sharedAssignedRecipientOf(me, assigneeId, (id) => PEOPLE.some((p) => p.id === id && p.isClaude));
}

/**
 * Chi avviserebbe `planTaskAs` pianificando così la task, senza scrivere:
 * `task.assigned` a chi la riceve, `planning.changed` a chi la perde o a chi
 * la tiene spostata di settimana (mai a chi scrive). La legge anche la
 * classe calcolata di Claude (ruling del controller (pre-flight), P9).
 */
export function planRecipientsOf(
  me: string,
  task: Pick<Task, "assigneeId" | "plannedWeek">,
  plan: { assigneeId: string | null; week: string | null },
): { assigned: string | null; planningChanged: string[] } {
  // La regola sta in `@stubwise/shared` (integrazione area 2, fetta 2): la usa
  // anche il server. Qui il solo «chi è un agente» del seme.
  return sharedPlanRecipientsOf(me, task, plan, (id) => PEOPLE.some((p) => p.id === id && p.isClaude));
}

const personName = (id: string | null) => PEOPLE.find((p) => p.id === id)?.name ?? null;

// --- task -------------------------------------------------------------------

/**
 * I controlli di una task nuova, senza scrivere niente: la usano la
 * creazione e la prova delle automazioni (area 7), che deve fallire come la
 * creazione vera.
 */
export function checkNewTask(
  me: string,
  input: Pick<NewTaskInput, "projectId" | "title" | "statusId">,
): { project: Project; status: ProjectStatus } {
  const project = projectFor(me, input.projectId);
  need(me, "tickets.create", project.id);
  if (!input.title.trim()) throw invalid("title");
  const statuses = state.statuses
    .filter((s) => s.projectId === project.id)
    .sort((a, b) => a.order - b.order);
  const status = input.statusId
    ? statuses.find((s) => s.id === input.statusId)
    : statuses.find((s) => s.family === "todo");
  if (!status) throw invalid("status");
  return { project, status };
}

/**
 * Il reparto di una task nuova senza reparto: il primo di chi la crea, o il
 * primo dell'istanza; `null` se l'istanza non ne ha (non succede: il primo
 * avvio crea «General» e l'ultimo reparto non si elimina).
 */
export const defaultDepartmentOf = (me: string): string | null =>
  PEOPLE.find((p) => p.id === me)?.departmentIds[0] ?? state.departments[0]?.id ?? null;

/**
 * Il numero della prossima task del progetto. Contano anche i codici delle
 * task eliminate (area 10a): un codice non si riusa mai. La legge anche la
 * classe calcolata di Claude, per l'evento che un'automazione vedrebbe.
 */
export function nextTaskNumber(projectId: string): number {
  const max = [...state.tasks, ...state.deletedTasks]
    .filter((t) => t.projectId === projectId)
    .reduce((m, t) => Math.max(m, Number(t.code.split("-").at(-1)) || 0), 0);
  return max + 1;
}

function buildTask(me: string, input: NewTaskInput): Task {
  const { project, status } = checkNewTask(me, input);
  // Una persona disattivata non si assegna, neanche a una task nuova (area 9a).
  if (input.assigneeId && isDeactivated(input.assigneeId)) throw invalid("assignee");
  // Il cliente di progetto (4 dic 2026): vivo e dello stesso progetto, come sul server.
  if (input.clientId && !isLiveClientOf(project.id, input.clientId)) throw invalid("client");
  // Il tipo di task del progetto (Sviluppo prodotti, fetta 1a): vivo e dello stesso progetto, solo su un'attività.
  if (input.taskTypeId && ((input.type ?? "activity") !== "activity" || !isLiveTaskTypeOf(project.id, input.taskTypeId)))
    throw invalid("task_type");
  // Una task nata da una richiesta (decisione del maintainer, 5 dic 2026, come
  // il server): un `clientId` esplicito, anche null, vince; altrimenti eredita
  // il cliente della richiesta se è vivo e dello stesso progetto.
  const request = input.requestId ? state.requests.find((r) => r.id === input.requestId) : undefined;
  const clientId =
    input.clientId !== undefined
      ? input.clientId
      : request?.clientId && isLiveClientOf(project.id, request.clientId)
        ? request.clientId
        : null;
  const departmentId = input.departmentId ?? defaultDepartmentOf(me);
  if (!departmentId) throw invalid("department");
  const n = nextTaskNumber(project.id);
  const at = now();
  return {
    id: `t-${project.code.toLowerCase()}-${n}`,
    code: `${project.code}-${n}`,
    projectId: project.id,
    title: input.title.trim(),
    description: input.description ?? "",
    statusId: status.id,
    departmentId,
    assigneeId: input.assigneeId ?? null,
    createdById: me,
    followerIds: [me],
    size: input.size ?? null,
    dueDate: input.dueDate ?? null,
    plannedWeek: input.plannedWeek ?? null,
    slipCount: 0,
    milestoneId: input.milestoneId ?? null,
    labels: input.labels ?? [],
    type: input.type ?? "activity",
    priority: input.priority ?? "medium",
    requestId: input.requestId ?? null,
    ...(clientId ? { clientId } : {}),
    ...(input.taskTypeId ? { taskTypeId: input.taskTypeId } : {}),
    ...(input.startDate ? { startDate: input.startDate } : {}),
    links: [],
    attachments: [],
    manualStall: null,
    claude: "none",
    createdAt: at,
    closedAt: status.family === "closed" ? at : null,
    lastActivityAt: at,
    source: "manual",
    occurrences: 1,
  };
}

function addTask(task: Task): void {
  state.tasks.push(task);
  reindex();
}

/**
 * Crea una task a nome di `me` (anche «Create task» da un messaggio della
 * Chat). `extra`: i campi che non vengono dall'input di chi scrive, ma da
 * chi la crea per conto di un'azione (il rilascio di «Fai sistemare a
 * Claude», area 8a, e il collegamento alla task della sua PR).
 */
export function createTaskAs(
  me: string,
  input: NewTaskInput,
  extra: Partial<Pick<Task, "releaseRef" | "links" | "source" | "automationRef" | "serverRef">> = {},
): Task {
  const task = { ...buildTask(me, input), ...copy(extra) };
  addTask(task);
  // Una task nata in uno stato «closed» NASCE FATTA (0256, decisione del
  // maintainer del 1 dic 2026): niente `task_created` né avviso «Nuova task»,
  // e niente `task_closed`/messaggio della Chat/doc di prodotto, perché non
  // ENTRA in «closed» (quelli stanno in `commitTaskPatch`, sull'UPDATE).
  // Neanche `task.assigned`: sul server la creazione non lo pubblica (lo fa
  // solo `applyTaskPatch`, sull'UPDATE), e una cosa già fatta non è lavoro
  // da ricevere.
  if (bornDone(task)) return task;
  signalAutomations({ kind: "task_created", taskId: task.id });
  publishCreated(me, task);
  // Quella di un'automazione arriva già all'assegnatario come obbligatoria:
  // un fatto, un avviso.
  if (task.source !== "automation") publishAssigned(me, task);
  return task;
}

/**
 * Una task nata GIÀ in uno stato della famiglia «closed»: come il server
 * (`automation_event_task_created` della 0256), il segnale è lo STATO alla
 * nascita, non un flag, così vale per ogni scrittore del prototipo. La doc di
 * prodotto la aggiorna esplicitamente solo «Già fatta» (`mail/proposals.ts`),
 * come `createTaskAlreadyDone` sul server.
 */
export const bornDone = (task: Pick<Task, "statusId">): boolean =>
  state.statusById.get(task.statusId)?.family === "closed";

/**
 * «Nuova task» del catalogo (area 8a): da ogni porta che crea una task,
 * «Fai sistemare a Claude» compreso; chi la riceve si calcola a lettura.
 * Quella di un'automazione ha il suo tipo, sempre all'assegnatario (29 ott
 * 2026): un avviso solo anche se è pure iscritto, perché la riga è una.
 */
function publishCreated(me: string, task: Task): void {
  const code = state.projectsById.get(task.projectId)!.code;
  const byAutomation = task.source === "automation";
  publishAlert({
    actorId: me,
    kind: byAutomation ? "task.created_by_automation" : "task.created",
    projectId: task.projectId,
    objectCode: task.code,
    title: byAutomation ? "New task from an automation" : "New task",
    body: task.title,
    link: `#/p/${code}/tasks?task=${task.code}`,
    mandatory:
      byAutomation && task.assigneeId ? [{ personId: task.assigneeId, reason: "assignee" }] : [],
  });
}

export async function createTask(input: NewTaskInput): Promise<Task> {
  const me = await gate("createTask");
  return copy(createTaskAs(me, input));
}

/** Il nome del campo come lo mostra la cronologia (lo stesso del seed). */
const FIELD_LABEL: Partial<Record<keyof TaskPatch, string>> = {
  statusId: "status",
  departmentId: "department",
  assigneeId: "assignee",
  dueDate: "due",
  startDate: "start",
  plannedWeek: "week",
  milestoneId: "milestone",
  clientId: "client",
  // Il tipo di task del progetto (Sviluppo prodotti, fetta 1a) è il campo «tipo», come sul server (D4).
  taskTypeId: "type",
};

function describeValue(key: keyof TaskPatch, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  switch (key) {
    case "statusId":
      return state.statusById.get(value as string)?.name ?? String(value);
    case "departmentId":
      return state.departments.find((d) => d.id === value)?.name ?? String(value);
    case "assigneeId":
      return personName(value as string) ?? String(value);
    case "milestoneId":
      return state.milestones.find((m) => m.id === value)?.name ?? String(value);
    case "clientId":
      return clientName(value as string) ?? String(value);
    case "taskTypeId":
      return taskTypeName(value as string) ?? String(value);
    case "labels":
    case "followerIds":
      return (value as string[]).join(", ");
    case "links":
      return (value as Task["links"]).map((l) => `${l.kind}:${l.taskId}`).join(", ");
    case "attachments":
      return (value as Task["attachments"]).map((a) => a.name).join(", ");
    case "manualStall":
      return (value as NonNullable<Task["manualStall"]>).reason;
    default:
      return String(value);
  }
}

interface Diff {
  key: keyof TaskPatch;
  from: unknown;
  to: unknown;
}

const STORED_LINK_KINDS: StoredLinkKind[] = ["blocks", "relates", "parent"];

/**
 * La fine del lavoro di analisi nel finto (fetta 4b, verifica della review C4):
 * stato e assegnatario scritti COME CLAUDE, con la loro cronologia, senza i
 * permessi di una persona — come `finishAnalysis` del worker.
 */
function commitAsClaude(id: string, patch: { statusId?: string; assigneeId?: string | null }): void {
  const task = state.tasksById.get(id);
  if (!task) return;
  const diffs: Diff[] = (["statusId", "assigneeId"] as const)
    .filter((key) => patch[key] !== undefined && task[key] !== patch[key])
    .map((key) => ({ key, from: task[key], to: patch[key] }));
  commitTaskPatch(CLAUDE_ID, task, diffs);
}

/** Controlla chi può cambiare cosa e ricava i campi che cambiano davvero; non scrive. */
function prepareTaskPatch(me: string, task: Task, patch: TaskPatch): Diff[] {
  const keys = (Object.keys(patch) as (keyof TaskPatch)[]).filter((k) => patch[k] !== undefined);
  const diffs: Diff[] = keys
    // Il cliente (e il tipo di task) assente vale «nessuno»: toglierne uno che non c'è non è un cambio.
    .filter((k) =>
      k === "clientId" || k === "taskTypeId"
        ? (task[k] ?? null) !== (patch[k] ?? null)
        : JSON.stringify(task[k]) !== JSON.stringify(patch[k]),
    )
    .map((key) => ({ key, from: key === "clientId" || key === "taskTypeId" ? (task[key] ?? null) : task[key], to: patch[key] }));
  // Il cliente di progetto (4 dic 2026): solo un cliente VIVO dello stesso progetto.
  const clientDiff = diffs.find((d) => d.key === "clientId");
  if (clientDiff && clientDiff.to !== null && !isLiveClientOf(task.projectId, clientDiff.to as string))
    throw invalid("client");
  taskTypeRule(task, patch, diffs);
  // Seguire sé stessi (o smettere) è di chiunque veda la task; il resto è `tickets.edit`.
  const followOnly =
    diffs.every((d) => d.key === "followerIds") &&
    diffs.every((d) => {
      const before = new Set(d.from as string[]);
      const after = new Set(d.to as string[]);
      const changed = [...before, ...after].filter((id) => before.has(id) !== after.has(id));
      return changed.every((id) => id === me);
    });
  if (!followOnly) need(me, "tickets.edit", task.projectId);
  // Un collegamento si salva una volta, sulla task che lo tiene: niente inversi, niente sé stessa.
  const linksDiff = diffs.find((d) => d.key === "links");
  if (linksDiff) {
    const rows = linksDiff.to as Task["links"];
    const keys = rows.map((l) => `${l.kind}:${l.taskId}`);
    const ok = rows.every((l) => STORED_LINK_KINDS.includes(l.kind) && l.taskId !== task.id);
    if (!ok || new Set(keys).size !== keys.length) throw invalid("links");
    // Le righe nuove puntano a task che chi agisce vede: un'altra è «non trovata».
    // Quelle che c'erano già restano anche se oggi non le vede.
    const before = new Set((linksDiff.from as Task["links"]).map((l) => l.taskId));
    const visible = visibleProjectIds(me);
    for (const l of rows) {
      if (before.has(l.taskId)) continue;
      const other = state.tasksById.get(l.taskId);
      if (!other || !visible.has(other.projectId)) throw notFound();
    }
  }
  // Reparto e assegnatario devono esistere (la corsia «Other» della board non è un valore).
  const departmentDiff = diffs.find((d) => d.key === "departmentId");
  if (departmentDiff && !state.departments.some((d) => d.id === departmentDiff.to)) {
    throw invalid("department");
  }
  const assigneeDiff = diffs.find((d) => d.key === "assigneeId");
  if (
    assigneeDiff &&
    assigneeDiff.to !== null &&
    (!PEOPLE.some((p) => p.id === assigneeDiff.to) || isDeactivated(assigneeDiff.to as string))
  ) {
    throw invalid("assignee");
  }
  const statusDiff = diffs.find((d) => d.key === "statusId");
  if (statusDiff) {
    const status = state.statusById.get(statusDiff.to as string);
    if (!status || status.projectId !== task.projectId) throw invalid("status");
    // Sviluppo prodotti, fetta 2 (D1–D3): una task con un bloccante aperto (suo o di un antenato) non entra in active né closed.
    const familyOf = (id: string) => state.statusById.get(id)?.family;
    if (entersGuardedFamily(familyOf(task.statusId), status.family)) {
      const blocker = openBlockerOf(task.id, state.tasks, (t) => familyOf(t.statusId));
      if (blocker) throw refusal("blocked_by_open", { blockerId: blocker.blockerId });
    }
  }
  // Sviluppo prodotti, fetta 2 (D9): l'inizio non viene dopo la scadenza, con la patch applicata.
  const start = "startDate" in patch && patch.startDate !== undefined ? patch.startDate : (task.startDate ?? null);
  const due = "dueDate" in patch && patch.dueDate !== undefined ? patch.dueDate : task.dueDate;
  if (start && due && start > due) throw refusal("start_after_due");
  // Sviluppo prodotti, fetta 2 (D6): un solo padre, e niente cicli fra i legami del progetto.
  if (linksDiff) {
    const rows = linksDiff.to as Task["links"];
    const added = rows.filter((l) => !(linksDiff.from as Task["links"]).some((o) => o.kind === l.kind && o.taskId === l.taskId));
    for (const l of added.filter((x) => x.kind === "parent")) {
      if (state.tasks.some((t) => t.id !== task.id && t.links.some((o) => o.kind === "parent" && o.taskId === l.taskId))) throw refusal("second_parent");
    }
    const project = state.tasks.filter((t) => t.projectId === task.projectId).map((t) => (t.id === task.id ? { ...t, links: rows } : t));
    if (added.some((l) => l.kind !== "relates") && linksHaveCycle(project)) throw refusal("link_cycle");
  }
  return diffs;
}

/**
 * Il tipo di task del progetto (Sviluppo prodotti, fetta 1a), con la regola del server
 * (`taskTypeWrite` di `@stubwise/notifications` e il trigger del DB): un tipo
 * vale solo su un'attività ed è VIVO dello stesso progetto; scelto su un bug o
 * una funzionalità porta la task ad attività (D1); un tipo neutro diverso
 * dall'attività toglie il tipo di progetto.
 */
function taskTypeRule(task: Task, patch: TaskPatch, diffs: Diff[]): void {
  if (patch.taskTypeId && patch.type !== undefined && patch.type !== "activity") throw invalid("task_type");
  const typeDiff = diffs.find((d) => d.key === "type");
  const taskTypeDiff = diffs.find((d) => d.key === "taskTypeId");
  if (taskTypeDiff && taskTypeDiff.to !== null) {
    if (!isLiveTaskTypeOf(task.projectId, taskTypeDiff.to as string)) throw invalid("task_type");
    if (task.type !== "activity" && !typeDiff) diffs.push({ key: "type", from: task.type, to: "activity" });
  } else if (typeDiff && typeDiff.to !== "activity" && task.taskTypeId && !taskTypeDiff) {
    diffs.push({ key: "taskTypeId", from: task.taskTypeId, to: null });
  }
}

function commitTaskPatch(me: string, task: Task, diffs: Diff[]): void {
  if (diffs.length === 0) return;
  const at = now();
  const oldFamily = familyOf(task);
  // Il cambio di tipo di progetto è UNA voce «tipo» col nome (D4), come sul server.
  const taskTypeDiff = diffs.find((d) => d.key === "taskTypeId");
  const typeBefore = task.type;
  const typeAfter = (diffs.find((d) => d.key === "type")?.to as Task["type"] | undefined) ?? task.type;
  for (const { key, from, to } of diffs) {
    if (key === "type" && taskTypeDiff) {
      task.type = to as Task["type"];
      continue;
    }
    if (key === "taskTypeId") {
      state.activity.push({
        id: newId("act"),
        taskId: task.id,
        kind: "field_change",
        authorId: me,
        at,
        field: "type",
        from: from ? (taskTypeName(from as string) ?? String(from)) : typeBefore,
        to: to ? (taskTypeName(to as string) ?? String(to)) : typeAfter,
        ...activityMark(),
      });
      task.taskTypeId = to as string | null;
      continue;
    }
    state.activity.push({
      id: newId("act"),
      taskId: task.id,
      kind: "field_change",
      authorId: me,
      at,
      field: FIELD_LABEL[key] ?? key,
      from: describeValue(key, from),
      to: describeValue(key, to),
      ...activityMark(),
    });
    (task as unknown as Record<string, unknown>)[key] = structuredClone(to);
  }
  task.lastActivityAt = at;
  setClosedAt(task, oldFamily, at);
  if (oldFamily !== "closed" && familyOf(task) === "closed") {
    void publishChatEvent(task.projectId, "task_closed", { kind: "task", id: task.id });
    signalAutomations({ kind: "task_closed", taskId: task.id });
    // Il lavoro fatto è una fonte della doc di prodotto (11b).
    noteProductSource({ kind: "task", id: task.id }, [task.projectId]);
  }
  // Le sistemazioni nei giorni valevano per quella settimana e quell'assegnatario.
  if (diffs.some((d) => d.key === "plannedWeek" || d.key === "assigneeId")) {
    state.arrangements = state.arrangements.filter((a) => a.taskId !== task.id);
  }
  // Ogni riassegnazione (modifica, pianificazione, disattivazione, in blocco).
  if (diffs.some((d) => d.key === "assigneeId")) publishAssigned(me, task);
}

/** Passare a una famiglia `closed` imposta `closedAt`, uscirne lo azzera. */
function setClosedAt(task: Task, oldFamily: StatusFamily, at: string): void {
  const newFamily = familyOf(task);
  if (newFamily === "closed" && oldFamily !== "closed") task.closedAt = at;
  else if (newFamily !== "closed") task.closedAt = null;
}

/**
 * Riassegna una task come una modifica del campo fatta da `me` (cronologia,
 * sistemazioni nei giorni): la usa la disattivazione di una persona (area
 * 9a), che ha già controllato chi la riceve.
 */
export function reassignTask(me: string, task: Task, assigneeId: string | null): void {
  commitTaskPatch(me, task, [{ key: "assigneeId", from: task.assigneeId, to: assigneeId }]);
}

/**
 * Sviluppo prodotti, fetta 4.1 (review B1): valori e legami di una task vogliono `tickets.edit`
 * nel progetto, come dalle rotte. Lo usa il piano del «crea task» delle
 * automazioni (`storeWorld.checkEditTasks`), come `loadPlanWorld` del server.
 */
export function checkEditTasks(me: string, projectId: string): void {
  need(me, "tickets.edit", projectId);
}

/**
 * Sviluppo prodotti, fetta 4.1 (review D1): i legami di un «crea task» delle automazioni verso la
 * task appena creata, controllati PRIMA di crearla (`automationLinksRefusal`)
 * e scritti poi senza il `need` della task padre o bloccante: il permesso è
 * quello del progetto (`checkEditTasks`, nel piano), come il worker. Una task
 * nuova non ha legami suoi, quindi né un secondo padre né un ciclo sono
 * possibili: il controllo resta sulle task citate.
 */
export function automationLinksRefusal(projectId: string, links: readonly { from: string }[]): "task_not_found" | "task_other_project" | null {
  for (const l of links) {
    const other = state.tasksById.get(l.from);
    if (!other) return "task_not_found";
    if (other.projectId !== projectId) return "task_other_project";
  }
  return null;
}

export function commitAutomationLinks(me: string, task: Task, links: readonly { from: string; kind: "parent" | "blocks" }[]): void {
  for (const l of links) {
    const other = state.tasksById.get(l.from)!;
    if (other.links.some((x) => x.kind === l.kind && x.taskId === task.id)) continue;
    commitTaskPatch(me, other, [{ key: "links", from: other.links, to: [...other.links, { kind: l.kind, taskId: task.id }] }]);
  }
}

/** La forma sincrona di `updateTask` (anche il catalogo di Claude, area 10a). */
export function updateTaskAs(me: string, id: string, patch: TaskPatch): Task {
  const task = taskFor(me, id);
  const before = task.assigneeId;
  commitTaskPatch(me, task, prepareTaskPatch(me, task, patch));
  // Sviluppo prodotti, fetta 4b (review C4): Claude appena assegnato a una task «analisi» fa il suo lavoro.
  if (patch.assigneeId === CLAUDE_ID && before !== CLAUDE_ID) simulateAnalysis(id, me, commitAsClaude);
  return task;
}

export async function updateTask(id: string, patch: TaskPatch): Promise<Task> {
  const me = await gate("updateTask");
  return copy(updateTaskAs(me, id, patch));
}

// --- scritture dedicate della task (integrazione area 2, fetta 1) ---------------
//
// Seguire, la ferma a mano, gli allegati e i collegamenti hanno sul server
// rotte loro: le pagine le chiamano per nome invece di passare l'elenco
// intero a `updateTask`. Nel prototipo sono `updateTask` col campo calcolato
// qui, quindi il comportamento (permessi, eventi, notifiche) è quello di prima.

/** Segue la task (o smette), per chi chiama. */
export async function followTask(id: string, follow: boolean): Promise<Task> {
  const me = getSessionPersonId();
  const followers = state.tasksById.get(id)?.followerIds ?? [];
  return updateTask(id, {
    followerIds: follow ? [...new Set([...followers, me])] : followers.filter((x) => x !== me),
  });
}

/** «Mark as stalled»: motivo e nota, da oggi, a nome di chi chiama. */
export async function setManualStall(id: string, input: { reason: string; note: string }): Promise<Task> {
  const me = getSessionPersonId();
  return updateTask(id, {
    manualStall: { reason: input.reason, note: input.note, since: TODAY, byId: me },
  });
}

/** «No longer stalled». */
export async function clearManualStall(id: string): Promise<Task> {
  return updateTask(id, { manualStall: null });
}

/**
 * Aggiunge un allegato. Nel prototipo è finto (nome e dimensione, nessun
 * byte); sul server vero `file` è il contenuto, caricato con le rotte di oggi.
 */
export async function addAttachment(
  id: string,
  input: { name: string; sizeBytes: number; file?: Blob },
): Promise<Task> {
  const files = state.tasksById.get(id)?.attachments ?? [];
  return updateTask(id, {
    attachments: [
      ...files,
      { id: `att-${id}-${files.length + 1}-${input.name}`, name: input.name, sizeBytes: input.sizeBytes },
    ],
  });
}

export async function removeAttachment(id: string, attachmentId: string): Promise<Task> {
  const files = state.tasksById.get(id)?.attachments ?? [];
  return updateTask(id, { attachments: files.filter((a) => a.id !== attachmentId) });
}

/**
 * Il download di un allegato della task. Nel prototipo gli allegati sono
 * finti (nessun byte): non c'è niente da scaricare. La build app lo chiede al
 * server (sul desktop dal main, che chiede dove salvarlo).
 */
export async function downloadTaskAttachment(attachmentId: string): Promise<AttachmentDownloadResult> {
  void attachmentId;
  return { ok: false, reason: "invalid" };
}

/** Un collegamento si scrive sulla task che lo tiene (`blocks`, `relates`, `parent`). */
export async function addLink(id: string, link: { kind: StoredLinkKind; taskId: string }): Promise<Task> {
  const links = state.tasksById.get(id)?.links ?? [];
  return updateTask(id, { links: [...links, link] });
}

export async function removeLink(id: string, link: { kind: StoredLinkKind; taskId: string }): Promise<Task> {
  const links = state.tasksById.get(id)?.links ?? [];
  return updateTask(id, {
    links: links.filter((l) => !(l.kind === link.kind && l.taskId === link.taskId)),
  });
}

/** Tutto o niente: si controllano tutte prima di scriverne una. */
export async function bulkUpdateTasks(ids: string[], patch: TaskPatch): Promise<Task[]> {
  const me = await gate("bulkUpdateTasks");
  const tasks = [...new Set(ids)].map((id) => taskFor(me, id));
  // Sviluppo prodotti, fetta 2 (review della #220, D7/B2): in ordine topologico sui legami `blocks`/`parent` interni
  // all'insieme (bloccanti e padri prima), poi per id; ogni task si valuta sullo stato già
  // aggiornato delle precedenti. Lo stato si mette provvisoriamente e si rimette prima di
  // scrivere: tutto o niente.
  const ordered = blockOrder(tasks);
  const provisional: { task: Task; statusId: string }[] = [];
  let prepared: { task: Task; diffs: Diff[] }[];
  try {
    prepared = ordered.map((task) => {
      const diffs = prepareTaskPatch(me, task, patch);
      if (patch.statusId !== undefined && patch.statusId !== task.statusId) {
        provisional.push({ task, statusId: task.statusId });
        task.statusId = patch.statusId;
      }
      return { task, diffs };
    });
  } finally {
    for (const { task, statusId } of provisional) task.statusId = statusId;
  }
  for (const { task, diffs } of prepared) commitTaskPatch(me, task, diffs);
  return tasks.map(copy);
}

/**
 * L'ordine di una massa, come il server: Kahn sugli archi X→Y fra le task
 * dell'insieme (X padre di Y, o X blocca Y o un suo ANTENATO, anche fuori
 * dalla selezione), poi per id.
 */
function blockOrder(tasks: Task[]): Task[] {
  // X→Y: X è il padre di Y, o X blocca Y o un suo ANTENATO, anche fuori dalla selezione
  // (verifica della #220, 1): il blocco si eredita, come `blockOrder` del server.
  const edges = tasks.flatMap((y) => {
    const chain = new Set(selfAndAncestors(y.id, state.tasks));
    return tasks
      .filter((x) => x.id !== y.id && x.links.some((l) => (l.kind === "blocks" && chain.has(l.taskId)) || (l.kind === "parent" && l.taskId === y.id)))
      .map((x) => ({ from: x.id, to: y.id }));
  });
  const incoming = new Map(tasks.map((t) => [t.id, 0]));
  for (const e of edges) incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Task[] = [];
  const ready = () => [...incoming].filter(([, n]) => n === 0).map(([id]) => id).sort();
  for (let next = ready(); next.length > 0; next = ready()) {
    const id = next[0]!;
    incoming.delete(id);
    out.push(byId.get(id)!);
    for (const e of edges) if (e.from === id && incoming.has(e.to)) incoming.set(e.to, incoming.get(e.to)! - 1);
  }
  for (const id of [...incoming.keys()].sort()) out.push(byId.get(id)!);
  return out;
}

/**
 * Pianifica una task: chi ha `planning.others` nel progetto pianifica per
 * chiunque; gli altri solo per sé, e solo su una task loro o non assegnata.
 */
export async function planTask(
  id: string,
  plan: { assigneeId?: string | null; week: string | null },
): Promise<Task> {
  const me = await gate("planTask");
  return copy(planTaskAs(me, id, plan));
}

/** La forma sincrona di `planTask` (anche il catalogo di Claude, area 10a). */
export function planTaskAs(
  me: string,
  id: string,
  input: { assigneeId?: string | null; week: string | null },
): Task {
  const task = taskFor(me, id);
  // Registro, A11 r.1414 (scelta A di 46, 23 nov 2026): un `assigneeId`
  // omesso vuol dire «invariato» (chi guarda può avere solo il segnaposto
  // dell'assegnatario); un segnaposto non si scrive mai.
  if (isHiddenId(input.assigneeId)) throw invalid("assignee");
  const plan = {
    assigneeId: input.assigneeId === undefined ? task.assigneeId : input.assigneeId,
    week: input.week,
  };
  const forOthers = can(viewerFor(me), "planning.others", task.projectId);
  const members = state.projectsById.get(task.projectId)!.memberIds;
  if (forOthers) {
    if (
      plan.assigneeId !== null &&
      (!members.includes(plan.assigneeId) || isDeactivated(plan.assigneeId))
    )
      throw invalid("assignee");
  } else {
    // Senza `planning.others` si muove solo il proprio: una task già mia (spostarla
    // o lasciarla), o una non assegnata che prendo per me con `tickets.edit`.
    const mine = task.assigneeId === me && (plan.assigneeId === me || plan.assigneeId === null);
    const take =
      task.assigneeId === null &&
      plan.assigneeId === me &&
      can(viewerFor(me), "tickets.edit", task.projectId);
    if (!mine && !take) throw forbidden();
  }
  // Chi viene spostato è avvisato: `task.assigned` lo manda già
  // `commitTaskPatch` a chi riceve la task, qui il resto.
  const { planningChanged } = planRecipientsOf(me, task, plan);
  const diffs: Diff[] = (
    [
      { key: "assigneeId", from: task.assigneeId, to: plan.assigneeId },
      { key: "plannedWeek", from: task.plannedWeek, to: plan.week },
    ] as Diff[]
  ).filter((d) => d.from !== d.to);
  commitTaskPatch(me, task, diffs);
  for (const person of planningChanged) {
    publish(
      me,
      "planning.changed",
      task,
      person,
      "Planning changed",
      `${task.code} · ${task.title}: ${personName(me)} planned it for ${plan.week ?? "no week"}.`,
      { plannedWeek: plan.week },
    );
  }
  return task;
}

/** Il giorno della settimana in cui l'assegnatario si mette una task: personale. */
export async function setDay(
  taskId: string,
  week: string,
  day: 1 | 2 | 3 | 4 | 5 | null,
): Promise<void> {
  const me = await gate("setDay");
  const task = taskFor(me, taskId);
  if (task.assigneeId !== me) throw forbidden();
  const rest = state.arrangements.filter(
    (a) => !(a.personId === me && a.taskId === taskId && a.week === week),
  );
  state.arrangements = [...rest, { personId: me, taskId, week, day }];
}

// --- commenti ---------------------------------------------------------------

function commentFor(me: string, id: string): { entry: ActivityEntry; task: Task } {
  const entry = state.activity.find((a) => a.id === id && a.kind === "comment");
  if (!entry) throw notFound();
  return { entry, task: taskFor(me, entry.taskId) };
}

export async function addComment(
  taskId: string,
  body: string,
  replyToId?: string,
): Promise<ActivityEntry> {
  const me = await gate("addComment");
  return copy(addCommentAs(me, taskId, body, replyToId));
}

export function addCommentAs(
  me: string,
  taskId: string,
  body: string,
  replyToId?: string,
): ActivityEntry {
  const task = taskFor(me, taskId);
  need(me, "tickets.comment", task.projectId);
  if (!body.trim()) throw invalid("body");
  const at = now();
  const entry: ActivityEntry = {
    id: newId("act"),
    taskId,
    kind: "comment",
    authorId: me,
    at,
    body: body.trim(),
    ...(replyToId ? { replyToId } : {}),
    ...activityMark(),
  };
  state.activity.push(entry);
  task.lastActivityAt = at;
  return entry;
}

export async function editComment(id: string, body: string): Promise<ActivityEntry> {
  const me = await gate("editComment");
  const { entry } = commentFor(me, id);
  if (entry.authorId !== me || entry.deletedAt) throw forbidden();
  if (!body.trim()) throw invalid("body");
  entry.body = body.trim();
  entry.editedAt = now();
  return copy(entry);
}

/** L'autore o chi modera; il testo sparisce dal dato (`body = ""`). */
export async function deleteComment(id: string): Promise<void> {
  return deleteCommentAs(await gate("deleteComment"), id);
}

/** La forma sincrona di `deleteComment` per chi ha già passato il cancello (il catalogo di Claude, area 10a). */
export function deleteCommentAs(me: string, id: string): void {
  const { entry, task } = commentFor(me, id);
  if (entry.authorId !== me && !can(viewerFor(me), "tickets.moderate", task.projectId)) {
    throw forbidden();
  }
  entry.body = "";
  entry.deletedAt = now();
  entry.deletedById = me;
}

// --- richieste di decisione ---------------------------------------------------

export async function askDecision(input: {
  taskId: string;
  askedOfId: string;
  question: string;
  options: string[];
}): Promise<DecisionRequest> {
  const me = await gate("askDecision");
  return copy(askDecisionAs(me, input));
}

/** Chiedere una decisione vuole `tickets.comment` nel progetto (sviluppo prodotti, fetta 4.2: il piano delle automazioni). */
export function checkAskDecision(me: string, projectId: string): void {
  need(me, "tickets.comment", projectId);
}

/** Registrare una decisione vuole `decisions.record` nel progetto (sviluppo prodotti, fetta 4.2). */
export function checkRecordDecision(me: string, projectId: string): void {
  need(me, "decisions.record", projectId);
}

/**
 * La richiesta a nome di `me`, sincrona: la rotta e il passo «chiedi una
 * decisione» delle automazioni (sviluppo prodotti, fetta 4.2, D10, con `automationRef`).
 * Il doppione (la stessa persona sulla stessa task) lo rifiuta solo la rotta:
 * un'automazione chiede quando il flusso lo dice, come il server.
 */
export function askDecisionAs(
  me: string,
  input: { taskId: string; askedOfId: string; question: string; options: string[] },
  automationRef?: { automationId: string; runId: string },
): DecisionRequest {
  const task = taskFor(me, input.taskId);
  need(me, "tickets.comment", task.projectId);
  if (!input.question.trim()) throw invalid("question");
  // Il full admin è membro implicito di ogni progetto (review 14 della 4.2).
  if (!state.projectsById.get(task.projectId)!.memberIds.includes(input.askedOfId) && !isFullAdmin(input.askedOfId)) {
    throw invalid("askedOfId");
  }
  if (
    !automationRef &&
    state.decisions.some(
      (d) =>
        d.taskId === task.id &&
        d.askedOfId === input.askedOfId &&
        d.answer === null &&
        d.withdrawnAt === null,
    )
  ) {
    throw new Error("duplicate");
  }
  const at = now();
  const request: DecisionRequest = {
    id: newId("dr"),
    taskId: input.taskId,
    askedById: me,
    askedOfId: input.askedOfId,
    question: input.question.trim(),
    options: input.options.map((o) => o.trim()).filter(Boolean),
    createdAt: at,
    withdrawnAt: null,
    answer: null,
    ...(automationRef ? { automationRef } : {}),
  };
  state.decisions.push(request);
  task.lastActivityAt = at;
  return request;
}

function decisionFor(me: string, id: string): { request: DecisionRequest; task: Task } {
  const request = state.decisions.find((d) => d.id === id);
  if (!request) throw notFound();
  return { request, task: taskFor(me, request.taskId) };
}

/** Risponde solo chi è stato interpellato; la risposta entra nell'attività e avvisa chi ha chiesto. */
export async function answerDecision(
  id: string,
  answer: { optionIndex: number } | { text: string },
): Promise<DecisionRequest> {
  const me = await gate("answerDecision");
  const { request, task } = decisionFor(me, id);
  if (request.askedOfId !== me) throw forbidden();
  if (request.answer !== null || request.withdrawnAt !== null) throw invalid("closed");
  const at = now();
  let optionIndex: number | null = null;
  let text: string | null = null;
  if ("optionIndex" in answer) {
    if (!Number.isInteger(answer.optionIndex) || !request.options[answer.optionIndex]) {
      throw invalid("optionIndex");
    }
    optionIndex = answer.optionIndex;
  } else {
    text = answer.text.trim();
    if (!text) throw invalid("text");
  }
  request.answer = { optionIndex, text, at, byId: me };
  state.activity.push({
    id: newId("act"),
    taskId: task.id,
    kind: "decision",
    authorId: me,
    at,
    decisionRequestId: request.id,
    seq: nextSeq(),
  });
  task.lastActivityAt = at;
  if (request.askedById && request.askedById !== me) {
    publish(
      me,
      "decision.answered",
      task,
      request.askedById,
      "Decision answered",
      `${task.code} · ${task.title}: ${personName(me)} answered your question.`,
    );
  }
  // Sviluppo prodotti, fetta 4.2 (D10): l'esecuzione che la aspetta si sveglia.
  signalAutomations({ kind: "decision_closed", decisionId: request.id, request: copy(request) });
  return copy(request);
}

export async function withdrawDecision(id: string): Promise<DecisionRequest> {
  const me = await gate("withdrawDecision");
  const { request } = decisionFor(me, id);
  if (request.askedById !== me) throw forbidden();
  if (request.answer !== null || request.withdrawnAt !== null) throw invalid("closed");
  request.withdrawnAt = now();
  signalAutomations({ kind: "decision_closed", decisionId: request.id, request: copy(request) });
  return copy(request);
}

// --- richieste (backlog) ------------------------------------------------------

export interface NewRequestInput {
  projectId: string;
  title: string;
  description?: string;
  urgency?: ProjectRequest["urgency"];
  /**
   * Una conversazione di Support da allegare (area 8a): il richiedente è il
   * cliente, quindi nessuna persona fra i richiedenti. Oppure una pagina
   * della doc di prodotto (11b): il richiedente resta chi la apre, e con
   * `questionId` la richiesta chiude la domanda di Claude («Apri una
   * richiesta»). Una richiesta non nasce MAI da un'email.
   */
  origin?: { kind: "support"; conversationId: string } | ProductDocOrigin;
}

export async function createRequest(
  input: NewRequestInput,
  // Sul server vero ferma l'attesa dell'intake (il dialogo si chiude); qui non serve.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _options?: { signal?: AbortSignal },
): Promise<ProjectRequest> {
  const me = await gate("createRequest");
  return copy(createRequestAs(me, input));
}

/**
 * «Create request» dalla scheda nel filo di una domanda di Claude (area 11,
 * F5, build app; nel prototipo la scheda sta nel riquadro): crea la richiesta
 * con l'origine della domanda, che si chiude. Nel prototipo l'intake è
 * immediato e il codice c'è subito; sul server vero arriva con la domanda.
 */
export async function createRequestFromQuestion(
  input: NewRequestInput & { origin: Required<ProductDocOrigin> },
): Promise<{ code: string | null }> {
  const me = await gate("createRequest");
  return { code: createRequestAs(me, input).code };
}

/** Crea una richiesta a nome di `me` (anche «Create request» da un messaggio della Chat). */
/** I controlli di una richiesta nuova, senza scrivere niente (vedi `checkNewTask`). */
export function checkNewRequest(
  me: string,
  input: Pick<NewRequestInput, "projectId" | "title">,
): Project {
  const project = projectFor(me, input.projectId);
  need(me, "backlog.create", project.id);
  if (!input.title.trim()) throw invalid("title");
  return project;
}

/**
 * `archived`: la richiesta NASCE archiviata («Già fatta» di una proposta,
 * come `createRequestAlreadyDone` sul server): niente intake simulato, niente
 * `request_created` né `request_new` (vedi `insertRequest`). Chiede anche
 * `backlog.edit` (revisione M3: archiviare è di chi cura il backlog).
 */
export function createRequestAs(
  me: string,
  input: NewRequestInput,
  { archived = false }: { archived?: boolean } = {},
): ProjectRequest {
  const project = checkNewRequest(me, input);
  if (archived) need(me, "backlog.edit", project.id);
  // Da una conversazione di Support: anche `support.manage` (review F3, m6),
  // come «Apri la richiesta»; nessuna strada più larga.
  if (input.origin?.kind === "support" && !can(viewerFor(me), "support.manage", project.id)) {
    throw forbidden();
  }
  // Dalla doc di prodotto (11b, P20): pagina e progetto si controllano a
  // parte, e la domanda (se c'è) si chiude nella stessa scrittura.
  const fromDoc = input.origin?.kind === "product_doc" ? input.origin : null;
  if (fromDoc) checkProductDocOrigin(me, project.id, fromDoc);
  const request = insertRequest(project, input, input.origin?.kind === "support" ? [] : [me], {
    archived,
  });
  if (fromDoc?.questionId !== undefined)
    answerProductQuestionWithRequest(me, fromDoc.questionId, request.id);
  return request;
}

/**
 * La conversazione di Support di un'origine: dello stesso progetto e ancora
 * senza richiesta. Ogni altra origine (un'email, un thread) è rifiutata.
 */
/**
 * La conversazione di Support da cui nasce una richiesta. Da una persona
 * (`createRequest`, le azioni proposte, la Chat, «Apri la richiesta») solo
 * se è NON CONCLUSA: in triage Claude sta ancora facendo le domande, e una
 * richiesta collegata ne salterebbe la conferma. Il triage concluso ha la
 * sua strada esplicita (`triage: true`, solo da `data/support/simulate.ts`).
 */
function supportOriginOf(project: Project, origin: NewRequestInput["origin"], triage: boolean) {
  // Un'origine della doc di prodotto non è di Support: la controlla `createRequestAs` (P20).
  if (!origin || origin.kind === "product_doc") return null;
  const conv =
    origin.kind === "support"
      ? state.supportConversations.find((c) => c.id === origin.conversationId)
      : undefined;
  if (!conv || conv.projectId !== project.id || conv.requestId !== null) throw invalid("origin");
  if (!triage && supportState(conv) !== "not_concluded") throw invalid("origin");
  return conv;
}

/**
 * Scrive una richiesta già controllata, SENZA controllare permessi: chi la
 * chiama li ha già controllati (`createRequestAs`), oppure è il triage di un
 * canale di Support simulato (`data/support/simulate.ts`, `triage: true`),
 * dove chi la apre è il cliente e non una persona con `backlog.create`. Mai
 * da una scrittura di una persona: un test architetturale ne limita gli
 * import a quel file.
 */
export function insertRequest(
  project: Project,
  input: NewRequestInput,
  requesterIds: string[],
  { triage = false, archived = false }: { triage?: boolean; archived?: boolean } = {},
): ProjectRequest {
  if (!input.title.trim()) throw invalid("title");
  const conv = supportOriginOf(project, input.origin, triage);
  // Al posto dell'intake: la richiesta aperta dello stesso progetto con più
  // parole in comune. Una nata archiviata non passa dall'intake (sul server
  // `createRequestItem` con `estimate: false`): nessuna somiglianza.
  const similar = archived ? undefined : findSimilarRequest(input.title, project.id, state.requests);
  // Il numero dopo il più alto del progetto: le richieste non si cancellano,
  // quindi un codice non torna mai libero.
  const last = state.requests
    .filter((r) => r.projectId === project.id)
    .reduce((m, r) => Math.max(m, Number(r.code.split("-R").at(-1)) || 0), 0);
  const request: ProjectRequest = {
    id: newId("req"),
    code: `${project.code}-R${last + 1}`,
    projectId: project.id,
    title: input.title.trim(),
    description: input.description ?? "",
    requesterIds,
    status: archived ? "archived" : "new",
    urgency: input.urgency ?? "medium",
    size: null,
    risk: null,
    riskNote: null,
    similarToId: similar?.id ?? null,
    mergedIntoId: null,
    taskIds: [],
    createdAt: now(),
    ...(conv
      ? { origin: { kind: "support" as const, conversationId: conv.id, conversationCode: conv.code } }
      : input.origin?.kind === "product_doc"
        ? { origin: productDocOriginOf(input.origin) }
        : {}),
  };
  state.requests.push(request);
  if (conv) conv.requestId = request.id;
  // Una richiesta nata archiviata non è una richiesta nuova da guardare
  // (0256: il WHEN dei trigger `request_created` e `request_new`).
  if (!archived) {
    void publishChatEvent(project.id, "request_new", { kind: "request", id: request.id });
    signalAutomations({ kind: "request_created", requestId: request.id });
  }
  return request;
}

/** L'origine della doc da salvare: solo i suoi campi (gli `args` di una scheda possono portarne altri). */
const productDocOriginOf = (o: ProductDocOrigin): ProductDocOrigin => ({
  kind: "product_doc",
  pageId: o.pageId,
  anchorId: o.anchorId,
  ...(o.questionId === undefined ? {} : { questionId: o.questionId }),
});

const LEVELS: RequestLevel[] = ["low", "medium", "high"];
const SIZES: TaskSize[] = ["XS", "S", "M", "L", "XL"];

export async function updateRequest(id: string, patch: RequestPatch): Promise<ProjectRequest> {
  const me = await gate("updateRequest");
  const request = requestFor(me, id);
  need(me, "backlog.edit", request.projectId);
  if (patch.title !== undefined && !patch.title.trim()) throw invalid("title");
  if (patch.urgency !== undefined && !LEVELS.includes(patch.urgency)) throw invalid("urgency");
  if (patch.risk != null && !LEVELS.includes(patch.risk)) throw invalid("risk");
  if (patch.size != null && !SIZES.includes(patch.size)) throw invalid("size");
  // Le proposte dell'intake le scrive l'AI: da qui si possono solo togliere
  // (accettate insieme ai campi, o scartate).
  if (patch.suggestions !== undefined && patch.suggestions !== null) throw invalid("suggestions");
  // Il cliente di progetto (4 dic 2026): vivo e dello stesso progetto; uno archiviato resta se c'era.
  if (
    patch.clientId &&
    patch.clientId !== (request.clientId ?? null) &&
    !isLiveClientOf(request.projectId, patch.clientId)
  )
    throw invalid("client");
  // Trasformata o archiviata, la richiesta è in sola lettura: i metadati non si cambiano più.
  const meta = (["urgency", "size", "risk", "riskNote", "suggestions"] as const).some(
    (k) => patch[k] !== undefined,
  );
  if (meta && (request.status === "converted" || request.status === "archived")) {
    throw invalid("status");
  }
  if (patch.title !== undefined) request.title = patch.title.trim();
  if (patch.description !== undefined) request.description = patch.description;
  if (patch.urgency !== undefined) request.urgency = patch.urgency;
  if (patch.size !== undefined) request.size = patch.size;
  if (patch.risk !== undefined) request.risk = patch.risk;
  if (patch.riskNote !== undefined)
    request.riskNote = patch.riskNote?.trim() ? patch.riskNote.trim() : null;
  if (patch.suggestions === null) request.suggestions = null;
  if (patch.clientId !== undefined) request.clientId = patch.clientId;
  wrote("request", request.id, me);
  return copy(request);
}

/**
 * Togliere il design o il piano di una richiesta (shape
 * `design-plan-remove.md`, DP-Q1): chi ha `backlog.edit`. La descrizione
 * resta com'è; un refine con Claude può riscriverli.
 */
export async function removeRequestDesign(id: string): Promise<ProjectRequest> {
  return removeRequestField(await gate("removeRequestDesign"), id, "design");
}

export async function removeRequestPlan(id: string): Promise<ProjectRequest> {
  return removeRequestField(await gate("removeRequestPlan"), id, "plan");
}

function removeRequestField(me: string, id: string, field: "design" | "plan"): ProjectRequest {
  const request = requestFor(me, id);
  need(me, "backlog.edit", request.projectId);
  if (!request[field]?.trim()) throw invalid(field);
  request[field] = null;
  wrote("request", request.id, me);
  return copy(request);
}

/** `id` confluisce in `intoId`: i richiedenti si uniscono senza doppioni, `id` si archivia. */
export async function mergeRequest(id: string, intoId: string): Promise<ProjectRequest> {
  const me = await gate("mergeRequest");
  const source = requestFor(me, id);
  const target = requestFor(me, intoId);
  need(me, "backlog.edit", source.projectId);
  if (source.id === target.id || source.projectId !== target.projectId) throw invalid("target");
  // Si fonde solo una richiesta ancora aperta, in una non archiviata.
  if (
    source.status === "converted" ||
    source.status === "archived" ||
    target.status === "archived"
  ) {
    throw invalid("status");
  }
  target.requesterIds = [...new Set([...target.requesterIds, ...source.requesterIds])];
  source.status = "archived";
  source.mergedIntoId = target.id;
  source.similarToId = target.id;
  wrote("request", source.id, me);
  wrote("request", target.id, me);
  closeRefineOfRequest(source.id);
  return copy(target);
}

function setRequestStatus(
  me: string,
  id: string,
  allowed: ProjectRequest["status"][],
  next: ProjectRequest["status"],
): ProjectRequest {
  const request = requestFor(me, id);
  need(me, "backlog.edit", request.projectId);
  if (!allowed.includes(request.status)) throw invalid("status");
  request.status = next;
  wrote("request", request.id, me);
  return request;
}

export async function archiveRequest(id: string): Promise<ProjectRequest> {
  const me = await gate("archiveRequest");
  const request = archiveRequestAs(me, id);
  closeRefineOfRequest(request.id);
  return copy(request);
}

/**
 * La forma sincrona di `archiveRequest`, senza chiudere la rifinitura: la
 * chiude chi la chiama, a scrittura riuscita (il catalogo di Claude, area 10a).
 */
export function archiveRequestAs(me: string, id: string): ProjectRequest {
  return setRequestStatus(me, id, ["new", "refining", "ready"], "archived");
}

export async function reopenRequest(id: string): Promise<ProjectRequest> {
  return reopenRequestAs(await gate("reopenRequest"), id);
}

/** La forma sincrona di `reopenRequest` per chi ha già passato il cancello (il catalogo di Claude, area 10a). */
export function reopenRequestAs(me: string, id: string): ProjectRequest {
  const request = setRequestStatus(me, id, ["archived"], "new");
  request.mergedIntoId = null;
  return copy(request);
}

/**
 * L'«Undo» di un'archiviazione: la richiesta torna allo stato aperto che
 * aveva prima (nuova, in rifinitura, pronta), non a «nuova» come con
 * «Reopen». Solo una richiesta archiviata a mano: una fusa si riapre.
 */
export async function restoreRequest(
  id: string,
  status: "new" | "refining" | "ready",
): Promise<ProjectRequest> {
  const me = await gate("restoreRequest");
  const request = requestFor(me, id);
  need(me, "backlog.edit", request.projectId);
  if (!["new", "refining", "ready"].includes(status)) throw invalid("status");
  if (request.status !== "archived" || request.mergedIntoId !== null) throw invalid("status");
  request.status = status;
  wrote("request", request.id, me);
  return copy(request);
}

export async function startRefine(id: string): Promise<ProjectRequest> {
  const me = await gate("startRefine");
  return copy(setRequestStatus(me, id, ["new", "ready"], "refining"));
}

/** Crea la task della richiesta (stesso progetto), le collega e porta la richiesta a `converted`. */
export async function convertRequest(
  id: string,
  input: Omit<NewTaskInput, "projectId" | "requestId">,
): Promise<Task> {
  const me = await gate("convertRequest");
  const task = convertRequestAs(me, id, input);
  closeRefineOfRequest(id);
  return copy(task);
}

/**
 * La forma sincrona di `convertRequest`, senza chiudere la rifinitura: la
 * chiude chi la chiama, a scrittura riuscita (il catalogo di Claude, area 10a).
 */
export function convertRequestAs(
  me: string,
  id: string,
  input: Omit<NewTaskInput, "projectId" | "requestId">,
): Task {
  const request = requestFor(me, id);
  if (request.status === "converted" || request.status === "archived") throw invalid("status");
  // Il cliente lo eredita `buildTask` dalla richiesta (5 dic 2026).
  const task = buildTask(me, { ...input, projectId: request.projectId, requestId: id });
  addTask(task);
  request.taskIds = [...request.taskIds, task.id];
  request.status = "converted";
  wrote("request", request.id, me);
  // Q5 = a *(M)*: «richiesta convertita» E «task creata» (prima la conversione
  // non segnalava niente: `addTask` non è `createTaskAs`).
  signalAutomations({ kind: "request_converted", requestId: id, taskId: task.id });
  // Una task nata chiusa non è un evento (0256), né un'assegnazione da
  // avvisare (come `createTaskAs`): la conversione sì.
  if (bornDone(task)) return task;
  signalAutomations({ kind: "task_created", taskId: task.id });
  // Una task nata assegnata, come da `createTaskAs` (area 10a).
  publishAssigned(me, task);
  return task;
}

// --- filtri salvati -----------------------------------------------------------

export async function saveFilter(
  input: Pick<SavedFilter, "name" | "visibility" | "criteria" | "view" | "groupBy"> & {
    /** L'origine di un «Salva come» (I-6): i suoi sconosciuti prendono il posto dei segnaposto. */
    savedFilterId?: string;
  },
): Promise<SavedFilter> {
  const me = await gate("saveFilter");
  const { savedFilterId, ...rest } = input;
  const origin = savedFilterId ? visibleFilterOrNull(me, savedFilterId) : null;
  return maskedFilter(me, saveFilterAs(me, rest, origin));
}

const visibleFilterOrNull = (me: string, id: string): SavedFilter | null => {
  try {
    return filterFor(me, id);
  } catch {
    return null;
  }
};

/** Un filtro come lo legge chi l'ha appena salvato: chi non conosce, segnaposto (r.1414). */
function maskedFilter(me: string, f: SavedFilter): SavedFilter {
  const mask = personMasker(me);
  const out = { ...copy(f), ownerId: mask(f.ownerId) };
  if (f.criteria.assigneeIds)
    out.criteria = {
      ...out.criteria,
      assigneeIds: f.criteria.assigneeIds.map((id) => (id === "none" ? id : mask(id))),
    };
  return out;
}

/**
 * Revisione I-6 (la forma di 72, f0d312736): i segnaposto `hidden-*` di
 * `assigneeIds` diventano gli assegnatari di `origin` che chi salva non
 * conosce. Prendono il posto del PRIMO segnaposto, gli altri spariscono; gli
 * id veri mandati restano, nell'ordine. Senza un'origine, `invalid`.
 * `savedFilterId` non è un criterio: non si salva.
 */
function criteriaToStore(me: string, criteria: FilterCriteria, origin: SavedFilter | null): FilterCriteria {
  const { savedFilterId: _from, ...plain } = criteria;
  void _from;
  const ids = plain.assigneeIds;
  if (!ids?.some(isHiddenId)) return plain;
  if (!origin) throw invalid("criteria");
  const mask = personMasker(me);
  const strangers = (origin.criteria.assigneeIds ?? []).filter((id) => id !== "none" && mask(id) !== id);
  const out: string[] = [];
  let placed = false;
  for (const id of ids) {
    if (!isHiddenId(id)) out.push(id);
    else if (!placed) {
      placed = true;
      out.push(...strangers);
    }
  }
  return { ...plain, assigneeIds: out };
}

/**
 * La forma sincrona di «Save filter» (area 10b, Task 9): la usa anche il
 * catalogo di Claude. Segna la scrittura (`noteWrite("filter")`): è ciò che
 * il «com'era» di «Annulla» confronta.
 */
export function saveFilterAs(
  me: string,
  input: Pick<SavedFilter, "name" | "visibility" | "criteria" | "view" | "groupBy">,
  origin: SavedFilter | null = null,
): SavedFilter {
  if (!input.name.trim()) throw invalid("name");
  // R.1414: un segnaposto si salva solo con l'origine (I-6); Claude non ne ha, e lo rifiuta.
  const criteria = criteriaToStore(me, input.criteria, origin);
  const filter: SavedFilter = {
    ...copy(input),
    criteria,
    name: input.name.trim(),
    id: newId("flt"),
    ownerId: me,
  };
  state.filters.push(filter);
  noteWrite("filter", filter.id, me, currentVia()?.actionId);
  return filter;
}

function ownedFilter(me: string, id: string): SavedFilter {
  const filter = filterFor(me, id);
  if (filter.ownerId !== me && !isFullAdmin(me)) throw forbidden();
  return filter;
}

export async function updateFilter(
  id: string,
  patch: Partial<Pick<SavedFilter, "name" | "visibility" | "criteria" | "view" | "groupBy">>,
): Promise<SavedFilter> {
  const me = await gate("updateFilter");
  const filter = ownedFilter(me, id);
  if (patch.name !== undefined && !patch.name.trim()) throw invalid("name");
  // R.1414 (I-6): i segnaposto tornano gli sconosciuti del filtro stesso; senza `criteria` restano quelli veri.
  const next = copy(patch);
  if (patch.criteria) next.criteria = criteriaToStore(me, patch.criteria, filter);
  Object.assign(filter, next);
  if (patch.name !== undefined) filter.name = patch.name.trim();
  noteWrite("filter", id, me, currentVia()?.actionId);
  return maskedFilter(me, filter);
}

export async function deleteFilter(id: string): Promise<void> {
  const me = await gate("deleteFilter");
  deleteFilterAs(me, id);
}

/** La forma sincrona di «Delete filter» (area 10b, Task 9): la usa anche il catalogo. */
export function deleteFilterAs(me: string, id: string): void {
  ownedFilter(me, id);
  state.filters = state.filters.filter((f) => f.id !== id);
  for (const [personId, ids] of state.pinnedFilters) {
    state.pinnedFilters.set(
      personId,
      ids.filter((x) => x !== id),
    );
  }
  noteWrite("filter", id, me, currentVia()?.actionId);
}

/** Fissare un filtro è personale: non lo cambia per gli altri. */
export async function setFilterPinned(filterId: string, pinned: boolean): Promise<void> {
  const me = await gate("setFilterPinned");
  filterFor(me, filterId);
  const mine = state.pinnedFilters.get(me) ?? [];
  state.pinnedFilters.set(
    me,
    pinned ? [...new Set([...mine, filterId])] : mine.filter((id) => id !== filterId),
  );
}

// --- Home -----------------------------------------------------------------------

export async function setPersonalHome(blocks: HomeBlockRef[]): Promise<PersonalHome> {
  const me = await gate("setPersonalHome");
  const existing = state.personalHomes.find((h) => h.personId === me);
  if (existing) {
    existing.blocks = copy({ blocks }).blocks;
    return copy(existing);
  }
  // Chi personalizza parte da ciò che vede ora: le Home dei suoi reparti
  // sono già «viste», nella stessa scrittura (nessun avviso «è cambiata»
  // per una modifica che c'era già prima di personalizzare).
  const departmentIds = PEOPLE.find((p) => p.id === me)?.departmentIds ?? [];
  const seenDepartmentUpdates: Record<string, string> = {};
  for (const h of state.departmentHomes) {
    if (departmentIds.includes(h.departmentId)) seenDepartmentUpdates[h.departmentId] = h.updatedAt;
  }
  const home: PersonalHome = {
    personId: me,
    blocks: copy({ blocks }).blocks,
    seenDepartmentUpdates,
  };
  state.personalHomes.push(home);
  return copy(home);
}

/** Torna alla Home del reparto. */
export async function resetPersonalHome(): Promise<void> {
  const me = await gate("resetPersonalHome");
  state.personalHomes = state.personalHomes.filter((h) => h.personId !== me);
}

export async function setDepartmentHome(
  departmentId: string,
  blocks: HomeBlockRef[],
): Promise<void> {
  const me = await gate("setDepartmentHome");
  if (!state.departments.some((d) => d.id === departmentId)) throw notFound();
  if (!canInDepartment(viewerFor(me), "department.home.manage", departmentId)) throw forbidden();
  const updatedAt = now();
  const home = state.departmentHomes.find((h) => h.departmentId === departmentId);
  const next = copy({ blocks }).blocks;
  if (home) {
    home.blocks = next;
    home.updatedAt = updatedAt;
  } else {
    state.departmentHomes.push({ departmentId, blocks: next, updatedAt });
  }
}

/**
 * Chi ha la Home personalizzata ha visto l'ultima modifica di quella del
 * reparto. Chi usa quella del reparto non ha nulla da segnare.
 */
/**
 * «Vedi le novità»: segna vista la Home del reparto MOSTRATA (`updatedAt`),
 * come il server (fetta 3): si tiene la meno recente fra quella e l'attuale,
 * così una modifica arrivata nel frattempo resta da vedere.
 */
export async function markDepartmentHomeSeen(departmentId: string, updatedAt?: string): Promise<void> {
  const me = await gate("markDepartmentHomeSeen");
  const personal = state.personalHomes.find((h) => h.personId === me);
  const dept = state.departmentHomes.find((h) => h.departmentId === departmentId);
  if (!personal || !dept) return;
  const shown = updatedAt ?? dept.updatedAt;
  personal.seenDepartmentUpdates[departmentId] = shown < dept.updatedAt ? shown : dept.updatedAt;
}

// --- progetti ---------------------------------------------------------------------

const CODE_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/;

/**
 * L'id di un progetto nuovo non è mai quello di un progetto eliminato col
 * suo stesso codice (R-G5): registro, consumi e provenienza dei repository
 * di quello eliminato restano legati al suo id, e un progetto nuovo che lo
 * riprendesse li erediterebbe davanti a chi non ne era membro.
 */
function freshProjectId(code: string): string {
  const base = `prj-${code.toLowerCase()}`;
  const taken = (id: string) =>
    state.projectsById.has(id) || state.deletedProjects.some((d) => d.id === id);
  let id = base;
  for (let n = 2; taken(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * Il progetto appena creato, con la sua chiave d'ingestione intera (area 9,
 * F5): esce qui una volta sola, a chi crea; `null` se il server non la manda.
 */
export type CreatedProject = Project & { ingestion: IngestionKeyOnce | null };

export async function createProject(input: NewProjectInput): Promise<CreatedProject> {
  const me = await gate("createProject");
  need(me, "projects.create");
  if (!CODE_PATTERN.test(input.code)) throw invalid("code");
  // Anche un codice vecchio di un progetto (10 dic 2026) è preso.
  if (projectCodeTaken(input.code)) throw invalid("code_taken");
  if (!input.name.trim()) throw invalid("name");
  const id = freshProjectId(input.code);
  // Gli id di stati e canale seguono quello del progetto, suffisso compreso.
  const slug = id.slice("prj-".length);
  const project: Project = {
    id,
    code: input.code,
    name: input.name.trim(),
    kind: input.clientName ? "client" : "internal",
    template: input.template,
    modules: [...(input.modules ?? TEMPLATE_MODULES[input.template])],
    // Lo riempie l'appartenenza qui sotto (`writeJoin`): un solo scrittore.
    memberIds: [],
    stallThresholds: { activeDays: 7, todoDays: 14 },
    signals: { claudeWorking: false },
  };
  if (input.clientName) project.clientName = input.clientName;
  state.projects.push(project);
  state.statuses.push(
    ...TEMPLATE_STATUSES[input.template].map((s, i) => ({
      id: `st-${slug}-${i + 1}`,
      projectId: id,
      name: s.name,
      family: s.family,
      order: i,
    })),
  );
  reindex();
  // Chi crea il progetto ne è il project lead (regola del web, niente da
  // giudicare), e il registro lo dice come ogni altra appartenenza.
  writeJoin(me, id, me, roleIdOf("project_lead"));
  // Ogni progetto nasce con il suo «general»: i membri sono quelli del progetto.
  state.channels.push({
    id: `ch-${slug}-general`,
    kind: "project",
    projectId: id,
    name: "general",
    description: `Everything about ${project.name}.`,
    topic: "",
    visibility: "open",
    createdById: me,
    archived: false,
    archivedById: null,
    archivedAt: null,
    isGeneral: true,
    memberIds: [],
    publishedEvents: [...DEFAULT_PUBLISHED_EVENTS],
    createdAt: now(),
  });
  // Area 9, F5: la chiave d'ingestione nasce col progetto, e la vede intera
  // solo chi lo crea, qui; dopo, le ultime 4 (Settings → Integration).
  const ingestion = issueIngestionKey(project, me);
  return { ...copy(project), ingestion };
}

const FAMILIES: StatusFamily[] = ["todo", "active", "closed"];

/**
 * Sostituisce gli stati del progetto. Ogni famiglia deve restarne
 * rappresentata; le task di uno stato tolto vanno su quello indicato in
 * `reassign` — un id che resta, o la `key` di uno stato nuovo dello stesso
 * elenco. Id e chiavi ripetuti sono rifiutati. Se qualcosa non torna non si
 * scrive niente.
 */
export async function setProjectStatuses(
  projectId: string,
  statuses: StatusInput[],
  reassign: Record<string, string>,
): Promise<ProjectStatus[]> {
  const me = await gate("setProjectStatuses");
  const project = projectFor(me, projectId);
  need(me, "project.settings.manage", projectId);
  const current = state.statuses.filter((s) => s.projectId === projectId);
  if (statuses.some((s) => !s.name.trim())) throw invalid("name");
  if (!FAMILIES.every((f) => statuses.some((s) => s.family === f))) throw invalid("family");
  const ids = statuses.flatMap((s) => (s.id ? [s.id] : []));
  const keptIds = new Set(ids);
  if (keptIds.size !== ids.length) throw invalid("status");
  if (ids.some((id) => !current.some((s) => s.id === id))) throw invalid("status");
  const keys = statuses.flatMap((s) => (!s.id && s.key ? [s.key] : []));
  const newKeys = new Set(keys);
  if (newKeys.size !== keys.length || keys.some((k) => keptIds.has(k))) throw invalid("status");
  const removed = current.filter((s) => !keptIds.has(s.id));
  for (const status of removed) {
    const inUse = state.tasks.some((t) => t.statusId === status.id);
    const target = reassign[status.id] ?? "";
    if (inUse && !keptIds.has(target) && !newKeys.has(target)) throw invalid("reassign");
  }

  const at = now();
  const oldFamilies = new Map(
    state.tasks.filter((t) => t.projectId === projectId).map((t) => [t.id, familyOf(t)]),
  );
  const statusBefore = new Map(current.map((s) => [s.id, s]));
  const namesBefore = [...current].sort((a, b) => a.order - b.order).map((s) => s.name);
  const next: ProjectStatus[] = statuses.map((s, order) => ({
    id: s.id ?? newId(`st-${project.code.toLowerCase()}`),
    projectId,
    name: s.name.trim(),
    family: s.family,
    order,
  }));
  // La chiave di uno stato nuovo diventa il suo id appena creato.
  const idOfKey = new Map(
    statuses.flatMap((s, i) => (!s.id && s.key ? [[s.key, next[i]!.id] as const] : [])),
  );
  state.statuses = [...state.statuses.filter((s) => s.projectId !== projectId), ...next];
  reindex();
  for (const task of state.tasks) {
    if (task.projectId !== projectId) continue;
    const raw = reassign[task.statusId];
    const target = raw ? (idOfKey.get(raw) ?? raw) : undefined;
    if (!state.statusById.has(task.statusId) && target) task.statusId = target;
    setClosedAt(task, oldFamilies.get(task.id)!, at);
  }
  // Valori stabili: l'elenco dei nomi, nell'ordine. Un salvataggio che non cambia niente non scrive.
  // La famiglia di uno stato rimasto: entrano solo quelli che l'hanno cambiata, come «nome:famiglia».
  const moved = next.flatMap((s) => {
    const was = statusBefore.get(s.id);
    return was && was.family !== s.family ? [{ was, now: s }] : [];
  });
  const diff = changedFields(
    {
      statuses: namesBefore,
      statusFamilies: moved.map((m) => `${m.was.name}:${m.was.family}`),
    },
    {
      statuses: next.map((s) => s.name),
      statusFamilies: moved.map((m) => `${m.now.name}:${m.now.family}`),
    },
  );
  if (diff)
    recordChange({
      kind: "project.statuses_changed",
      actorId: me,
      projectId,
      object: { type: "project", id: project.id, label: project.code },
      before: diff.before,
      after: diff.after,
    });
  return next.map(copy);
}

export async function setStallThresholds(
  projectId: string,
  thresholds: { activeDays: number; todoDays: number },
): Promise<Project> {
  const me = await gate("setStallThresholds");
  const project = projectFor(me, projectId);
  need(me, "project.settings.manage", projectId);
  const ok = (n: number) => Number.isInteger(n) && n >= 1;
  if (!ok(thresholds.activeDays) || !ok(thresholds.todoDays)) throw invalid("thresholds");
  const diff = changedFields(
    {
      activeDays: String(project.stallThresholds.activeDays),
      todoDays: String(project.stallThresholds.todoDays),
    },
    { activeDays: String(thresholds.activeDays), todoDays: String(thresholds.todoDays) },
  );
  project.stallThresholds = { ...thresholds };
  if (diff)
    recordChange({
      kind: "project.stall_thresholds_changed",
      actorId: me,
      projectId,
      object: { type: "project", id: project.id, label: project.code },
      before: diff.before,
      after: diff.after,
    });
  return copy(project);
}

// --- registro decisioni ---------------------------------------------------------

/**
 * Registra a mano una decisione (`decisions.record`): una voce `manual`, di
 * chi la scrive, con il testo che ha scritto — nessun testo generato entra
 * qui. Se ne supera un'altra dello stesso progetto, quella resta nel
 * registro con il suo «superata da».
 */
export async function recordDecision(
  projectId: string,
  draft: DecisionDraft,
): Promise<DecisionLogEntry> {
  const me = await gate("recordDecision");
  return copy(recordDecisionAs(me, projectId, draft, "manual"));
}

/**
 * Scrive una voce nel registro a nome di `me`, con i controlli di
 * `recordDecision`: `manual` (il testo di chi la scrive) o `email` (la
 * proposta della posta: il testo è un template, vedi `applyActions`).
 */
export function recordDecisionAs(
  me: string,
  projectId: string,
  draft: DecisionDraft,
  source: "manual" | "email" | "automation",
  /** Sviluppo prodotti, fetta 4.2 (D11, P4): chi ha risposto (o nessuno) e l'esecuzione che la scrive. */
  automation?: { decidedById: string | null; consequences: string | null; automationRef: { automationId: string; runId: string } },
): DecisionLogEntry {
  projectFor(me, projectId);
  need(me, "decisions.record", projectId);
  if (!draft.title.trim()) throw invalid("title");
  if (!draft.decision.trim()) throw invalid("decision");
  if (draft.taskId) {
    const task = taskFor(me, draft.taskId);
    if (task.projectId !== projectId) throw invalid("task");
  }
  const superseded = draft.supersedesId
    ? state.decisionLog.find((d) => d.id === draft.supersedesId && d.projectId === projectId)
    : null;
  if (draft.supersedesId && !superseded) throw invalid("supersedes");
  const entry: DecisionLogEntry = {
    id: newId("dl"),
    projectId,
    source,
    taskId: draft.taskId ?? null,
    title: draft.title.trim(),
    context: draft.context?.trim() ? draft.context.trim() : null,
    decision: draft.decision.trim(),
    decidedById: automation ? automation.decidedById : me,
    decidedAt: now(),
    supersededById: null,
    ...(automation ? { automationRef: automation.automationRef, consequences: automation.consequences } : {}),
  };
  state.decisionLog.push(entry);
  if (superseded) superseded.supersededById = entry.id;
  // Una decisione registrata è una fonte della doc di prodotto (11b).
  noteProductSource({ kind: "decision", id: entry.id }, [projectId]);
  return entry;
}

/**
 * Cambia il «superata da» di una voce già nel registro (`decisions.record`):
 * un'altra voce dello stesso progetto, o `null` se vale di nuovo. Non si
 * riscrive il fatto, solo il legame: niente sé stessa, niente giri.
 */
export async function setDecisionSuperseded(
  id: string,
  supersededById: string | null,
): Promise<DecisionLogEntry> {
  const me = await gate("setDecisionSuperseded");
  const entry = state.decisionLog.find((d) => d.id === id);
  if (!entry || !visibleProjectIds(me).has(entry.projectId)) throw notFound();
  need(me, "decisions.record", entry.projectId);
  if (supersededById !== null) {
    const by = state.decisionLog.find((d) => d.id === supersededById);
    if (!by || by.projectId !== entry.projectId || by.id === id) throw invalid("supersededBy");
    if (wouldCycle(state.decisionLog, id, supersededById)) throw invalid("cycle");
  }
  entry.supersededById = supersededById;
  return copy(entry);
}

// --- traguardi --------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Un traguardo con quel nome c'è già nel progetto (sul server: 409 `milestone_exists`). */
export const milestoneExists = () => new Error("milestone_exists");

function milestoneFor(me: string, id: string): Milestone {
  const milestone = state.milestones.find((m) => m.id === id);
  if (!milestone || !visibleProjectIds(me).has(milestone.projectId)) throw notFound();
  return milestone;
}

function checkMilestone(input: { name?: string; dueDate?: string | null }): void {
  if (input.name !== undefined && !input.name.trim()) throw invalid("name");
  if (input.dueDate && !DATE_RE.test(input.dueDate)) throw invalid("dueDate");
}

export async function createMilestone(
  projectId: string,
  input: MilestoneInput,
): Promise<Milestone> {
  const me = await gate("createMilestone");
  return copy(createMilestoneAs(me, projectId, input));
}

/** Crea un traguardo a nome di `me` (`tickets.edit`), anche da una proposta della posta o da un'automazione. */
/** I controlli di un traguardo nuovo, senza scrivere niente (vedi `checkNewTask`). */
export function checkNewMilestone(me: string, projectId: string, input: MilestoneInput): void {
  projectFor(me, projectId);
  need(me, "tickets.edit", projectId);
  checkMilestone(input);
}

/**
 * Il nome è unico nel progetto, come sul server (`createMilestone` di
 * `@stubwise/db`, confronto esatto: le maiuscole contano): uno già usato è
 * `milestone_exists` (la rotta risponde 409), mai un doppione. Le proposte
 * della posta e del calendario lo leggono come un successo senza traguardo
 * nuovo (`applyActions` con `existingMilestoneOk`). `closed`: nasce
 * completato («Già fatta»), senza `milestone_reached` (sul server è AFTER
 * UPDATE `open → closed`).
 */
export function createMilestoneAs(
  me: string,
  projectId: string,
  input: MilestoneInput,
  { closed = false }: { closed?: boolean } = {},
): Milestone {
  checkNewMilestone(me, projectId, input);
  const name = input.name.trim();
  if (state.milestones.some((m) => m.projectId === projectId && m.name === name)) {
    throw milestoneExists();
  }
  // Sviluppo prodotti, fetta 4.1 (P1, review D12): i valori si controllano PRIMA, tutto o niente.
  const values = input.customFields?.length ? planNewMilestoneValues(projectId, input.customFields) : null;
  if (values && !values.ok) throw invalid(values.error);
  const milestone: Milestone = {
    id: newId("ms"),
    projectId,
    name,
    description: input.description?.trim() ?? "",
    dueDate: input.dueDate || null,
    closed,
  };
  state.milestones.push(milestone);
  values?.commit(me, milestone);
  // Sviluppo prodotti, fetta 4.1 (D4, 0272): un traguardo nuovo è un evento (coi valori già scritti); uno nato chiuso no.
  if (!closed) signalAutomations({ kind: "milestone_created", milestoneId: milestone.id });
  return milestone;
}

/** Modifica, chiude o riapre un traguardo (`tickets.edit`). */
export async function updateMilestone(id: string, patch: MilestonePatch): Promise<Milestone> {
  const me = await gate("updateMilestone");
  const milestone = milestoneFor(me, id);
  need(me, "tickets.edit", milestone.projectId);
  checkMilestone(patch);
  // Rinominare su un nome già usato nel progetto: `milestone_exists`, come il
  // 409 del server (l'indice unico su progetto e nome), con lo stesso
  // confronto esatto della creazione.
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (state.milestones.some((m) => m.id !== milestone.id && m.projectId === milestone.projectId && m.name === name)) {
      throw milestoneExists();
    }
    milestone.name = name;
  }
  if (patch.description !== undefined) milestone.description = patch.description.trim();
  if (patch.dueDate !== undefined) milestone.dueDate = patch.dueDate || null;
  const reached = patch.closed === true && !milestone.closed;
  if (patch.closed !== undefined) milestone.closed = patch.closed;
  wrote("milestone", milestone.id, me);
  if (reached) {
    void publishChatEvent(milestone.projectId, "milestone_reached", {
      kind: "milestone",
      id: milestone.id,
    });
    signalAutomations({ kind: "milestone_reached", milestoneId: milestone.id });
  }
  return copy(milestone);
}

/** Elimina un traguardo (`tickets.edit`): le sue task restano, senza traguardo. */
export async function deleteMilestone(id: string): Promise<void> {
  return deleteMilestoneAs(await gate("deleteMilestone"), id);
}

/** La forma sincrona di `deleteMilestone` per chi ha già passato il cancello (il catalogo di Claude, area 10a). */
export function deleteMilestoneAs(me: string, id: string): void {
  const milestone = milestoneFor(me, id);
  need(me, "tickets.edit", milestone.projectId);
  state.milestones = state.milestones.filter((m) => m.id !== id);
  wrote("milestone", id, me);
  for (const task of state.tasks) {
    if (task.milestoneId === id) task.milestoneId = null;
  }
  // Sviluppo prodotti, fetta 1d (review della #218, K6): valori e storia se ne vanno col traguardo, come la cascata del server.
  state.customFieldValues = state.customFieldValues.filter((r) => r.milestoneId !== id);
  state.milestoneActivity = state.milestoneActivity.filter((a) => a.milestoneId !== id);
  // Sviluppo prodotti, fetta 5 (S4): la cartella resta collegata al progetto, senza traguardo; Google non si tocca.
  for (const link of state.folderLinks) if (link.milestoneId === id) link.milestoneId = null;
}

// --- conversazioni con Claude -------------------------------------------------
//
// Ogni evento nuovo o cambiato del flusso passa da `runScript` (R-E1): la
// scrittura ne aspetta la promessa per i passi che la registrano (il
// messaggio, la risposta, la decisione, lo stato della proposta); il lavoro
// che Claude fa dopo (l'esecuzione dopo l'approvazione, una correzione) va in
// coda dietro con `follow`, e non fa fallire la scrittura. I permessi sono
// quelli del server di oggi, da `conversationPermissions` (store) o da
// `need()`: la UI legge i flag, non li deduce.

/** Chi ha già preso una risposta, una decisione o una conferma (chiave → persona). */
const claims = new Map<string, string>();
onStoreReset(() => claims.clear());

function alreadyAnswered(byId: string | undefined): Error {
  return Object.assign(new Error("already_answered"), { byId: byId ?? null });
}

const conflict = () => new Error("conflict");

function conversationFor(me: string, id: string): Conversation {
  const c = state.conversations.find((x) => x.id === id);
  if (!c || !canSeeConversation(me, c)) throw notFound();
  return c;
}

/** Una conversazione libera dell'autore: rinominare, archiviare, eliminare, pubblicare. */
function ownFreeConversation(me: string, id: string): Conversation {
  const c = conversationFor(me, id);
  if (!conversationPermissions(me, c).canManage) throw forbidden();
  return c;
}

/**
 * Una scrittura in conversazione fissa la generazione dello stato quando
 * parte (`storeGeneration`, prima di `gate`) e la passa a tutto il suo
 * seguito — gli script, i turni accodati, le continuazioni: dopo un
 * ripristino (`resetApi`) niente di quel seguito scrive nello stato nuovo.
 * `afterGate` lo controlla dopo l'attesa, `current` prima di ogni scrittura
 * fuori dagli script.
 */
const current = (gen: number): boolean => gen === storeGeneration();

async function afterGate(fnName: Parameters<typeof gate>[0], gen: number): Promise<string> {
  const me = await gate(fnName);
  if (!current(gen)) throw new Error("reset");
  return me;
}

/** Il seguito di Claude, in coda dietro ai passi della scrittura (della stessa generazione). */
function follow(
  conversationId: string,
  steps: ScriptStep[] | (() => ScriptStep[]),
  gen: number,
  then?: () => void,
): void {
  runScript(conversationId, steps, gen)
    .then(() => {
      if (current(gen)) then?.();
    })
    .catch(() => undefined);
}

/**
 * Le letture del livello dati a nome di `me`, per il motore di intenti:
 * ogni lettura legge la persona della sessione in modo sincrono all'inizio
 * (in `gate`), quindi la si fissa solo per quell'istante. Un cambio di
 * «vedi come» mentre Claude risponde non gli fa leggere i dati di un altro.
 */
export function readsAs(me: string): ReadApi {
  const bind =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      const previous = getSessionPersonId();
      setSessionPersonId(me);
      try {
        return fn(...args);
      } finally {
        setSessionPersonId(previous);
      }
    };
  return {
    listProjects: bind(reads.listProjects),
    listPinnedProjectIds: bind(reads.listPinnedProjectIds),
    listProjectPulses: bind(reads.listProjectPulses),
    listProjectStatuses: bind(reads.listProjectStatuses),
    getLatestBrief: bind(reads.getLatestBrief),
    listPeople: bind(reads.listPeople),
    listTasks: bind(reads.listTasks),
    getTaskByCode: bind(reads.getTaskByCode),
    getRequest: bind(reads.getRequest),
    getRequestByCode: bind(reads.getRequestByCode),
    listDecisionRequests: bind(reads.listDecisionRequests),
    listDocPages: bind(reads.listDocPages),
    readDriveFiles: bind(reads.drive.listDriveFilesForClaude),
    listConversations: bind(reads.listConversations),
    listAutomations: bind(() => reads.automations.listAutomations()),
    listProjectServers: bind(reads.servers.listProjectServers),
    canRecordDecisions: bind(reads.canRecordDecisions),
    listDepartments: bind(reads.listDepartments),
    canManageAutomations: bind(reads.automations.canManageAutomations),
    validateAutomationFlow: bind(reads.automations.validateAutomationFlow),
    // Area 10b (S2, S3): letture calcolate a nome di chi chiede, senza latenza propria.
    listStalledProjects: async (projectId) => stalledProjectsFor(me, projectId),
    now: async () => now(),
    spendThisMonth: async () => spendThisMonthFor(me),
    // Area 10b (S4, S5): le azioni in blocco e i membri, a nome di chi chiede.
    listArchiveCandidates: async (days) => archiveCandidatesFor(me, days),
    findPeople: async (name) => findPeopleFor(me, name),
    listProjectRoles: async () => projectRolesOf(),
    canGrantRole: async (projectId, roleId) => canGrantRoleFor(me, projectId, roleId),
    memberRoleOf: async (projectId, personId) => memberRoleIdFor(me, projectId, personId),
    canInvitePeople: async () => canInvitePeopleFor(me),
    // Area 10b (Task 8): le bozze dei quattro campi, a nome di chi chiede; nessuna scrive.
    describeContext: async (ref) => {
      const seen = contextOf(me, ref);
      return seen ? { code: seen.code, projectId: seen.projectId } : null;
    },
    supportConversationIdOf: async (code) => contextIdFor(me, "support", code),
    releaseNotesDraft: async (prId) => releaseNotesDraftFor(me, prId),
    mailDraft: (threadId, hint) => mailDraftFor(me, threadId, hint),
    taskDescriptionDraft: async (taskId) => taskDescriptionDraftFor(me, taskId),
    // 11b (Task 8): la doc di prodotto, a nome di chi chiede; nessuna scrive.
    listProductPages: async (projectId) => productPanelPagesFor(me, projectId),
    productUpdatePreview: async (pageId, threadId) => productUpdatePreviewFor(me, pageId, threadId),
    productBacklogDraft: async (pageId, section) => productBacklogDraftFor(me, pageId, section),
    productQuestionRequest: async (commentId) => productQuestionRequestFor(me, commentId),
    firstVersionPlan: async (projectId) => firstVersionPlanFor(me, projectId),
    productChangesThisWeek: async (projectId) => productWeekChangesFor(me, projectId),
  };
}

/** Il titolo automatico di una libera: la prima riga della prima domanda, ~60 caratteri. */
function titleFrom(text: string, attachments: Attachment[]): string {
  const line = text.split("\n")[0]!.trim();
  if (!line) return attachments[0]?.name ?? "";
  return line.length > 60 ? `${cutAtWord(line, 59)}…` : line;
}

/** Taglia a una parola intera entro `max` caratteri (o a `max` se la parola è una sola). */
function cutAtWord(text: string, max: number): string {
  const head = text.slice(0, max);
  const space = head.lastIndexOf(" ");
  return (space > max / 2 ? head.slice(0, space) : head).trimEnd().replace(/[,;:]$/, "");
}

/**
 * Il titolo breve che sostituisce quello automatico dopo la prima risposta:
 * la prima frase della domanda senza i convenevoli («Can you…», «Puoi…»),
 * senza il punto di domanda, al più ~44 caratteri.
 */
function shortTitleFrom(text: string, attachments: Attachment[]): string {
  const line = text.split("\n")[0]!.trim();
  if (!line) return attachments[0]?.name ?? "";
  let s = line.split(/(?<=[.?!])\s+/)[0]!;
  s = s
    .replace(/^(hi|hello|hey|ciao|buongiorno)\b[,!.]?\s*/i, "")
    .replace(/^(please\s+)?(can|could|would|will)\s+you\s+(please\s+)?/i, "")
    .replace(/^please,?\s+/i, "")
    .replace(/^(per favore,?\s+)?(mi\s+)?(puoi|potresti)\s+/i, "")
    .replace(/[?.!\s]+$/, "")
    .trim();
  if (!s) return titleFrom(text, attachments);
  if (s.length > 44) s = `${cutAtWord(s, 43)}…`;
  return s.charAt(0).toLocaleUpperCase() + s.slice(1);
}

/** I progetti che i passi di una risposta leggono o toccano: citazioni e proposte. */
function projectsOfSteps(steps: ScriptStep[]): string[] {
  const out = new Set<string>();
  const ofTask = (id: unknown) => state.tasksById.get(id as string)?.projectId;
  const ofRequest = (id: unknown) => state.requests.find((r) => r.id === id)?.projectId;
  const add = (id: string | undefined) => {
    if (id) out.add(id);
  };
  for (const step of steps) {
    if (step.step !== "event") continue;
    const e = step.event;
    if (e.type === "citation") {
      for (const ref of e.refs) {
        if (ref.kind === "task") add(ofTask(ref.id));
        else if (ref.kind === "request") add(ofRequest(ref.id));
        else if (ref.kind === "project") add(ref.id);
        else if (ref.kind === "doc")
          add(docPageById(ref.id)?.projectId ?? productPageById(ref.id)?.projectId);
        else if (ref.kind === "drive")
          add(state.driveFiles.find((f) => f.id === ref.id)?.projectId);
      }
    }
    if (e.type === "proposal" || e.type === "executed") {
      for (const a of e.actions) {
        add(a.args.projectId as string | undefined);
        add(ofTask(a.args.taskId) ?? ofTask(a.args.id) ?? ofRequest(a.args.id));
      }
    }
    // Area 10b (Task 9): il filtro della pagina mostra le task di un progetto.
    if (e.type === "pageAction" && e.action.kind === "filter") {
      const code = /^\/p\/([A-Z][A-Z0-9]{1,5})\//.exec(e.action.route)?.[1];
      add(state.projects.find((p) => p.code === code)?.id);
    }
    // Area 10b: una bozza legge l'oggetto del suo campo (il corpo di
    // un'email nessun progetto: è la posta di chi chiede).
    if (e.type === "draft" && e.field) {
      const f = e.field;
      if (f.kind === "releaseNotes")
        add(state.openPrs.find((p) => p.id === f.prId)?.projectId);
      else if (f.kind === "taskDescription") add(ofTask(f.taskId));
    }
  }
  return [...out];
}

/**
 * Aggiunge i progetti toccati. Se una conversazione pubblica ne tocca uno
 * nuovo, il flusso resta privato dell'autore finché non riconferma l'elenco
 * (R-E6): la parte già pubblica resta visibile. Se il seguito è già
 * trattenuto (il turno in corso) resta da lì; altrimenti diventa privato da
 * ADESSO — mai più indietro, perché gli eventi fino a qui chi guarda li ha
 * già ricevuti.
 */
/**
 * I progetti del gruppo dei contesti che `me` vede adesso (decisione di 46,
 * 24 nov 2026, la regola del server): un chip nomina il suo progetto, quindi
 * conta per la pubblicazione come ciò che Claude ha letto.
 */
function contextProjectIds(me: string, c: Conversation): string[] {
  return [
    ...new Set(
      (c.contexts ?? []).flatMap((ref) => {
        const projectId = contextOf(me, ref)?.projectId;
        return projectId ? [projectId] : [];
      }),
    ),
  ];
}

function touchProjects(c: Conversation, projectIds: string[]): boolean {
  const fresh = projectIds.filter((id) => !c.touchedProjectIds.includes(id));
  if (fresh.length === 0) return false;
  c.touchedProjectIds = [...c.touchedProjectIds, ...fresh];
  if (c.visibility === "public" && c.privateFromIndex === null) {
    c.privateFromIndex = eventsOf(c.id).length;
  }
  notifyConversationChange(c.id);
  return true;
}

/** I turni della conversazione libera, uno alla volta (R-E8). */
const turns = new Map<string, Promise<unknown>>();
/** Per conversazione libera: cambia a ogni «Ferma»; i turni accodati prima non rispondono. */
const freeCuts = new Map<string, number>();
/** Le libere in cui un turno sta scrivendo la risposta (e lo stream va interrotto). */
const replying = new Set<string>();
onStoreReset(() => {
  turns.clear();
  freeCuts.clear();
  replying.clear();
});
const freeCut = (id: string) => freeCuts.get(id) ?? 0;

/**
 * Esegue un turno dopo quelli già in coda nella stessa conversazione:
 * Claude risponde a un messaggio alla volta, e il messaggio dopo aspetta
 * (la sua scrittura resta in corso) finché il precedente non ha la risposta.
 */
function inTurn<R>(conversationId: string, turn: () => Promise<R>): Promise<R> {
  const previous = turns.get(conversationId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(turn);
  turns.set(conversationId, next);
  return next;
}

/** Il seguito trattenuto in via provvisoria è pubblico: si consegna a chi guarda. */
function releaseHold(c: Conversation, fromIndex: number): void {
  if (c.privateFromIndex !== fromIndex) return;
  c.privateFromIndex = null;
  releaseHeld(c.id, fromIndex);
  notifyConversationChange(c.id);
}

/**
 * Il gate del piano quando arriva: senza gate se chi ha avviato ha
 * `plans.approve`; approvato in anticipo se qualcuno l'ha fatto; altrimenti
 * aspetta l'approvazione. Si calcola quando il piano arriva, non prima.
 */
function planGateFor(c: Conversation, task: Task): scripts.PlanGate {
  // La correzione di un server (area 8b): il piano va SEMPRE approvato da una
  // persona — né il `plans.approve` di chi avvia né un anticipo contano.
  if (c.serverFix) return { status: "awaiting", by: c.ownerId };
  if (can(viewerFor(c.ownerId), "plans.approve", task.projectId)) {
    return { status: "approved", by: c.ownerId };
  }
  const by = state.preApprovedPlans.get(c.id);
  return by ? { status: "pre_approved", by } : { status: "awaiting", by: c.ownerId };
}

/**
 * Claude riprende il lavoro dalla fase in cui era, fino a uno stato
 * coerente (in attesa dell'approvazione, o concluso): dopo una risposta, un
 * messaggio che riprende una pausa, «Ferma e scrivi».
 */
function continueWork(c: Conversation, task: Task, ack: string, gen: number): void {
  // Una correzione di server non riprende mai l'esecuzione da sola: Claude
  // riscrive il piano, di nuovo da approvare.
  if (c.serverFix) {
    follow(c.id, [{ step: "say", text: ack }], gen, () => replanServerFix(c, task, undefined, gen));
    return;
  }
  const phase = currentPhase(eventsOf(c.id));
  const software = hasRepository(task.projectId);
  if (phase === "plan") {
    follow(c.id, [{ step: "say", text: ack }], gen, () =>
      follow(c.id, scripts.planGate(task, planGateFor(c, task), software), gen),
    );
    return;
  }
  follow(c.id, scripts.resume(task, phase, ack, software), gen);
}

/** Il piano che Claude scrive nel refine quando la richiesta non ne ha uno (mai approvato). */
const REFINE_PLAN = [
  "1. Write down the behaviour agreed in the design, with its edge cases.",
  "2. Change what it touches, behind a setting where it makes sense.",
  "3. Cover the new behaviour with tests.",
  "4. Tell the people who asked when it is ready to try.",
].join("\n");

/**
 * La risposta di Claude in un refine: scrive nel design il punto appena
 * detto, poi la stima se manca o il piano se manca, e torna ad aspettare.
 * Ogni scrittura è una riga già eseguita che porta i campi che cambia
 * (`requestPatch`): il motore dello stream li applica alla richiesta nello
 * stesso passo. Si costruisce dopo il turno di prima (la coda è seriale),
 * quindi parte dal design già scritto.
 */
function refineReply(c: Conversation, said: string): ScriptStep[] {
  const request = state.requests.find((r) => r.id === c.requestId);
  const code = request?.code ?? objectCodeOf(c) ?? "";
  const point = said.replace(/\s+/g, " ").trim().slice(0, 200);
  const design = [request?.design?.trim(), point ? `- ${point}` : ""].filter(Boolean).join("\n");
  const steps: ScriptStep[] = [
    { step: "state", state: "working" },
    { step: "deliver" },
    { step: "action", tool: "stubwise.set_design", label: `Updates the design of ${code}` },
    {
      step: "event",
      event: {
        type: "work_result",
        kind: "design_updated",
        text: `Updated the design of ${code}`,
        requestPatch: { design },
      },
    },
  ];
  let tail = "Anything else?";
  if (request && !request.size) {
    const risk = request.risk ?? "low";
    steps.push(
      { step: "action", tool: "stubwise.set_metadata", label: `Estimates ${code}` },
      {
        step: "event",
        event: {
          type: "work_result",
          kind: "estimate_updated",
          text: `Updated the size of ${code} · M`,
          requestPatch: { size: "M", risk },
        },
      },
    );
    tail = "I sized it M. Anything else?";
  } else if (request && !request.plan?.trim()) {
    steps.push(
      { step: "action", tool: "stubwise.set_plan", label: `Writes the plan of ${code}` },
      {
        step: "event",
        event: {
          type: "work_result",
          kind: "plan_updated",
          text: `Updated the plan of ${code}`,
          requestPatch: { plan: REFINE_PLAN },
        },
      },
    );
    tail = "I wrote a first plan: it is not approved, it is a starting point. Anything else?";
  }
  steps.push(
    { step: "say", text: `I have added it to the design of ${code}. ${tail}` },
    { step: "state", state: "idle" },
  );
  return steps;
}

function newConversation(
  me: string,
  fields: Pick<Conversation, "kind" | "title"> & Partial<Conversation>,
): Conversation {
  const at = now();
  const c: Conversation = {
    id: newId("cv"),
    ownerId: me,
    projectId: null,
    contextProjectId: null,
    taskId: null,
    requestId: null,
    state: "idle",
    outcome: null,
    visibility: fields.kind === "free" ? "private" : "project",
    publishedAt: null,
    publishedById: null,
    touchedProjectIds: [],
    privateFromIndex: null,
    publishedProjectIds: [],
    continuesFromId: null,
    createdAt: at,
    updatedAt: at,
    archived: false,
    ...fields,
  };
  state.conversations.push(c);
  state.conversationEvents.set(c.id, []);
  notifyConversationChange(c.id);
  return c;
}

/**
 * Una sessione nuova a nome di `me`, e il seguito di Claude in coda (area 8b:
 * l'analisi automatica a nome di Claude, la correzione di un server).
 */
export { newConversation as openWorkConversationAs, follow as followScripts };

export interface NewConversationInput {
  contextProjectId?: string | null;
  /** Un oggetto di contesto (area 8a): il rilascio; il suo progetto diventa il contesto. */
  context?: { kind: "release"; releaseId: string };
}

/**
 * Una conversazione libera nuova a nome di `me` (privata, sua). Il contesto
 * deve essere visibile a chi la apre: un rilascio che non vede risponde come
 * uno che non esiste.
 */
export function createConversationAs(me: string, input: NewConversationInput = {}): Conversation {
  let contextProjectId = input.contextProjectId ?? null;
  let context: Conversation["context"] = null;
  if (input.context) {
    const release = state.releases.find((r) => r.id === input.context!.releaseId);
    if (!release || !visibleProjectIds(me).has(release.projectId)) throw notFound();
    contextProjectId = release.projectId;
    context = { kind: "release", releaseId: release.id };
  }
  if (contextProjectId !== null) projectFor(me, contextProjectId);
  return newConversation(me, {
    kind: "free",
    title: "",
    contextProjectId,
    ...(context ? { context } : {}),
  });
}

/** Una conversazione libera nuova, con un contesto di progetto (o un rilascio) facoltativo (visibile). */
export async function createConversation(input: NewConversationInput = {}): Promise<Conversation> {
  const me = await gate("createConversation");
  return copy(createConversationAs(me, input));
}

/**
 * Scrive in una conversazione (`canWrite`). Nella libera Claude risponde col
 * motore di intenti, leggendo come chi scrive; in una sessione di lavoro il
 * messaggio entra nel turno (in attesa → consegnato). In una pubblica di un
 * altro non si scrive: si continua (`continueConversation`).
 */
export async function sendMessage(
  id: string,
  message: { text: string; attachments?: Attachment[] },
  { context = null }: { context?: ContextRef | null } = {},
): Promise<void> {
  // Finché l'invio è in viaggio la conversazione conta come «con un
  // messaggio» negli elenchi (una nuova, vuota, non si nasconde a metà).
  const sendingTo = state.sendingTo;
  sendingTo.set(id, (sendingTo.get(id) ?? 0) + 1);
  try {
    await sendMessageNow(id, message, context);
  } finally {
    const left = (sendingTo.get(id) ?? 1) - 1;
    if (left > 0) sendingTo.set(id, left);
    else sendingTo.delete(id);
  }
}

async function sendMessageNow(
  id: string,
  message: { text: string; attachments?: Attachment[] },
  context: ContextRef | null,
): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("sendMessage", gen);
  const c = conversationFor(me, id);
  // In attesa della coda (area 9b): non è partita, un messaggio la farebbe partire.
  if (c.waiting) throw invalid("waiting");
  if (!conversationPermissions(me, c).canWrite) throw forbidden();
  const text = message.text.trim();
  const attachments = (message.attachments ?? []).map(copy);
  if (!text && attachments.length === 0) throw invalid("text");

  if (c.kind === "free") {
    // «Chiedi a Claude» non è nella coda di un progetto: la pausa non la
    // tocca, la ferma solo il budget del mese (maintainer, 30 ott 2026).
    if (aiBlockFor(null)) throw invalid("monthly_budget");
    await sendFree(me, c, text, attachments, gen, context);
    return;
  }

  // In una sessione di lavoro il messaggio entra SUBITO nel flusso, «in
  // attesa», anche se Claude sta ancora scrivendo: non aspetta in coda dietro
  // al lavoro in corso, dove un «Ferma» lo perderebbe. Lo consegna il
  // `deliver` accodato; se la coda viene fermata o chiusa prima, resta nel
  // flusso «non consegnato» con il motivo, e la scrittura fallisce.
  const resuming = c.state === "paused";
  const user = appendUserMessage(
    id,
    { type: "user", authorId: me, text, attachments, delivery: "pending" },
    gen,
  );
  const delivered = () => {
    if (!current(gen)) throw new Error("reset");
    if (user.type === "user" && user.delivery !== "delivered") {
      throw Object.assign(new Error("undelivered"), { eventId: user.id });
    }
  };
  if (c.kind === "refine") {
    await runScript(id, () => refineReply(c, text), gen);
    delivered();
    return;
  }
  const task = c.taskId ? state.tasksById.get(c.taskId) : undefined;
  // Una domanda sui file del Drive («cosa dice il contratto sui tempi di
  // consegna?») ha la sua risposta, citando il file, prima di proseguire —
  // al lavoro come in pausa. La risposta si calcola DENTRO i passi accodati,
  // senza attese: fra il messaggio entrato nel flusso e la sua consegna non
  // c'è nessun `await` in cui un «Ferma» possa infilarsi e lasciare la
  // risposta accodata dopo il taglio (né una lettura che fallisca e lasci il
  // messaggio «in attesa» per sempre).
  const fromFiles = () => (task ? filesReply(me, task.projectId, text) : null);
  if (resuming && task) {
    // Il messaggio riprende la pausa: Claude riparte dalla fase in cui era.
    await runScript(
      id,
      () => [{ step: "state", state: "working" }, { step: "deliver" }, ...(fromFiles() ?? [])],
      gen,
    );
    delivered();
    continueWork(c, task, "Got it. I am resuming from your message.", gen);
    return;
  }
  // Al lavoro: il messaggio entra nel turno, e il lavoro in corso prosegue.
  await runScript(
    id,
    () => [
      { step: "deliver" },
      ...(fromFiles() ?? [
        { step: "say", text: "Got it, I am taking it into account in this step." } as const,
      ]),
    ],
    gen,
  );
  delivered();
}

/**
 * La risposta a una domanda sui file del Drive dentro una sessione di
 * lavoro (la sezione Claude della task): i file del progetto della task che
 * chi scrive legge — chi segue la sessione vede quel progetto, quindi la
 * citazione non porta altrove — letti senza contare aperture. `null` se il
 * messaggio non è una domanda su un file. Sincrona e senza `gate()`
 * (`driveFilesForClaude`): la chiamano i passi già accodati della sessione.
 */
function filesReply(me: string, projectId: string, text: string): ScriptStep[] | null {
  const q = fileQuestion(text);
  if (!q) return null;
  const t = i18n.t.bind(i18n) as T;
  const found = findInFiles(
    q,
    driveFilesForClaude(me).filter((f) => f.projectId === projectId),
  );
  const steps: ScriptStep[] = [
    {
      step: "action",
      tool: "search_drive",
      ...labelled(t, "claude.answers.actions.searchDrive", { topic: q.topic }),
      ...resulted(t, "claude.answers.actions.files", { count: found ? 1 : 0 }),
    },
  ];
  if (!found) {
    steps.push({ step: "say", text: t("claude.answers.files.nothing", { topic: q.topic }) });
    return steps;
  }
  const code = state.projectsById.get(projectId)!.code;
  steps.push(
    { step: "say", text: filesFoundText(t, found, code) },
    { step: "event", event: { type: "citation", refs: [driveRef(found.file)] } },
  );
  return steps;
}

function stopSteps(me: string, c: Conversation): ScriptStep[] {
  return [
    { step: "finish_action", outcome: "failed", result: "Stopped" },
    {
      step: "event",
      event: {
        type: "phase",
        phase: currentPhase(eventsOf(c.id)) ?? "execution",
        outcome: "stopped",
        stoppedById: me,
      },
    },
    { step: "state", state: c.kind === "refine" ? "idle" : "paused" },
  ];
}

/**
 * Un turno della conversazione libera: il messaggio, la risposta del motore
 * di intenti, i passi. Gira in coda (`inTurn`), quindi nessun altro turno
 * aggiunge eventi in mezzo. A una richiesta a cui manca un pezzo Claude può
 * rispondere con una scheda di scelta (area 10b, `asks`).
 */
async function freeTurn(
  me: string,
  c: Conversation,
  text: string,
  attachments: Attachment[],
  cut: number,
  gen: number,
  context: ContextRef | null = null,
) {
  await freeReply(me, c, text, cut, gen, { attachments, context });
}

/**
 * Area 10b: la ripresa di una richiesta dopo la risposta a una scheda di
 * scelta («assegna MKX-31» + «Giulia Ferri»). Come `freeTurn`, compreso il
 * `cut` di «Ferma» *(ruling del controller (pre-flight), P24)*, ma senza un
 * messaggio di chi scrive: la risposta è già nella scheda.
 */
async function freeResume(
  me: string,
  c: Conversation,
  text: string,
  cut: number,
  gen: number,
): Promise<void> {
  await freeReply(me, c, text, cut, gen, null);
}

/**
 * La pagina di chi scrive, per le azioni della pagina (area 10b, Task 9):
 * lingua e tema di adesso (quelli che il riquadro scrive: `setLanguage`, la
 * preferenza salvata del tema) e «questo filtro», l'ultimo `pageAction`
 * `filter` FATTO della conversazione — uno ancora `pending` la pagina non
 * l'ha eseguito (P21).
 */
function pageStateOf(conversationId: string): PageState {
  const last = [...eventsOf(conversationId)]
    .reverse()
    .find((e) => e.type === "pageAction" && e.action.kind === "filter" && e.status === "done");
  const filter = last?.type === "pageAction" && last.action.kind === "filter" ? last.action : null;
  return {
    theme: readStoredPreference(),
    language: i18n.language === "it" ? "it" : "en",
    lastFilter: filter ? { route: filter.route, search: structuredClone(filter.search) } : null,
  };
}

/**
 * Al massimo due schede di scelta per la stessa richiesta (scelta del
 * costruttore: progetto, poi reparto); poi Claude dice a parole cosa manca.
 */
const MAX_FREE_QUESTIONS = 2;

/** `text` riprende `request`: è lei, o lei con le risposte accodate. */
const continues = (text: string, request: string) =>
  text === request || text.startsWith(`${request} `);

/**
 * La richiesta che una ripresa continua: l'ultimo messaggio di chi scrive
 * da cui `text` discende (il suo contesto vale per la risposta) e quante
 * schede di scelta sono già state fatte per lei, dopo quel messaggio.
 */
function freeRequestOf(id: string, text: string): { context: ContextRef | null; asked: number } {
  const log = eventsOf(id);
  const opens = (e: ConversationEvent) => e.type === "user" && continues(text, e.text);
  let from = log.length - 1;
  while (from >= 0 && !opens(log[from]!)) from--;
  const user = log[from];
  const asked = log
    .slice(from + 1)
    .filter(
      (e) => e.type === "question" && e.resume !== undefined && continues(text, e.resume),
    ).length;
  return { context: (user?.type === "user" && user.context) || null, asked };
}

/**
 * Il corpo di un turno della libera: con `message` il messaggio di chi
 * scrive entra nel flusso (`freeTurn`); senza, è la ripresa di una richiesta
 * dopo una scheda di scelta (`freeResume`).
 */
async function freeReply(
  me: string,
  c: Conversation,
  text: string,
  cut: number,
  gen: number,
  message: { attachments: Attachment[]; context: ContextRef | null } | null,
) {
  const id = c.id;
  const attachments = message?.attachments ?? [];
  const request = message ? null : freeRequestOf(id, text);
  const context = message ? message.context : request!.context;
  if (!current(gen)) throw new Error("reset");
  // Nel frattempo poteva essere archiviata o eliminata.
  if (!state.conversations.includes(c) || !conversationPermissions(me, c).canWrite) {
    throw forbidden();
  }
  if (freeCut(id) !== cut) {
    // Una ripresa in coda dietro «Ferma» non risponde: la scheda resta
    // risposta, e la richiesta si rifà con un messaggio.
    if (!message) return;
    // «Ferma» è arrivato mentre il messaggio aspettava il suo turno: resta
    // nel flusso (nulla di scritto si perde), non consegnato e con il motivo.
    await runScript(
      id,
      [
        {
          step: "event",
          event: {
            type: "user",
            authorId: me,
            text,
            attachments,
            delivery: "undelivered",
            undeliveredReason: i18n.t("claude.conversation.delivery.stoppedBeforeTurn"),
            ...(context ? { context } : {}),
          },
        },
      ],
      gen,
    );
    return;
  }
  // Il contesto del riquadro (area 10a): il messaggio lo tiene com'è, e il
  // suo progetto vale per la risposta e per i consumi solo se chi scrive lo
  // vede ADESSO — uno diventato invisibile risponde come un codice che non c'è.
  const seenContext = context ? contextOf(me, context) : null;
  const contextProjectId = seenContext?.projectId ?? c.contextProjectId;
  // Lotto 8, §1: il contesto del messaggio entra nel gruppo (in fondo, il
  // primario), e il messaggio porta il gruppo com'era quando è partito.
  if (context) c.contexts = withContext(c.contexts ?? [], context);
  const group = c.contexts ?? [];
  const user: ScriptStep = {
    step: "event",
    event: {
      type: "user",
      authorId: me,
      text,
      attachments,
      delivery: "pending",
      ...(context ? { context } : {}),
      ...(group.length > 0 ? { contexts: [...group] } : {}),
    },
  };
  const messageIndex = eventsOf(id).length;
  // Il primo turno: dopo la risposta il titolo automatico (se nessuno l'ha
  // cambiato) diventa un titolo breve.
  const firstTurn = message !== null && !eventsOf(id).some((e) => e.type === "user");
  // In una pubblica non si sa ancora se il messaggio tocca un progetto
  // nuovo (lo dice la risposta): finché non lo si sa resta privato, così
  // chi guarda non lo riceve né lo legge (R-E6). Se non tocca nulla di
  // nuovo, gli eventi trattenuti si consegnano dopo.
  const held = c.visibility === "public" && c.privateFromIndex === null;
  if (held) c.privateFromIndex = messageIndex;
  let steps: ScriptStep[];
  try {
    const working: ScriptStep = { step: "state", state: "working" };
    await runScript(id, message ? [user, working] : [working], gen);
    steps = await respond(text, {
      personId: me,
      contextProjectId,
      // Area 10b (Task 8): il campo di una bozza, solo se chi scrive lo vede ADESSO.
      context: seenContext ? context : null,
      read: readsAs(me),
      t: i18n.t.bind(i18n) as T,
      seed: `${id}-${eventsOf(id).length}`,
      // La classe la calcola il livello dati (area 10a): A parte subito.
      classify: async (actions) => classOfGroup(me, actions),
      // Le schede di scelta (area 10b): spente dopo due per la stessa richiesta.
      asks: !request || request.asked < MAX_FREE_QUESTIONS,
      // Le azioni della pagina (area 10b, Task 9): com'è adesso, e «questo filtro».
      page: pageStateOf(id),
    });
  } catch (error) {
    if (held) releaseHold(c, messageIndex);
    throw error;
  }
  if (!current(gen)) throw new Error("reset");
  if (freeCut(id) !== cut) {
    // Fermata mentre Claude pensava: il messaggio l'aveva ricevuto, la
    // risposta calcolata dopo «Ferma» non entra nel flusso (né si esegue).
    if (held) releaseHold(c, messageIndex);
    if (message) await runScript(id, [{ step: "deliver" }], gen);
    return;
  }
  // Le azioni A si eseguono adesso, senza attese, con la classe ricalcolata:
  // se è salita nel frattempo diventano una scheda (area 10a, Task 5).
  const prepared = prepareExecuted(me, id, steps);
  // La prova delle bozze appena create (area 10b, S1): subito dopo la loro
  // riga, senza attese e senza effetti.
  steps = prepareTrials(me, steps, prepared);
  const runs = prepared.runs.map((task) => ({ task, c: openRun(me, task) }));
  // Le righe eseguite sono già nel flusso: i loro progetti li dice `prepared`.
  // Anche i progetti del gruppo dei contesti (decisione di 46): un progetto
  // nuovo dal chip, in una pubblica, trattiene il seguito come una lettura.
  const touchedNew = touchProjects(c, [
    ...new Set([...projectsOfSteps(steps), ...prepared.projectIds, ...contextProjectIds(me, c)]),
  ]);
  // Si consegna solo la trattenuta di QUESTO turno, se c'è ancora (una
  // riconferma nel frattempo l'ha già consegnata).
  if (held && !touchedNew) releaseHold(c, messageIndex);
  replying.add(id);
  try {
    await runScript(id, steps, gen);
  } finally {
    replying.delete(id);
  }
  if (!current(gen)) return;
  // I consumi del turno (area 10a): `chat`, sul progetto del contesto o senza.
  recordChatTurnUsage(contextProjectId, id);
  // Il lavoro delle azioni eseguite parte dopo la risposta, come a mano.
  for (const run of runs) await launchRun(me, run.c, gen);
  for (const start of prepared.after) await start(gen);
  if (firstTurn && c.title === titleFrom(text, attachments)) {
    const short = shortTitleFrom(text, attachments);
    if (short && short !== c.title) {
      c.title = short;
      notifyConversationChange(id);
    }
  }
}

/**
 * «Ferma» nella libera: vale per la risposta in corso e per quelle in coda
 * (R-E8). Il taglio è subito — un turno che ha già la risposta smette di
 * scriverla, uno che la sta calcolando la butta, uno in coda non risponde —
 * mentre la fase «fermata» entra nella coda dei turni, dopo di loro: nessun
 * evento di un turno fermato può arrivare dopo.
 */
async function stopFree(me: string, c: Conversation, gen: number): Promise<void> {
  freeCuts.set(c.id, freeCut(c.id) + 1);
  // Si interrompe lo stream solo se un turno sta scrivendo la risposta: il
  // messaggio di chi scrive (che entra prima) non va mai tagliato.
  if (replying.has(c.id)) interruptScripts(c.id);
  await inTurn(c.id, () =>
    runScript(
      c.id,
      [
        { step: "finish_action", outcome: "failed", result: "Stopped" },
        {
          step: "event",
          event: { type: "phase", phase: "reply", outcome: "stopped", stoppedById: me },
        },
        { step: "state", state: "idle" },
      ],
      gen,
    ),
  );
}

/** Un messaggio nella libera: un turno in coda, con il titolo dalla prima domanda. */
async function sendFree(
  me: string,
  c: Conversation,
  text: string,
  attachments: Attachment[],
  gen: number,
  context: ContextRef | null = null,
): Promise<void> {
  if (!c.title) c.title = titleFrom(text, attachments);
  const cut = freeCut(c.id);
  await inTurn(c.id, () => freeTurn(me, c, text, attachments, cut, gen, context));
}

/**
 * Stop su una sessione in attesa (ruling 14): esce dalla fila dei lavori
 * fermi (`dropHeld`), quindi non parte alla ripresa. Una sessione nuova si
 * chiude fermata da chi l'ha fermata; una correzione ripresa in attesa
 * torna ferma com'era.
 */
async function stopWaiting(me: string, c: Conversation, gen: number): Promise<void> {
  dropHeld(c.id);
  c.waiting = null;
  if (c.state === "paused") {
    syncTaskClaude(c);
    notifyConversationChange(c.id);
    return;
  }
  await runScript(
    c.id,
    [
      {
        step: "event",
        event: {
          type: "phase",
          phase: currentPhase(eventsOf(c.id)) ?? "plan",
          outcome: "stopped",
          stoppedById: me,
        },
      },
      { step: "state", state: "finished", outcome: "stopped" },
    ],
    gen,
  );
}

/** «Ferma» (`canInterrupt`): Claude si ferma al passo in corso; la task si ferma con lui. */
export async function stop(id: string): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("stop", gen);
  const c = conversationFor(me, id);
  // Una correzione di server già chiusa non si ferma (le parole del server, F4b).
  if (c.serverFix && c.state === "finished") throw invalid("not_running");
  if (!conversationPermissions(me, c).canInterrupt) throw forbidden();
  if (c.kind === "free") {
    await stopFree(me, c, gen);
    return;
  }
  // In attesa della coda (area 9b, EF 2): esce dalla fila e non parte più.
  if (c.waiting) {
    await stopWaiting(me, c, gen);
    return;
  }
  // La correzione di un server si chiude, fermata da chi l'ha fermata.
  if (c.serverFix) {
    await stopServerFixAs(me, c, gen);
    return;
  }
  // Un messaggio ancora in attesa non lo legge più nessuno: resta, non consegnato.
  interruptScripts(id, i18n.t("claude.conversation.delivery.stoppedBeforeTurn"));
  await runScript(id, stopSteps(me, c), gen);
}

/** «Ferma e scrivi» (`canInterrupt`): Claude si ferma e riparte dal messaggio. */
export async function stopAndSend(id: string, text: string): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("stopAndSend", gen);
  const c = conversationFor(me, id);
  // In attesa della coda (area 9b): si ferma con Stop, non riparte da un messaggio.
  if (c.waiting) throw invalid("waiting");
  if (!conversationPermissions(me, c).canInterrupt) throw forbidden();
  if (!text.trim()) throw invalid("text");
  if (c.kind === "free") {
    // Ferma, poi un messaggio come un altro: in coda, con le regole della
    // pubblica (trattenuto finché non si sa cosa tocca).
    await stopFree(me, c, gen);
    await sendFree(me, c, text.trim(), [], gen);
    return;
  }
  // Una correzione di server non riparte dal messaggio: il piano si riscrive.
  if (c.serverFix && c.taskId) {
    await stopAndReplanServerFixAs(me, c, state.tasksById.get(c.taskId)!, text.trim(), gen);
    return;
  }
  interruptScripts(id, i18n.t("claude.conversation.delivery.stoppedBeforeTurn"));
  await runScript(
    id,
    [
      ...stopSteps(me, c),
      {
        step: "event",
        event: {
          type: "user",
          authorId: me,
          text: text.trim(),
          attachments: [],
          delivery: "delivered",
        },
      },
    ],
    gen,
  );
  const task = c.taskId ? state.tasksById.get(c.taskId) : undefined;
  if (c.kind === "refine" || !task) {
    follow(id, () => refineReply(c, text), gen);
    return;
  }
  await runScript(id, [{ step: "state", state: "working" }], gen);
  if (!current(gen)) return;
  continueWork(c, task, "Stopped. I am starting again from your message.", gen);
}

/**
 * Risponde alla domanda di Claude: il richiedente o chi ha `plans.approve`
 * nel progetto. Una seconda risposta (anche concorrente) riceve
 * `already_answered` con chi ha risposto (`byId`). La risposta va nel
 * registro decisioni con un testo fisso, mai scritto dall'AI.
 *
 * Area 10b, una scheda di scelta della libera: risponde solo chi l'ha
 * aperta (`canAnswer`); non è una domanda `ask_user` di un lavoro, quindi
 * nel registro decisioni non entra nulla, e la risposta riprende la stessa
 * richiesta (`freeResume`, in coda come un messaggio).
 */
export async function answerQuestion(
  id: string,
  questionId: string,
  answer: { optionIndex: number | null; text: string | null },
): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("answerQuestion", gen);
  const c = conversationFor(me, id);
  const question = eventsOf(id).find((e) => e.type === "question" && e.questionId === questionId);
  if (!question || question.type !== "question") throw notFound();
  const key = `question:${id}:${questionId}`;
  if (question.answer !== null || claims.has(key)) {
    throw alreadyAnswered(question.answer?.byId ?? claims.get(key));
  }
  if (!conversationPermissions(me, c).canAnswer) throw forbidden();
  const text = answer.text?.trim() || null;
  const option = answer.optionIndex === null ? undefined : question.options[answer.optionIndex];
  if (answer.optionIndex !== null && !option) throw invalid("option");
  if (!option && !text) throw invalid("answer");

  claims.set(key, me);
  const at = now();
  const label = option?.label ?? text!;
  const answered: ScriptStep = {
    step: "patch",
    eventId: question.id,
    patch: {
      type: "question",
      answer: { optionIndex: answer.optionIndex, text, byId: me, at },
    },
  };
  try {
    // Nella libera lo stato lo cambia la ripresa, al suo turno.
    await runScript(
      id,
      c.kind === "free" ? [answered] : [answered, { step: "state", state: "working" }],
      gen,
    );
  } catch (error) {
    claims.delete(key);
    throw error;
  }
  if (!current(gen)) return;
  if (c.kind === "free") {
    const resume = question.resume;
    if (resume === undefined) return;
    // Il taglio di adesso, non quello del turno: un «Ferma» dopo la
    // risposta lascia la ripresa senza seguito (P24).
    const cut = freeCut(c.id);
    await inTurn(c.id, () => freeResume(me, c, `${resume} ${label}`, cut, gen));
    return;
  }
  if (c.projectId !== null) {
    state.decisionLog.push({
      id: newId("dec"),
      projectId: c.projectId,
      source: "ask_user",
      taskId: c.taskId,
      title: question.text,
      context: null,
      // Un template, mai un testo dell'AI: la scelta e la nota di chi risponde.
      decision:
        text && option
          ? i18n.t("claude.decisionLog.answerWithNote", { option: option.label, note: text })
          : label,
      decidedById: me,
      decidedAt: at,
      supersededById: null,
    });
  }
  const task = c.taskId ? state.tasksById.get(c.taskId) : undefined;
  // Il gate del piano è di chi ha avviato il lavoro (o dell'anticipo), non di chi risponde.
  if (task) continueWork(c, task, `Thanks: “${label}”. Continuing from there.`, gen);
}

/**
 * Approva o rifiuta il piano che aspetta (`plans.approve` nel progetto: il
 * primo dei due divieti dell'operatore). Approvato, Claude esegue; rifiutato
 * con indicazioni, lo riscrive; rifiutato senza, la sessione si chiude.
 */
export async function decidePlan(
  id: string,
  decision: "approve" | "reject",
  instructions?: string,
  planId?: string,
  // Build app: il digest del piano mostrato; il finto decide per `planId`.
  planDigest?: string,
): Promise<void> {
  void planDigest;
  const gen = storeGeneration();
  const me = await afterGate("decidePlan", gen);
  const c = conversationFor(me, id);
  if (c.kind !== "task_run" || c.projectId === null) throw invalid("kind");
  need(me, "plans.approve", c.projectId);
  const log = eventsOf(id);
  type PlanEvent = Extract<ConversationEvent, { type: "plan" }>;
  // Il piano che chi decide ha letto (`planId`): se nel frattempo un altro
  // l'ha deciso e Claude ne ha scritto un altro, la decisione NON passa sul
  // piano nuovo, che nessuno ha ancora letto — dice chi ha deciso il suo.
  if (planId !== undefined) {
    const seen = log.find((e): e is PlanEvent => e.type === "plan" && e.id === planId);
    if (!seen) throw notFound();
    const seenKey = `plan:${id}:${seen.id}`;
    if (seen.status !== "pending" || claims.has(seenKey)) {
      throw alreadyAnswered(claims.get(seenKey) ?? seen.decidedById);
    }
  }
  const plan = pendingPlan(log);
  const key = `plan:${id}:${plan?.id ?? ""}`;
  // Deciso da un altro (anche nello stesso istante): dice chi, come per una
  // domanda già risposta. Lo stesso piano sta in conversazione e in «Decide».
  if (plan && claims.has(key)) throw alreadyAnswered(claims.get(key));
  const decided = lastEvent(log, (e): e is PlanEvent => e.type === "plan");
  if (!plan && decided?.decidedById) throw alreadyAnswered(decided.decidedById);
  const perms = conversationPermissions(me, c);
  // `canRejectPlan` è il piano che aspetta e chi può deciderlo; il rifiuto
  // resta anche con l'approvazione spenta (correzione di un server).
  if (!plan || !perms.canRejectPlan) {
    // Le parole del server per una correzione (F4b): niente piano che aspetta.
    throw invalid(c.serverFix ? "not_awaiting_approval" : "status");
  }
  // Correzione di un server: server ancora del progetto e operazioni
  // dell'agente accese, ricontrollati qui (`serverFixBlock`); altrimenti
  // niente approvazione, col motivo.
  if (decision === "approve" && !perms.canDecidePlan) {
    throw invalid(serverFixBlock(c) ?? "status");
  }
  // Il piano si rivalida all'approvazione (F4b): un container passato a un
  // altro progetto, o sparito, lo rende vecchio.
  if (decision === "approve" && c.serverFix && !serverPlanStillFits(c)) {
    throw invalid("plan_stale");
  }
  const task = state.tasksById.get(c.taskId!)!;
  const note = instructions?.trim() || undefined;
  // Un piano di correzione con l'approvazione spenta (operazioni spente,
  // server tolto): rifiutarlo chiude la correzione e libera il
  // server, anche con indicazioni. Riscriverlo darebbe un piano di nuovo
  // bloccato e il server resterebbe occupato.
  const blocked = c.serverFix !== undefined && serverFixBlock(c) !== null;
  const replan = note !== undefined && !blocked;

  claims.set(key, me);
  const patch: ScriptStep = {
    step: "patch",
    eventId: plan.id,
    patch: {
      type: "plan",
      status: decision === "approve" ? "approved" : "rejected",
      decidedById: me,
      ...(note ? { instructions: note } : {}),
    },
  };
  try {
    if (decision === "approve" || replan) {
      await runScript(id, [patch, { step: "state", state: "working" }], gen);
    } else {
      await runScript(
        id,
        [
          patch,
          {
            step: "event",
            event: { type: "phase", phase: "plan", outcome: "stopped", stoppedById: me },
          },
          { step: "state", state: "finished", outcome: "stopped" },
        ],
        gen,
      );
    }
  } catch (error) {
    claims.delete(key);
    throw error;
  }
  if (!current(gen)) return;
  // Il registro si scrive con un template (la lingua di chi decide), mai con
  // un testo dell'AI; l'esito sta anche in un campo, per chi lo confronta.
  const title =
    decision === "approve"
      ? "planTitleApproved"
      : note
        ? "planTitleRejectedWith"
        : "planTitleRejected";
  state.decisionLog.push({
    id: newId("dec"),
    projectId: c.projectId,
    source: "plan_review",
    taskId: c.taskId,
    title: i18n.t(`claude.decisionLog.${title}`, { code: task.code }),
    context: null,
    decision:
      decision === "approve"
        ? i18n.t("claude.decisionLog.planApproved")
        : note
          ? i18n.t("claude.decisionLog.planRejectedWith", { instructions: note })
          : i18n.t("claude.decisionLog.planRejected"),
    decidedById: me,
    decidedAt: now(),
    supersededById: null,
    planOutcome: decision === "approve" ? "approved" : "rejected",
  });
  if (c.serverFix) {
    // I comandi del piano approvato, uno alla volta; o il piano riscritto.
    if (decision === "approve") executeServerFix(c, task, gen);
    else if (replan) replanServerFix(c, task, note, gen);
  } else if (decision === "approve") {
    follow(id, scripts.execution(task, hasRepository(task.projectId)), gen);
  } else if (note) follow(id, scripts.replanning(task, note), gen);
}

/**
 * Approva in anticipo il piano che Claude sta scrivendo (`plans.approve`):
 * arriverà già approvato e Claude proseguirà da solo. Allarga COSA si
 * approva in anticipo, mai CHI approva.
 */
export async function preApprovePlan(id: string): Promise<void> {
  const me = await gate("preApprovePlan");
  const c = conversationFor(me, id);
  // Il piano di una correzione di server non si approva in anticipo (anti-obiettivo 2).
  if (c.kind !== "task_run" || c.projectId === null || c.serverFix) throw invalid("kind");
  need(me, "plans.approve", c.projectId);
  if (!conversationPermissions(me, c).canPreApprovePlan) throw invalid("status");
  state.preApprovedPlans.set(id, me);
  notifyConversationChange(id);
}

/** Toglie l'approvazione in anticipo, finché il piano non è arrivato. */
export async function revokePlanApproval(id: string): Promise<void> {
  const me = await gate("revokePlanApproval");
  const c = conversationFor(me, id);
  if (c.kind !== "task_run" || c.projectId === null) throw invalid("kind");
  need(me, "plans.approve", c.projectId);
  if (!state.preApprovedPlans.has(id)) throw invalid("status");
  // Il piano è già arrivato (approvato in anticipo): non c'è più nulla da revocare.
  if (!conversationPermissions(me, c).canRevokePlanApproval) throw conflict();
  state.preApprovedPlans.delete(id);
  notifyConversationChange(id);
}

export type ProposalEvent = Extract<ConversationEvent, { type: "proposal" }>;
type ProposalPatch = Extract<EventPatch, { type: "proposal" }>;

/**
 * Dove sta una proposta di Claude, per le scritture che la decidono: una
 * conversazione (area 3) o una risposta di @Claude in un thread della Chat
 * (area 4, R-G1). La logica — chi conferma, scadenza, tutto o niente — è
 * una sola; il posto dice solo come si trova e come si scrive.
 */
export interface ProposalPlace {
  /** La proposta: già verificata aperta, non scaduta, di chi agisce. */
  proposal: ProposalEvent;
  /** La chiave della presa: una sola conferma, annullamento o «Modifica» salvata. */
  key: string;
  /** Scrive lo stato nuovo della proposta dall'unico punto di emissione del suo flusso. */
  patch(patch: ProposalPatch, gen: number): Promise<void>;
  /** I progetti toccati da una conferma riuscita (la conversazione li ricorda). */
  touched(projectIds: string[]): void;
  /**
   * Solo una conversazione (area 10a): la conferma segue la classe
   * (`settleInConversation`), con le righe di «Annulla». La Chat non lo ha:
   * le sue conferme restano quelle dell'area 4.
   */
  conversationId?: string;
}

/**
 * Le regole comuni a ogni proposta: solo chi l'ha chiesta, aperta, non
 * scaduta, non già presa. `expired` lo calcola il posto, a lettura.
 */
export function checkOpenProposal(
  me: string,
  proposal: ProposalEvent | undefined,
  key: string,
  expired: boolean,
): ProposalEvent {
  if (!proposal) throw notFound();
  if (proposal.requesterId !== me) throw forbidden();
  if (expired) throw new Error("expired");
  if (proposal.status !== "open" || claims.has(key)) throw invalid("status");
  return proposal;
}

/** La proposta della conversazione: solo per chi l'ha chiesta, ancora aperta e non scaduta. */
function openProposalFor(me: string, id: string, proposalId: string): ProposalPlace {
  const c = conversationFor(me, id);
  const log = eventsOf(id);
  const index = log.findIndex((e) => e.type === "proposal" && e.proposalId === proposalId);
  const found = log[index];
  const key = `proposal:${id}:${proposalId}`;
  const proposal = checkOpenProposal(
    me,
    found?.type === "proposal" ? found : undefined,
    key,
    proposalExpired(log, index),
  );
  return {
    proposal,
    key,
    patch: (patch, gen) => runScript(id, [{ step: "patch", eventId: proposal.id, patch }], gen),
    touched: (projectIds) => {
      touchProjects(c, projectIds);
    },
    conversationId: id,
  };
}

/** L'esito di una conferma: i codici degli oggetti, o perché non è stata eseguita. */
export type ProposalOutcome =
  | { status: "confirmed"; resultCodes: string[]; runConversationIds: string[] }
  | { status: "failed"; error: string }
  /** Area 10a: una scheda C senza riconferma fresca; la scheda resta aperta. */
  | { ok: false; error: "reauth_required" };

/**
 * Conferma una proposta di Claude: solo chi l'ha chiesta. Le azioni girano
 * in ordine con le mutazioni di oggi, a nome di chi conferma, e TUTTE o
 * NESSUNA: se una fallisce (permesso perso, oggetto cambiato o sparito) lo
 * stato torna com'era e la proposta diventa `failed` con il motivo. Le
 * esecuzioni (`startRun`) partono solo dopo che tutto il resto è riuscito.
 */
export async function confirmProposal(
  id: string,
  proposalId: string,
  // `edited`: la build app (chat, fetta 3) conferma coi valori di «Edit»; il
  // prototipo li esegue a mano dal dialogo (`completeEditedProposal`).
  options: { actionIndexes?: number[]; edited?: { index: number; args: Record<string, unknown> }[] } = {},
): Promise<ProposalOutcome> {
  const gen = storeGeneration();
  const me = await afterGate("confirmProposal", gen);
  return settleProposal(me, openProposalFor(me, id, proposalId), options, gen);
}

/**
 * La conferma di una proposta, ovunque stia (conversazione o Chat): l'unica
 * implementazione del «tutto o niente». `me` ha già passato il cancello
 * nella generazione `gen`.
 */
export async function settleProposal(
  me: string,
  place: ProposalPlace,
  options: { actionIndexes?: number[] },
  gen: number,
): Promise<ProposalOutcome> {
  const { proposal, key } = place;
  const chosen = selectActions(proposal.actions, options.actionIndexes);
  if (place.conversationId !== undefined) {
    return settleInConversation(me, place, place.conversationId, chosen, gen);
  }
  // Una C senza riconferma fresca non parte e non chiude la proposta, come
  // nel riquadro (review F7, I1): la Chat chiede il codice e rimanda.
  if (classOfGroup(me, chosen.actions).cls === "C" && reauthMissing(me, chosen.actions)) {
    return { ok: false, error: "reauth_required" };
  }
  claims.set(key, me);
  // Le conferme di @Claude nella Chat portano il segno «per conto di» come
  // il riquadro (maintainer, 2 nov 2026; ruling del controller (pre-flight),
  // P21). Nessuna riga in `state.claudeActions`, niente «Annulla»: le regole
  // dell'area 4 non cambiano. La Posta chiama `applyActions` da sé e resta
  // senza segno.
  const result = runAsClaude({ actionId: newId("ca"), undoOfActionId: null }, () =>
    applyActions(me, chosen.actions),
  );
  if (!result.ok) {
    const error = i18n.t(`claude.proposalFailed.${result.code}`, {
      action: chosen.actions[result.index]?.summary ?? "",
    });
    await place.patch({ type: "proposal", status: "failed", error }, gen);
    return { status: "failed", error };
  }
  place.touched(result.projectIds);
  // Le sessioni di lavoro nascono adesso, insieme al resto e prima di
  // qualunque attesa: un «Avvia» concorrente sulla stessa task trova già il
  // lavoro vivo (conflict) invece di aprirne un secondo. Partono dopo.
  const runs = result.runs.map((task) => ({ task, c: openRun(me, task) }));
  await place.patch(
    {
      type: "proposal",
      status: "confirmed",
      resultCodes: result.codes,
      ...(chosen.indexes ? { confirmedActions: chosen.indexes } : {}),
    },
    gen,
  );
  for (const run of runs) await playRun(me, run.c, run.task, gen);
  // Il lavoro delle voci del catalogo che parte a gruppo riuscito (la
  // sessione di `retryJob`, già aperta nel gruppo), come le sessioni sopra.
  for (const start of result.after) await start(gen);
  return {
    status: "confirmed",
    resultCodes: result.codes,
    runConversationIds: runs.map((run) => run.c.id),
  };
}

/**
 * La conferma di una scheda della conversazione (riquadro e destinazione
 * «Claude», area 10a, Task 5): la classe si ricalcola sulle azioni scelte;
 * una C senza riconferma fresca risponde `reauth_required` SENZA prendere
 * la scheda (resta aperta, si riconferma e si riprova). Poi il gruppo gira
 * con `executeGroup` (solo il catalogo, una riga per azione in
 * `state.claudeActions`) e la scheda confermata porta il suo `groupId`, per
 * «Annulla». Le sessioni di `startRun` partono come a mano (`launchRun`):
 * con la coda del progetto in pausa aspettano.
 */
async function settleInConversation(
  me: string,
  place: ProposalPlace,
  conversationId: string,
  chosen: { actions: ProposedAction[]; indexes: number[] | null },
  gen: number,
): Promise<ProposalOutcome> {
  if (place.proposal.undoOf !== undefined) {
    return settleUndoProposal(me, place, place.proposal.undoOf, chosen, gen);
  }
  const { cls } = classOfGroup(me, chosen.actions);
  if (cls === "C" && reauthMissing(me, chosen.actions)) {
    return { ok: false, error: "reauth_required" };
  }
  claims.set(place.key, me);
  const result = executeGroup(me, conversationId, chosen.actions, cls);
  if (!result.ok) {
    const error = i18n.t(`claude.proposalFailed.${result.code}`, {
      action: chosen.actions[result.index]?.summary ?? "",
    });
    // Il rifiuto anche in forma di dato: «Couldn't do it: … · Who?» (Task 9, I1).
    const failure = failureOf(me, chosen.actions, result);
    await place.patch({ type: "proposal", status: "failed", error, failure }, gen);
    return { status: "failed", error };
  }
  place.touched(result.projectIds);
  // Le sessioni nascono adesso, prima di ogni attesa (vedi sopra); partono dopo.
  const runs = result.runs.map((task) => ({ task, c: openRun(me, task) }));
  await place.patch(
    {
      type: "proposal",
      status: "confirmed",
      resultCodes: result.codes,
      groupId: result.groupId,
      objectCodes: result.objectCodes,
      ...(chosen.indexes ? { confirmedActions: chosen.indexes } : {}),
    },
    gen,
  );
  for (const run of runs) await launchRun(me, run.c, gen);
  for (const start of result.after) await start(gen);
  return {
    status: "confirmed",
    resultCodes: result.codes,
    runConversationIds: runs.map((run) => run.c.id),
  };
}

/**
 * La conferma della scheda di un «Annulla» (area 10a, I1 della revisione
 * finale): tutta o niente (niente «Confirm selected»), con le regole di
 * «Annulla» rilette adesso (`confirmUndoProposal`). Senza riconferma fresca
 * la scheda resta aperta, come una C. Gli avvisi escono: la scheda li ha
 * detti.
 */
async function settleUndoProposal(
  me: string,
  place: ProposalPlace,
  groupId: string,
  chosen: { actions: ProposedAction[]; indexes: number[] | null },
  gen: number,
): Promise<ProposalOutcome> {
  if (chosen.indexes !== null) throw invalid("selection");
  if (reauthMissing(me, chosen.actions)) return { ok: false, error: "reauth_required" };
  claims.set(place.key, me);
  const result = confirmUndoProposal(me, groupId);
  if (!result.ok) {
    if (result.error === "reauth_required") {
      claims.delete(place.key);
      return { ok: false, error: "reauth_required" };
    }
    const code: ExecutedFailure["code"] =
      result.error === "forbidden" || result.error === "busy" || result.error === "not_found"
        ? result.error
        : result.error === "changed_after"
          ? "conflict"
          : "invalid";
    const error = i18n.t(`claude.proposalFailed.${code}`, {
      action: chosen.actions[0]?.summary ?? "",
    });
    const failure: ExecutedFailure | undefined =
      result.error === "forbidden"
        ? {
            code,
            index: 0,
            whoAction: result.whoAction,
            projectId: result.projectId,
            projectCode: result.projectCode ?? null,
          }
        : undefined;
    await place.patch(
      { type: "proposal", status: "failed", error, ...(failure ? { failure } : {}) },
      gen,
    );
    return { status: "failed", error };
  }
  place.touched(result.projectIds);
  await place.patch({ type: "proposal", status: "confirmed", resultCodes: result.codes }, gen);
  for (const start of result.after) await start(gen);
  return { status: "confirmed", resultCodes: result.codes, runConversationIds: [] };
}

/**
 * Le azioni scelte con «Confirm selected» (tutte, senza `indexes`). Una
 * selezione vuota, fuori elenco o con un'esecuzione che parte da una task
 * NON scelta è `invalid`: prima di toccare qualunque cosa. I riferimenti
 * `taskFromAction` si rinumerano sulla selezione.
 */
function selectActions(
  actions: ProposedAction[],
  indexes: number[] | undefined,
): { actions: ProposedAction[]; indexes: number[] | null } {
  if (indexes === undefined) return { actions, indexes: null };
  const sorted = [...new Set(indexes)].sort((a, b) => a - b);
  if (sorted.length === 0 || sorted.some((i) => !Number.isInteger(i) || !actions[i])) {
    throw invalid("selection");
  }
  if (sorted.length === actions.length) return { actions, indexes: null };
  const chosen = sorted.map((i) => {
    const action = actions[i]!;
    const from = action.args.taskFromAction;
    if (typeof from !== "number") return action;
    const at = sorted.indexOf(from);
    if (at === -1) throw invalid("selection");
    return { ...action, args: { ...action.args, taskFromAction: at } };
  });
  return { actions: chosen, indexes: sorted };
}

/**
 * «Modifica» salvata: chi l'ha chiesta ha eseguito l'azione dal dialogo
 * (con la mutazione di quel dialogo, a suo nome) e la proposta si chiude
 * «Done (edited)» con i codici di ciò che è nato. I codici devono essere di
 * oggetti che vede: la proposta non può citare ciò che non esiste.
 */
export async function completeEditedProposal(
  id: string,
  proposalId: string,
  resultCodes: string[],
): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("completeEditedProposal", gen);
  await settleEditedProposal(me, openProposalFor(me, id, proposalId), resultCodes, gen);
}

/** «Done (edited)» di una proposta, ovunque stia (conversazione o Chat). */
export async function settleEditedProposal(
  me: string,
  place: ProposalPlace,
  resultCodes: string[],
  gen: number,
): Promise<void> {
  const visible = visibleProjectIds(me);
  const known = (code: string) =>
    state.tasks.some((t) => t.code === code && visible.has(t.projectId)) ||
    state.requests.some((r) => r.code === code && visible.has(r.projectId));
  if (resultCodes.length === 0 || !resultCodes.every(known)) throw invalid("resultCodes");
  claims.set(place.key, me);
  await place.patch(
    { type: "proposal", status: "confirmed", edited: true, resultCodes: [...resultCodes] },
    gen,
  );
}

/**
 * Il contesto di progetto di una libera (l'autore): decide le skill di «/».
 * Un progetto che non vede è `not_found`; `null` lo toglie.
 */
export async function setConversationContext(id: string, projectId: string | null): Promise<void> {
  const me = await gate("setConversationContext");
  const c = ownFreeConversation(me, id);
  if (c.archived) throw forbidden();
  if (projectId !== null) projectFor(me, projectId);
  c.contextProjectId = projectId;
  c.updatedAt = now();
  notifyConversationChange(id);
}

/**
 * Lotto 8, §1: il gruppo dei contesti di una libera (l'autore), come il
 * `PATCH { contexts }` del server: lo sostituisce, al più
 * {@link MAX_CONVERSATION_CONTEXTS}, senza doppioni; l'ultimo è il primario.
 * Così si toglie un chip.
 */
export async function setConversationContexts(id: string, contexts: ContextRef[]): Promise<void> {
  const me = await gate("setConversationContexts");
  const c = ownFreeConversation(me, id);
  if (c.archived) throw forbidden();
  const group = contexts.reduce<ContextRef[]>((acc, ref) => [...acc.filter((x) => !sameContext(x, ref)), ref], []);
  if (group.length > MAX_CONVERSATION_CONTEXTS) throw invalid("too_many_contexts");
  c.contexts = group;
  c.updatedAt = now();
  notifyConversationChange(id);
}

export type FailureCode =
  | "forbidden"
  | "not_found"
  | "invalid"
  | "conflict"
  | "busy"
  | "reauth_required"
  | "other";

export type Applied =
  | {
      ok: true;
      codes: string[];
      projectIds: string[];
      runs: Task[];
      /** Per azione, nell'ordine: inverso e oggetti (la riga di `state.claudeActions`); `null` fuori dal catalogo. */
      catalogRuns: (CatalogRun | null)[];
      /** Il lavoro da far partire a gruppo riuscito (la sessione di `retryJob`). */
      after: ((gen: number) => Promise<void>)[];
    }
  | { ok: false; index: number; code: FailureCode; reasons?: (BusyReason | TaskBusyReason)[] };

/**
 * Esegue le azioni di una proposta in una volta sola e senza attese (nessun
 * altro può scrivere in mezzo): prima tiene una copia di ciò che le
 * mutazioni toccano, e al primo errore la rimette. È l'unico esecutore del
 * «tutto o niente»: lo usano le proposte di Claude (conversazione e Chat,
 * `settleProposal`) e quelle della posta (`mail/proposals.ts`).
 *
 * Le azioni del catalogo di Claude (area 10a) girano con la loro voce
 * (`CLAUDE_CATALOG[fn].run`, la forma `…As` della scrittura della pagina):
 * un rifiuto in forma di dato diventa un errore col suo codice, così lo
 * stato torna com'era. Con `catalogOnly` (il riquadro) una funzione fuori
 * dal catalogo è `invalid` prima di ogni scrittura (ruling del controller
 * (pre-flight), P7); la Posta non lo passa e usa anche le sue.
 *
 * Durante il gruppo i segnali delle automazioni si trattengono: partono
 * solo a gruppo riuscito e si scartano al ripristino (P5). Il lavoro che
 * parte dopo (`after`) non si attende qui: lo chiama chi ha chiamato.
 *
 * `recordDecision` scrive nel registro il titolo e il testo che riceve, con
 * l'origine che riceve (`email` | `manual`): chi chiama li prepara — la
 * Posta da template (`withEmailWords` in `mail/proposals.ts`), mai dal
 * modello. `chooseProject` non si esegue.
 */
export function applyActions(
  me: string,
  actions: ProposedAction[],
  options: {
    catalogOnly?: boolean;
    /**
     * Il segno «per conto di» di ogni azione del catalogo (area 10a, Task 5):
     * ognuna ha il suo id, così una notifica o una voce dice quale azione
     * l'ha scritta. Chiamato DENTRO il gruppo: un id preso qui torna indietro
     * col ripristino, se il gruppo fallisce.
     */
    mark?: (index: number) => ViaClaude;
    /**
     * Le proposte della posta e del calendario (conferma e «Già fatta»): un
     * `createMilestone` col nome di un traguardo che c'è già è un SUCCESSO
     * senza traguardo nuovo, come sul server (`milestone_exists` nella
     * conferma, `mail-proposals-decide.ts` e `google-proposal.ts`); quello che
     * c'è non si tocca. Fuori dalle proposte (Claude) resta un conflitto.
     */
    existingMilestoneOk?: boolean;
  } = {},
): Applied {
  if (options.catalogOnly) {
    const outside = actions.findIndex((a) => !isCatalogFn(a.fn));
    if (outside !== -1) return { ok: false, index: outside, code: "invalid" };
  }
  const restore = snapshotForActions();
  const signals = holdAutomationSignals();
  const sources = holdProductSources();
  const catalogRuns: (CatalogRun | null)[] = [];
  const codes: string[] = [];
  const projectIds = new Set<string>();
  const runs: Task[] = [];
  const after: ((gen: number) => Promise<void>)[] = [];
  // Le richieste chiuse dalla proposta: i loro refine si chiudono solo se va tutto bene.
  const closedRequests: string[] = [];
  let index = 0;
  try {
    for (; index < actions.length; index++) {
      const { fn, args } = actions[index]!;
      if (isCatalogFn(fn)) {
        const runArgs = catalogArgs(fn, args, catalogRuns);
        const entry = CLAUDE_CATALOG[fn];
        const exec = () => {
          try {
            return entry.run(me, runArgs);
          } catch (error) {
            if (fn !== "createMilestone" || !options.existingMilestoneOk) throw error;
            if (!(error instanceof Error) || error.message !== "milestone_exists") throw error;
            return { codes: [], projectIds: [runArgs.projectId as string], inverse: null, objects: [] };
          }
        };
        const run = options.mark ? runAsClaude(options.mark(index), exec) : exec();
        catalogRuns[index] = run;
        if (fn === "startRun") {
          // Due «Avvia» sulla stessa task nello stesso gruppo: il secondo è un conflitto.
          const task = state.tasksById.get(
            run.objects[0]!.kind === "task" ? run.objects[0]!.id : "",
          );
          if (!task || runs.some((t) => t.id === task.id)) throw conflict();
          runs.push(task);
        }
        if (fn === "archiveRequest" || fn === "convertRequest")
          closedRequests.push(args.id as string);
        for (const code of run.codes) if (!codes.includes(code)) codes.push(code);
        for (const projectId of run.projectIds) projectIds.add(projectId);
        if (run.after) after.push(run.after);
        continue;
      }
      catalogRuns[index] = null;
      switch (fn) {
        case "recordDecision": {
          const projectId = args.projectId as string;
          const source = args.source;
          if (source !== "email" && source !== "manual") throw invalid("source");
          recordDecisionAs(
            me,
            projectId,
            {
              title: args.title as string,
              decision: args.decision as string,
              taskId: (args.taskId as string | undefined) ?? null,
            },
            source,
          );
          projectIds.add(projectId);
          break;
        }
        // Prendere atto di un promemoria del calendario: non crea nulla.
        case "acknowledgeReminder":
          break;
        default:
          throw invalid("fn");
      }
    }
  } catch (error) {
    restore();
    signals.discard();
    sources.discard();
    const reasons = busyReasonsOf(error);
    return { ok: false, index, code: failureCode(error), ...(reasons ? { reasons } : {}) };
  }
  signals.release();
  sources.release();
  for (const requestId of closedRequests) closeRefineOfRequest(requestId);
  return { ok: true, codes, projectIds: [...projectIds], runs, catalogRuns, after };
}

/**
 * Gli argomenti di una voce del catalogo: `startRun` può partire dalla task
 * creata da un'azione prima nello stesso gruppo (`taskFromAction`).
 */
function catalogArgs(
  fn: string,
  args: Record<string, unknown>,
  done: (CatalogRun | null)[],
): Record<string, unknown> {
  const from = args.taskFromAction;
  if (fn !== "startRun" || typeof from !== "number") return args;
  const created = done[from]?.objects.find((o) => o.kind === "task");
  if (!created || created.kind !== "task") throw invalid("taskFromAction");
  return { taskId: created.id };
}

/**
 * Fotografa ciò che le azioni di un gruppo possono toccare e restituisce
 * come rimetterlo. Gli accessi tornano sullo STESSO oggetto
 * (`writeAccess`): `accessState()` resta quello di prima. Il registro e le
 * conversazioni perdono solo ciò che è nato nel gruppo (le voci del
 * registro sono congelate; una conversazione viva fuori dal gruppo resta
 * l'oggetto che il suo stream sta scrivendo).
 */
function snapshotForActions(): () => void {
  // Ciò che le `…As` del catalogo e le azioni della Posta scrivono, voce per
  // voce: task, attività, sistemazioni e decisioni (task, commenti,
  // pianificazione, eliminazione); avvisi e il loro ordine (`alertSeq`);
  // richieste e la conversazione di Support da cui nascono; registro
  // decisioni e traguardi; progetti, impostazioni ed esecuzioni chiuse
  // dall'archiviazione; iscrizioni; task eliminate; istanza e app Google; la
  // cronologia minima di richieste e traguardi (`objectWrites`, Task 5).
  const snapshot = structuredClone({
    objectWrites: state.objectWrites,
    tasks: state.tasks,
    activity: state.activity,
    arrangements: state.arrangements,
    decisions: state.decisions,
    notifications: state.notifications,
    alertSeq: state.alertSeq,
    requests: state.requests,
    supportConversations: state.supportConversations,
    decisionLog: state.decisionLog,
    milestones: state.milestones,
    counter: state.counter,
    projects: state.projects,
    projectSettings: state.projectSettings,
    automationRuns: state.automationRuns,
    alertSubscriptions: state.alertSubscriptions,
    deletedTasks: state.deletedTasks,
    instance: state.instance,
    googleWorkspaces: state.googleWorkspaces,
    // 11b (Task 8): le voci della doc di prodotto (prima versione, bozza,
    // aggiornamento) scrivono pagine, revisioni, segni, domande e fonti
    // viste; senza, un gruppo fallito le lascerebbe, con gli id di
    // `counter` rimessi e quindi riusati. Costo accettato nel prototipo: una
    // copia di pagine, revisioni e commenti a ogni gruppo, che cresce con la
    // storia della doc (Minor 5 della review del Task 8).
    productPages: state.productPages,
    productRevisions: state.productRevisions,
    productMarks: state.productMarks,
    productPending: state.productPending,
    productSourcesSeen: state.productSourcesSeen,
    productFirstVersions: state.productFirstVersions,
    productFollows: state.productFollows,
    productComments: state.productComments,
    productBlockIds: state.productBlockIds,
  });
  const access = structuredClone(accessState());
  // Una prima versione che sta scrivendo è anche l'oggetto del suo copione
  // (`play` in `firstVersion.ts`): al ripristino torna LO STESSO oggetto, coi
  // valori di prima, così il copione continua. Solo una nata nel gruppo
  // fallito sparisce (e il suo copione si ferma). Fix round 1 del Task 8.
  const liveFirstVersions = [...state.productFirstVersions];
  const changelog = state.changelog.length;
  const conversations = new Set(state.conversations.map((c) => c.id));
  return () => {
    for (const c of state.conversations) {
      if (!conversations.has(c.id)) state.conversationEvents.delete(c.id);
    }
    state.conversations = state.conversations.filter((c) => conversations.has(c.id));
    state.changelog.length = changelog;
    Object.assign(state, snapshot);
    state.productFirstVersions = state.productFirstVersions.map((saved) => {
      const live = liveFirstVersions.find((fv) => fv.groupId === saved.groupId);
      return live ? Object.assign(live, saved) : saved;
    });
    reindex();
    // Dopo i progetti: l'allineamento di `memberIds` parte dal valore rimesso.
    writeAccess((a) => Object.assign(a, access));
  };
}

/** Un rifiuto in forma di dato del catalogo, come errore: `busy` porta le sue ragioni. */
function busyReasonsOf(error: unknown): (BusyReason | TaskBusyReason)[] | null {
  const reasons = (error as { reasons?: unknown } | null)?.reasons;
  return Array.isArray(reasons) ? (reasons as (BusyReason | TaskBusyReason)[]) : null;
}

function failureCode(error: unknown): FailureCode {
  const message = error instanceof Error ? error.message : "";
  // Sviluppo prodotti, fetta 2 (review della #220, D6): come il catalogo del server.
  if (message === "blocked_by_open") return "conflict";
  if (message === "start_after_due" || message === "link_cycle" || message === "second_parent") return "invalid";
  // Un nome di traguardo già usato: il catalogo del server lo rifiuta come `conflict`.
  if (message === "milestone_exists") return "conflict";
  if (
    message === "forbidden" ||
    message === "not_found" ||
    message === "conflict" ||
    message === "busy" ||
    message === "reauth_required"
  )
    return message;
  return message.startsWith("invalid") ? "invalid" : "other";
}

/** Annulla una proposta (solo chi l'ha chiesta): resta leggibile come annullata. */
export async function cancelProposal(id: string, proposalId: string): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("cancelProposal", gen);
  await settleCancelledProposal(me, openProposalFor(me, id, proposalId), gen);
}

/** Lo stato in cui chiudere un evento del riquadro (`draft`, `pageAction`). */
export type PageEventStatus = "placed" | "waiting" | "done" | "undone" | "changed_after" | "failed";

// Da quale stato si va dove (area 10b, Task 9): un'azione della pagina si
// esegue (`done`) o no (`failed`), poi si annulla o è stata cambiata dopo; una
// bozza va nel campo (`placed`) o aspetta la pagina (`waiting`), poi lo stesso.
// Un evento chiuso non si riapre. Le mosse stanno in `@stubwise/shared`
// (`CLAUDE_PAGE_OUTCOME_MOVES`, lotto 7, §1), le stesse che il server applica
// all'esito salvato; un evento `draft` è l'azione `fillField`.

/**
 * Chiude un evento `draft` o `pageAction` del riquadro: solo chi ha aperto
 * la conversazione, solo un evento `pending`/`placed`/`waiting`/`done`.
 * Nessun'altra scrittura: ciò che cambia la pagina lo fa il riquadro.
 */
export async function settlePageEvent(
  conversationId: string,
  eventId: string,
  /**
   * `not_run` (lotto 7, §1, decisione 1.b): un'azione che non è partita
   * (vecchia, o letta dalla storia nella build app). Qui è `failed` come
   * sempre; la build app la tiene solo in locale e non la dice al server.
   */
  settled: PageEventStatus | "not_run",
): Promise<void> {
  const status: PageEventStatus = settled === "not_run" ? "failed" : settled;
  const gen = storeGeneration();
  const me = await afterGate("settlePageEvent", gen);
  const c = conversationFor(me, conversationId);
  // Il «vedi come»: un altro lettore di una pubblica la vede chiusa, mai la esegue.
  if (c.ownerId !== me) throw forbidden();
  const event = eventsOf(conversationId).find((e) => e.id === eventId);
  if (!event || (event.type !== "pageAction" && event.type !== "draft")) throw notFound();
  const fn = event.type === "draft" ? "fillField" : "pageAction";
  const from = event.status === "pending" ? null : event.status;
  if (!claudePageOutcomeMoveAllowed(fn, from, status)) throw invalid("status");
  await runScript(
    conversationId,
    [{ step: "patch", eventId, patch: { type: event.type, status } as EventPatch }],
    gen,
  );
}

/** Annulla una proposta, ovunque stia (conversazione o Chat). */
export async function settleCancelledProposal(
  me: string,
  place: ProposalPlace,
  gen: number,
): Promise<void> {
  claims.set(place.key, me);
  await place.patch({ type: "proposal", status: "cancelled" }, gen);
}

/**
 * «Modifica» (solo chi l'ha chiesta): gli argomenti dell'azione, per aprire
 * il dialogo della stessa azione precompilato. Non cambia la proposta: il
 * dialogo salva con la sua mutazione.
 */
export async function editProposal(
  id: string,
  proposalId: string,
  actionIndex = 0,
): Promise<{ fn: ProposedAction["fn"]; args: Record<string, unknown> }> {
  const me = await gate("editProposal");
  return proposalActionArgs(openProposalFor(me, id, proposalId).proposal, actionIndex);
}

/** Gli argomenti di un'azione della proposta, per il dialogo di «Modifica». */
export function proposalActionArgs(
  proposal: ProposalEvent,
  actionIndex: number,
): { fn: ProposedAction["fn"]; args: Record<string, unknown> } {
  const action = proposal.actions[actionIndex];
  if (!action) throw notFound();
  return { fn: action.fn, args: copy(action.args) };
}

/**
 * Se Claude, in questa conversazione, ha letto contenuti privati di chi
 * chiede (area 10, review di F1, come il server): la posta o l'email nuova
 * (il chip `mail`), una bozza di email (`mailBody`), un'automazione generale
 * (il chip di una senza progetto). Si deriva dagli eventi a lettura. Calendario,
 * canali privati e DM la libera del prototipo non li legge.
 */
function readsPrivateContent(conversationId: string): boolean {
  return eventsOf(conversationId).some((e) => {
    if (e.type === "draft") return e.field?.kind === "mailBody";
    if (e.type !== "user" || !e.context) return false;
    if (e.context.kind === "mail") return true;
    if (e.context.kind === "automation") {
      const automationId = e.context.automationId;
      return state.automations.find((a) => a.id === automationId)?.projectId === null;
    }
    return false;
  });
}

/**
 * Rende pubblica o privata una conversazione libera (l'autore). Pubblica
 * chiede prima di confermare i progetti che Claude ha letto o toccato:
 * senza `confirmedProjectIds` uguale all'elenco di adesso risponde
 * `needs_confirmation` con l'elenco, e non cambia nulla.
 */
export async function setVisibility(
  id: string,
  visibility: "public" | "private",
  options: { confirmedProjectIds?: string[] } = {},
): Promise<SetVisibilityResult> {
  const me = await gate("setVisibility");
  const c = ownFreeConversation(me, id);
  if (visibility === "private") {
    c.visibility = "private";
    c.publishedAt = null;
    c.publishedById = null;
    c.privateFromIndex = null;
    c.publishedProjectIds = [];
  } else {
    // Area 10 (review di F1, 46): ciò che Claude ha letto di privato resta di
    // chi l'ha chiesto, quindi la conversazione non si pubblica più.
    if (readsPrivateContent(id)) return { status: "private_content" };
    // Il gruppo dei contesti conta anche se è cresciuto senza un turno (il chip del riquadro).
    touchProjects(c, contextProjectIds(me, c));
    const touched = [...new Set(c.touchedProjectIds)].sort().join();
    const confirmed = [...new Set(options.confirmedProjectIds ?? [])].sort().join();
    if (options.confirmedProjectIds === undefined || touched !== confirmed) {
      return {
        status: "needs_confirmation",
        touchedProjects: c.touchedProjectIds.flatMap((pid) => {
          const p = state.projectsById.get(pid);
          return p ? [{ id: p.id, code: p.code, name: p.name }] : [];
        }),
      };
    }
    // Riconfermare l'elenco rende pubblico anche il seguito che era privato.
    if (c.visibility !== "public" || c.privateFromIndex === null) c.publishedAt = now();
    const heldFrom = c.visibility === "public" ? c.privateFromIndex : null;
    c.visibility = "public";
    c.publishedById = me;
    c.privateFromIndex = null;
    c.publishedProjectIds = [...c.touchedProjectIds];
    // Chi sta già guardando riceve il seguito che era privato, senza
    // doversi iscrivere di nuovo.
    if (heldFrom !== null) releaseHeld(id, heldFrom);
  }
  notifyConversationChange(id);
  return { status: "done", conversation: copy(c) };
}

/**
 * Continua una conversazione pubblica di un altro: nasce una conversazione
 * privata di chi scrive, che parte da quella (`continuesFromId`). L'originale
 * non cambia; da qui Claude legge e propone come il nuovo autore.
 */
export async function continueConversation(publicId: string): Promise<Conversation> {
  const me = await gate("continueConversation");
  const origin = conversationFor(me, publicId);
  if (!conversationPermissions(me, origin).canContinue) throw invalid("not_public");
  const context =
    origin.contextProjectId !== null && visibleProjectIds(me).has(origin.contextProjectId)
      ? origin.contextProjectId
      : null;
  return copy(
    newConversation(me, {
      kind: "free",
      title: origin.title,
      contextProjectId: context,
      continuesFromId: origin.id,
    }),
  );
}

export async function renameConversation(id: string, title: string): Promise<Conversation> {
  const me = await gate("renameConversation");
  const c = ownFreeConversation(me, id);
  if (!title.trim()) throw invalid("title");
  c.title = title.trim();
  notifyConversationChange(id);
  return copy(c);
}

export async function archiveConversation(id: string, archived = true): Promise<Conversation> {
  const me = await gate("archiveConversation");
  const c = ownFreeConversation(me, id);
  c.archived = archived;
  notifyConversationChange(id);
  return copy(c);
}

export async function deleteConversation(id: string): Promise<void> {
  const me = await gate("deleteConversation");
  ownFreeConversation(me, id);
  interruptScripts(id);
  state.conversations = state.conversations.filter((c) => c.id !== id);
  state.conversationEvents.delete(id);
  notifyConversationChange(id);
}

// --- sessioni di lavoro -------------------------------------------------------

/**
 * Controlla che Claude possa partire sulla task (`runs.start`): aperta, e
 * senza un lavoro già vivo (anche fra quelli della stessa proposta). Non scrive.
 */
/**
 * I controlli di «Avvia» su una task che `me` vede, senza aprire niente: il
 * catalogo di Claude (area 10a) la usa per `startRun`, la cui sessione
 * nasce a gruppo riuscito (`settleProposal`).
 */
export function prepareRunAs(me: string, taskId: string): Task {
  const task = taskFor(me, taskId);
  prepareRun(me, task);
  return task;
}

function prepareRun(me: string, task: Task, pending: Task[] = []): void {
  need(me, "runs.start", task.projectId);
  if (familyOf(task) === "closed") throw invalid("status");
  // Sviluppo prodotti, fetta 2 (review della #220, D2): niente lavoro su una task bloccata, come `startRun` del server.
  if (openBlockerOf(task.id, state.tasks, (t) => familyOf(t))) throw refusal("blocked_by_open");
  const live = latestRunOf(task.id);
  if ((live && live.state !== "finished") || pending.some((t) => t.id === task.id)) {
    throw conflict();
  }
}

// --- i blocchi d'istanza (area 9b, Task 6) -------------------------------------

/**
 * Il blocco d'istanza di un avvio di Claude nel progetto: col budget del
 * mese esaurito l'avvio è rifiutato (`monthly_budget`), prima di ogni
 * scrittura, a chi non ha `plans.approve` nel progetto (D-7.1, chi ce l'ha
 * lo scavalca: `manualStartBlockFor`); con la coda in pausa la sessione nasce
 * in attesa (`startOrHold`). `null`: parte subito.
 */
export function aiStartBlock(me: string, projectId: string): AiBlock | null {
  const block = manualStartBlockFor(me, projectId);
  if (block?.reason === "monthly_budget") throw invalid("monthly_budget");
  return block;
}

/**
 * Con chi, con quale modello e con quali skill parte una sessione nuova,
 * scritti alla nascita (area 9c): l'account di `pickProvider` del progetto
 * (`null` se non ce n'è: parte lo stesso, ruling 11), l'account esclusivo
 * del progetto se c'è (`requiredProvider`: dice perché manca l'account, P16),
 * il modello dell'operazione adesso (Models) e le skill di `skillsForRun`.
 * Un cambio successivo nelle impostazioni non le riscrive.
 */
export function runIdentity(
  operation: AiOperation,
  projectId: string | null,
): Pick<Conversation, "provider" | "model" | "skills" | "requiredProvider"> {
  return {
    provider: pickProvider(projectId),
    model: modelIdFor(operation),
    skills: projectId
      ? skillsForRun(projectId).map(({ plugin, skill }) => ({ plugin, skill }))
      : [],
    requiredProvider: requiredProviderOf(projectId),
  };
}

/**
 * Fa partire la sessione `c` adesso o, con la coda in pausa (`block`), la
 * lascia in attesa senza eventi: alla ripresa `holdJob` la fa partire una
 * volta sola, nell'ordine d'arrivo, e solo se è ancora in attesa — Stop la
 * toglie dalla fila (ruling 14). Il lavoro vivo c'è già: un secondo avvio è
 * un conflitto.
 */
export async function startOrHold(
  me: string,
  c: Conversation,
  kind: Exclude<JobKind, "automation" | "nightly">,
  block: AiBlock | null,
  gen: number,
  go: () => Promise<void>,
): Promise<void> {
  if (!block) return go();
  c.waiting = { ...block };
  c.queued = { resumedById: null, resumedAt: null };
  // La task dice che Claude aspetta, non che lavora (rail, elenchi, polso).
  const task = c.kind === "task_run" && c.taskId ? state.tasksById.get(c.taskId) : undefined;
  if (task) task.claude = "waiting";
  notifyConversationChange(c.id);
  // Il binario e il polso dicono che Claude aspetta (area 9b).
  notifyInstanceChange();
  holdJob({
    projectId: c.projectId!,
    kind,
    taskId: c.taskId,
    conversationId: c.id,
    automationRunId: null,
    starterId: me,
    block,
    start: async (releasedBy) => {
      if (!current(gen)) throw new Error("reset");
      // Solo se è ancora in attesa (ruling 14): fermata, chiusa o eliminata non parte.
      if (!c.waiting || c.state === "finished" || !state.conversations.includes(c)) return;
      c.waiting = null;
      c.queued = { resumedById: releasedBy, resumedAt: now() };
      notifyConversationChange(c.id);
      notifyInstanceChange();
      await go();
    },
  });
}

/**
 * Apre la sessione di lavoro di una task, senza attese: da qui la task ha un
 * lavoro vivo, e un secondo «Avvia» è un conflitto (`prepareRun`).
 */
function openRun(me: string, task: Task, operation: AiOperation = "fix_plan"): Conversation {
  const c = newConversation(me, {
    kind: "task_run",
    ...runIdentity(operation, task.projectId),
    title: task.title,
    projectId: task.projectId,
    taskId: task.id,
    state: "working",
    // Una sessione nata sulla task è una scrittura «dopo» per «Annulla» (P4).
    seq: nextSeq(),
  });
  task.claude = "working";
  return c;
}

/**
 * Fa partire la sessione aperta: la fase del piano (che la scrittura
 * aspetta), poi in coda Claude legge e scrive il piano. Il gate si decide
 * quando il piano arriva: chi ha avviato senza `plans.approve` aspetta
 * l'approvazione, salvo un'approvazione in anticipo.
 */
async function playRun(
  me: string,
  c: Conversation,
  task: Task,
  gen: number,
  instructions?: string,
): Promise<void> {
  await runScript(c.id, scripts.runOpening("plan", me, instructions), gen);
  const software = hasRepository(task.projectId);
  follow(c.id, scripts.planReading(task, software), gen, () =>
    follow(c.id, scripts.planGate(task, planGateFor(c, task), software), gen),
  );
}

/** «Avvia»: Claude parte sulla task (`runs.start`). Restituisce la sessione. */
export async function startRun(taskId: string): Promise<Conversation> {
  const gen = storeGeneration();
  const me = await afterGate("startRun", gen);
  return copy(await startRunAs(me, taskFor(me, taskId), gen));
}

/**
 * Il percorso normale di «Avvia» per chi ha già passato il cancello nella
 * generazione `gen` (anche «Fai sistemare a Claude», area 8a): stessi
 * controlli, stesso gate del piano per chi non ha `plans.approve`.
 */
export async function startRunAs(me: string, task: Task, gen: number): Promise<Conversation> {
  const c = openRunAs(me, task);
  await launchRun(me, c, gen);
  return c;
}

/**
 * La prima metà di «Avvia», senza attese: gli stessi controlli e la sessione
 * aperta, che non parte finché non la passa a `launchRun` (il Retry dello
 * Stato dell'istanza, area 10a: il catalogo di Claude la fa partire a gruppo
 * riuscito). Col budget esaurito è rifiutata prima di aprire.
 */
export function openRunAs(me: string, task: Task): Conversation {
  prepareRun(me, task);
  aiStartBlock(me, task.projectId);
  return openRun(me, task);
}

/**
 * Fa partire una sessione aperta da `openRunAs`: con la coda in pausa
 * aspetta (area 9b), altrimenti la fase del piano. Il blocco si legge
 * adesso; subito dopo `openRunAs` è lo stesso che leggeva l'apertura.
 */
export async function launchRun(me: string, c: Conversation, gen: number): Promise<void> {
  const task = state.tasksById.get(c.taskId!)!;
  // D-7.1: lo stesso blocco dell'avvio (chi ha `plans.approve` scavalca il budget).
  const block = manualStartBlockFor(me, task.projectId);
  await startOrHold(me, c, "task_run", block, gen, () => playRun(me, c, task, gen));
}

/**
 * «Rilancia con indicazioni» (`runs.start`): un lavoro nuovo che parte dalle
 * indicazioni. Un lavoro in pausa si chiude come fermato; uno al lavoro o in
 * attesa è un conflitto.
 */
export async function relaunchWithInstructions(
  taskId: string,
  instructions: string,
): Promise<Conversation> {
  const gen = storeGeneration();
  const me = await afterGate("relaunchWithInstructions", gen);
  const task = taskFor(me, taskId);
  need(me, "runs.start", task.projectId);
  if (!instructions.trim()) throw invalid("instructions");
  if (familyOf(task) === "closed") throw invalid("status");
  const previous = latestRunOf(task.id);
  if (previous && previous.state !== "finished" && previous.state !== "paused") throw conflict();
  // La PR è già mergiata: il lavoro è chiuso, non si rilancia (`runPreconditions`).
  if (!runPreconditions(task).relaunch) throw invalid("status");
  aiStartBlock(me, task.projectId);
  if (previous?.state === "paused") {
    // Una correzione ripresa che aspettava la coda non riparte più (area 9b).
    if (previous.waiting) {
      dropHeld(previous.id);
      previous.waiting = null;
    }
    // Finché la pausa non si chiude, un «Avvia» concorrente la trova viva (conflict).
    interruptScripts(previous.id, i18n.t("claude.conversation.delivery.stoppedBeforeTurn"));
    await runScript(previous.id, [{ step: "state", state: "finished", outcome: "stopped" }], gen);
    if (!current(gen)) throw new Error("reset");
    // Nell'attesa un'altra scrittura può aver già aperto il lavoro nuovo.
    const live = latestRunOf(task.id);
    if (live && live.state !== "finished") throw conflict();
  }
  // Riletto dopo l'attesa: il budget può essere finito nel frattempo.
  const block = aiStartBlock(me, task.projectId);
  const c = openRun(me, task);
  await startOrHold(me, c, "task_run", block, gen, () =>
    playRun(me, c, task, gen, instructions.trim()),
  );
  return copy(c);
}

/**
 * «Annulla il lavoro» (`runs.start`, decisione del maintainer del 10 nov
 * 2026): chiude l'ultimo lavoro della task come fermato. PARCHEGGIATO —
 * fermo, in pausa, in attesa di una risposta o dell'approvazione, in coda —
 * si chiude subito (`cancelled`); AL LAVORO, come sul server vero (3b.1-bis),
 * la richiesta parte e Claude si ferma da sé (`requested`: qui il copione si
 * chiude come lo chiuderebbe il worker). Senza lavoro vivo non c'è niente da
 * annullare (`nothing_to_cancel`). Le PR non si toccano.
 */
export async function cancelRun(taskId: string): Promise<"cancelled" | "requested"> {
  const gen = storeGeneration();
  const me = await afterGate("cancelRun", gen);
  const task = taskFor(me, taskId);
  need(me, "runs.start", task.projectId);
  const run = latestRunOf(task.id);
  if (!run || run.state === "finished") throw Object.assign(new Error("nothing_to_cancel"), { code: "nothing_to_cancel" });
  const requested = run.state === "working" && !run.waiting;
  if (run.waiting) {
    dropHeld(run.id);
    run.waiting = null;
  }
  interruptScripts(run.id, i18n.t("claude.conversation.delivery.stoppedBeforeTurn"));
  await runScript(run.id, [{ step: "state", state: "finished", outcome: "stopped" }], gen);
  return requested ? "requested" : "cancelled";
}

/**
 * «Riprendi la correzione» (`corrections.request`): la sessione in pausa
 * nella fase di correzione riparte e finisce la correzione.
 */
export async function resumeCorrection(taskId: string): Promise<Conversation> {
  const gen = storeGeneration();
  const me = await afterGate("resumeCorrection", gen);
  const task = taskFor(me, taskId);
  need(me, "corrections.request", task.projectId);
  const run = latestRunOf(task.id);
  if (!run || run.state !== "paused" || currentPhase(eventsOf(run.id)) !== "correction") {
    throw invalid("status");
  }
  // Già ripresa, in attesa della coda (area 9b): riparte una volta sola.
  if (run.waiting) throw conflict();
  // Ruling 13: col budget esaurito è rifiutata, con la coda in pausa aspetta.
  const block = aiStartBlock(me, task.projectId);
  // La correzione ripresa è la stessa: stessa PR.
  const pr =
    eventsOf(run.id)
      .filter((e) => e.type === "phase" && e.phase === "correction")
      .map((e) => (e.type === "phase" ? e.pr : undefined))
      .filter(Boolean)
      .at(-1) ?? null;
  await startOrHold(me, run, "correction", block, gen, async () => {
    await runScript(
      run.id,
      [
        {
          step: "event",
          event: {
            type: "phase",
            phase: "correction",
            outcome: null,
            ...(pr ? { pr: { ...pr } } : {}),
          },
        },
        { step: "state", state: "working" },
      ],
      gen,
    );
    follow(
      run.id,
      [
        { step: "say", text: "Resuming the correction where it stopped." },
        ...scripts.correction(task, pr),
      ],
      gen,
    );
  });
  return copy(run);
}

/**
 * «Chiedi modifiche» (`corrections.request`) su una PR aperta da Claude: una
 * correzione nuova, con la richiesta come primo messaggio. Senza una PR è
 * `invalid`; con un lavoro vivo sulla task è un conflitto; al tetto delle
 * correzioni (R-K2) è `needs_maintainer` per chi non ha `plans.approve`.
 */
export async function requestChanges(taskId: string, text: string): Promise<Conversation> {
  const gen = storeGeneration();
  const me = await afterGate("requestChanges", gen);
  const task = taskFor(me, taskId);
  need(me, "corrections.request", task.projectId);
  if (!text.trim()) throw invalid("text");
  if (!hasOpenPr(task)) throw invalid("no_pr");
  const live = latestRunOf(task.id);
  if (live && live.state !== "finished") throw conflict();
  const pr = latestOpenPrOf(task) ?? undefined;
  // Lo stesso tetto del pannello dei Rilasci (R-K2): oltre, solo plans.approve.
  if (pr && overStubwiseCap(me, task, pr)) throw new Error("needs_maintainer");
  return copy(await requestChangesAs(me, task, text, gen, pr));
}

/**
 * Il corpo di «Chiedi modifiche», a controlli già fatti: una sessione di
 * correzione sulla PR `pr` della task. Lo usa anche il pannello di una PR di
 * Stubwise nella sezione Rilasci (area 8a, `requestPrCorrection`), che
 * sceglie la PR e applica il tetto (R-K2).
 */
export async function requestChangesAs(
  me: string,
  task: Task,
  text: string,
  gen: number,
  pr: PrRef | undefined,
): Promise<Conversation> {
  // Area 9b: col budget esaurito è rifiutata, con la coda in pausa aspetta.
  const block = aiStartBlock(me, task.projectId);
  // Una correzione parte già in esecuzione: il suo modello è quello di `fix_execute`.
  const c = openRun(me, task, "fix_execute");
  // La correzione è di una PR: quella scelta dal chiamante (da «Chiedi
  // modifiche» sulla task, la più recente ancora aperta).
  await startOrHold(me, c, "correction", block, gen, async () => {
    await runScript(c.id, scripts.runOpening("correction", me, text.trim(), pr), gen);
    follow(c.id, scripts.correction(task, pr), gen);
  });
  return c;
}

/**
 * «Rifinisci con Claude» (`backlog.edit`): apre la conversazione di refine
 * della richiesta (o restituisce quella già aperta) e porta la richiesta in
 * rifinitura.
 */
export async function startRefineConversation(requestId: string): Promise<Conversation> {
  const gen = storeGeneration();
  const me = await afterGate("startRefineConversation", gen);
  const request = requestFor(me, requestId);
  need(me, "backlog.edit", request.projectId);
  const open = state.conversations.find(
    (c) => c.kind === "refine" && c.requestId === request.id && c.state !== "finished",
  );
  if (open) return copy(open);
  if (!["new", "ready", "refining"].includes(request.status) || request.mergedIntoId !== null) {
    throw invalid("status");
  }
  request.status = "refining";
  const c = newConversation(me, {
    kind: "refine",
    title: request.title,
    projectId: request.projectId,
    requestId: request.id,
    state: "working",
  });
  await runScript(c.id, scripts.refineOpening(request.code, request.title), gen);
  return copy(c);
}

/** «Chiudi la sessione» di refine (`backlog.edit`): la richiesta è pronta. */
export async function closeRefine(id: string): Promise<void> {
  const gen = storeGeneration();
  const me = await afterGate("closeRefine", gen);
  const c = conversationFor(me, id);
  if (c.kind !== "refine" || c.projectId === null) throw invalid("kind");
  need(me, "backlog.edit", c.projectId);
  if (!conversationPermissions(me, c).canClose) throw invalid("status");
  // Un messaggio ancora in attesa non lo legge più nessuno: resta, non consegnato.
  interruptScripts(id, i18n.t("claude.conversation.delivery.closedBeforeTurn"));
  await runScript(
    id,
    [
      { step: "finish_action" },
      { step: "event", event: { type: "phase", phase: "refine", outcome: "ok", closedById: me } },
      { step: "state", state: "finished", outcome: "ok" },
    ],
    gen,
  );
  if (!current(gen)) return;
  const request = state.requests.find((r) => r.id === c.requestId);
  if (request?.status === "refining") request.status = "ready";
}

/**
 * Una richiesta trasformata, archiviata o fusa chiude il suo refine vivo
 * (`item_closed`, come il server): Claude smette, il flusso dice perché, e
 * la richiesta tiene ciò che era stato scritto. Lo stato passa subito a
 * concluso (nessuno scrive più nel frattempo); la riga arriva dallo stream.
 */
function closeRefineOfRequest(requestId: string): void {
  const c = state.conversations.find(
    (x) => x.kind === "refine" && x.requestId === requestId && x.state !== "finished",
  );
  if (!c) return;
  interruptScripts(c.id, i18n.t("claude.conversation.delivery.closedBeforeTurn"));
  c.state = "finished";
  c.outcome = "ok";
  void runScript(c.id, [
    { step: "finish_action", outcome: "failed", result: "Stopped" },
    {
      step: "event",
      event: { type: "phase", phase: "refine", outcome: "ok", reason: "item_closed" },
    },
    { step: "state", state: "finished", outcome: "ok" },
  ]).catch(() => undefined);
}

// --- rassegna del giorno per persona -----------------------------------------

/**
 * «Generate report» / «Retry»: (ri)genera il report giornaliero di un
 * progetto per un giorno, con lo stesso permesso del web (`settings.manage`).
 * Nel prototipo la sintesi mette in fila i riassunti generati dei commit del
 * giorno; un report fallito si sostituisce, mai uno del futuro. Rigenerato,
 * comprende tutti i commit del giorno fino all'ultimo (l'avviso dei commit
 * nuovi sparisce).
 */
export async function generateDailyReport(projectId: string, date: string): Promise<DailyReport> {
  const me = await gate("generateDailyReport");
  projectFor(me, projectId);
  need(me, "settings.manage");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > TODAY) throw invalid("date");
  const commits = COMMITS.filter((c) => c.projectId === projectId && c.at.slice(0, 10) === date);
  const summaries = commits.map((c) => c.aiSummary);
  const report: DailyReport = {
    id: `rep-${projectId}-${date}`,
    projectId,
    date,
    summary: summaries.length > 0 ? summaries.join(" ") : i18n.t("projects.people.report.quiet"),
    generatedAt: commits.reduce((max, c) => (c.at > max ? c.at : max), `${date}T00:00:00Z`),
  };
  state.dailyReports = state.dailyReports.filter(
    (r) => !(r.projectId === projectId && r.date === date),
  );
  state.dailyReports.push(report);
  return copy(report);
}

/**
 * «Link a person»: collega un autore git non collegato a una persona; da lì i
 * suoi commit passano sotto di lei. Lo stesso permesso del web (`users.manage`).
 * La scrittura è quella della pagina della persona (`linkIdentityAs`, area
 * 9a): un solo collegamento, con la sua voce nel registro.
 */
export async function linkCommitAuthor(
  authorName: string,
  personId: string,
  // La build app collega l'email dell'autore (area 3, 3e.2); il finto per nome.
  authorEmail?: string | null,
): Promise<LinkCommitAuthorResult> {
  void authorEmail;
  const me = await gate("linkCommitAuthor");
  need(me, "users.manage");
  const unlinked = COMMITS.some((c) => c.authorId === null && c.authorName === authorName);
  if (!unlinked || state.commitAuthorLinks.has(authorName)) throw notFound();
  const person = PEOPLE.find((p) => p.id === personId);
  if (!person || person.isClaude) throw notFound();
  linkIdentityAs(me, personId, authorName);
  return { ok: true };
}

/**
 * L'esito di «Link a person». Sul server vero la rotta vuole la riconferma
 * (`reauth_required`, la gestisce `useReauth`) e un'email già collegata a
 * qualcuno è `taken`; ogni altro errore si lancia.
 */
export type LinkCommitAuthorResult = { ok: true } | { ok: false; error: "reauth_required" | "taken" };
