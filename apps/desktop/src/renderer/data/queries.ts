import { revealAddress } from "./revealedAddress";
import { withoutPlaceholders } from "../domain/automations/placeholders";
import {
  keepPreviousData,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { placeEvent, settleSaved } from "./calendarCache";
import type { RecentResult } from "./searchHistoryModel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { subscribeAccess } from "@backend/runtime";
import * as api from "@backend/api";
import { isAppBuild } from "./build";
import { automationAvailability, featureIntegrated } from "./integration";
import { useDebounced } from "../lib/useDebounced";
import type { ChangeFilter } from "./changelog/types";
import type { MailDraftRequest } from "../domain/claude/intents/mailDraft";
import { resolveHome } from "../domain/home";
import { MIN_QUERY } from "../pages/chat/search";
import type {
  AppNotification,
  ConnectGoogleOptions,
  Attachment,
  ChannelMessagesPage,
  ContextRef,
  AutomationFlow,
  AutomationMeta,
  AutomationRef,
  AutomationRunRow,
  ClientProjectLink,
  FieldType,
  CalendarEventInput,
  CalendarEventPatch,
  CalendarEventView,
  CalendarScope,
  CalendarSeriesPatch,
  ChannelPatch,
  ChatEventKind,
  ChatMessageInput,
  ChatMessageView,
  ChatSearchFilters,
  CitationRef,
  NewChannelInput,
  NewTaskInput,
  NotifyLevel,
  ConversationEvent,
  ConversationFilter,
  DayArrangement,
  DecisionDraft,
  DepartmentHome,
  DocGeneration,
  DocsQuestion,
  DriveFileRow,
  DriveFilters,
  DriveOpen,
  DriveSearchScope,
  DriveUploadInput,
  DriveUploadOptions,
  GraphActionKind,
  GraphState,
  ManualPageInput,
  FilterCriteria,
  HomeBlockRef,
  MailboxView,
  MailDraft,
  MailProposalFilters,
  MailThreadFilters,
  MailThreadRow,
  MilestoneInput,
  MilestonePatch,
  Person,
  PersonalHome,
  Project,
  ProjectRequest,
  ProjectStatus,
  RefinePatch,
  Rsvp,
  StatusInput,
  StoredLinkKind,
  Task,
  TaskPatch,
  TimelinePage,
} from "./types";
import { can, useViewer } from "./viewing";

/**
 * Ogni chiave comincia con `["as", personId]`: cambiare persona «vedi come»
 * cambia tutte le chiavi, quindi nessun dato della persona precedente resta a
 * schermo (le query nuove partono da `pending`).
 */
export const queryKeys = {
  all: (personId: string) => ["as", personId] as const,
  departments: (personId: string) => ["as", personId, "departments"] as const,
  people: (personId: string) => ["as", personId, "people"] as const,
  projects: (personId: string) => ["as", personId, "projects"] as const,
  project: (personId: string, code: string) => ["as", personId, "project", code] as const,
  pinned: (personId: string) => ["as", personId, "pinned"] as const,
  waitingOnMe: (personId: string) => ["as", personId, "waitingOnMe"] as const,
  statuses: (personId: string, projectId: string) =>
    ["as", personId, "statuses", projectId] as const,
  milestones: (personId: string, projectId?: string) =>
    ["as", personId, "milestones", projectId ?? null] as const,
  tasks: (personId: string, criteria?: FilterCriteria) =>
    ["as", personId, "tasks", criteria ?? null] as const,
  task: (personId: string, code: string) => ["as", personId, "task", code] as const,
  activity: (personId: string, taskId: string) => ["as", personId, "activity", taskId] as const,
  decisions: (personId: string, filter: { taskId?: string; askedOfId?: string; open?: boolean }) =>
    ["as", personId, "decisions", filter] as const,
  requests: (personId: string, projectId: string) =>
    ["as", personId, "requests", projectId] as const,
  request: (personId: string, id: string) => ["as", personId, "request", id] as const,
  refineOf: (personId: string, requestId: string) =>
    ["as", personId, "refineOf", requestId] as const,
  requestsToConvert: (personId: string) => ["as", personId, "requests", "toConvert"] as const,
  savedFilters: (personId: string) => ["as", personId, "savedFilters"] as const,
  savedFilter: (personId: string, id: string) => ["as", personId, "savedFilter", id] as const,
  pinnedFilters: (personId: string) => ["as", personId, "pinnedFilters"] as const,
  departmentHomes: (personId: string) => ["as", personId, "departmentHomes"] as const,
  personalHome: (personId: string) => ["as", personId, "personalHome"] as const,
  departmentRoles: (personId: string, of?: string) =>
    ["as", personId, "departmentRoles", of ?? null] as const,
  dayArrangements: (personId: string, week: string) =>
    ["as", personId, "dayArrangements", week] as const,
  stalled: (personId: string, criteria?: FilterCriteria) =>
    ["as", personId, "stalled", criteria ?? null] as const,
  pulse: (personId: string, projectId: string) => ["as", personId, "pulse", projectId] as const,
  // Il polso di tutti e l'attività del portafoglio stanno nelle aree «pulse» e
  // «timeline»: le scritture che le toccano le ricaricano già.
  pulses: (personId: string) => ["as", personId, "pulse", "*all"] as const,
  timeline: (personId: string, projectId: string) =>
    ["as", personId, "timeline", projectId] as const,
  portfolioActivity: (personId: string) => ["as", personId, "timeline", "*portfolio"] as const,
  decisionLog: (personId: string, projectId: string) =>
    ["as", personId, "decisionLog", projectId] as const,
  brief: (personId: string, briefId: string) => ["as", personId, "brief", briefId] as const,
  latestBrief: (personId: string, projectId: string) =>
    ["as", personId, "latestBrief", projectId] as const,
  notifications: (personId: string) => ["as", personId, "notifications"] as const,
  /** Le iscrizioni agli avvisi (area 8a): la pagina e il popover del progetto leggono questa. */
  alertSubscriptions: (personId: string) => ["as", personId, "alerts"] as const,
  /** Rilasci, PR e ambienti (area 8a): tutto nell'area «releases». */
  openPrs: (personId: string, projectId: string) =>
    ["as", personId, "releases", "openPrs", projectId] as const,
  releaseQueue: (personId: string, projectId: string) =>
    ["as", personId, "releases", "queue", projectId] as const,
  releases: (personId: string, projectId: string) =>
    ["as", personId, "releases", "list", projectId] as const,
  release: (personId: string, code: string) =>
    ["as", personId, "releases", "release", code] as const,
  environments: (personId: string, projectId: string) =>
    ["as", personId, "releases", "environments", projectId] as const,
  myReleases: (personId: string) => ["as", personId, "releases", "mine"] as const,
  releaseSearch: (personId: string, q: string) =>
    ["as", personId, "releases", "search", q] as const,
  /** Rilasci unici: lo storico delle note, coi filtri, e una nota dello storico. */
  releaseHistory: (
    personId: string,
    projectId: string,
    filter: { q: string; repositoryId: string; significant: boolean },
  ) => ["as", personId, "releases", "history", projectId, filter] as const,
  releaseHistoryNote: (personId: string, id: string) =>
    ["as", personId, "releases", "historyNote", id] as const,
  repositorySettings: (personId: string, projectId: string) =>
    ["as", personId, "releases", "repositories", projectId] as const,
  /** Support (area 8a): tutto nell'area «support». */
  supportConversations: (personId: string, projectId: string, state: string) =>
    ["as", personId, "support", "list", projectId, state] as const,
  supportConversation: (personId: string, code: string) =>
    ["as", personId, "support", "conversation", code] as const,
  customerPreview: (personId: string, code: string) =>
    ["as", personId, "support", "preview", code] as const,
  supportWidgets: (personId: string, projectId: string) =>
    ["as", personId, "support", "widgets", projectId] as const,
  myRequestStatus: (personId: string, requestId: string) =>
    ["as", personId, "support", "myRequest", requestId] as const,
  supportSearch: (personId: string, q: string) => ["as", personId, "support", "search", q] as const,
  /** La Cassaforte (lotto 10): tutto nell'area «vault». */
  vaultStatus: (personId: string) => ["as", personId, "vault", "status"] as const,
  credentials: (personId: string, scope: string) =>
    ["as", personId, "vault", "list", scope] as const,
  credentialsEntry: (personId: string, projectId: string) =>
    ["as", personId, "vault", "entry", projectId] as const,
  credential: (personId: string, id: string) =>
    ["as", personId, "vault", "credential", id] as const,
  readers: (personId: string, id: string) => ["as", personId, "vault", "readers", id] as const,
  vaultPending: (personId: string) => ["as", personId, "vault", "pending"] as const,
  vaultEntry: (personId: string) => ["as", personId, "vault", "entry-all"] as const,
  myMacs: (personId: string) => ["as", personId, "vault", "my-macs"] as const,
  vaultSimulation: (personId: string) => ["as", personId, "vault", "simulation"] as const,
  macsOf: (personId: string, of: string) => ["as", personId, "vault", "macs-of", of] as const,
  shareTargets: (personId: string, id: string) =>
    ["as", personId, "vault", "share-targets", id] as const,
  accessLog: (personId: string, projectId: string, credentialId: string) =>
    ["as", personId, "vault", "log", projectId, credentialId] as const,
  /** Server (area 8b): tutto nell'area «servers». */
  projectServers: (personId: string, projectId: string) =>
    ["as", personId, "servers", "list", projectId] as const,
  server: (personId: string, code: string) => ["as", personId, "servers", "server", code] as const,
  /** Tutti i server dell'istanza (Amministrazione → Servers, area 9b). */
  allServers: (personId: string) => ["as", personId, "servers", "all"] as const,
  linkableServers: (personId: string) => ["as", personId, "servers", "linkable"] as const,
  serverMetrics: (personId: string, code: string, range: string, checkId: string) =>
    ["as", personId, "servers", "metrics", code, range, checkId] as const,
  serverSearch: (personId: string, q: string) => ["as", personId, "servers", "search", q] as const,
  serverInstallCommand: (personId: string, code: string, lang: string) =>
    ["as", personId, "servers", "installCommand", code, lang] as const,
  serverRemovalCommand: (personId: string, code: string, lang: string) =>
    ["as", personId, "servers", "removalCommand", code, lang] as const,
  /** Il registro delle modifiche (area 9a): tutto nell'area «changelog». */
  changes: (personId: string, filter: ChangeFilter) =>
    ["as", personId, "changelog", "list", filter] as const,
  projectChanges: (personId: string, projectId: string, filter: ChangeFilter) =>
    ["as", personId, "changelog", "project", projectId, filter] as const,
  /** L'Amministrazione (area 9a): tutto nell'area «admin»; una scrittura d'accesso ricarica ogni query. */
  admin: (personId: string, ...rest: unknown[]) => ["as", personId, "admin", ...rest] as const,
  /** Le Preferenze personali (area 9a): tutto nell'area «me». */
  me: (personId: string, ...rest: unknown[]) => ["as", personId, "me", ...rest] as const,
  /**
   * Il blocco «Server» di una task (Task 9): nell'area delle conversazioni,
   * così si rilegge quando la correzione avanza (piano, comandi, controllo).
   */
  serverTaskInfo: (personId: string, taskId: string) =>
    ["as", personId, "conversations", "server-task", taskId] as const,
  search: (personId: string, q: string) => ["as", personId, "search", q] as const,
  conversations: (personId: string, filter: ConversationFilter) =>
    ["as", personId, "conversations", filter] as const,
  conversation: (personId: string, id: string) => ["as", personId, "conversation", id] as const,
  /**
   * Le domande e i piani di Claude per «Decide»: nell'area delle
   * conversazioni, quindi si rileggono quando una sessione cambia.
   */
  claudeDecisions: (personId: string) => ["as", personId, "conversations", "decide"] as const,
  /** Nell'area delle conversazioni: si rilegge quando una sessione della task cambia. */
  taskWork: (personId: string, taskId: string) =>
    ["as", personId, "conversations", "task-work", taskId] as const,
  commands: (personId: string, contextProjectId: string | null) =>
    ["as", personId, "commands", contextProjectId] as const,
  citations: (personId: string, refs: string) => ["as", personId, "citations", refs] as const,
  /** Area 10a: il chip del riquadro di Claude (il riferimento in JSON) e l'id dietro un codice. */
  claudeContext: (personId: string, ref: string) => ["as", personId, "claudeContext", ref] as const,
  claudeContextId: (personId: string, kind: string, code: string) =>
    ["as", personId, "claudeContext", "id", kind, code] as const,
  codeCitations: (personId: string, codes: string) =>
    ["as", personId, "codeCitations", codes] as const,
  /** Area 10a (Task 9): i link delle righe D che chi guarda apre (si rileggono con le citazioni). */
  openRoutes: (personId: string, routes: string) =>
    ["as", personId, "citations", "routes", routes] as const,
  mentions: (personId: string, kind: "objects" | "people", q: string) =>
    ["as", personId, "mentions", kind, q] as const,
  peopleActivity: (personId: string, date: string, departmentId?: string) =>
    ["as", personId, "peopleActivity", date, departmentId ?? null] as const,
  dailyReports: (personId: string, date: string) => ["as", personId, "dailyReports", date] as const,
  // Chat (area 4)
  chatChannels: (personId: string, scope: ChatChannelsScope) =>
    ["as", personId, "chatChannels", scope] as const,
  chatChannel: (personId: string, id: string) => ["as", personId, "chatChannel", id] as const,
  chatMembers: (personId: string, channelId: string) =>
    ["as", personId, "chatMembers", channelId] as const,
  chatMessages: (personId: string, channelId: string) =>
    ["as", personId, "chatMessages", channelId] as const,
  chatMessage: (personId: string, id: string) => ["as", personId, "chatMessage", id] as const,
  chatThread: (personId: string, messageId: string) =>
    ["as", personId, "chatThread", messageId] as const,
  chatThreads: (personId: string) => ["as", personId, "chatThreads"] as const,
  chatMentions: (personId: string) => ["as", personId, "chatMentions"] as const,
  chatQuestions: (personId: string) => ["as", personId, "chatQuestions"] as const,
  chatClaudeQuestions: (personId: string) => ["as", personId, "chatClaudeQuestions"] as const,
  chatSignal: (personId: string) => ["as", personId, "chatSignal"] as const,
  // Docs (area 5): tutto nell'area «docs», che ogni scrittura dei Docs ricarica.
  docSpaces: (personId: string, projectId: string) =>
    ["as", personId, "docs", "spaces", projectId] as const,
  docSpace: (personId: string, repositoryId: string) =>
    ["as", personId, "docs", "space", repositoryId] as const,
  docTree: (personId: string, repositoryId: string) =>
    ["as", personId, "docs", "tree", repositoryId] as const,
  docPage: (personId: string, repositoryId: string, slug: string) =>
    ["as", personId, "docs", "page", repositoryId, slug] as const,
  docsHome: (personId: string, projectId: string) =>
    ["as", personId, "docs", "home", projectId] as const,
  docBrief: (personId: string, repositoryId: string) =>
    ["as", personId, "docs", "brief", repositoryId] as const,
  docSearch: (personId: string, q: string, repositoryId: string | null) =>
    ["as", personId, "docs", "search", q, repositoryId] as const,
  // Drive (area 5): tutto nell'area «drive», che ogni scrittura del Drive ricarica.
  driveFiles: (personId: string, filters: DriveFilters) =>
    ["as", personId, "drive", "files", filters] as const,
  driveFile: (personId: string, id: string) => ["as", personId, "drive", "file", id] as const,
  folderLinks: (personId: string, projectId: string) =>
    ["as", personId, "drive", "folders", projectId] as const,
  // Le cartelle native (4 dic 2026): nell'area «drive», ricaricate da ogni sua scrittura.
  driveFolderContents: (personId: string, projectId: string, folderId: string | null) =>
    ["as", personId, "drive", "driveFolderContents", projectId, folderId] as const,
  driveFolderTree: (personId: string, projectId: string) =>
    ["as", personId, "drive", "driveFolderTree", projectId] as const,
  googleAccount: (personId: string) => ["as", personId, "drive", "google-account"] as const,
  myFolderLinks: (personId: string) => ["as", personId, "drive", "my-folders"] as const,
  driveReaders: (personId: string, projectId: string) =>
    ["as", personId, "drive", "readers", projectId] as const,
  driveSearch: (personId: string, q: string, scope: DriveSearchScope) =>
    ["as", personId, "drive", "search", q, scope] as const,
  googleFolders: (personId: string, projectId: string) =>
    ["as", personId, "drive", "google-folders", projectId] as const,
  googleFiles: (personId: string, projectId: string, q: string) =>
    ["as", personId, "drive", "google-files", projectId, q] as const,
  chatSearch: (personId: string, q: string, filters: ChatSearchFilters) =>
    ["as", personId, "chatSearch", q, filters] as const,
  // Posta (area 6): tutto nell'area «mail», che ogni scrittura della Posta ricarica.
  mailThreads: (personId: string, filters: MailThreadFilters) =>
    ["as", personId, "mail", "threads", filters] as const,
  mailThreadOfMessage: (personId: string, messageId: string) =>
    ["as", personId, "mail", "threadOf", messageId] as const,
  mailThread: (personId: string, threadId: string) =>
    ["as", personId, "mail", "thread", threadId] as const,
  mailboxes: (personId: string) => ["as", personId, "mail", "mailboxes"] as const,
  /** Area 8: «Clienti in attesa» della Home, dalla posta delle mie caselle. */
  mailWaitingCustomers: (personId: string) => ["as", personId, "mail", "waitingCustomers"] as const,
  importantMail: (personId: string) => ["as", personId, "mail", "important"] as const,
  mailSearch: (personId: string, q: string) => ["as", personId, "mail", "search", q] as const,
  mailProposals: (personId: string, filters: MailProposalFilters) =>
    ["as", personId, "mail", "proposals", filters] as const,
  mailProposal: (personId: string, id: string) => ["as", personId, "mail", "proposal", id] as const,
  mailDecisions: (personId: string) => ["as", personId, "mail", "decisions"] as const,
  mailDraft: (
    personId: string,
    threadId: string | null,
    mode: MailDraft["mode"],
    slot: string | null = null,
  ) => ["as", personId, "mail", "draft", threadId, mode, slot] as const,
  mailDrafts: (personId: string) => ["as", personId, "mail", "drafts"] as const,
  mailRecipients: (personId: string, q: string) =>
    ["as", personId, "mail", "recipients", q] as const,
  // Calendario (area 6): tutto nell'area «calendar».
  calendarEvents: (personId: string, range: { from: string; to: string }) =>
    ["as", personId, "calendar", "events", range] as const,
  calendarEvent: (personId: string, id: string) =>
    ["as", personId, "calendar", "event", id] as const,
  calendarSeries: (personId: string) => ["as", personId, "calendar", "series"] as const,
  calendars: (personId: string) => ["as", personId, "calendar", "calendars"] as const,
  freeBusy: (personId: string, personIds: readonly string[], from: string, to: string) =>
    ["as", personId, "calendar", "freeBusy", personIds, from, to] as const,
  upcomingEvents: (personId: string) => ["as", personId, "calendar", "upcoming"] as const,
  // Riunioni registrate e scheda di preparazione: area «meeting», che si
  // rilegge con le scritture di posta, calendario, task, richieste e traguardi.
  meetingPrep: (personId: string, eventId: string) =>
    ["as", personId, "meeting", "prep", eventId] as const,
  meetingSummary: (personId: string, eventId: string) =>
    ["as", personId, "meeting", "summary", eventId] as const,
  tasksBornFrom: (personId: string, eventId: string) =>
    ["as", personId, "meeting", "born", eventId] as const,
  // La riunione per nota (F5a, Q-A = a): l'invitato che ci arriva senza l'evento.
  meetingByNote: (personId: string, noteId: string) =>
    ["as", personId, "meeting", "note", noteId] as const,
  tasksOfNote: (personId: string, noteId: string) =>
    ["as", personId, "meeting", "noteBorn", noteId] as const,
  // Automations (area 7): tutto nell'area «automations».
  automations: (personId: string, filter: AutomationListFilter) =>
    ["as", personId, "automations", "list", filter] as const,
  automation: (personId: string, id: string) =>
    ["as", personId, "automations", "detail", id] as const,
  automationRuns: (personId: string, filter: AutomationRunFilter) =>
    ["as", personId, "automations", "runs", filter] as const,
  automationRun: (personId: string, id: string) =>
    ["as", personId, "automations", "run", id] as const,
  automationRunByCode: (personId: string, code: string, n: number) =>
    ["as", personId, "automations", "runByCode", code, n] as const,
  automationSources: (personId: string) => ["as", personId, "automations", "sources"] as const,
  sourceEvents: (personId: string, id: string) =>
    ["as", personId, "automations", "sourceEvents", id] as const,
  clientLinks: (personId: string) => ["as", personId, "automations", "clientLinks"] as const,
  clientSuggestions: (personId: string) =>
    ["as", personId, "automations", "clientSuggestions"] as const,
  automationApprovals: (personId: string) => ["as", personId, "automations", "approvals"] as const,
  myAutomationRuns: (personId: string) => ["as", personId, "automations", "myRuns"] as const,
  projectAutomations: (personId: string, projectId: string) =>
    ["as", personId, "automations", "project", projectId] as const,
  automationOrigin: (personId: string, automationId: string, runId: string, code: string) =>
    ["as", personId, "automations", "origin", automationId, runId, code] as const,
  automationSearch: (personId: string, q: string) =>
    ["as", personId, "automations", "search", q] as const,
  automationSimulation: (personId: string, id: string) =>
    ["as", personId, "automations", "simulation", id] as const,
  automationSimulationExamples: (personId: string, id: string, version: number | "draft") =>
    ["as", personId, "automations", "simulationExamples", id, version] as const,
};

export type AutomationListFilter = Parameters<typeof api.automations.listAutomations>[0];
export type AutomationRunFilter = Parameters<typeof api.automations.listRuns>[0];

/** Quali canali: tutti (colonna, «Browse channels») o quelli di un progetto. */
export type ChatChannelsScope = { scope: "all" } | { scope: "project"; projectId: string };

/** Quanti messaggi del canale si leggono alla volta (spec: finestra di 50). */
const CHAT_PAGE = 50;

/** Chi sta guardando: la persona di tutte le chiavi. */
export function useSessionPersonId(): string {
  return useViewer().viewer.personId;
}

export function useDepartments() {
  const me = useSessionPersonId();
  return useQuery({ queryKey: queryKeys.departments(me), queryFn: api.listDepartments });
}

export function usePeople() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  // Revisione del lotto 2 (minor, r.1414): l'elenco è di chi guarda conosce,
  // e una scrittura degli accessi (un membro entrato, un reparto) lo cambia:
  // allora si rilegge, anche fuori da Amministrazione.
  useEffect(
    () => subscribeAccess(() => void client.invalidateQueries({ queryKey: queryKeys.people(me) })),
    [client, me],
  );
  return useQuery({ queryKey: queryKeys.people(me), queryFn: api.listPeople });
}

export function useProjects() {
  const me = useSessionPersonId();
  return useQuery({ queryKey: queryKeys.projects(me), queryFn: api.listProjects });
}

export function useProject(code: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.project(me, code),
    queryFn: () => api.getProjectByCode(code),
  });
}

/** I progetti fissati, nell'ordine in cui sono stati fissati. */
export function usePinnedProjects() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.pinned(me),
    queryFn: async () => {
      const [ids, projects] = await Promise.all([api.listPinnedProjectIds(), api.listProjects()]);
      return ids.flatMap((id) => projects.filter((p) => p.id === id));
    },
  });
}

const EMPTY = new Set<string>();

/**
 * I progetti che aspettano chi guarda (decisioni aperte rivolte a lui,
 * domande e piani di Claude per lui, richieste nuove dove può creare task).
 * Una sessione che arriva a una domanda lo accende da sola. Finché carica:
 * nessuno.
 */
export function useWaitingOnMe(): Set<string> {
  const me = useSessionPersonId();
  useConversationChanges();
  const { data } = useQuery({
    queryKey: queryKeys.waitingOnMe(me),
    queryFn: api.listWaitingOnMeProjectIds,
  });
  return useMemo(() => (data ? new Set(data) : EMPTY), [data]);
}

export function useProjectStatuses(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.statuses(me, projectId),
    queryFn: () => api.listProjectStatuses(projectId),
  });
}

/**
 * Gli stati di più progetti insieme (un insieme di task che li attraversa,
 * come un filtro salvato): `undefined` finché uno qualsiasi carica.
 */
export function useStatusesOf(projectIds: readonly string[]) {
  const me = useSessionPersonId();
  return useQueries({
    queries: projectIds.map((id) => ({
      queryKey: queryKeys.statuses(me, id),
      queryFn: () => api.listProjectStatuses(id),
    })),
    combine: (results) => ({
      data: results.every((r) => r.data)
        ? results.flatMap((r) => r.data as ProjectStatus[])
        : undefined,
      isError: results.some((r) => r.isError),
      refetch: () => Promise.all(results.map((r) => r.refetch())),
    }),
  });
}

/** `enabled: false` aspetta (la pagina del traguardo, prima che il progetto sia letto: senza id leggerebbe l'istanza intera). */
export function useMilestones(projectId?: string, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.milestones(me, projectId),
    queryFn: () => api.listMilestones(projectId),
    enabled,
  });
}

/** `enabled: false` aspetta (es. l'id del progetto della pagina, non ancora letto). */
export function useTasks(
  criteria?: FilterCriteria,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.tasks(me, criteria),
    queryFn: () => api.listTasks(criteria),
    enabled,
  });
}

/**
 * Se la lista di `useTasks(criteria)` è arrivata troncata (oltre le 2000 righe
 * del server): il carico lo dice. Si legge quando i dati ci sono, dopo la
 * lettura che l'ha scritto; nel prototipo mai.
 */
export function tasksTruncated(criteria: FilterCriteria | undefined, data: unknown): boolean {
  return data !== undefined && api.tasksTruncated(criteria);
}

export function useTask(code: string) {
  const me = useSessionPersonId();
  return useQuery({ queryKey: queryKeys.task(me, code), queryFn: () => api.getTaskByCode(code) });
}

export function useActivity(taskId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.activity(me, taskId),
    queryFn: () => api.listActivity(taskId),
  });
}

export function useDecisionRequests(filter: {
  taskId?: string;
  askedOfId?: string;
  open?: boolean;
}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.decisions(me, filter),
    queryFn: () => api.listDecisionRequests(filter),
  });
}

export function useRequests(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.requests(me, projectId),
    queryFn: () => api.listRequests(projectId),
  });
}

/** Le richieste da trasformare dove chi guarda può creare task (tutti i progetti). */
export function useRequestsToConvert() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.requestsToConvert(me),
    queryFn: api.listRequestsToConvert,
  });
}

export function useRequest(id: string, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.request(me, id),
    queryFn: () => api.getRequest(id),
    enabled,
  });
}

export function useSavedFilters() {
  const me = useSessionPersonId();
  // I filtri salvati non sono ancora integrati: nella build app nessuna lettura parte.
  return useQuery({
    queryKey: queryKeys.savedFilters(me),
    queryFn: api.listSavedFilters,
    enabled: featureIntegrated("saved-filters"),
  });
}

export function useSavedFilter(id: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.savedFilter(me, id),
    queryFn: () => api.getSavedFilter(id),
  });
}

export function useDepartmentHomes() {
  const me = useSessionPersonId();
  return useQuery({ queryKey: queryKeys.departmentHomes(me), queryFn: api.listDepartmentHomes });
}

export function usePersonalHome() {
  const me = useSessionPersonId();
  return useQuery({ queryKey: queryKeys.personalHome(me), queryFn: api.getPersonalHome });
}

/**
 * La Home di chi guarda, risolta (R-A1): i blocchi nell'ordine giusto e i
 * reparti la cui Home è cambiata dopo che l'ha vista. `personal` è la Home
 * personale grezza (`null` = usa quella del reparto).
 */
export function useHome() {
  const me = useSessionPersonId();
  // [R 22]: «Releases» nella Home non personalizzata di chi può rilasciare,
  // dove i rilasci sono integrati (nella build app non ancora: fetta 3).
  const viewerNow = useViewer().viewer;
  const canRelease = can(viewerNow, "release.merge") && featureIntegrated("releases");
  // Chi può trasformare le richieste in task: lo stesso controllo del catalogo dei blocchi.
  const canCreate = can(viewerNow, "tickets.create");
  const people = usePeople();
  const homes = useDepartmentHomes();
  const personal = usePersonalHome();
  const person = people.data?.find((p) => p.id === me);
  const data = useMemo(
    () =>
      person && homes.data && personal.data !== undefined
        ? {
            person,
            departmentHomes: homes.data,
            personal: personal.data,
            // «Chiuse da sole» in fondo per tutti (chiusure automatiche, design §5), come sul server.
            // «New requests» subito dopo «Decide» per chi può trasformarle, come sul server.
            ...resolveHome(
              person,
              homes.data,
              personal.data,
              [...(canRelease ? (["releases"] as const) : []), "autoClosed"],
              canCreate ? ["newRequests"] : [],
            ),
          }
        : undefined,
    [person, homes.data, personal.data, canRelease, canCreate],
  );
  const parts = [people, homes, personal];
  return {
    data,
    isError: parts.some((q) => q.isError),
    refetch: () => Promise.all(parts.filter((q) => q.isError).map((q) => q.refetch())),
  };
}

export function useDepartmentRoles(personId?: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.departmentRoles(me, personId),
    queryFn: () => api.listDepartmentRoles(personId),
  });
}

export function useDayArrangements(week: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.dayArrangements(me, week),
    queryFn: () => api.listDayArrangements(week),
  });
}

export function useStalled(
  criteria?: FilterCriteria,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.stalled(me, criteria),
    queryFn: () => api.listStalled(criteria),
    enabled,
  });
}

/**
 * Quanto restano fresche le letture del polso e delle cronologie: sul server
 * vero un polso sono sei letture e una cronologia una pagina di 28 giorni
 * (review della fetta 4). Le scritture che le toccano le ricaricano comunque.
 */
const OVERVIEW_STALE_MS = 60_000;

/** Il polso di un progetto; `""` (il progetto non ancora letto) non si legge. */
export function useProjectPulse(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.pulse(me, projectId),
    queryFn: () => api.projectPulse(projectId),
    enabled: projectId !== "",
    staleTime: OVERVIEW_STALE_MS,
  });
}

/** Il polso di ogni progetto visibile (il portafoglio). */
export function useProjectPulses() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.pulses(me),
    queryFn: api.listProjectPulses,
    staleTime: OVERVIEW_STALE_MS,
  });
}

/**
 * Una cronologia a pagine (fetta 4, «Load older»): gli eventi delle pagine
 * lette, dalla più recente, e `loadOlder` per la pagina prima finché `hasMore`.
 * Nel prototipo c'è una pagina sola con tutta la storia.
 */
function usePagedTimeline<E>(
  queryKey: readonly unknown[],
  page: (before?: string) => Promise<TimelinePage<E>>,
) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => page(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    // Ogni pagina letta si rilegge a ogni ricarica: niente al ritorno sulla finestra.
    staleTime: OVERVIEW_STALE_MS,
    refetchOnWindowFocus: false,
  });
  const data = useMemo(() => query.data?.pages.flatMap((p) => p.events), [query.data]);
  return {
    data,
    isError: query.isError,
    refetch: query.refetch,
    hasMore: query.hasNextPage,
    /** Le pagine lette: chi chiede la pagina prima sa quando è arrivata. */
    pages: query.data?.pages.length ?? 0,
    loadingOlder: query.isFetchingNextPage,
    loadOlder: () => void query.fetchNextPage(),
  };
}

/** L'attività di tutti i progetti visibili, dalla più recente, a pagine. */
export function usePortfolioActivity() {
  const me = useSessionPersonId();
  return usePagedTimeline(queryKeys.portfolioActivity(me), (before) =>
    api.listPortfolioActivityPage(before),
  );
}

/** La cronologia di un progetto, dalla più recente (i traguardi futuri nella prima pagina), a pagine. */
export function useTimeline(projectId: string) {
  const me = useSessionPersonId();
  return usePagedTimeline(queryKeys.timeline(me, projectId), (before) =>
    api.listTimelinePage(projectId, before),
  );
}

/** Il registro letto è arrivato al tetto (build app): si legge dopo la lettura, quando i dati ci sono. */
export function decisionLogTruncated(projectId: string, data: unknown): boolean {
  return data !== undefined && api.decisionLogTruncated(projectId);
}

export function useDecisionLog(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.decisionLog(me, projectId),
    queryFn: () => api.listDecisionLog(projectId),
  });
}

/** L'ultimo brief settimanale (`null` = non ce n'è ancora uno). */
export function useLatestBrief(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.latestBrief(me, projectId),
    queryFn: () => api.getLatestBrief(projectId),
  });
}

/**
 * Chi carica le immagini remote di un messaggio per «Show images» (il proxy
 * del server, per posizione): un `data:` o `null`. Non passa dalla cache delle
 * query, perché lo stato di «Show images» non si ricorda.
 */
export function useMessageImageLoader(messageId: string): (n: number) => Promise<string | null> {
  return useCallback((n: number) => api.mail.getMessageImage(messageId, n).catch(() => null), [messageId]);
}

/**
 * I risultati aperti di recente nella ⌘K (shape `search-history.md`): solo a
 * query vuota; con `repositoryId`, quelli di quello spazio Docs. Lettura
 * accessoria: un errore non ferma la ⌘K (il gruppo semplicemente non c'è).
 */
export function useRecentResults(repositoryId: string | null, enabled: boolean) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "recentResults", repositoryId] as const,
    queryFn: () => api.searchHistory.listRecentResults(repositoryId),
    enabled,
    retry: false,
  });
}

/** Ricorda, toglie e svuota i recenti; ogni scrittura rilegge i recenti di chi guarda. */
export function useRecentResultWrites() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  const reload = () => client.invalidateQueries({ queryKey: ["as", me, "recentResults"] });
  const remember = useMutation({ mutationFn: api.searchHistory.rememberResult, onSettled: reload });
  // Togliere e svuotare sono OTTIMISTICI (revisione M3, come il web vecchio):
  // la riga esce subito da ogni lettura dei recenti, e un errore la rimette
  // PRIMA del toast di chi chiama.
  const key = ["as", me, "recentResults"] as const;
  type Snapshot = [readonly unknown[], RecentResult[] | undefined][];
  const optimistic = async (keep: (r: RecentResult) => boolean): Promise<Snapshot> => {
    await client.cancelQueries({ queryKey: key });
    const previous = client.getQueriesData<RecentResult[]>({ queryKey: key });
    for (const [k, data] of previous) if (data) client.setQueryData(k, data.filter(keep));
    return previous;
  };
  const restore = (previous: Snapshot | undefined) => {
    for (const [k, data] of previous ?? []) client.setQueryData(k, data);
  };
  const forget = useMutation({
    mutationFn: (r: { type: RecentResult["type"]; entityId: string }) =>
      api.searchHistory.forgetResult(r.type, r.entityId),
    onMutate: (r) => optimistic((x) => !(x.type === r.type && x.entityId === r.entityId)),
    onError: (_e, _r, previous) => restore(previous),
    onSettled: reload,
  });
  const clear = useMutation({
    mutationFn: () => api.searchHistory.clearRecentResults(),
    onMutate: () => optimistic(() => false),
    onError: (_e, _r, previous) => restore(previous),
    onSettled: reload,
  });
  return { remember, forget, clear };
}

/** Un brief per id, anche non l'ultimo (`null` = non c'è o non si vede). */
export function useBrief(briefId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.brief(me, briefId),
    queryFn: () => api.getBrief(briefId),
    enabled: briefId !== "",
  });
}

export function useNotifications() {
  const me = useSessionPersonId();
  return useQuery({ queryKey: queryKeys.notifications(me), queryFn: api.listNotifications });
}

export function useSearch(q: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.search(me, q),
    queryFn: () => api.search(q),
    enabled: q.trim().length > 0,
    // Mentre arriva la ricerca nuova restano i risultati di prima — ma solo
    // della stessa persona: dopo un cambio di «vedi come» non si mostra nulla
    // di ciò che vedeva l'altra.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

// --- conversazioni con Claude ------------------------------------------------

/** Le aree delle conversazioni: elenchi e dettaglio. */
export const CONVERSATION_AREAS = ["conversations", "conversation", "refineOf"] as const;
/** Claude che lavora su una task ne cambia lo stato: anche le aree delle task. */
const CONVERSATION_CHANGE_AREAS = [
  ...CONVERSATION_AREAS,
  "task",
  "tasks",
  "pulse",
  // Una proposta confermata cambia stato e persona degli oggetti citati.
  "citations",
  // Il chip del riquadro (area 10a): un'azione di Claude può togliere l'oggetto che nomina.
  "claudeContext",
  // Claude nel refine scrive design, piano e metadati della richiesta.
  "request",
  "requests",
  // Una domanda o un piano di Claude accende (o spegne) il punto «ti aspetta».
  "waitingOnMe",
  // Lo stato di una task si legge anche nella scheda di preparazione.
  "meeting",
  // Lo stato di una PR di Stubwise (coda, pannello, blocco Home) viene dalle
  // sessioni della sua task.
  "releases",
  // Claude cambia le tue iscrizioni (`setSubscription`, area 8 F2): Preferenze
  // le rilegge, dopo l'azione e dopo il suo «Annulla».
  "alerts",
] as const;

/** Quanto si aspetta per raccogliere più cambi in una sola rilettura (ms). */
const CHANGE_DEBOUNCE_MS = 50;

/** Un solo ascoltatore dei cambi per QueryClient, condiviso da tutti gli hook che ne hanno bisogno. */
const changeListeners = new Map<QueryClient, { users: number; stop: () => void }>();

function listenToConversationChanges(client: QueryClient): () => void {
  let entry = changeListeners.get(client);
  if (!entry) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = api.onConversationChange(() => {
      // Più cambi ravvicinati (uno stato, poi un patch) → una sola rilettura.
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void client.invalidateQueries(
          {
            predicate: (query) =>
              query.queryKey[0] === "as" &&
              (CONVERSATION_CHANGE_AREAS as readonly string[]).includes(
                query.queryKey[2] as string,
              ),
          },
          // Una rilettura già in corso non si butta: arriverebbe un cambio
          // dopo l'altro e nessuna lettura finirebbe mai. Non perde dati
          // perché ogni lettura legge lo store DOPO l'attesa di `gate`: una
          // rilettura partita prima del cambio lo vede comunque, se il cambio
          // arriva durante la sua latenza (il caso normale). Se mai una
          // lettura leggesse prima dell'attesa, questo andrebbe rivisto.
          { cancelRefetch: false },
        );
      }, CHANGE_DEBOUNCE_MS);
    });
    entry = {
      users: 0,
      stop: () => {
        clearTimeout(timer);
        off();
      },
    };
    changeListeners.set(client, entry);
  }
  const current = entry;
  current.users += 1;
  return () => {
    current.users -= 1;
    if (current.users === 0) {
      current.stop();
      changeListeners.delete(client);
    }
  };
}

/**
 * Tiene fresche le letture delle conversazioni: quando una cambia (stato,
 * risposta, decisione, proposta, titolo, visibilità — non a ogni pezzo dello
 * stream) le rilegge. Le chiavi sono per persona e le letture filtrano per
 * chi guarda, quindi una conversazione che non vede non compare. Un solo
 * ascoltatore per app, qualunque sia il numero di hook montati.
 */
export function useConversationChanges(): void {
  const client = useQueryClient();
  // Le conversazioni di Claude: nella build app dalla fetta 3a (sessioni di lavoro).
  const on = featureIntegrated("claude");
  useEffect(() => (on ? listenToConversationChanges(client) : undefined), [client, on]);
}

export function useConversations(
  filter: ConversationFilter,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const me = useSessionPersonId();
  useConversationChanges();
  return useQuery({
    queryKey: queryKeys.conversations(me, filter),
    queryFn: () => api.listConversations(filter),
    enabled,
  });
}

/** Il dettaglio di una conversazione con i permessi di chi guarda; `null` se non la vede. */
export function useConversation(id: string) {
  const me = useSessionPersonId();
  useConversationChanges();
  return useQuery({
    queryKey: queryKeys.conversation(me, id),
    queryFn: () => api.getConversation(id),
  });
}

/** Il lavoro di Claude su una task (sessioni, PR); `null` se la task non si vede. */
export function useTaskWork(taskId: string) {
  const me = useSessionPersonId();
  useConversationChanges();
  return useQuery({
    queryKey: queryKeys.taskWork(me, taskId),
    queryFn: () => api.getTaskWork(taskId),
  });
}

export function useCommands(contextProjectId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.commands(me, contextProjectId),
    queryFn: () => api.listCommands(contextProjectId),
  });
}

/** Gli oggetti citati come li legge chi guarda (invisibili: `visible: false`, senza nome). */
export function useCitations(refs: readonly CitationRef[]) {
  const me = useSessionPersonId();
  const key = refs.map((r) => `${r.kind}:${r.id}`).join("|");
  return useQuery({
    queryKey: queryKeys.citations(me, key),
    queryFn: () => api.resolveCitations([...refs]),
    // Le citazioni sono della chat libera, «in arrivo» nella build app: le sessioni di lavoro non ne hanno.
    enabled: refs.length > 0 && featureIntegrated("claude-chat"),
  });
}

/**
 * I codici scritti a mano in un testo che chi guarda vede (codice + nome);
 * uno nascosto e uno inesistente non tornano, nello stesso modo (R-G5).
 */
export function useCodeCitations(codes: readonly string[]) {
  const me = useSessionPersonId();
  const key = codes.join("|");
  return useQuery({
    queryKey: queryKeys.codeCitations(me, key),
    queryFn: () => api.resolveCodes([...codes]),
    // I codici citati nei testi di Claude: della chat libera, «in arrivo» nella build app.
    enabled: codes.length > 0 && featureIntegrated("claude-chat"),
  });
}

/** Gli indirizzi interni (i link delle righe D di Claude) che chi guarda può aprire. */
export function useOpenRoutes(routes: readonly string[]) {
  const me = useSessionPersonId();
  const key = routes.join("|");
  return useQuery({
    queryKey: queryKeys.openRoutes(me, key),
    queryFn: () => api.openRoutes([...routes]),
    enabled: routes.length > 0,
  });
}

/** I menu «#» e «@» della casella: cerca mentre si scrive, solo ciò che chi guarda vede. */
export function useMentionSearch(kind: "objects" | "people", q: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mentions(me, kind, q),
    queryFn: () => api.searchMentions(q, kind),
    enabled,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

export function usePeopleActivity(date: string, departmentId?: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.peopleActivity(me, date, departmentId),
    queryFn: () => api.listPeopleActivity(date, departmentId),
  });
}

/** I report giornalieri di un giorno, per la rassegna (stesso permesso). */
export function useDailyReports(date: string, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.dailyReports(me, date),
    queryFn: () => api.listDailyReports(date),
    enabled,
  });
}

/** Un report rigenerato cambia anche la cronologia dei progetti. */
export function useGenerateDailyReport() {
  return useWrite(
    ({ projectId, date }: { projectId: string; date: string }) =>
      api.generateDailyReport(projectId, date),
    ["dailyReports", "timeline"],
  );
}

/** Collegato l'autore, i suoi commit passano sotto la persona. */
export function useLinkCommitAuthor() {
  return useWrite(
    ({
      authorName,
      personId,
      authorEmail,
    }: {
      authorName: string;
      personId: string;
      authorEmail?: string | null;
    }) => api.linkCommitAuthor(authorName, personId, authorEmail),
    ["peopleActivity"],
  );
}

export function useMarkNotification() {
  const client = useQueryClient();
  const me = useSessionPersonId();
  return useMutation({
    mutationFn: ({
      id,
      change,
    }: {
      id: string;
      change: { read?: boolean; archived?: boolean; snoozedUntil?: string | null };
    }) => api.markNotification(id, change),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.notifications(me) }),
  });
}

/**
 * «Segna tutte come lette»: OTTIMISTICA, così il contatore della campanella e
 * i pallini del pannello cambiano subito; se la chiamata fallisce le cache
 * tornano com'erano (chi chiama lo dice con un toast) e alla fine si rilegge.
 */
export function useMarkAllNotificationsRead() {
  return useOptimistic(
    () => api.markAllNotificationsRead(),
    ["notifications"],
    (_vars: void, _area, old) =>
      Array.isArray(old) ? (old as AppNotification[]).map((n) => (n.read ? n : { ...n, read: true })) : old,
  );
}

export function usePinnedFilters() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.pinnedFilters(me),
    queryFn: api.listPinnedFilterIds,
    enabled: featureIntegrated("saved-filters"),
  });
}

// --- mutazioni ---------------------------------------------------------------

/**
 * Le aree (il terzo elemento di `["as", persona, area, …]`) che una scrittura
 * può aver cambiato. Le mutazioni invalidano per area, non per chiave esatta:
 * una task cambiata sposta liste, board, ferme, polso e cronologia — e la
 * scheda di preparazione del Calendario («meeting»), che ne mostra lo stato.
 */
export const TASK_AREAS = [
  "tasks",
  "task",
  "activity",
  // Sviluppo prodotti, fetta 1c (review della #217, K1): col tipo cambiano i campi della task e i loro valori.
  "taskFields",
  "taskFieldDrafts",
  "stalled",
  "pulse",
  "timeline",
  "dayArrangements",
  "waitingOnMe",
  "notifications",
  "decisions",
  "meeting",
] as const;
/**
 * Una richiesta convertita nasce come task: oltre alle richieste sposta liste,
 * ferme, polso, cronologia e attività del progetto.
 */
export const REQUEST_AREAS = [
  "requests",
  "request",
  "waitingOnMe",
  "tasks",
  "task",
  "pulse",
  "stalled",
  "timeline",
  "activity",
  "meeting",
] as const;
const FILTER_AREAS = ["savedFilters", "savedFilter", "pinnedFilters"] as const;
const HOME_AREAS = ["personalHome", "departmentHomes"] as const;
/** Ciò che un cambio di progetto (nome, stati, impostazioni) tocca nelle letture. */
export const PROJECT_AREAS = [
  "projects",
  "project",
  "pinned",
  "statuses",
  "tasks",
  "task",
  "stalled",
  "pulse",
  // Chi è membro decide se c'è la scheda di preparazione.
  "meeting",
] as const;

const DECISION_AREAS = ["decisionLog", "timeline"] as const;
/** Un traguardo cambiato sposta avanzamenti, polso, cronologia e le task che lo portano. */
const MILESTONE_AREAS = ["milestones", "tasks", "task", "pulse", "timeline", "meeting", "milestoneFields", "milestoneFieldDrafts", "milestoneActivity"] as const;

/** Ricarica le aree indicate, ma solo di chi sta guardando. */
export function useInvalidate(areas: readonly string[]) {
  const client = useQueryClient();
  const me = useSessionPersonId();
  return () =>
    client.invalidateQueries({
      predicate: (query) =>
        query.queryKey[0] === "as" &&
        query.queryKey[1] === me &&
        areas.includes(query.queryKey[2] as string),
    });
}

/** Una mutazione semplice: alla fine ricarica le aree che può aver toccato. */
export function useWrite<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  areas: readonly string[],
  /**
   * `secret`: il risultato porta un segreto mostrato una volta, la cache delle
   * mutazioni non lo tiene. `viewer`: la scrittura può cambiare i permessi di
   * chi guarda (membri, archivio), si rilegge anche `["viewer"]`.
   */
  { secret = false, viewer = false }: { secret?: boolean; viewer?: boolean } = {},
) {
  const invalidate = useInvalidate(areas);
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () =>
      Promise.all([
        invalidate(),
        viewer ? client.invalidateQueries({ queryKey: ["viewer"] }) : null,
      ]),
    ...(secret ? { gcTime: 0 } : {}),
  });
}

/**
 * Una mutazione ottimistica: `onMutate` applica subito `optimistic` alle
 * cache delle aree (dopo aver fermato le ricariche in corso e tenuto
 * un'istantanea), `onError` ripristina l'istantanea e `onSettled` ricarica
 * dal «server». Chi usa il hook legge `error` per dire all'utente che
 * l'azione è stata annullata.
 */
export function useOptimistic<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  areas: readonly string[],
  optimistic: (vars: TVars, area: string, old: unknown, key: readonly unknown[]) => unknown,
  settleAreas: readonly string[] = areas,
  /** Aree in più da rileggere a fine scrittura, secondo cosa la scrittura tocca. */
  settleAlso?: (vars: TVars) => readonly string[],
) {
  const client = useQueryClient();
  const me = useSessionPersonId();
  const invalidate = useInvalidate(settleAreas);
  const match = (area: string) => ({
    predicate: (q: { queryKey: readonly unknown[] }) =>
      q.queryKey[0] === "as" && q.queryKey[1] === me && q.queryKey[2] === area,
  });
  return useMutation({
    mutationFn,
    onMutate: async (vars: TVars) => {
      const snapshots: [readonly unknown[], unknown][] = [];
      for (const area of areas) {
        await client.cancelQueries(match(area));
        for (const [key, old] of client.getQueriesData(match(area))) {
          if (old === undefined) continue;
          snapshots.push([key, old]);
          client.setQueryData(key, optimistic(vars, area, old, key));
        }
      }
      return { snapshots };
    },
    onError: (_error, _vars, context) => {
      for (const [key, old] of context?.snapshots ?? []) client.setQueryData(key, old);
    },
    onSettled: (_data, _error, vars) => {
      const also = settleAlso?.(vars) ?? [];
      // Come prima: la mutazione aspetta le riletture.
      return Promise.all([
        invalidate(),
        also.length > 0
          ? client.invalidateQueries({
              predicate: (query) => query.queryKey[0] === "as" && query.queryKey[1] === me && also.includes(query.queryKey[2] as string),
            })
          : undefined,
      ]);
    },
  });
}

/**
 * Una patch che tocca il tipo (di progetto o neutro, che lo toglie) cambia il
 * conteggio delle task di un tipo (Sviluppo prodotti, fetta 1a, review della #215): si rilegge.
 */
const taskTypesTouched = (patch: TaskPatch): readonly string[] =>
  patch.taskTypeId !== undefined || patch.type !== undefined ? ["projectTaskTypes"] : [];

/**
 * Applica una `TaskPatch` alle task in cache: liste, ferme e singola. Sotto
 * «tasks» c'è anche il conteggio (`["as", me, "tasks", "count", …]`, dati
 * `{count, truncated}`): non è un elenco e resta com'è (si rilegge a fine scrittura).
 */
function patchTasks(ids: readonly string[], patch: TaskPatch, area: string, old: unknown) {
  const apply = (t: Task): Task => (ids.includes(t.id) ? { ...t, ...patch } : t);
  if (area === "tasks") return Array.isArray(old) ? (old as Task[]).map(apply) : old;
  if (area === "stalled") {
    return (old as { task: Task }[]).map((row) => ({ ...row, task: apply(row.task) }));
  }
  return old ? apply(old as Task) : old;
}

/** Quante task rispondono ai criteri (con `truncated` oltre il tetto del server). */
export function useTaskCount(criteria: FilterCriteria, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "tasks", "count", criteria] as const,
    queryFn: () => api.countTasks(criteria),
    enabled,
  });
}

export function useCreateTask() {
  // Una task nata con un tipo cambia il conteggio del tipo (Sviluppo prodotti, fetta 1a, review della #215).
  return useWrite(api.createTask, [...TASK_AREAS, "projectTaskTypes"]);
}

export function useUpdateTask() {
  return useOptimistic(
    ({ id, patch }: { id: string; patch: TaskPatch }) => api.updateTask(id, patch),
    ["tasks", "task", "stalled"],
    (vars, area, old) => patchTasks([vars.id], vars.patch, area, old),
    TASK_AREAS,
    (vars) => taskTypesTouched(vars.patch),
  );
}

/**
 * Le scritture dedicate di una task (integrazione area 2, fetta 1): seguire,
 * ferma a mano, allegati, collegamenti. Sul server hanno rotte loro; qui la
 * pagina dà anche l'anteprima del cambio (`preview`), applicata subito come
 * per `useUpdateTask` e tolta se la scrittura fallisce.
 */
export type TaskWrite =
  | { kind: "follow"; follow: boolean }
  | { kind: "setManualStall"; reason: string; note: string }
  | { kind: "clearManualStall" }
  | { kind: "addAttachment"; name: string; sizeBytes: number; file?: Blob }
  | { kind: "removeAttachment"; attachmentId: string }
  | { kind: "addLink"; link: { kind: StoredLinkKind; taskId: string } }
  | { kind: "removeLink"; link: { kind: StoredLinkKind; taskId: string } };

function runTaskWrite(id: string, w: TaskWrite): Promise<Task> {
  switch (w.kind) {
    case "follow":
      return api.followTask(id, w.follow);
    case "setManualStall":
      return api.setManualStall(id, { reason: w.reason, note: w.note });
    case "clearManualStall":
      return api.clearManualStall(id);
    case "addAttachment":
      return api.addAttachment(id, {
        name: w.name,
        sizeBytes: w.sizeBytes,
        ...(w.file ? { file: w.file } : {}),
      });
    case "removeAttachment":
      return api.removeAttachment(id, w.attachmentId);
    case "addLink":
      return api.addLink(id, w.link);
    case "removeLink":
      return api.removeLink(id, w.link);
  }
}

export function useTaskWrite() {
  return useOptimistic(
    ({ id, write }: { id: string; write: TaskWrite; preview: TaskPatch }) =>
      runTaskWrite(id, write),
    ["tasks", "task", "stalled"],
    (vars, area, old) => patchTasks([vars.id], vars.preview, area, old),
    TASK_AREAS,
  );
}

/** Il lavoro di Claude in breve (la sezione Claude della build app). */
export function useTaskWorkSummary(taskId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "taskWork", "summary", taskId] as const,
    queryFn: () => api.getTaskWorkSummary(taskId),
  });
}

/**
 * «Elimina task» (area 10a): cosa direbbe il dialogo — se si può, il «Who?»,
 * cosa la occupa, le figlie che restano. `null` per una task che chi guarda
 * non vede o che non c'è più.
 */
export type { TaskBusyReason, TaskDeletionPreview } from "./taskDelete";

export function useTaskDeletion(taskId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "taskDeletion", taskId] as const,
    queryFn: () => api.getTaskDeletion(taskId),
    enabled: featureIntegrated("task-delete"),
  });
}

/**
 * Elimina una task. Alla fine ricarica tutto ciò che chi guarda legge (liste,
 * richieste, notifiche, traguardi, registro…), tranne la task stessa e la sua
 * vista d'eliminazione, segnate vecchie senza rileggerle: il pannello si
 * chiude col seguito, e rileggerle prima lo farebbe passare da «non c'è».
 */
export function useDeleteTask() {
  const client = useQueryClient();
  const me = useSessionPersonId();
  const subject = (key: readonly unknown[]) => key[2] === "task" || key[2] === "taskDeletion";
  return useMutation({
    mutationFn: (taskId: string) => api.deleteTask(taskId),
    onSettled: async () => {
      const mine = (key: readonly unknown[]) => key[0] === "as" && key[1] === me;
      await client.invalidateQueries({
        predicate: (q) => mine(q.queryKey) && !subject(q.queryKey),
      });
      await client.invalidateQueries({
        predicate: (q) => mine(q.queryKey) && subject(q.queryKey),
        refetchType: "none",
      });
    },
  });
}

export function useBulkUpdateTasks() {
  return useOptimistic(
    ({ ids, patch }: { ids: string[]; patch: TaskPatch }) => api.bulkUpdateTasks(ids, patch),
    ["tasks", "task", "stalled"],
    (vars, area, old) => patchTasks(vars.ids, vars.patch, area, old),
    TASK_AREAS,
    (vars) => taskTypesTouched(vars.patch),
  );
}

export function usePlanTask() {
  return useOptimistic(
    // R.1414: `assigneeId` omesso = l'assegnatario resta (la pagina lo omette col segnaposto).
    ({ id, ...plan }: { id: string; assigneeId?: string | null; week: string | null }) =>
      api.planTask(id, plan),
    ["tasks", "task"],
    (vars, area, old) =>
      patchTasks(
        [vars.id],
        vars.assigneeId === undefined
          ? { plannedWeek: vars.week }
          : { assigneeId: vars.assigneeId, plannedWeek: vars.week },
        area,
        old,
      ),
    TASK_AREAS,
  );
}

export function useSetDay() {
  const me = useSessionPersonId();
  return useOptimistic(
    ({ taskId, week, day }: { taskId: string; week: string; day: DayArrangement["day"] }) =>
      api.setDay(taskId, week, day),
    ["dayArrangements"],
    (vars, _area, old, key) => {
      const rest = (old as DayArrangement[]).filter((a) => a.taskId !== vars.taskId);
      // La chiave è `["as", persona, "dayArrangements", settimana]`.
      return key[3] === vars.week
        ? [...rest, { personId: me, taskId: vars.taskId, week: vars.week, day: vars.day }]
        : old;
    },
  );
}

export function useAddComment() {
  return useWrite(
    ({ taskId, body, replyToId }: { taskId: string; body: string; replyToId?: string }) =>
      api.addComment(taskId, body, replyToId),
    // Un commento sposta l'ultima attività: può chiudere una ferma per inattività.
    TASK_AREAS,
  );
}

export function useEditComment() {
  return useWrite(
    ({ id, body }: { id: string; body: string }) => api.editComment(id, body),
    ["activity"],
  );
}

export function useDeleteComment() {
  return useWrite(api.deleteComment, ["activity"]);
}

/**
 * Una richiesta di decisione sposta anche la coda dei rilasci: la riga «Claude
 * can help you write the release notes» non sta accanto a una domanda aperta
 * sulla task della PR (area 10b, Task 12).
 */
const DECISION_REQUEST_AREAS = [...TASK_AREAS, "releases"] as const;

export function useAskDecision() {
  return useWrite(api.askDecision, DECISION_REQUEST_AREAS);
}

export function useAnswerDecision() {
  return useWrite(
    ({ id, answer }: { id: string; answer: { optionIndex: number } | { text: string } }) =>
      api.answerDecision(id, answer),
    DECISION_REQUEST_AREAS,
  );
}

/**
 * Risponde SUBITO, senza passare dalla coda di `useMutation`: la chiamata
 * all'api parte in questo stesso istante, quindi legge la sessione di chi
 * risponde anche se subito dopo si cambia persona (la risposta tenuta per
 * l'«Undo» della Home parte così prima del cambio). Alla fine ricarica le
 * aree della persona che ha risposto.
 */
export function useAnswerDecisionNow() {
  const invalidate = useInvalidate(DECISION_REQUEST_AREAS);
  return async (id: string, answer: { optionIndex: number } | { text: string }) => {
    // La chiamata parte prima del primo `await`: la sessione si legge ora.
    try {
      return await api.answerDecision(id, answer);
    } finally {
      // La voce resta nascosta finché le letture ricaricate non la tolgono.
      await invalidate();
    }
  };
}

export function useWithdrawDecision() {
  return useWrite(api.withdrawDecision, DECISION_REQUEST_AREAS);
}

/** `signal`: sul server vero ferma l'attesa dell'intake quando il dialogo si chiude. */
export function useCreateRequest() {
  return useWrite(
    ({ input, signal }: { input: Parameters<typeof api.createRequest>[0]; signal?: AbortSignal }) =>
      api.createRequest(input, { signal }),
    REQUEST_AREAS,
  );
}

/** Design e piano salvati su una task, per la sua pagina (shape `design-plan-remove.md`). */
export function useTaskDesignPlan(taskId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "taskDesign", taskId] as const,
    queryFn: () => api.getTaskDesignPlan(taskId),
  });
}

/** Togliere design o piano di una task: si rilegge anche la task (la descrizione torna l'originale). */
export function useRemoveTaskDesignPlan() {
  return useWrite(
    ({ taskId, which }: { taskId: string; which: "design" | "plan" }) =>
      which === "design" ? api.removeTaskDesign(taskId) : api.removeTaskPlan(taskId),
    ["taskDesign", ...TASK_AREAS],
  );
}

/** Togliere design o piano di una richiesta (shape `design-plan-remove.md`). */
export function useRemoveRequestDesignPlan() {
  return useWrite(
    ({ id, which }: { id: string; which: "design" | "plan" }) =>
      which === "design" ? api.removeRequestDesign(id) : api.removeRequestPlan(id),
    REQUEST_AREAS,
  );
}

export function useUpdateRequest() {
  return useWrite(
    ({ id, patch }: { id: string; patch: Parameters<typeof api.updateRequest>[1] }) =>
      api.updateRequest(id, patch),
    REQUEST_AREAS,
  );
}

export function useMergeRequest() {
  return useWrite(
    ({ id, intoId }: { id: string; intoId: string }) => api.mergeRequest(id, intoId),
    REQUEST_AREAS,
  );
}

export function useArchiveRequest() {
  return useWrite(api.archiveRequest, REQUEST_AREAS);
}

export function useReopenRequest() {
  return useWrite(api.reopenRequest, REQUEST_AREAS);
}

export function useRestoreRequest() {
  return useWrite(
    ({ id, status }: { id: string; status: Parameters<typeof api.restoreRequest>[1] }) =>
      api.restoreRequest(id, status),
    REQUEST_AREAS,
  );
}

export function useConvertRequest() {
  return useWrite(
    ({ id, input }: { id: string; input: Parameters<typeof api.convertRequest>[1] }) =>
      api.convertRequest(id, input),
    REQUEST_AREAS,
  );
}

export function useSaveFilter() {
  return useWrite(api.saveFilter, FILTER_AREAS);
}

export function useUpdateFilter() {
  return useWrite(
    ({ id, patch }: { id: string; patch: Parameters<typeof api.updateFilter>[1] }) =>
      api.updateFilter(id, patch),
    FILTER_AREAS,
  );
}

export function useDeleteFilter() {
  return useWrite(api.deleteFilter, FILTER_AREAS);
}

export function useSetFilterPinned() {
  return useOptimistic(
    ({ filterId, pinned }: { filterId: string; pinned: boolean }) =>
      api.setFilterPinned(filterId, pinned),
    ["pinnedFilters"],
    (vars, _area, old) =>
      vars.pinned
        ? [...new Set([...(old as string[]), vars.filterId])]
        : (old as string[]).filter((id) => id !== vars.filterId),
  );
}

/**
 * Salva la Home personale. Ottimistica: se non c'era, quella nuova ha già
 * «visto» le Home dei reparti (come fa il server), così la riga «è
 * cambiata» non lampeggia mentre la scrittura è in volo.
 */
export function useSetPersonalHome() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useOptimistic(
    (blocks: HomeBlockRef[]) => api.setPersonalHome(blocks),
    ["personalHome"],
    (blocks, _area, old): PersonalHome => {
      if (old) return { ...(old as PersonalHome), blocks };
      const person = client.getQueryData<Person[]>(queryKeys.people(me))?.find((p) => p.id === me);
      const seen: Record<string, string> = {};
      for (const h of client.getQueryData<DepartmentHome[]>(queryKeys.departmentHomes(me)) ?? []) {
        if (person?.departmentIds.includes(h.departmentId)) seen[h.departmentId] = h.updatedAt;
      }
      return { personId: me, blocks, seenDepartmentUpdates: seen };
    },
  );
}

export function useResetPersonalHome() {
  return useOptimistic(api.resetPersonalHome, ["personalHome"], () => null);
}

export function useSetDepartmentHome() {
  return useWrite(
    ({ departmentId, blocks }: { departmentId: string; blocks: HomeBlockRef[] }) =>
      api.setDepartmentHome(departmentId, blocks),
    HOME_AREAS,
  );
}

export function useMarkDepartmentHomeSeen() {
  return useWrite(
    ({ departmentId, updatedAt }: { departmentId: string; updatedAt?: string }) =>
      api.markDepartmentHomeSeen(departmentId, updatedAt),
    HOME_AREAS,
  );
}

/**
 * Fissa o sgancia un progetto. Ottimistica: la tessera compare (o sparisce)
 * subito nel binario; su errore torna com'era e chi chiama lo dice.
 */
export function useSetPinned() {
  return useOptimistic(
    ({ project, pinned }: { project: Project; pinned: boolean }) =>
      api.setPinned(project.id, pinned),
    ["pinned"],
    ({ project, pinned }, _area, old) => {
      const rest = (old as Project[]).filter((p) => p.id !== project.id);
      return pinned ? [...rest, project] : rest;
    },
  );
}

/**
 * Chi crea un progetto ne diventa Project Lead: i suoi permessi lì li dice il
 * server, quindi si rilegge anche il viewer (come `useAdminWrite`), o «New
 * task» resterebbe nascosta fino al riavvio.
 */
export function useCreateProject() {
  const client = useQueryClient();
  const invalidate = useInvalidate(PROJECT_AREAS);
  return useMutation({
    mutationFn: api.createProject,
    onSettled: () =>
      Promise.all([invalidate(), client.invalidateQueries({ queryKey: ["viewer"] })]),
    // Area 9, F5 (review, C1): il risultato porta la chiave d'ingestione
    // intera, l'unica volta; la cache delle mutazioni non la tiene.
    gcTime: 0,
  });
}

export function useSetProjectStatuses() {
  return useWrite(
    ({
      projectId,
      statuses,
      reassign,
    }: {
      projectId: string;
      statuses: StatusInput[];
      reassign: Record<string, string>;
    }) => api.setProjectStatuses(projectId, statuses, reassign),
    // Un cambio di famiglia apre o chiude task: anche la cronologia cambia.
    [...PROJECT_AREAS, "timeline"],
  );
}

export function useRecordDecision() {
  return useWrite(
    ({ projectId, draft }: { projectId: string; draft: DecisionDraft }) =>
      api.recordDecision(projectId, draft),
    DECISION_AREAS,
  );
}

export function useSetDecisionSuperseded() {
  return useWrite(
    ({ id, supersededById }: { id: string; supersededById: string | null }) =>
      api.setDecisionSuperseded(id, supersededById),
    DECISION_AREAS,
  );
}

export function useCreateMilestone() {
  return useWrite(
    ({ projectId, input }: { projectId: string; input: MilestoneInput }) =>
      api.createMilestone(projectId, input),
    MILESTONE_AREAS,
  );
}

export function useUpdateMilestone() {
  return useWrite(
    ({ id, patch }: { id: string; patch: MilestonePatch }) => api.updateMilestone(id, patch),
    MILESTONE_AREAS,
  );
}

export function useDeleteMilestone() {
  return useWrite(api.deleteMilestone, MILESTONE_AREAS);
}

export function useSetStallThresholds() {
  return useWrite(
    ({ projectId, thresholds }: { projectId: string; thresholds: Project["stallThresholds"] }) =>
      api.setStallThresholds(projectId, thresholds),
    PROJECT_AREAS,
  );
}

// --- scritture delle conversazioni -------------------------------------------

/**
 * Una proposta confermata scrive task e richieste; una risposta o un piano il
 * registro. Task chiuse o spostate, commenti e richieste sono anche i fatti
 * della rassegna del giorno per persona: si rileggono anche quelli.
 */
/**
 * Le aree che le azioni di Claude dell'area 9 toccano (F7, review I2):
 * impostazioni del progetto, registro, Amministrazione e istanza, gli elenchi
 * dei progetti (un archiviato esce dal binario) e la pagina dell'archiviato.
 */
const CLAUDE_AREA9_AREAS = [
  "projectSettings",
  "changelog",
  "admin",
  "instance",
  "projects",
  "project",
  "archived",
  "pinned",
] as const;

const PROPOSAL_AREAS = [
  ...CONVERSATION_CHANGE_AREAS,
  ...CLAUDE_AREA9_AREAS,
  ...TASK_AREAS,
  ...REQUEST_AREAS,
  ...DECISION_AREAS,
  "peopleActivity",
  "dailyReports",
  // Area 10a: una task eliminata o rinata cambia i codici delle righe di Claude.
  "codeCitations",
] as const;
const DECIDE_AREAS = [...CONVERSATION_CHANGE_AREAS, ...DECISION_AREAS] as const;
export const RUN_AREAS = [...CONVERSATION_CHANGE_AREAS, ...TASK_AREAS] as const;
const REFINE_AREAS = [...CONVERSATION_AREAS, ...REQUEST_AREAS] as const;

export function useCreateConversation() {
  return useWrite(
    (input: api.NewConversationInput = {}) => api.createConversation(input),
    CONVERSATION_AREAS,
  );
}

export function useSendMessage() {
  return useWrite(
    ({
      id,
      text,
      attachments,
      context,
    }: {
      id: string;
      text: string;
      attachments?: Attachment[];
      /** Area 10a: il chip del riquadro, che il messaggio tiene. */
      context?: ContextRef | null;
    }) =>
      api.sendMessage(
        id,
        { text, ...(attachments ? { attachments } : {}) },
        context ? { context } : {},
      ),
    CONVERSATION_CHANGE_AREAS,
  );
}

/**
 * Il chip del riquadro di Claude (area 10a): il riferimento riletto con la
 * visibilità di chi guarda; `null` = invisibile o inesistente (R-G5). Si
 * rilegge a ogni montaggio: il riquadro lo chiede quando si apre.
 */
export function useDescribeContext(ref: ContextRef | null) {
  const me = useSessionPersonId();
  useConversationChanges();
  return useQuery({
    queryKey: queryKeys.claudeContext(me, JSON.stringify(ref)),
    queryFn: () => (ref ? api.describeContext(ref) : Promise.resolve(null)),
    enabled: ref !== null,
  });
}

/** L'id dell'oggetto che l'indirizzo nomina col codice, se chi guarda lo vede. */
export function useContextIdOf(target: { kind: api.CodedContextKind; code: string } | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.claudeContextId(me, target?.kind ?? "", target?.code ?? ""),
    queryFn: () => (target ? api.contextIdOf(target.kind, target.code) : Promise.resolve(null)),
    enabled: target !== null,
  });
}

export function useStopConversation() {
  return useWrite(api.stop, CONVERSATION_CHANGE_AREAS);
}

export function useStopAndSend() {
  return useWrite(
    ({ id, text }: { id: string; text: string }) => api.stopAndSend(id, text),
    CONVERSATION_CHANGE_AREAS,
  );
}

export function useAnswerQuestion() {
  return useWrite(
    ({
      id,
      questionId,
      answer,
    }: {
      id: string;
      questionId: string;
      answer: { optionIndex: number | null; text: string | null };
    }) => api.answerQuestion(id, questionId, answer),
    DECIDE_AREAS,
  );
}

export function useDecidePlan() {
  return useWrite(
    ({
      id,
      decision,
      instructions,
      planId,
      planDigest,
    }: {
      id: string;
      decision: "approve" | "reject";
      instructions?: string;
      /** Il piano letto da chi decide: un piano diverso in attesa non si decide al buio. */
      planId?: string;
      /** Build app: il digest di quel piano, rimandato al server (punto 13 della review). */
      planDigest?: string;
    }) => api.decidePlan(id, decision, instructions, planId, planDigest),
    DECIDE_AREAS,
  );
}

/**
 * Le domande e i piani di Claude che aspettano chi guarda («Decide» della
 * Home). Freschi come le conversazioni: una risposta data altrove li toglie.
 */
export function useClaudeDecisions() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  useConversationChanges();
  // Le voci di Claude in «Da decidere» sono della 3b: niente lettura né ascolto.
  const on = featureIntegrated("claude-decisions");
  // Le domande di Claude sulla doc di prodotto (area 11): nella build app con `product-docs` (F5).
  const productDocsOn = featureIntegrated("product-docs");
  // 11b: anche una domanda di Claude sulla doc di prodotto nata o chiusa,
  // da chiunque (il motore, un'altra persona).
  useEffect(
    () =>
      on && productDocsOn
        ? api.productDocs.onProductQuestionsChanged(() => {
            void client.invalidateQueries({ queryKey: queryKeys.claudeDecisions(me) });
          })
        : undefined,
    [client, me, on, productDocsOn],
  );
  return useQuery({
    queryKey: queryKeys.claudeDecisions(me),
    queryFn: api.listClaudeDecisions,
    enabled: on,
  });
}

/**
 * Rispondere a una domanda di Claude ADESSO, senza `useMutation`, come
 * `useAnswerDecisionNow`: la chiamata parte in questo istante (la sessione
 * è di chi risponde anche se subito dopo si cambia persona), e alla fine
 * ricarica le aree di chi ha risposto. Per l'«Undo» di «Decide».
 */
export function useAnswerQuestionNow() {
  const invalidate = useInvalidate(DECIDE_AREAS);
  return async (
    id: string,
    questionId: string,
    answer: { optionIndex: number | null; text: string | null },
  ) => {
    try {
      return await api.answerQuestion(id, questionId, answer);
    } finally {
      await invalidate();
    }
  };
}

/**
 * Decidere un piano ADESSO (vedi `useAnswerQuestionNow`), sul piano letto
 * (`planId`): tenuta per l'«Undo», la decisione non cade su un piano
 * riscritto nel frattempo.
 */
export function useDecidePlanNow() {
  const invalidate = useInvalidate(DECIDE_AREAS);
  return async (
    id: string,
    planId: string,
    decision: "approve" | "reject",
    instructions?: string,
    planDigest?: string,
  ) => {
    try {
      return await api.decidePlan(id, decision, instructions, planId, planDigest);
    } finally {
      await invalidate();
    }
  };
}

export function usePreApprovePlan() {
  return useWrite(api.preApprovePlan, CONVERSATION_AREAS);
}

export function useRevokePlanApproval() {
  return useWrite(api.revokePlanApproval, CONVERSATION_AREAS);
}

export function useConfirmProposal() {
  return useWrite(
    ({
      id,
      proposalId,
      actionIndexes,
      edited,
    }: {
      id: string;
      proposalId: string;
      actionIndexes?: number[];
      /** Build app: i valori di «Edit», confermati dal server. */
      edited?: { index: number; args: Record<string, unknown> }[];
    }) =>
      api.confirmProposal(id, proposalId, {
        ...(actionIndexes ? { actionIndexes } : {}),
        ...(edited ? { edited } : {}),
      }),
    PROPOSAL_AREAS,
    // Membri e archivio cambiano i permessi di chi guarda (F7, review I2).
    { viewer: true },
  );
}

/**
 * «Annulla» di un gruppo di azioni di Claude (area 10a): gli inversi
 * toccano task, richieste, progetti e impostazioni; la riga diventa
 * «Undone» e la notifica di chi era avvisato «Undone by …».
 */
export function useUndoClaudeActions() {
  return useWrite(
    ({ id, groupId }: { id: string; groupId: string }) => api.claude.undoClaudeActions(id, groupId),
    [...PROPOSAL_AREAS, "changelog", "notifications"],
    { viewer: true },
  );
}

/** Lotto 4, §5: «Retry» del seguito non riuscito di un'azione (il corpo dell'email su Gmail). */
export function useRetryClaudeEffect() {
  return useWrite(
    ({ id, groupId, index }: { id: string; groupId: string; index: number }) =>
      api.claude.retryClaudeEffect(id, groupId, index),
    PROPOSAL_AREAS,
  );
}

/** «Modifica» salvata dal dialogo: la proposta si chiude «Done (edited)» con i codici nati. */
export function useCompleteEditedProposal() {
  return useWrite(
    ({ id, proposalId, resultCodes }: { id: string; proposalId: string; resultCodes: string[] }) =>
      api.completeEditedProposal(id, proposalId, resultCodes),
    PROPOSAL_AREAS,
  );
}

/** Il contesto di progetto di una conversazione libera (decide le skill di «/»). */
/** Lotto 8, §1: il gruppo dei contesti di una libera (aggiungere e togliere un chip). */
export function useSetConversationContexts() {
  return useWrite(
    ({ id, contexts }: { id: string; contexts: ContextRef[] }) =>
      api.setConversationContexts(id, contexts),
    CONVERSATION_AREAS,
  );
}

export function useSetConversationContext() {
  return useWrite(
    ({ id, projectId }: { id: string; projectId: string | null }) =>
      api.setConversationContext(id, projectId),
    CONVERSATION_AREAS,
  );
}

/**
 * Chiude un evento del riquadro (area 10b, Task 9: un'azione della pagina;
 * col Task 10 una bozza): solo chi ha aperto la conversazione.
 */
export function useSettlePageEvent() {
  return useWrite(
    ({
      id,
      eventId,
      status,
    }: {
      id: string;
      eventId: string;
      status: api.PageEventStatus | "not_run";
    }) => api.settlePageEvent(id, eventId, status),
    CONVERSATION_AREAS,
  );
}

export function useCancelProposal() {
  return useWrite(
    ({ id, proposalId }: { id: string; proposalId: string }) => api.cancelProposal(id, proposalId),
    CONVERSATION_AREAS,
  );
}

/** «Modifica»: gli argomenti per aprire il dialogo dell'azione; non scrive nulla. */
export function useEditProposal() {
  return useMutation({
    mutationFn: ({
      id,
      proposalId,
      actionIndex,
    }: {
      id: string;
      proposalId: string;
      actionIndex?: number;
    }) => api.editProposal(id, proposalId, actionIndex),
  });
}

export function useSetVisibility() {
  return useWrite(
    ({
      id,
      visibility,
      confirmedProjectIds,
    }: {
      id: string;
      visibility: "public" | "private";
      confirmedProjectIds?: string[];
    }) => api.setVisibility(id, visibility, confirmedProjectIds ? { confirmedProjectIds } : {}),
    CONVERSATION_AREAS,
  );
}

export function useContinueConversation() {
  return useWrite(api.continueConversation, CONVERSATION_AREAS);
}

export function useRenameConversation() {
  return useWrite(
    ({ id, title }: { id: string; title: string }) => api.renameConversation(id, title),
    CONVERSATION_AREAS,
  );
}

export function useArchiveConversation() {
  return useWrite(
    ({ id, archived }: { id: string; archived?: boolean }) => api.archiveConversation(id, archived),
    CONVERSATION_AREAS,
  );
}

export function useDeleteConversation() {
  return useWrite(api.deleteConversation, CONVERSATION_AREAS);
}

export function useStartRun() {
  return useWrite(api.startRun, RUN_AREAS);
}

export function useRelaunchWithInstructions() {
  return useWrite(
    ({ taskId, instructions }: { taskId: string; instructions: string }) =>
      api.relaunchWithInstructions(taskId, instructions),
    RUN_AREAS,
  );
}

export function useResumeCorrection() {
  return useWrite(api.resumeCorrection, RUN_AREAS);
}

/**
 * «Annulla il lavoro» (decisione del maintainer): chiude il lavoro
 * parcheggiato della task; uno in esecuzione si ferma prima con «Ferma».
 */
export function useCancelRun() {
  return useWrite(api.cancelRun, RUN_AREAS);
}

export function useRequestChanges() {
  return useWrite(
    ({ taskId, text }: { taskId: string; text: string }) => api.requestChanges(taskId, text),
    RUN_AREAS,
  );
}

export function useStartRefineConversation() {
  return useWrite(api.startRefineConversation, REFINE_AREAS);
}

export function useCloseRefine() {
  return useWrite(api.closeRefine, REFINE_AREAS);
}

/** Il refine di una richiesta (vivo, se no l'ultimo chiuso); `null` se non c'è o non si vede. */
export function useRefineOf(requestId: string) {
  const me = useSessionPersonId();
  useConversationChanges();
  return useQuery({
    queryKey: queryKeys.refineOf(me, requestId),
    queryFn: () => api.getRefineOf(requestId),
    // Il refine con Claude è dell'area 3: nella build app non parte.
    enabled: featureIntegrated("refine"),
  });
}

/**
 * Applica subito alla richiesta in cache ciò che una riga del refine dice di
 * aver scritto: il lato cambia nello stesso istante della riga, e la
 * rilettura che segue (cambio della conversazione) conferma dallo store.
 */
export function usePatchRequestCache() {
  const client = useQueryClient();
  const me = useSessionPersonId();
  return useCallback(
    (id: string, patch: RefinePatch) =>
      client.setQueryData<ProjectRequest | null>(queryKeys.request(me, id), (old) =>
        old ? { ...old, ...patch } : old,
      ),
    [client, me],
  );
}

// --- stream delle conversazioni ---------------------------------------------

export interface ConversationStream {
  events: ConversationEvent[];
  connection: api.StreamConnection;
  /** `not_found`: la conversazione non esiste o chi guarda non la vede. */
  error: string | null;
}

const EMPTY_STREAM: ConversationStream = { events: [], connection: "live", error: null };

/**
 * Il flusso di una conversazione, dal vivo. È della persona che guarda:
 * cambiando persona (o conversazione) la vecchia iscrizione si chiude e
 * nessun suo evento resta a schermo. Se la connessione cade mostra
 * `reconnecting` e riprende dall'ultimo evento ricevuto, senza doppi.
 */
export function useConversationStream(
  id: string,
  { passive = false }: { passive?: boolean } = {},
): ConversationStream {
  const me = useSessionPersonId();
  const key = `${me}\u0000${id}`;
  const [stream, setStream] = useState<ConversationStream & { key: string }>({
    ...EMPTY_STREAM,
    key,
  });

  useEffect(() => {
    let events: ConversationEvent[] = [];
    let unsubscribe: (() => void) | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    const publish = (connection: api.StreamConnection, error: string | null = null) => {
      if (active) setStream({ key, events, connection, error });
    };
    const connect = () => {
      try {
        unsubscribe = api.subscribe(
          id,
          (event) => {
            events = api.mergeStreamEvent(events, event);
            publish("live");
          },
          {
            ...(events.length > 0 ? { afterEventId: events.at(-1)!.id } : {}),
            passive,
            onConnection: (connection) => {
              unsubscribe = null;
              publish(connection);
              if (connection === "reconnecting")
                retry = setTimeout(connect, api.reconnectDelay(id));
            },
          },
        );
        publish("live");
      } catch (error) {
        publish("closed", error instanceof Error ? error.message : String(error));
      }
    };
    connect();
    return () => {
      active = false;
      clearTimeout(retry);
      unsubscribe?.();
    };
  }, [key, id, passive]);

  if (stream.key !== key) return EMPTY_STREAM;
  return { events: stream.events, connection: stream.connection, error: stream.error };
}

// --- Chat (area 4) -------------------------------------------------------------

/**
 * Le aree della Chat che un messaggio nuovo o cambiato (dal vivo) può
 * spostare: conteggi della colonna, Threads, Menzioni, domande, notifiche.
 * Il flusso del canale e del thread aperti li porta lo stream
 * (`useChannelStream`, `useThreadStream`), non una rilettura.
 */
const CHAT_LIVE_AREAS = [
  "chatChannels",
  "chatChannel",
  "chatMembers",
  "chatThreads",
  "chatMentions",
  "chatQuestions",
  "chatClaudeQuestions",
  "chatSignal",
  "chatMessage",
  "notifications",
] as const;
/** Una scrittura della Chat: le aree dal vivo più i flussi letti a pagine e la ricerca. */
const CHAT_AREAS = [...CHAT_LIVE_AREAS, "chatMessages", "chatThread", "chatSearch"] as const;
/** «Create task/request» da un messaggio: la Chat e le aree delle task e delle richieste. */
const CHAT_CREATE_AREAS = [...CHAT_AREAS, ...TASK_AREAS, ...REQUEST_AREAS] as const;

const chatListeners = new Map<QueryClient, { users: number; stop: () => void }>();

function listenToChatChanges(client: QueryClient): () => void {
  let entry = chatListeners.get(client);
  if (!entry) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = api.chat.onChatChange((channelId, change) => {
      // Una ripresa senza cursore: il flusso di quel canale si rilegge per intero.
      if (change?.messages) {
        void client.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === "as" &&
            query.queryKey[2] === "chatMessages" &&
            query.queryKey[3] === channelId,
        });
      }
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void client.invalidateQueries(
          {
            predicate: (query) =>
              query.queryKey[0] === "as" &&
              (CHAT_LIVE_AREAS as readonly string[]).includes(query.queryKey[2] as string),
          },
          { cancelRefetch: false },
        );
      }, CHANGE_DEBOUNCE_MS);
    });
    entry = {
      users: 0,
      stop: () => {
        clearTimeout(timer);
        off();
      },
    };
    chatListeners.set(client, entry);
  }
  const current = entry;
  current.users += 1;
  return () => {
    current.users -= 1;
    if (current.users === 0) {
      current.stop();
      chatListeners.delete(client);
    }
  };
}

/**
 * Tiene fresche le letture della Chat quando qualcosa cambia dal vivo (un
 * messaggio di un'altra persona, un evento di progetto): le rilegge per chi
 * guarda. Un solo ascoltatore per app.
 */
function useChatChanges(): void {
  const client = useQueryClient();
  const on = featureIntegrated("chat");
  useEffect(() => (on ? listenToChatChanges(client) : undefined), [client, on]);
}

export function useChatChannels(
  scope: ChatChannelsScope = { scope: "all" },
  { enabled = true }: { enabled?: boolean } = {},
) {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({
    queryKey: queryKeys.chatChannels(me, scope),
    queryFn: () => api.chat.listChannels(scope),
    enabled: enabled && featureIntegrated("chat"),
  });
}

/** Un canale con i permessi di chi guarda; `null` se non lo vede. */
export function useChatChannel(id: string) {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({
    queryKey: queryKeys.chatChannel(me, id),
    queryFn: () => api.chat.getChannel(id),
    enabled: featureIntegrated("chat"),
  });
}

export function useChannelMembers(channelId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.chatMembers(me, channelId),
    queryFn: () => api.chat.listChannelMembers(channelId),
  });
}

/**
 * Gli ultimi `limit` messaggi del flusso del canale; `null` se chi guarda
 * non ne legge i messaggi. I nuovi arrivano da `useChannelStream`.
 */
/**
 * Il flusso di un canale a pagine: la più nuova, poi le precedenti DAL CURSORE
 * dell'ultima letta (`before` = il suo primo messaggio). Le pagine già lette
 * restano: salire non rilegge da capo. `older(limit)` chiede la pagina prima,
 * della grandezza voluta («Load earlier» o il salto a un messaggio lontano).
 * `data` è la forma di sempre: i messaggi in ordine, `hasMore` dell'ultima
 * pagina, la lettura della prima; `null` se il canale non si legge.
 */
export function useChannelMessages(channelId: string) {
  const me = useSessionPersonId();
  const nextLimit = useRef(CHAT_PAGE);
  const query = useInfiniteQuery({
    queryKey: queryKeys.chatMessages(me, channelId),
    queryFn: ({ pageParam }) =>
      api.chat.listMessages(
        channelId,
        pageParam ? { before: pageParam.before, limit: pageParam.limit } : { limit: CHAT_PAGE },
      ),
    initialPageParam: null as { before: string; limit: number } | null,
    getNextPageParam: (last) =>
      last?.hasMore && last.messages[0]
        ? { before: last.messages[0].id, limit: nextLimit.current }
        : undefined,
  });
  const data = useMemo((): ChannelMessagesPage | null | undefined => {
    const pages = query.data?.pages;
    if (!pages) return undefined;
    const first = pages[0];
    if (!first) return null;
    const read = pages.filter((p): p is ChannelMessagesPage => p !== null);
    return {
      messages: [...read].reverse().flatMap((p) => p.messages),
      hasMore: read.at(-1)?.hasMore ?? false,
      lastReadAt: first.lastReadAt,
    };
  }, [query.data]);
  return {
    data,
    isError: query.isError,
    isFetching: query.isFetching,
    refetch: query.refetch,
    older: (limit: number) => {
      nextLimit.current = limit;
      void query.fetchNextPage();
    },
  };
}

/** Un messaggio (link, anteprima, salto); `null` se non lo legge o non c'è più. */
export function useChatMessage(id: string, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.chatMessage(me, id),
    queryFn: () => api.chat.getMessage(id),
    enabled,
  });
}

export function useChatThread(messageId: string, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.chatThread(me, messageId),
    queryFn: () => api.chat.listThread(messageId),
    enabled,
  });
}

export function useThreadsWithNews() {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({
    queryKey: queryKeys.chatThreads(me),
    queryFn: api.chat.listThreadsWithNews,
    enabled: featureIntegrated("chat"),
  });
}

export function useChatMentions() {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({ queryKey: queryKeys.chatMentions(me), queryFn: api.chat.listMentions });
}

/** Le domande della Chat rivolte a chi guarda, per «Da decidere». */
export function useChatQuestions() {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({
    queryKey: queryKeys.chatQuestions(me),
    queryFn: api.chat.listQuestions,
    // Le domande della Chat sono della fetta 2 (`chat-questions`).
    enabled: featureIntegrated("chat") && featureIntegrated("chat-questions"),
  });
}

/**
 * Il punto della Chat sul binario: menzioni dirette, DM non letti, thread
 * seguiti con risposte nuove (mai il traffico normale dei canali).
 */
export function useChatSignal() {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({
    queryKey: queryKeys.chatSignal(me),
    queryFn: api.chat.hasNews,
    enabled: featureIntegrated("chat"),
  });
}

/** Ignora una domanda della Chat ADESSO (vedi `useAnswerDecisionNow`): per l'«Undo» di «Decide». */
export function useDismissChatQuestionNow() {
  const invalidate = useInvalidate(CHAT_LIVE_AREAS);
  return async (messageId: string) => {
    try {
      return await api.chat.dismissQuestion(messageId);
    } finally {
      await invalidate();
    }
  };
}

/** Risponde ADESSO alla domanda di @Claude da «Decide» (vedi `useAnswerQuestionNow`). */
export function useAnswerChatClaudeQuestionNow() {
  const invalidate = useInvalidate([...CHAT_AREAS, ...DECIDE_AREAS]);
  return async (
    messageId: string,
    questionId: string,
    answer: { optionIndex: number | null; text: string | null },
  ) => {
    try {
      return await api.chat.answerChatClaudeQuestion(messageId, questionId, answer);
    } finally {
      await invalidate();
    }
  };
}

export function useChatSearch(q: string, filters: ChatSearchFilters = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.chatSearch(me, q, filters),
    queryFn: () => api.chat.searchChat(q, filters),
    // La ricerca della Chat è della fetta 2 (`chat-search`).
    enabled: q.trim().length >= 2 && featureIntegrated("chat-search"),
    // Come la ricerca: i risultati di prima restano solo per la stessa persona.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

/**
 * Rilegge un messaggio al momento del salto (ricerca, palette): `null` se
 * chi guarda non lo legge più o è stato eliminato nel frattempo.
 */
export function useReachChatMessage() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useCallback(
    async (id: string) => {
      const found = await client.fetchQuery({
        queryKey: queryKeys.chatMessage(me, id),
        queryFn: () => api.chat.getMessage(id),
        staleTime: 0,
      });
      return found && found.message.deletedAt === null ? found : null;
    },
    [client, me],
  );
}

export function useSendChatMessage() {
  return useWrite(
    ({ channelId, input }: { channelId: string; input: ChatMessageInput }) =>
      api.chat.sendMessage(channelId, input),
    CHAT_AREAS,
  );
}

export function useEditChatMessage() {
  return useWrite(
    ({ id, text }: { id: string; text: string }) => api.chat.editMessage(id, text),
    CHAT_AREAS,
  );
}

export function useDeleteChatMessage() {
  return useWrite(api.chat.deleteMessage, CHAT_AREAS);
}

export function useToggleReaction() {
  return useWrite(
    ({ id, emoji }: { id: string; emoji: string }) => api.chat.toggleReaction(id, emoji),
    CHAT_AREAS,
  );
}

export function useMarkChannelRead() {
  return useWrite(
    ({ channelId, at }: { channelId: string; at?: string }) => api.chat.markRead(channelId, at),
    CHAT_LIVE_AREAS,
  );
}

export function useMarkThreadRead() {
  return useWrite(
    ({ rootId, at }: { rootId: string; at?: string }) => api.chat.markThreadRead(rootId, at),
    [...CHAT_LIVE_AREAS, "chatThread", "chatMessages"],
  );
}

export function useSetThreadFollow() {
  return useWrite(
    ({ rootId, following }: { rootId: string; following: boolean }) =>
      api.chat.setThreadFollow(rootId, following),
    CHAT_AREAS,
  );
}

export function useSetNotifyLevel() {
  return useWrite(
    ({ channelId, level }: { channelId: string; level: NotifyLevel }) =>
      api.chat.setNotifyLevel(channelId, level),
    CHAT_LIVE_AREAS,
  );
}

export function useDismissChatQuestion() {
  return useWrite(api.chat.dismissQuestion, CHAT_LIVE_AREAS);
}

export function useJoinChannel() {
  return useWrite(api.chat.joinChannel, CHAT_AREAS);
}

export function useLeaveChannel() {
  return useWrite(api.chat.leaveChannel, CHAT_AREAS);
}

export function useCreateChannel() {
  return useWrite((input: NewChannelInput) => api.chat.createChannel(input), CHAT_AREAS);
}

export function useUpdateChannel() {
  return useWrite(
    ({ id, patch }: { id: string; patch: ChannelPatch }) => api.chat.updateChannel(id, patch),
    CHAT_AREAS,
  );
}

export function useSetPublishedEvents() {
  return useWrite(
    ({ id, events }: { id: string; events: ChatEventKind[] }) =>
      api.chat.setPublishedEvents(id, events),
    CHAT_AREAS,
  );
}

export function useArchiveChannel() {
  return useWrite(
    ({ id, archived }: { id: string; archived?: boolean }) => api.chat.archiveChannel(id, archived),
    CHAT_AREAS,
  );
}

export function useDeleteChannel() {
  return useWrite(api.chat.deleteChannel, CHAT_AREAS);
}

export function useInviteMembers() {
  return useWrite(
    ({ id, personIds }: { id: string; personIds: string[] }) =>
      api.chat.inviteMembers(id, personIds),
    CHAT_AREAS,
  );
}

export function useRemoveMember() {
  return useWrite(
    ({ id, personId }: { id: string; personId: string }) => api.chat.removeMember(id, personId),
    CHAT_AREAS,
  );
}

export function useOpenDm() {
  return useWrite(api.chat.openDm, CHAT_AREAS);
}

export function useCreateTaskFromMessage() {
  return useWrite(
    ({ messageId, input }: { messageId: string; input: NewTaskInput }) =>
      api.chat.createTaskFromMessage(messageId, input),
    CHAT_CREATE_AREAS,
  );
}

export function useCreateRequestFromMessage() {
  return useWrite(
    ({
      messageId,
      input,
      signal,
    }: {
      messageId: string;
      input: api.NewRequestInput;
      signal?: AbortSignal;
    }) => api.chat.createRequestFromMessage(messageId, input, signal ? { signal } : {}),
    CHAT_CREATE_AREAS,
  );
}

// --- @Claude nei thread: fermare, rifare, la domanda, le proposte (R-G1, R-G4) ---

/** Le domande di @Claude a chi guarda, nei thread in cui l'ha chiamato (per «Da decidere»). */
export function useChatClaudeQuestions() {
  const me = useSessionPersonId();
  useChatChanges();
  return useQuery({
    queryKey: queryKeys.chatClaudeQuestions(me),
    queryFn: api.chat.listClaudeQuestions,
    // Le domande di @Claude nella Chat sono della fetta 3 (`chat-claude`).
    enabled: featureIntegrated("chat") && featureIntegrated("chat-claude"),
  });
}

export function useStopClaudeReply() {
  return useWrite(api.chat.stopClaudeReply, CHAT_AREAS);
}

export function useRetryClaudeReply() {
  return useWrite(api.chat.retryClaudeReply, CHAT_AREAS);
}

/** Risponde alla domanda di @Claude (solo chi l'ha chiamato): la risposta continua. */
export function useAnswerChatClaudeQuestion() {
  return useWrite(
    ({
      messageId,
      questionId,
      answer,
    }: {
      messageId: string;
      questionId: string;
      answer: { optionIndex: number | null; text: string | null };
    }) => api.chat.answerChatClaudeQuestion(messageId, questionId, answer),
    [...CHAT_AREAS, ...DECIDE_AREAS],
  );
}

/** Le proposte di una risposta di @Claude: le stesse aree della conversazione, più la Chat. */
const CHAT_PROPOSAL_AREAS = [...PROPOSAL_AREAS, ...CHAT_AREAS] as const;

export function useConfirmChatProposal() {
  return useWrite(
    ({
      messageId,
      proposalId,
      actionIndexes,
      edited,
    }: {
      messageId: string;
      proposalId: string;
      actionIndexes?: number[];
      /** Build app: i valori di «Edit», confermati dal server. */
      edited?: { index: number; args: Record<string, unknown> }[];
    }) =>
      api.chat.confirmChatProposal(messageId, proposalId, {
        ...(actionIndexes ? { actionIndexes } : {}),
        ...(edited ? { edited } : {}),
      }),
    [...CHAT_PROPOSAL_AREAS, ...CLAUDE_AREA9_AREAS],
    { viewer: true },
  );
}

export function useCancelChatProposal() {
  return useWrite(
    ({ messageId, proposalId }: { messageId: string; proposalId: string }) =>
      api.chat.cancelChatProposal(messageId, proposalId),
    CHAT_AREAS,
  );
}

/** «Modifica»: gli argomenti per aprire il dialogo dell'azione; non scrive nulla. */
export function useEditChatProposal() {
  return useMutation({
    mutationFn: ({ messageId, proposalId }: { messageId: string; proposalId: string }) =>
      api.chat.editChatProposal(messageId, proposalId),
  });
}

/** Il download di un allegato della Chat (fetta 4) o di una task: non scrive nulla, non rilegge nulla. */
export function useDownloadAttachment(of: "chat" | "task") {
  return useMutation({
    mutationFn: (attachmentId: string) =>
      of === "chat"
        ? api.chat.downloadAttachment(attachmentId)
        : api.downloadTaskAttachment(attachmentId),
  });
}

export function useCompleteEditedChatProposal() {
  return useWrite(
    ({
      messageId,
      proposalId,
      resultCodes,
    }: {
      messageId: string;
      proposalId: string;
      resultCodes: string[];
    }) => api.chat.completeEditedChatProposal(messageId, proposalId, resultCodes),
    CHAT_PROPOSAL_AREAS,
  );
}

export interface ChatStream {
  /** I messaggi arrivati (o cambiati) dal vivo dopo l'iscrizione, per id: da unire alla pagina letta. */
  messages: ChatMessageView[];
  /**
   * `not_found`: il canale (o il thread) non esiste o chi guarda non lo legge;
   * `closed`: non lo legge più; `limit`: troppi stream aperti in questa finestra.
   */
  error: string | null;
}

const EMPTY_CHAT_STREAM: ChatStream = { messages: [], error: null };

/**
 * Unisce un messaggio dello stream all'elenco: un id già presente si
 * sostituisce (modifica, reazione, eliminazione, riassunto del thread), uno
 * nuovo va in fondo. Mai doppi. Serve anche per unire lo stream alla pagina.
 */
export function mergeChatMessage(
  messages: readonly ChatMessageView[],
  message: ChatMessageView,
): ChatMessageView[] {
  const index = messages.findIndex((m) => m.id === message.id);
  if (index === -1) return [...messages, message];
  const next = messages.slice();
  next[index] = message;
  return next;
}

/** Iscrive chi guarda a un flusso della Chat, finché la persona e l'id restano gli stessi. */
function useChatStream(streamId: api.chat.ChatStreamId): ChatStream {
  const me = useSessionPersonId();
  const key = `${me}\u0000${streamId}`;
  const [stream, setStream] = useState<ChatStream & { key: string }>({
    ...EMPTY_CHAT_STREAM,
    key,
  });
  useEffect(() => {
    let messages: ChatMessageView[] = [];
    let active = true;
    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = api.chat.subscribeChat(
        streamId,
        (message) => {
          messages = mergeChatMessage(messages, message);
          if (active) setStream({ key, messages, error: null });
        },
        {
          // `limit`: troppi stream aperti in questa finestra (il main); i messaggi letti restano.
          onConnection: (connection) => {
            unsubscribe = null;
            if (active)
              setStream({
                key,
                messages: connection === "limit" ? messages : [],
                error: connection,
              });
          },
        },
      );
      setStream({ key, messages, error: null });
    } catch (error) {
      setStream({ key, messages, error: error instanceof Error ? error.message : String(error) });
    }
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [key, streamId]);
  if (stream.key !== key) return EMPTY_CHAT_STREAM;
  return { messages: stream.messages, error: stream.error };
}

/**
 * I messaggi del canale che arrivano o cambiano dal vivo (radici, risposte
 * «anche nel canale», riassunti dei thread): la pagina letta con
 * `useChannelMessages` li unisce con `mergeChatMessage`. Cambiando persona o
 * canale la vecchia iscrizione si chiude e nulla resta a schermo.
 */
export function useChannelStream(channelId: string): ChatStream {
  return useChatStream(api.chat.channelStream(channelId));
}

/** Le risposte (e la radice aggiornata) di un thread, dal vivo. */
export function useThreadStream(rootId: string): ChatStream {
  return useChatStream(api.chat.threadStream(rootId));
}

// --- Docs (area 5) -------------------------------------------------------------

/** Le scritture dei Docs ricaricano i Docs; una pagina tolta o cambiata anche citazioni e «#». */
const DOCS_AREAS = ["docs"] as const;
const DOCS_PAGE_AREAS = ["docs", "citations", "codeCitations", "mentions"] as const;

/** Mentre una generazione o un grafo è in coda o in corso la lettura si ripete da sola (come il web). */
const DOCS_REFRESH_MS = 1000;
const LIVE_STATUSES: readonly string[] = ["queued", "running"];
const inFlight = (s: { generation: DocGeneration; graph: GraphState } | null | undefined) =>
  !!s && (LIVE_STATUSES.includes(s.generation.status) || LIVE_STATUSES.includes(s.graph.status));

/**
 * Quando una generazione o un grafo finisce (in corso → non più) le pagine
 * sono cambiate (commit, avviso di pagina vecchia, albero): si ricarica
 * tutta l'area Docs, anche ciò che non si ripeteva da solo. Il cambio di
 * persona riparte da capo (nessun «prima» della persona precedente).
 */
function useDocsSettled(live: boolean) {
  const me = useSessionPersonId();
  const invalidate = useInvalidate(DOCS_PAGE_AREAS);
  const was = useRef({ me, live });
  useEffect(() => {
    const before = was.current;
    was.current = { me, live };
    if (before.me === me && before.live && !live) void invalidate();
  });
}

export function useDocSpaces(projectId: string, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  const query = useQuery({
    queryKey: queryKeys.docSpaces(me, projectId),
    queryFn: () => api.docs.listDocSpaces(projectId),
    enabled: enabled && featureIntegrated("docs"),
    refetchInterval: (query) => (query.state.data?.some(inFlight) ? DOCS_REFRESH_MS : false),
  });
  useDocsSettled(!!query.data?.some(inFlight));
  return query;
}

export function useDocSpace(repositoryId: string) {
  const me = useSessionPersonId();
  const query = useQuery({
    queryKey: queryKeys.docSpace(me, repositoryId),
    queryFn: () => api.docs.getDocSpace(repositoryId),
    refetchInterval: (query) => (inFlight(query.state.data) ? DOCS_REFRESH_MS : false),
  });
  useDocsSettled(inFlight(query.data));
  return query;
}

export function useDocTree(repositoryId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.docTree(me, repositoryId),
    queryFn: () => api.docs.listDocTree(repositoryId),
  });
}

export function useDocPage(repositoryId: string, slug: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.docPage(me, repositoryId, slug),
    queryFn: () => api.docs.getDocPage(repositoryId, slug),
  });
}

export function useProjectDocsHome(projectId: string) {
  const me = useSessionPersonId();
  const query = useQuery({
    queryKey: queryKeys.docsHome(me, projectId),
    queryFn: () => api.docs.getProjectDocsHome(projectId),
    refetchInterval: (query) => (query.state.data?.spaces.some(inFlight) ? DOCS_REFRESH_MS : false),
  });
  useDocsSettled(!!query.data?.spaces.some(inFlight));
  return query;
}

/** La ricerca nei Docs (⌘K); con `repositoryId` solo in quello spazio. */
export function useDocSearch(q: string, repositoryId: string | null, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.docSearch(me, q, repositoryId),
    queryFn: () => api.docs.searchDocs(q, repositoryId ? { repositoryId } : {}),
    enabled: enabled && q.trim().length > 0,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

export function useCreateManualPage() {
  return useWrite(
    ({ repositoryId, input }: { repositoryId: string; input: ManualPageInput }) =>
      api.docs.createManualPage(repositoryId, input),
    DOCS_PAGE_AREAS,
  );
}

export function useUpdateManualPage() {
  return useWrite(
    ({ id, patch }: { id: string; patch: Partial<ManualPageInput> }) =>
      api.docs.updateManualPage(id, patch),
    DOCS_PAGE_AREAS,
  );
}

export function useDeleteManualPage() {
  return useWrite((id: string) => api.docs.deleteManualPage(id), DOCS_PAGE_AREAS);
}

export function useStartGeneration() {
  return useWrite((repositoryId: string) => api.docs.startGeneration(repositoryId), DOCS_AREAS);
}

export function useResumeGeneration() {
  return useWrite((repositoryId: string) => api.docs.resumeGeneration(repositoryId), DOCS_AREAS);
}

export function useGraphAction() {
  return useWrite(
    ({ repositoryId, kind }: { repositoryId: string; kind: GraphActionKind }) =>
      api.docs.graphAction(repositoryId, kind),
    DOCS_AREAS,
  );
}

/** Il brief di un repository (la sua vista nello spazio). */
export function useRepoBrief(repositoryId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.docBrief(me, repositoryId),
    queryFn: () => api.docs.getRepoBrief(repositoryId),
  });
}

/** Una domanda alla chat dei Docs: legge e basta, quindi non ricarica nulla. */
export function useAskDocs() {
  // Lotto 7, §2: `onText` riceve il testo che cresce mentre arriva.
  return useMutation({
    mutationFn: ({ onText, ...q }: DocsQuestion & { onText?: (soFar: string) => void }) =>
      api.docs.askDocs(q, onText),
  });
}

/**
 * Una visita alla pagina («più lette»): fire-and-forget. Non ricarica i Docs:
 * le «più lette» si aggiornano alla prossima lettura (review della fetta 1
 * dell'area 5, punto 6).
 */
export function useRecordDocView() {
  return useMutation({ mutationFn: (pageId: string) => api.docs.recordDocView(pageId) });
}

// --- Drive (area 5) ------------------------------------------------------------

/**
 * Le scritture del Drive ricaricano il Drive; quelle che tolgono, nascondono o
 * aggiungono un file anche citazioni, codici e «#» (un file che sparisce deve
 * sparire anche lì, R-G5).
 */
const DRIVE_AREAS = ["drive"] as const;
const DRIVE_FILE_AREAS = ["drive", "citations", "codeCitations", "mentions"] as const;

/**
 * Mentre un file è in elaborazione la lettura si ripete da sola, finché non è
 * pronto: ogni secondo nel prototipo; contro il server vero ogni 3 s
 * (decisione dell'orchestratrice, F3 dell'area 5), poi più di rado se dura
 * (review del renderer della F3): 10 s dopo 2 minuti, 30 s dopo 10 — la
 * semina dei file già caricati può durare ore.
 */
export function driveRefreshMs(elapsedMs = 0): number {
  if (!isAppBuild()) return 1000;
  if (elapsedMs < 2 * 60_000) return 3000;
  if (elapsedMs < 10 * 60_000) return 10_000;
  return 30_000;
}

/** Da quando ogni query del Drive vede un file in lettura (per il rallentamento). */
const readingSince = new Map<string, number>();

/** L'intervallo di una query del Drive: nessuno se non c'è niente in lettura. */
export function drivePollInterval(
  queryHash: string,
  processing: boolean,
  now = Date.now(),
): number | false {
  if (!processing) {
    readingSince.delete(queryHash);
    return false;
  }
  const since = readingSince.get(queryHash) ?? now;
  readingSince.set(queryHash, since);
  return driveRefreshMs(now - since);
}

const reading = (rows: readonly Pick<DriveFileRow, "content">[] | null | undefined) =>
  !!rows?.some((r) => r.content === "processing");

/**
 * Il Drive: di un progetto o, senza `projectId`, di tutti i progetti che vedo.
 * `poll`: si rilegge mentre un file è in lettura. Solo la query più stretta
 * della vista lo chiede (l'elenco che si guarda, o il dettaglio aperto), mai
 * la colonna né le query di contorno della pagina: altrimenti le richieste
 * si moltiplicano per il numero di query aperte.
 */
export function useDriveFiles(
  filters: DriveFilters,
  { enabled = true, poll = false, syncing = false } = {},
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.driveFiles(me, filters),
    queryFn: () => api.drive.listDriveFiles(filters),
    enabled,
    refetchInterval: (query) =>
      // Una cartella che si sincronizza porta file nuovi: si rilegge (review F5b, 4).
      syncing
        ? FOLDER_SYNC_POLL_MS
        : poll
          ? drivePollInterval(query.queryHash, reading(query.state.data))
          : false,
  });
}

/** Ogni quanto si rileggono cartelle e file mentre una cartella si sincronizza. */
export const FOLDER_SYNC_POLL_MS = 3000;

/** Il dettaglio di un file (non conta un'apertura); `null` se non c'è per chi guarda. */
export function useDriveFile(id: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.driveFile(me, id ?? ""),
    queryFn: () => api.drive.getDriveFile(id!),
    enabled: id !== null,
    refetchInterval: (query) =>
      drivePollInterval(query.queryHash, query.state.data?.content === "processing"),
  });
}

export function useFolderLinks(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.folderLinks(me, projectId),
    queryFn: () => api.drive.listFolderLinks(projectId),
    // Le cartelle collegate sono di Google (area 6).
    enabled: featureIntegrated("google"),
    // Review F5b (4): mentre una cartella si sincronizza (lo fa il worker), si rilegge.
    refetchInterval: (query) =>
      (query.state.data ?? []).some((l) => l.syncing) ? FOLDER_SYNC_POLL_MS : false,
  });
}

/** Quante persone leggono il Drive del progetto (membri e full admin, senza Claude). */
export function useDriveReaderCount(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.driveReaders(me, projectId),
    queryFn: () => api.drive.countDriveReaders(projectId),
  });
}

/** Le cartelle collegate da me (quelle che scollegare l'account ferma). */
export function useMyFolderLinks(enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.myFolderLinks(me),
    queryFn: () => api.drive.listMyFolderLinks(),
    enabled,
  });
}

/** I Workspace da cui collegare la casella (vuoto nel prototipo; più d'uno = si sceglie). */
export function useGoogleWorkspaces(enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: [...queryKeys.googleAccount(me), "workspaces"] as const,
    queryFn: () => api.drive.listGoogleWorkspaces(),
    enabled,
  });
}

/** L'account Google personale di chi guarda (collegato, scaduto o `null`). */
export function useGoogleAccount() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.googleAccount(me),
    queryFn: () => api.drive.getGoogleAccount(),
  });
}

/**
 * La ricerca nei file del Drive (da 2 caratteri): nel Drive e in ⌘K. Mostra
 * i risultati, non conta aperture. Mentre si scrive restano quelli di prima
 * (della stessa persona).
 */
export function useDriveSearch(q: string, scope: DriveSearchScope = {}, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.driveSearch(me, q, scope),
    queryFn: () => api.drive.searchDrive(q, scope),
    // ⌘K la chiede anche fuori dal Drive: nella build app solo col Drive integrato.
    enabled: enabled && featureIntegrated("drive") && q.trim().length >= MIN_QUERY,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

/**
 * Prima di aprire un risultato di ricerca: il file c'è ancora per chi guarda?
 * Rilegge il dettaglio (non conta un'apertura). Tolto, nascosto o permesso
 * perso fra la ricerca e il clic → `false` (shape drive-search.md §5).
 */
export function useDriveFileStillThere() {
  const fileIfThere = useDriveFileIfStillThere();
  return useCallback((id: string) => fileIfThere(id).then((file) => file !== null), [fileIfThere]);
}

/**
 * Come `useDriveFileStillThere`, ma dà il file riletto (o `null`): chi apre
 * da una citazione ha solo l'id, e serve sapere se è Google o un caricato.
 */
export function useDriveFileIfStillThere() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useCallback(
    (id: string) =>
      client
        .fetchQuery({
          queryKey: queryKeys.driveFile(me, id),
          queryFn: () => api.drive.getDriveFile(id),
          staleTime: 0,
        })
        .then((file) => (file && !file.hidden ? file : null))
        .catch(() => null),
    [client, me],
  );
}

/** Il selettore di «Collega una cartella». */
export function useGoogleFolders(projectId: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.googleFolders(me, projectId),
    queryFn: () => api.drive.listGoogleFolders(projectId),
    enabled,
  });
}

/** Il selettore di «Aggiungi da Google Drive». */
export function useGoogleFiles(projectId: string, q: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.googleFiles(me, projectId, q),
    queryFn: () => api.drive.listGoogleFiles(projectId, q),
    enabled,
    // Mentre si scrive restano i file di prima (della stessa persona).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

export function useUploadFiles() {
  return useWrite(
    ({
      projectId,
      files,
      options,
    }: {
      projectId: string;
      files: DriveUploadInput[];
      options?: DriveUploadOptions;
    }) => api.drive.uploadFiles(projectId, files, options),
    DRIVE_FILE_AREAS,
  );
}

/** «Save to Drive» da un allegato della Chat o di un'email: nel progetto del canale o in quello scelto. */
export function useSaveAttachmentToDrive() {
  return useWrite(
    ({
      attachmentId,
      input,
      target,
    }: {
      attachmentId: string;
      input: DriveUploadInput;
      target: { projectId: string; channelProject: boolean; mail?: { messageId: string; index: number } };
    }) => api.drive.saveAttachmentToDrive(attachmentId, input, target),
    DRIVE_FILE_AREAS,
  );
}

// --- le cartelle native del Drive (fetta 1 di clienti e cartelle, 4 dic 2026) ---

/** Il contenuto di una cartella (null = la radice): percorso, sottocartelle, caricati. */
export function useDriveFolderContents(
  projectId: string,
  folderId: string | null,
  { enabled = true, poll = false } = {},
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.driveFolderContents(me, projectId, folderId),
    queryFn: () => api.drive.listDriveFolderContents(projectId, folderId),
    enabled: enabled && projectId !== "",
    placeholderData: keepPreviousData,
    // Una cartella che non c'è non si riprova: la pagina lo dice subito.
    retry: (count, error) => !(error instanceof Error && error.message === "not_found") && count < 2,
    // `poll`: come l'elenco (`useDriveFiles`), solo la query più stretta della
    // vista si rilegge mentre un file è in lettura, col rallentamento di F3.
    refetchInterval: (query) =>
      poll ? drivePollInterval(query.queryHash, reading(query.state.data?.files)) : false,
  });
}

/** Tutto l'albero vivo del progetto (il selettore di «Move»). */
export function useDriveFolders(projectId: string, { enabled = true } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.driveFolderTree(me, projectId),
    queryFn: () => api.drive.listDriveFolders(projectId),
    enabled: enabled && projectId !== "",
  });
}

export function useCreateDriveFolder() {
  return useWrite(
    ({ projectId, parentId, name }: { projectId: string; parentId: string | null; name: string }) =>
      api.drive.createDriveFolder(projectId, { parentId, name }),
    DRIVE_FILE_AREAS,
  );
}

export function useUpdateDriveFolder() {
  return useWrite(
    ({ id, ...patch }: { id: string; name?: string; parentId?: string | null }) =>
      api.drive.updateDriveFolder(id, patch),
    DRIVE_FILE_AREAS,
  );
}

export function useDeleteDriveFolder() {
  return useWrite((id: string) => api.drive.deleteDriveFolder(id), DRIVE_FILE_AREAS);
}

export function useMoveDriveFile() {
  return useWrite(
    ({ id, folderId }: { id: string; folderId: string | null }) => api.drive.moveDriveFile(id, folderId),
    DRIVE_FILE_AREAS,
  );
}

export function useDeleteDriveFile() {
  return useWrite((id: string) => api.drive.deleteDriveFile(id), DRIVE_FILE_AREAS);
}

export function useRemoveGoogleFile() {
  return useWrite((id: string) => api.drive.removeGoogleFile(id), DRIVE_FILE_AREAS);
}

export function useSetDriveHidden() {
  return useWrite(
    ({ id, hidden }: { id: string; hidden: boolean }) => api.drive.setHidden(id, hidden),
    DRIVE_FILE_AREAS,
  );
}

export function useLinkFolder() {
  return useWrite(
    ({ projectId, googleFolderId }: { projectId: string; googleFolderId: string }) =>
      api.drive.linkFolder(projectId, googleFolderId),
    DRIVE_FILE_AREAS,
  );
}

export function useUnlinkFolder() {
  return useWrite((linkId: string) => api.drive.unlinkFolder(linkId), DRIVE_FILE_AREAS);
}

export function useSyncFolder() {
  return useWrite((linkId: string) => api.drive.syncFolder(linkId), DRIVE_FILE_AREAS);
}

export function useAddGoogleFile() {
  return useWrite(
    ({ projectId, googleFileId }: { projectId: string; googleFileId: string }) =>
      api.drive.addGoogleFile(projectId, googleFileId),
    DRIVE_FILE_AREAS,
  );
}

/**
 * Un'apertura (anteprima intera, «Apri in Google Drive», download): solo
 * questi tre gesti la chiamano, mai una lettura. Ricarica anche le
 * citazioni: la scheda al passaggio di un gettone mostra le aperture.
 */
export function useRecordDriveOpen() {
  return useWrite(
    ({ fileId, via }: { fileId: string; via: DriveOpen["via"] }) =>
      api.drive.recordOpen(fileId, via),
    ["drive", "citations"],
  );
}

export function useRetryExtraction() {
  return useWrite((id: string) => api.drive.retryExtraction(id), DRIVE_AREAS);
}

/**
 * Collegare o scollegare l'account Google cambia cosa si vede di Google — i
 * file delle mie cartelle del Drive, Posta, Calendario e
 * scheda di preparazione: un «Reconnect» dal Calendario o dalla Home toglie
 * subito l'avviso di collegamento scaduto.
 */
export const GOOGLE_AREAS = [...DRIVE_FILE_AREAS, "mail", "calendar", "meeting"] as const;

/** «Collega» (o «Ricollega»); nella build app, con più Workspace, quello scelto. */
export function useConnectGoogle() {
  return useWrite(
    (options: ConnectGoogleOptions | void) => api.drive.connectGoogle(options ?? {}),
    GOOGLE_AREAS,
  );
}

export function useDisconnectGoogle() {
  return useWrite(() => api.drive.disconnectGoogle(), GOOGLE_AREAS);
}

// --- Posta (area 6) -----------------------------------------------------------

/** Ogni scrittura della Posta ricarica la Posta (e le email della scheda di preparazione). */
const MAIL_AREAS = ["mail", "meeting"] as const;

/** Mentre una casella si allinea o un'email è in analisi la lettura si ripete da sola. */
const MAIL_REFRESH_MS = 1000;
const analysing = (rows: readonly Pick<MailThreadRow, "analysing">[] | null | undefined) =>
  !!rows?.some((r) => r.analysing);
const syncing = (boxes: readonly Pick<MailboxView, "sync">[] | null | undefined) =>
  !!boxes?.some((b) => b.sync === "syncing");

/** L'elenco della Posta per conversazione, coi filtri. */
export function useMailThreads(filters: MailThreadFilters = {}, { enabled = true } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailThreads(me, filters),
    queryFn: () => api.mail.listMailThreads(filters),
    enabled,
    refetchInterval: (query) => (analysing(query.state.data) ? MAIL_REFRESH_MS : false),
  });
}

/** Una conversazione: i messaggi che vedo. Invisibile o inesistente → errore `not_found`. */
/** La conversazione di un messaggio che vedo (area 7: l'email di un'esecuzione); altrimenti `null`. */
export function useMailThreadOfMessage(messageId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailThreadOfMessage(me, messageId ?? ""),
    queryFn: () => api.mail.threadOfMessage(messageId!),
    enabled: messageId !== null,
  });
}

export function useMailThread(threadId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailThread(me, threadId ?? ""),
    queryFn: () => api.mail.getMailThread(threadId!),
    enabled: threadId !== null,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.messages.some((m) => m.classification.state === "pending")
        ? MAIL_REFRESH_MS
        : false,
  });
}

/** Le mie caselle, con «vecchia» e «scaduta». */
export function useMailboxes() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailboxes(me),
    queryFn: () => api.mail.listMailboxes(),
    refetchInterval: (query) => (syncing(query.state.data) ? MAIL_REFRESH_MS : false),
  });
}

/** «Email importanti» della Home: alte e non lette. */
export function useImportantMail() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.importantMail(me),
    queryFn: () => api.mail.listImportantMail(),
  });
}

/**
 * «Clienti in attesa» della Home (area 8): dalla posta delle mie caselle,
 * coi giudizi di Claude. Si rilegge ogni minuto (un thread «da valutare»
 * diventa una riga col motivo, o sparisce).
 */
export function useMailWaitingCustomers() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailWaitingCustomers(me),
    queryFn: () => api.mail.listWaitingCustomers(),
    refetchInterval: 60_000,
  });
}

/** La ricerca nella posta (⌘K, da 2 caratteri). Mentre si scrive restano i risultati di prima. */
export function useMailSearch(q: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailSearch(me, q),
    queryFn: () => api.mail.searchMail(q),
    enabled: enabled && q.trim().length >= MIN_QUERY,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

export function useMarkMailRead() {
  return useWrite((threadId: string) => api.mail.markRead(threadId), MAIL_AREAS);
}

export function useMarkMailUnread() {
  return useWrite((threadId: string) => api.mail.markUnread(threadId), MAIL_AREAS);
}

/**
 * «Aggiorna ora»: appena la casella è «in allineamento» la Posta si rilegge
 * (la casella lo mostra); di nuovo quando l'allineamento finisce, così la
 * posta arrivata entra in elenco «in analisi»; e un'ultima volta quando la
 * sua classificazione è finita, così l'importanza arriva anche alle
 * «Email importanti», che non si rileggono da sole.
 */
export function useSyncMailbox() {
  const invalidate = useInvalidate(MAIL_AREAS);
  return useMutation({
    mutationFn: async (email: string) => {
      await api.mail.syncMailbox(email);
      void invalidate();
      await api.mail.whenMailSynced();
      void invalidate();
      await api.mail.whenMailIdle();
    },
    onSettled: invalidate,
  });
}

export function useSetProposalsEnabled() {
  return useWrite(
    ({ email, on }: { email: string; on: boolean }) => api.mail.setProposalsEnabled(email, on),
    MAIL_AREAS,
  );
}

/**
 * «Riproponi» un'email la cui analisi è fallita: si rilegge subito («in
 * analisi») e di nuovo a classificazione finita (vedi `useSyncMailbox`).
 */
export function useReproposeMessage() {
  const invalidate = useInvalidate(MAIL_AREAS);
  return useMutation({
    mutationFn: async (id: string) => {
      await api.mail.reproposeMessage(id);
      void invalidate();
      await api.mail.whenMailIdle();
    },
    onSettled: invalidate,
  });
}

// Le proposte condivise della posta. Una conferma crea task, richieste,
// decisioni e traguardi, e può aggiungere una persona al progetto: rilegge
// quelle aree oltre alla Posta. Le altre decisioni cambiano solo la Posta.

const MAIL_CONFIRM_AREAS = [
  ...MAIL_AREAS,
  ...TASK_AREAS,
  ...REQUEST_AREAS,
  ...DECISION_AREAS,
  ...MILESTONE_AREAS,
  ...PROJECT_AREAS,
] as const;

/** Le proposte che vedo, di un'email (`sourceId`) o per stato. */
export function useMailProposals(filters: MailProposalFilters = {}, { enabled = true } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailProposals(me, filters),
    queryFn: () => api.mail.listMailProposals(filters),
    enabled,
  });
}

/** Una proposta, con `canConfirm`, `canHand`, gli incaricati fuori progetto e chi ha deciso. */
export function useMailProposal(id: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailProposal(me, id ?? ""),
    queryFn: () => api.mail.getMailProposal(id!),
    enabled: id !== null,
    retry: false,
  });
}

/** Le proposte della posta che aspettano me («Da decidere», `kind: "mailProposal"`). */
export function useMailProposalDecisions() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailDecisions(me),
    queryFn: () => api.mail.listMailDecisions(),
    enabled: featureIntegrated("mail"),
  });
}

/**
 * Decidere una proposta della posta ADESSO (vedi `useAnswerDecisionNow`): per
 * l'«Undo» di «Da decidere». La chiamata parte in questo istante, con la
 * sessione di chi decide, e alla fine si rileggono le aree che la conferma
 * cambia.
 */
export function useDecideMailProposalNow() {
  const invalidate = useInvalidate(MAIL_CONFIRM_AREAS);
  const settle = async <R>(call: Promise<R>): Promise<R> => {
    try {
      return await call;
    } finally {
      await invalidate();
    }
  };
  return {
    confirm: (id: string, input: api.mail.ConfirmMailProposalInput) =>
      settle(api.mail.confirmMailProposal(id, input)),
    alreadyDone: (id: string, input: api.mail.AlreadyDoneMailProposalInput) =>
      settle(api.mail.alreadyDoneMailProposal(id, input)),
    ignore: (id: string) => settle(api.mail.ignoreMailProposal(id)),
    hand: (id: string) => settle(api.mail.handMailProposal(id)),
    /** Rilegge la proposta dopo un `already_handled`: chi l'ha decisa, come, cosa è nato. */
    read: (id: string) => api.mail.getMailProposal(id),
  };
}

export function useConfirmMailProposal() {
  return useWrite(
    ({ id, ...input }: { id: string } & api.mail.ConfirmMailProposalInput) =>
      api.mail.confirmMailProposal(id, input),
    MAIL_CONFIRM_AREAS,
  );
}

/** «Già fatta»: come la conferma, con i risultati nati già chiusi (rilegge le stesse aree). */
export function useAlreadyDoneMailProposal() {
  return useWrite(
    ({ id, ...input }: { id: string } & api.mail.AlreadyDoneMailProposalInput) =>
      api.mail.alreadyDoneMailProposal(id, input),
    MAIL_CONFIRM_AREAS,
  );
}

export function useIgnoreMailProposal() {
  return useWrite((id: string) => api.mail.ignoreMailProposal(id), MAIL_AREAS);
}

export function useHandMailProposal() {
  return useWrite((id: string) => api.mail.handMailProposal(id), MAIL_AREAS);
}

export function useChooseMailProject() {
  return useWrite(
    ({ id, projectId }: { id: string; projectId: string }) =>
      api.mail.chooseProjectFor(id, projectId),
    MAIL_AREAS,
  );
}

export function useReassignMailProposal() {
  return useWrite(
    ({ id, projectId }: { id: string; projectId: string }) =>
      api.mail.reassignMailProposal(id, projectId),
    MAIL_AREAS,
  );
}

// Scrivere dalla Posta: bozze, invio con «Annulla», invio fallito, la bozza
// di Claude. Allo scadere della sua finestra di «Annulla» un invio cambia la Posta di chi l'ha
// scritto E dei destinatari: la rilettura di allora vale per ogni persona
// (anche se nel frattempo si guarda come un'altra), non solo per chi ha
// premuto «Invia».

/** La bozza di una conversazione (o dell'email nuova) in una modalità: salvata o nuova. */
export function useMailDraft(
  threadId: string | null,
  mode: MailDraft["mode"],
  { enabled = true } = {},
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailDraft(me, threadId, mode),
    queryFn: () => api.mail.getDraft(threadId, mode),
    enabled,
    retry: false,
  });
}

/** I limiti della casella (quelli di Gmail) e la finestra dell'«Annulla», per la UI. */
export const MAIL_LIMITS = {
  attachments: api.mail.MAIL_MAX_ATTACHMENTS,
  bytes: api.mail.MAIL_MAX_BYTES,
  undoMs: api.mail.MAIL_UNDO_MS,
} as const;

/**
 * Legge ADESSO la bozza di una modalità (non dalla cache): la casella la
 * prende all'apertura e passando fra Rispondi, Rispondi a tutti e Inoltra,
 * dopo aver salvato il corpo — così destinatari e oggetto sono rifatti e il
 * corpo resta [A 1].
 */
export function useLoadMailDraft() {
  const client = useQueryClient();
  const me = useSessionPersonId();
  return useCallback(
    (threadId: string | null, mode: MailDraft["mode"], slot?: string) =>
      client.fetchQuery({
        queryKey: queryKeys.mailDraft(me, threadId, mode, slot ?? null),
        queryFn: () => api.mail.getDraft(threadId, mode, slot),
        staleTime: 0,
        retry: false,
      }),
    [client, me],
  );
}

/** Le mie bozze, dalla più recente (la riga «Bozza» in elenco). */
export function useMailDrafts({ enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailDrafts(me),
    queryFn: () => api.mail.listDrafts(),
    enabled,
  });
}

/** I destinatari suggeriti mentre si scrive (team, poi la mia posta). */
export function useRecipientSuggestions(q: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.mailRecipients(me, q),
    queryFn: () => api.mail.suggestRecipients(q),
    enabled: enabled && q.trim().length > 0,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

export function useSaveMailDraft() {
  return useWrite((draft: api.mail.MailDraftInput) => api.mail.saveDraft(draft), MAIL_AREAS);
}

/**
 * Salva la bozza SUBITO, fuori da React Query: per il cambio di persona
 * (`onBeforePersonaChange`), dove la sessione è ancora di chi scriveva solo
 * finché non si torna al ciclo degli eventi — `gate` la legge qui, in modo
 * sincrono, e una mutazione la leggerebbe dopo, a persona già cambiata. La
 * Posta della persona nuova si rilegge comunque da capo.
 */
export function saveMailDraftNow(draft: api.mail.MailDraftInput): Promise<unknown> {
  return api.mail.saveDraft(draft).catch(() => undefined);
}

export function useDiscardMailDraft() {
  return useWrite((id: string) => api.mail.discardDraft(id), MAIL_AREAS);
}

export function useAttachDriveFileToDraft() {
  return useWrite(
    ({ draftId, driveFileId }: { draftId: string; driveFileId: string }) =>
      api.mail.attachDriveFile(draftId, driveFileId),
    MAIL_AREAS,
  );
}

/** Rilegge la Posta di tutti quando un invio esce dalla sua finestra di «Annulla». */
function useAfterSendWindow() {
  const client = useQueryClient();
  return (messageId: string) =>
    void api.mail.whenSendSettled(messageId).then(() =>
      client.invalidateQueries({
        predicate: (query) => query.queryKey[0] === "as" && query.queryKey[2] === "mail",
      }),
    );
}

/**
 * «Invia» (e «Riprova»): risolve subito con `undoUntil`, per l'avviso
 * «Annulla»; la Posta si rilegge ora («Invio…») e allo scadere della finestra.
 */
export function useSendMailDraft() {
  const invalidate = useInvalidate(MAIL_AREAS);
  const afterWindow = useAfterSendWindow();
  return useMutation({
    mutationFn: async (id: string) => {
      const result = await api.mail.sendDraft(id);
      afterWindow(result.messageId);
      return result;
    },
    onSettled: invalidate,
  });
}

export function useRetryMailSend() {
  const invalidate = useInvalidate(MAIL_AREAS);
  const afterWindow = useAfterSendWindow();
  return useMutation({
    mutationFn: async (messageId: string) => {
      const result = await api.mail.retrySend(messageId);
      afterWindow(result.messageId);
      return result;
    },
    onSettled: invalidate,
  });
}

/** «Annulla» entro la finestra (5 s nel prototipo, 10 s dal server): la bozza torna (unita a una più recente, con gli allegati rimasti fuori); oltre: `too_late`. */
export function useUndoMailSend() {
  return useWrite((messageId: string) => api.mail.undoSend(messageId), MAIL_AREAS);
}

/** L'«Undo» di «Discard»: la bozza torna (unita a una più recente, con gli allegati rimasti fuori). */
export function useRestoreDiscardedMailDraft() {
  return useWrite(
    (snapshot: api.mail.MailDraftInput) => api.mail.restoreDiscardedDraft(snapshot),
    MAIL_AREAS,
  );
}

/** «Elimina» o «Modifica» un invio fallito: la bozza torna (unita a una più recente, se c'è). */
export function useDeleteFailedMailSend() {
  return useWrite((messageId: string) => api.mail.deleteFailedSend(messageId), MAIL_AREAS);
}

// --- Calendario (area 6) -------------------------------------------------------

/**
 * Le scritture del Calendario ricaricano il Calendario e la Posta (le
 * proposte del calendario stanno lì: una risposta o un progetto le cambiano)
 * e la scheda di preparazione (un progetto o un orario la accendono o spengono).
 */
const CALENDAR_AREAS = ["calendar", "mail", "meeting"] as const;

/**
 * Configurare una serie o allinearsi può far agire da sola una serie con
 * «Agisci da solo» (`settleAutomatically`): nascono traguardi e richieste.
 * Si rileggono anche task, richieste, traguardi e decisioni; «Da decidere»
 * della posta sta già in `mail`.
 */
const CALENDAR_WORK_AREAS = [
  ...CALENDAR_AREAS,
  ...TASK_AREAS,
  ...REQUEST_AREAS,
  ...MILESTONE_AREAS,
  ...DECISION_AREAS,
] as const;

/** Mentre un evento si salva o il calendario si allinea la lettura si ripete da sola. */
const CALENDAR_REFRESH_MS = 1000;
const saving = (events: readonly Pick<CalendarEventView, "save">[] | null | undefined) =>
  !!events?.some((e) => e.save?.state === "saving");

/**
 * La finestra che Stubwise legge da Google (`now − 30 → now + 60` giorni, a
 * giorni interi UTC): la griglia ne segna i bordi. Non è una lettura: è una
 * regola dell'orologio del prototipo.
 */
export const calendarReadWindow = (): { from: string; to: string } => api.calendar.calendarWindow();

/** Gli eventi che vedo nell'intervallo, dentro la finestra letta. */
export function useCalendarEvents(range: { from: string; to: string }, { enabled = true } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.calendarEvents(me, range),
    queryFn: () => api.calendar.listEvents(range),
    enabled,
    refetchInterval: (query) => (saving(query.state.data) ? CALENDAR_REFRESH_MS : false),
  });
}

/** Un evento con la sua serie. Invisibile, inesistente o fuori finestra → errore `not_found`. */
export function useCalendarEvent(id: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.calendarEvent(me, id ?? ""),
    queryFn: () => api.calendar.getEvent(id!),
    enabled: id !== null,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.save?.state === "saving" ? CALENDAR_REFRESH_MS : false,
  });
}

/** Le serie ricorrenti che vedo, anche senza date nella finestra. */
export function useCalendarSeries() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.calendarSeries(me),
    queryFn: () => api.calendar.listSeries(),
  });
}

/** Il mio calendario col suo allineamento («vecchio», «scaduto»). */
export function useCalendars() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.calendars(me),
    queryFn: () => api.calendar.listCalendars(),
    refetchInterval: (query) =>
      query.state.data?.some((c) => c.sync === "syncing") ? CALENDAR_REFRESH_MS : false,
  });
}

/** Libero/occupato degli ospiti del team (mai titoli). */
export function useFreeBusy(personIds: readonly string[], from: string, to: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.freeBusy(me, personIds, from, to),
    queryFn: () => api.calendar.freeBusy([...personIds], from, to),
    enabled: personIds.length > 0,
  });
}

/** «Prossimi appuntamenti» della Home: da adesso a fine di domani. */
export function useUpcomingEvents() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.upcomingEvents(me),
    queryFn: () => api.calendar.listUpcomingEvents(),
  });
}

/**
 * La scheda di preparazione di un evento futuro o in corso: `null` se è
 * passato, senza progetto o se non sono membro; un evento che non vedo →
 * errore `not_found`.
 */
export function useMeetingPrep(eventId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.meetingPrep(me, eventId ?? ""),
    queryFn: () => api.calendar.getMeetingPrep(eventId!),
    enabled: eventId !== null,
    retry: false,
  });
}

/** «Meeting summary» di una riunione registrata: `null` per chi non c'era. */
export function useMeetingSummary(eventId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.meetingSummary(me, eventId ?? ""),
    queryFn: () => api.mail.getMeetingSummary(eventId!),
    enabled: eventId !== null,
  });
}

/** La riunione per nota (F5a, Q-A = a): il riassunto per l'invitato senza l'evento. */
export function useMeetingByNote(noteId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.meetingByNote(me, noteId ?? ""),
    queryFn: () => api.mail.getMeetingByNote(noteId!),
    enabled: noteId !== null,
  });
}

/** «Tasks from this meeting» per nota (R-I21, come `useTasksBornFrom`). */
export function useTasksOfNote(noteId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.tasksOfNote(me, noteId ?? ""),
    queryFn: () => api.mail.tasksOfNote(noteId!),
    enabled: noteId !== null,
  });
}

/** «Tasks from this meeting»: le task e le richieste nate, per chi le vede. */
export function useTasksBornFrom(eventId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.tasksBornFrom(me, eventId ?? ""),
    queryFn: () => api.mail.tasksBornFrom(eventId!),
    enabled: eventId !== null,
  });
}

/** «Trova un orario»: il primo spazio libero per tutti nella giornata. */
export function useFindFreeSlot() {
  return useMutation({
    mutationFn: ({
      personIds,
      durationMin,
      from,
    }: {
      personIds: string[];
      durationMin: number;
      from: string;
    }) => api.calendar.findFirstFreeSlot(personIds, durationMin, from),
  });
}

/**
 * Una scrittura verso Google: si rilegge subito («Salvataggio…») e di nuovo
 * quando il salvataggio è confermato o fallito.
 */
function useCalendarSave<TVars, TData>(
  mutationFn: (vars: TVars) => Promise<TData>,
  areas: readonly string[] = CALENDAR_AREAS,
) {
  const invalidate = useInvalidate(areas);
  const client = useQueryClient();
  const me = useSessionPersonId();
  return useMutation({
    mutationFn: async (vars: TVars) => {
      // L'evento in salvataggio entra negli elenchi PRIMA che Google risponda
      // (la build app aspetta la risposta: review F4, 5).
      const heard: string[] = [];
      const off = api.calendar.onSaving((e) => {
        heard.push(e.id);
        placeEvent(client, me, e as CalendarEventView);
      });
      let result: TData;
      try {
        result = await mutationFn(vars);
      } finally {
        off();
      }
      // L'evento scritto (in «Salvataggio…») entra SUBITO negli elenchi già
      // letti: la rilettura che segue può arrivare a salvataggio finito, e
      // il blocco deve comparire nel posto nuovo con la sua parola di stato.
      if (isEventView(result)) settleSaved(client, me, heard, result);
      void invalidate();
      await api.calendar.whenCalendarIdle();
      return result;
    },
    onSettled: invalidate,
  });
}

function isEventView(x: unknown): x is CalendarEventView {
  if (typeof x !== "object" || x === null) return false;
  const e = x as Partial<CalendarEventView>;
  return (
    typeof e.id === "string" &&
    typeof e.startsAt === "string" &&
    typeof e.endsAt === "string" &&
    typeof e.allDay === "boolean" &&
    typeof e.isOrganizer === "boolean" &&
    Array.isArray(e.attendees)
  );
}

export function useCreateEvent() {
  return useCalendarSave((input: CalendarEventInput) => api.calendar.createEvent(input));
}

export function useUpdateEvent() {
  return useCalendarSave(
    ({ id, patch, scope }: { id: string; patch: CalendarEventPatch; scope?: CalendarScope }) =>
      api.calendar.updateEvent(id, patch, scope),
  );
}

export function useMoveEvent() {
  return useCalendarSave(
    ({
      id,
      startsAt,
      endsAt,
      scope,
      allDay,
    }: {
      id: string;
      startsAt: string;
      endsAt: string;
      scope?: CalendarScope;
      /** Cambia anche «tutto il giorno» (solo per una data). */
      allDay?: boolean;
    }) => api.calendar.moveEvent(id, startsAt, endsAt, scope, allDay),
  );
}

export function useRespondEvent() {
  return useCalendarSave(
    ({ id, rsvp, note, scope }: { id: string; rsvp: Rsvp; note?: string; scope?: CalendarScope }) =>
      api.calendar.respond(id, rsvp, note, scope),
  );
}

/** «Riprova» un salvataggio fallito. */
export function useRetryEventSave() {
  return useCalendarSave((id: string) => api.calendar.retrySave(id));
}

/** «Annulla la modifica»: torna la versione di Google. */
export function useRevertEvent() {
  return useWrite((id: string) => api.calendar.revertEvent(id), CALENDAR_AREAS);
}

export function useDeleteEvent() {
  return useWrite(
    ({ id, scope }: { id: string; scope?: CalendarScope }) => api.calendar.deleteEvent(id, scope),
    CALENDAR_AREAS,
  );
}

/** La correzione del progetto di un evento (vale per tutti). */
export function useSetEventProject() {
  return useWrite(
    ({ id, projectId }: { id: string; projectId: string | null }) =>
      api.calendar.setEventProject(id, projectId),
    CALENDAR_AREAS,
  );
}

/** La configurazione di una serie; accesa senza progetto → `choose_project_first`. */
export function useConfigureSeries() {
  return useWrite(
    ({ id, patch }: { id: string; patch: CalendarSeriesPatch }) =>
      api.calendar.configureSeries(id, patch),
    CALENDAR_WORK_AREAS,
  );
}

/** «Aggiorna ora»: si rilegge subito («Aggiornamento…») e ad allineamento finito. */
export function useSyncCalendar() {
  return useCalendarSave(() => api.calendar.syncCalendar(), CALENDAR_WORK_AREAS);
}

export type ClaudeMailDraftState =
  | { status: "idle" }
  | { status: "writing"; text: string }
  | { status: "done" | "stopped"; outcome: api.mail.ClaudeDraftOutcome }
  | { status: "failed"; error: unknown };

/**
 * «Chiedi a Claude» nella casella: `start` fa arrivare la bozza a pezzi
 * (`writing.text`, il testo fin lì), `stop` la ferma tenendo il testo. Si
 * ferma da sola cambiando persona o smontando la casella. Non salva e non
 * invia nulla: chi la usa mette il testo nel campo (`placeDraft`).
 */
export function useClaudeMailDraft() {
  const me = useSessionPersonId();
  const [state, setState] = useState<ClaudeMailDraftState>({ status: "idle" });
  const current = useRef<api.mail.ClaudeDraftStream | null>(null);

  const stop = useCallback(() => {
    current.current?.stop();
  }, []);

  const start = useCallback((request: MailDraftRequest) => {
    current.current?.stop();
    setState({ status: "writing", text: "" });
    const stream = api.mail.streamClaudeDraft(request, (text) => {
      if (current.current === stream) setState({ status: "writing", text });
    });
    current.current = stream;
    stream.result.then(
      (outcome) => {
        if (current.current === stream)
          setState({ status: outcome.complete ? "done" : "stopped", outcome });
      },
      (error: unknown) => {
        if (current.current === stream) setState({ status: "failed", error });
      },
    );
  }, []);

  const reset = useCallback(() => {
    current.current?.stop();
    current.current = null;
    setState({ status: "idle" });
  }, []);

  // Un'altra persona, o la casella che si chiude: la bozza di prima si ferma e sparisce.
  useEffect(() => reset, [me, reset]);

  return { state, start, stop, reset };
}

// --- Automations (area 7) -----------------------------------------------------

/**
 * Un'esecuzione avanza in coda dopo la scrittura che la avvia o la sblocca,
 * e crea task, traguardi, richieste, email e notifiche: le scritture
 * ricaricano anche quelle aree.
 */
const AUTOMATION_AREAS = [
  "automations",
  ...TASK_AREAS,
  ...MILESTONE_AREAS,
  ...REQUEST_AREAS,
  "mail",
  // La campanella (inbox): avvisi dei passi «Avvisa» ed esecuzioni fallite.
  "notifications",
] as const;

/** Mentre un'esecuzione è in corso la lettura si ripete da sola. */
const AUTOMATION_REFRESH_MS = 1000;
const runningIn = (runs: readonly Pick<AutomationRunRow, "status">[] | null | undefined) =>
  !!runs?.some((r) => r.status === "running");

/**
 * Una scrittura delle Automations: ricarica subito, e di nuovo quando le
 * esecuzioni che ha messo in moto si fermano (un'attesa, la fine).
 */
function useAutomationWrite<TVars, TData>(mutationFn: (vars: TVars) => Promise<TData>) {
  const invalidate = useInvalidate(AUTOMATION_AREAS);
  return useMutation({
    mutationFn,
    onSettled: async () => {
      await invalidate();
      void api.automations.whenAutomationsIdle().then(invalidate);
    },
  });
}

/**
 * Un solo ascoltatore (montato in `AppLayout`): le esecuzioni le muovono
 * anche le scritture delle altre aree — una task chiusa sblocca un'attesa,
 * una task o un'email nuove ne avviano una — e i loro hook non conoscono le
 * automazioni. Quando le esecuzioni finiscono di avanzare (o una lettura ne
 * fa fallire una, R-J11) si rileggono le aree che possono aver toccato.
 */
export function useAutomationsLiveRefresh(): void {
  const invalidate = useInvalidate(AUTOMATION_AREAS);
  const latest = useRef(invalidate);
  latest.current = invalidate;
  const on = featureIntegrated("automations");
  useEffect(
    () => (on ? api.automations.onAutomationsSettled(() => void latest.current()) : undefined),
    [on],
  );
}

export function useAutomations(filter: AutomationListFilter = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automations(me, filter),
    queryFn: () => api.automations.listAutomations(filter),
    // Anche il contesto dei blocchi della Home la chiede: nella build app non parte.
    enabled: featureIntegrated("automations"),
  });
}

/** Un'automazione con versioni, errori ed esecuzioni; invisibile o inesistente → `null`. */
export function useAutomation(id: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automation(me, id ?? ""),
    queryFn: () => api.automations.getAutomation(id!),
    enabled: id !== null,
    refetchInterval: (query) => (runningIn(query.state.data?.runs) ? AUTOMATION_REFRESH_MS : false),
  });
}

/**
 * Ogni quanto si rilegge un elenco di esecuzioni con qualcosa in corso. Nella
 * build app l'elenco senza automazione (50 esecuzioni coi registri) ogni 5 s;
 * quello di un'automazione, e il prototipo, ogni secondo.
 */
export function automationRunsRefreshMs(filter: AutomationRunFilter = {}): number {
  return isAppBuild() && !filter?.automationId ? 5000 : AUTOMATION_REFRESH_MS;
}

export function useAutomationRuns(filter: AutomationRunFilter = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationRuns(me, filter),
    queryFn: () => api.automations.listRuns(filter),
    refetchInterval: (query) =>
      runningIn(query.state.data) ? automationRunsRefreshMs(filter) : false,
  });
}

/** L'id di un'esecuzione dal suo indirizzo (codice e numero). */
export function useAutomationRunByCode(code: string, n: number) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationRunByCode(me, code, n),
    queryFn: () => api.automations.findRun(code, n),
  });
}

/** Un'esecuzione col registro; invisibile o inesistente → `null`. */
export function useAutomationRun(id: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationRun(me, id ?? ""),
    queryFn: () => api.automations.getRun(id!),
    enabled: id !== null,
    // Anche mentre un input è in coda sul worker (build app): la pagina vede quando lo applica.
    refetchInterval: (query) =>
      query.state.data?.status === "running" || query.state.data?.inputQueued
        ? AUTOMATION_REFRESH_MS
        : false,
  });
}

/**
 * Le esecuzioni appena partite (un evento simulato): codice e numero per il
 * toast «started AUT-1 #9 · Open». Legge come `getRun`: chi non le vede non le ha.
 */
export function useFetchAutomationRuns() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useCallback(
    async (ids: string[]) => {
      const runs = await Promise.all(
        ids.map((id) =>
          client.fetchQuery({
            queryKey: queryKeys.automationRun(me, id),
            queryFn: () => api.automations.getRun(id),
          }),
        ),
      );
      return runs.filter((r): r is NonNullable<typeof r> => r !== null);
    },
    [client, me],
  );
}

function sourcesAvailable(): boolean {
  const available = automationAvailability();
  return available === undefined || available.triggers.includes("source");
}

export function useAutomationSources() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationSources(me),
    // Le sorgenti ci sono solo dove c'è il loro inizio (nella build app dalla
    // F4): altrove nessuna, senza chiederle (costruttore e prova le aspettano).
    queryFn: () => (sourcesAvailable() ? api.automations.listSources() : Promise.resolve([])),
    enabled: featureIntegrated("automations"),
  });
}

/** Gli eventi recenti di una sorgente, coi rifiutati e il motivo (F4-5; solo con `integrations.manage`). */
export function useSourceEvents(id: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.sourceEvents(me, id),
    queryFn: () => api.automations.listSourceEvents(id),
  });
}

export function useClientLinks() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.clientLinks(me),
    queryFn: () => api.automations.listClientLinks(),
  });
}

/** «Da decidere»: i passi da approvare e i progetti da scegliere che aspettano me. */
export function useMyAutomationApprovals() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationApprovals(me),
    queryFn: () => api.automations.listMyApprovals(),
    enabled: featureIntegrated("automations"),
  });
}

/** Il blocco Home «Automations»: le esecuzioni che mi riguardano [A 25]. */
export function useMyAutomationRuns() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.myAutomationRuns(me),
    queryFn: () => api.automations.listMyRuns(),
    refetchInterval: (query) => (runningIn(query.state.data) ? AUTOMATION_REFRESH_MS : false),
  });
}

/** La sezione «Automations» di un progetto; invisibile o inesistente → `null`. */
export function useProjectAutomations(projectId: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.projectAutomations(me, projectId ?? ""),
    queryFn: () => api.automations.getProjectAutomations(projectId!),
    enabled: projectId !== null && featureIntegrated("automations"),
    refetchInterval: (query) => (runningIn(query.state.data?.runs) ? AUTOMATION_REFRESH_MS : false),
  });
}

/** «Created by automation…» su una task o un traguardo creati da un'esecuzione. */
export function useAutomationOrigin(
  ref: AutomationRef | null | undefined,
  createdCode: string,
  kind: "task" | "milestone",
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationOrigin(
      me,
      ref?.automationId ?? "",
      ref?.runId ?? "",
      createdCode,
    ),
    queryFn: () => api.automations.automationOrigin(ref!, createdCode, kind),
    enabled: !!ref,
  });
}

/**
 * Decidere su un'esecuzione ADESSO, senza `useMutation` (come
 * `useAnswerDecisionNow`): la chiamata parte in questo istante, quindi con
 * la sessione di chi decide anche se subito dopo si cambia persona — è ciò
 * che serve all'«Undo» di «Decide» e del riquadro «Now». Alla fine ricarica
 * le aree, e di nuovo quando l'esecuzione si ferma.
 */
export function useDecideAutomationNow() {
  const invalidate = useInvalidate(AUTOMATION_AREAS);
  const settle = async <T>(call: Promise<T>): Promise<T> => {
    try {
      return await call;
    } finally {
      await invalidate();
      void api.automations.whenAutomationsIdle().then(invalidate);
    }
  };
  // `expectedPath`: il passo su cui si è cliccato (R-J8): se l'esecuzione è
  // passata a un altro, la decisione non parte (`invalid: not_waiting`).
  return {
    approve: (runId: string, expectedPath: string, edited?: Record<string, string>) =>
      settle(api.automations.approve(runId, edited, { expectedPath })),
    reject: (runId: string, expectedPath: string) =>
      settle(api.automations.reject(runId, { expectedPath })),
    choose: (runId: string, expectedPath: string, projectId: string, remember?: boolean) =>
      settle(api.automations.chooseProject(runId, projectId, { remember, expectedPath })),
    /** L'esecuzione riletta (chi ha deciso prima, per «Already approved by …»). */
    read: (runId: string) => api.automations.getRun(runId),
  };
}

/** ⌘K: automazioni ed esecuzioni (da 2 caratteri). */
export function useAutomationSearch(q: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationSearch(me, q),
    queryFn: () => api.automations.searchAutomations(q),
    enabled: enabled && q.trim().length >= MIN_QUERY,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === me ? keepPreviousData(previous) : undefined,
  });
}

export function useCreateAutomation() {
  return useAutomationWrite((input: Parameters<typeof api.automations.createAutomation>[0]) =>
    api.automations.createAutomation(input),
  );
}

/**
 * Salva la bozza SUBITO, senza aspettare un render: la chiamata legge la
 * persona prima di ogni attesa. Serve al costruttore prima di un cambio di
 * persona (`onBeforePersonaChange`), quando una modifica è ancora in coda.
 */
export function saveAutomationDraftNow(
  id: string,
  flow: AutomationFlow,
  expected: number | null,
): Promise<unknown> {
  return api.automations.saveDraft(id, withoutPlaceholders(flow), {}, { expected });
}

export { askPersonaChange, guardPersonaChange, onBeforePersonaChange } from "./session";
export type {
  CustomerPreview,
  SupportConversationView,
  SupportState,
  SupportWidgetView,
  WidgetInput,
} from "./support";

/** Nome e descrizione: non sono della versione, non creano una bozza. */
export function useRenameAutomation() {
  return useAutomationWrite(({ id, meta }: { id: string; meta: AutomationMeta }) =>
    api.automations.renameAutomation(id, meta),
  );
}

export function useSetWebhookLimits() {
  return useAutomationWrite(
    ({ id, perMinute, perDay }: { id: string; perMinute: number | null; perDay: number | null }) =>
      api.automations.setWebhookLimits(id, { perMinute, perDay }),
  );
}

/** La pausa nello scrivere dopo cui si chiedono gli errori della bozza. */
const DRAFT_CHECK_DELAY_MS = 500;

/**
 * Salvare la bozza tocca solo l'automazione (non task, posta, notifiche, né
 * esecuzioni): si rilegge il suo dettaglio, una volta. Il costruttore salva
 * da solo a ogni pausa, e ogni salvataggio ricaricava tutte le aree.
 */
export function useSaveAutomationDraft() {
  const client = useQueryClient();
  const me = useSessionPersonId();
  return useMutation({
    mutationFn: ({
      id,
      flow,
      meta,
      expected,
    }: {
      id: string;
      flow: AutomationFlow;
      meta?: AutomationMeta;
      /** Il `rev` della bozza letta (shape builder [A 12]); assente = nessun controllo. */
      expected?: number | null;
      // R.1414: un segnaposto non torna al server; la persona di prima resta.
    }) => api.automations.saveDraft(id, withoutPlaceholders(flow), meta, { expected }),
    onSettled: (_data, _error, vars) =>
      client.invalidateQueries({ queryKey: queryKeys.automation(me, vars.id) }),
  });
}

/**
 * Gli errori di un flusso non ancora salvato (il costruttore, mentre la bozza
 * si salva da sola): chiave sul flusso stesso, così cambiano col flusso e
 * restano quelli di prima finché arrivano i nuovi.
 */
export function useAutomationDraftIssues(id: string | null, current: AutomationFlow | null) {
  const me = useSessionPersonId();
  // Nella build app è un `POST …/check`: dopo una pausa nello scrivere, non a ogni tasto.
  const flow = useDebounced(current, DRAFT_CHECK_DELAY_MS);
  return useQuery({
    queryKey: ["as", me, "automations", "draftIssues", id ?? "", flow] as const,
    // Col flusso a cui si riferiscono: i percorsi degli errori valgono per quello.
    queryFn: async () => ({
      flow: flow!,
      issues: await api.automations.checkDraft(id!, withoutPlaceholders(flow!)),
    }),
    enabled: id !== null && flow !== null,
    placeholderData: keepPreviousData,
  });
}

/** Pubblica la bozza: chi pubblica diventa il proprietario, con la casella scelta. */
export function usePublishAutomation() {
  return useAutomationWrite(({ id, mailbox }: { id: string; mailbox?: string }) =>
    api.automations.publish(id, { mailbox }),
  );
}

/** Accende (o riaccende): chi accende diventa il proprietario, con la casella scelta. */
export function useActivateAutomation() {
  return useAutomationWrite(({ id, mailbox }: { id: string; mailbox?: string }) =>
    api.automations.activate(id, { mailbox }),
  );
}

/** «Duplicate»: una bozza nuova da una versione (di base l'ultima). */
export function useDuplicateAutomation() {
  return useAutomationWrite(
    ({ id, name, version }: { id: string; name: string; version?: number }) =>
      api.automations.duplicateAutomation(id, { name, version }),
  );
}

export function usePauseAutomation() {
  return useAutomationWrite((id: string) => api.automations.pause(id));
}

/** `expected` (il costruttore): il `rev` della bozza letta; se un altro l'ha cambiata, `invalid: stale`. */
export function useDeleteAutomationDraft() {
  return useAutomationWrite((v: string | { id: string; expected: number | null }) =>
    typeof v === "string"
      ? api.automations.deleteDraft(v)
      : api.automations.deleteDraft(v.id, { expected: v.expected }),
  );
}

export function useStartAutomation() {
  return useAutomationWrite(({ id, event }: { id: string; event?: Record<string, unknown> }) =>
    api.automations.startManual(id, event),
  );
}

/** «Simulate an event»: un evento d'esempio (`sampleIndex`) o scritto a mano (`payload`). */
export function useSimulateSourceEvent() {
  return useAutomationWrite(
    ({
      sourceId,
      sampleIndex,
      payload,
    }: {
      sourceId: string;
      sampleIndex?: number;
      payload?: unknown;
    }) =>
      api.automations.simulateSourceEvent(
        sourceId,
        payload !== undefined ? { payload } : (sampleIndex ?? 0),
      ),
  );
}

export function useCancelAutomationRun() {
  return useAutomationWrite((runId: string) => api.automations.cancelRun(runId));
}

export function useRetryAutomationStep() {
  return useAutomationWrite((runId: string) => api.automations.retryStep(runId));
}

export function useSkipAutomationStep() {
  return useAutomationWrite((runId: string) => api.automations.skipStep(runId));
}

/** «Fai passare il tempo» (solo prototipo). */
export function useAdvanceAutomationTime() {
  return useAutomationWrite(
    ({ runId, days, hours = 0 }: { runId: string; days: number; hours?: number }) =>
      api.automations.advanceTime(runId, days, hours),
  );
}

// --- sorgenti curate (webhook in arrivo) ----------------------------------------------------

export function useCreateWebhookSource() {
  return useAutomationWrite(async (name: string) => {
    const { address, ...source } = await api.automations.createWebhookSource(name);
    // Il segreto si vede ora, nel pannello che si apre, poi non più (F4-1):
    // fuori dal risultato, che la cache delle mutazioni terrebbe (review F4, I2).
    if (address) revealAddress(source.id, address);
    return source;
  });
}

export function useRenameSource() {
  return useAutomationWrite(({ id, name }: { id: string; name: string }) =>
    api.automations.renameSource(id, name),
  );
}

export function useRegenerateWebhookAddress() {
  return useAutomationWrite(async (id: string) => {
    revealAddress(id, await api.automations.regenerateWebhookAddress(id));
  });
}

/** «Replace example», prima di confermare: una lettura, non scrive niente. */
export function usePreviewWebhookExample() {
  return useMutation({
    mutationFn: ({ id, json }: { id: string; json: string }) =>
      api.automations.previewWebhookExample(id, json),
  });
}

export function useSetWebhookExample() {
  return useAutomationWrite(({ id, json }: { id: string; json: string }) =>
    api.automations.setWebhookExample(id, json),
  );
}

export function useUpdateWebhookField() {
  return useAutomationWrite(
    ({ id, key, label, type }: { id: string; key: string; label?: string; type?: FieldType }) =>
      api.automations.updateWebhookField(id, key, { label, type }),
  );
}

/** «From recent events»: i clienti degli eventi recenti che la tabella non ha. */
export function useClientSuggestions(enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.clientSuggestions(me),
    queryFn: () => api.automations.listClientSuggestions(),
    enabled,
  });
}

export function useConnectAutomationSource() {
  return useAutomationWrite((id: string) => api.automations.connectSource(id));
}

export function useDisconnectAutomationSource() {
  return useAutomationWrite((id: string) => api.automations.disconnectSource(id));
}

export function useSetClientLink() {
  return useAutomationWrite((link: ClientProjectLink) => api.automations.setClientLink(link));
}

export function useRemoveClientLink() {
  return useAutomationWrite((clientKey: string) => api.automations.removeClientLink(clientKey));
}

/** La risposta del cliente simulata in una conversazione della Posta (solo prototipo). */
export function useSimulateMailReply() {
  return useAutomationWrite(({ threadId, text }: { threadId: string; text: string }) =>
    api.mail.simulateReply(threadId, text),
  );
}

// --- la prova (simulazione) ----------------------------------------------------------
//
// La prova vive in memoria e non scrive mai nello store: i suoi hook non
// invalidano nessun'area. Ogni passo restituisce la prova aggiornata, che
// entra direttamente nella cache.

export type SimulationInput = api.automations.SimulationInput;

/** I problemi per cui la prova non è partita (`SimulationConfigError`), o null per un altro errore. */
export function simulationConfigIssues(e: unknown) {
  return e instanceof api.automations.SimulationConfigError ? e.issues : null;
}

/** Una prova; buttata, di un'altra persona o non più gestibile → `null`. */
export function useAutomationSimulation(id: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationSimulation(me, id ?? ""),
    queryFn: () => api.automations.getSimulation(id!),
    enabled: id !== null,
  });
}

/** Gli eventi d'esempio per la prova («Choose an example»): solo ciò che chi prova vede. */
export function useAutomationSimulationExamples(
  automationId: string | null,
  version: number | "draft",
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: queryKeys.automationSimulationExamples(me, automationId ?? "", version),
    queryFn: () => api.automations.listSimulationExamples(automationId!, version),
    enabled: automationId !== null,
  });
}

/** Comincia una prova; con errori di configurazione rifiuta con `SimulationConfigError` (`issues`). */
export function useStartAutomationSimulation() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      automationId,
      version,
      event,
    }: {
      automationId: string;
      version: number | "draft";
      event: Record<string, unknown>;
    }) => api.automations.startSimulation(automationId, version, event),
    // R-J19: una prova che con l'esempio scelto finisce già all'avvio segna la versione come provata.
    onSuccess: (_, { automationId }) =>
      void client.invalidateQueries({ queryKey: queryKeys.automation(me, automationId) }),
  });
}

/** «Passo successivo», «Vai alla prossima fermata» e gli sblocchi delle fermate. */
export function useAutomationSimulationStep() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: api.automations.SimulationInput }) =>
      api.automations.simulationStep(id, input),
    onSuccess: (sim) => {
      client.setQueryData(queryKeys.automationSimulation(me, sim.id), sim);
      // R-J19: finita bene, la versione è segnata come provata (l'unica traccia).
      if (sim.status === "done")
        void client.invalidateQueries({ queryKey: queryKeys.automation(me, sim.automationId) });
    },
  });
}

/** F3 (D4): chi prova conferma il costo dei passi di Claude, una volta per la prova. */
export function useConfirmAutomationSimulationCost() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.automations.confirmSimulationCost(id),
    onSuccess: (sim) => client.setQueryData(queryKeys.automationSimulation(me, sim.id), sim),
  });
}

/** Butta la prova (uscendo, o ricominciando). */
export function useEndAutomationSimulation() {
  const me = useSessionPersonId();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.automations.endSimulation(id),
    onSuccess: (_, id) =>
      client.removeQueries({ queryKey: queryKeys.automationSimulation(me, id) }),
  });
}

// Gli hook delle aree 8a e 8b stanno in `data/queries/`, ri-esportati da qui: chi
// li usa continua a importarli da `data/queries`.
export * from "./queries/alerts";
export * from "./queries/releases";
export * from "./queries/support";
export * from "./queries/servers";
export * from "./queries/vault";
export * from "./queries/admin";
export * from "./queries/workspaces";
export * from "./queries/docsDownloads";
export * from "./queries/pulseProposals";
export * from "./queries/closures";
export * from "./queries/driveMilestones";
export * from "./queries/entry";
export * from "./queries/me";
export * from "./queries/instance";
export * from "./queries/projectSettings";
export * from "./queries/claude";
export * from "./queries/productDocs";
