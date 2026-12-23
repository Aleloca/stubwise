export {
  buildTestEvent,
  dispatchNotification,
  formatEvent,
  loadSettings,
  sendTest,
  sendWebhookEvent,
  shouldSendWebhook,
  type DbOrTx,
  type DispatchOptions,
  type Tx,
  type NotificationSettingsRow,
  type SendTestResult,
} from "./dispatch.js";

export * from "./backlog-item-writes.js";
export * from "./claude-contexts.js";
// Il codice della reason di una pausa dei Docs (F2b): lo scrive e lo confronta
// il worker, lo legge la resa di `docs.limit_paused` qui dentro.
export * from "./docs-pause-reason.js";

export { MANDATORY_KINDS, publishNotification, type PublishOpts } from "./publish.js";
export { isCollaboratorRequest, publishRequestCreated, type RequestCreatedInput } from "./request-created.js";
// La sola porta per creare un ticket: la riga e l'avviso `task.assigned`
// nella stessa transazione (`docs/invariants/tasks.md`).
// Lo spostato dal server il 3 dic 2026, perché lo usa anche il worker: le
// azioni di una proposta della posta chiusa da sola (`mail-proposal-actions.ts`),
// e ciò da cui dipendono. Il server le ri-esporta dai suoi moduli di prima.
export * from "./already-done.js";
export * from "./backlog-intake.js";
export * from "./comment-write.js";
export * from "./mail-proposal-actions.js";
export * from "./ticket-patch.js";
export * from "./task-types.js";
export {
  ASSIGNED_NOTICE_ON_CREATE,
  assignedOnCreateRecipient,
  createTicket,
  publishTaskAssigned,
  type CreateTicketInput,
} from "./ticket-create.js";
export {
  buildDocsNightlyAttentionEvent,
  publishDocsNightlyAttention,
  type DocsNightlyAttentionInput,
} from "./nightly-attention.js";

export {
  actionsFor,
  actorAllows,
  kindOffers,
  openUrl,
  stateAllows,
  IN_FLIGHT_JOB_STATUSES,
  KINDS_WITH_OPTIONS,
  SNOOZE_OPTIONS,
  type ActionActor,
  type ActionId,
  type ActionableNotification,
  type SnoozeUntil,
  ANSWER_FOR_OTHERS_PERMISSION,
} from "./actions.js";



export { truncateText } from "./truncate.js";
export { unreadCount } from "./unread.js";
export { notificationVisibleToRecipient } from "./inbox-visibility.js";
export {
  automationOwnerInScope,
  cardPermissions,
  cardPermissionsOf,
  holdsPermission,
  instancePermissionsOfUser,
  projectPermissionsByProject,
  projectPermissionsOfUser,
  projectViewerIds,
  projectViewerIdsByProject,
  userIdsWithPermission,
  userIsFullAdmin,
  type CardAnchor,
} from "./project-access.js";
export { approversFor, automationCustomFieldsOf, liveTaskTypeFieldsOf, loadPlanWorld, loadTaskRefs, loadTaskSubject, milestoneNameTaken, type WorldScope } from "./automation-world.js";
export { aiBudgetState, monthlyBudgetLimitUsd, type AiBudgetState } from "./ai-budget.js";
export { automationMailboxOf, MAIL_SEND_SCOPE, type AutomationMailbox } from "./automation-mailbox.js";
export { automationEventFields, type AutomationEventRef } from "./automation-event-fields.js";
export {
  CustomFieldValueError,
  MilestoneGoneError,
  TaskGoneError,
  confirmCustomFieldDrafts,
  confirmFieldDrafts,
  discardCustomFieldDrafts,
  discardFieldDrafts,
  valueErrorMessage,
  writeCustomFieldDrafts,
  writeCustomFieldValues,
  writeFieldDrafts,
  writeFieldDraftsTx,
  writeFieldValues,
  writeFieldValuesTx,
  type CustomFieldTarget,
  type DraftEntry,
  type ValueEntry,
  type ValueErrorCode,
} from "./custom-field-writes.js";
export { DRIVE_READONLY_SCOPE, folderLinkExpiredSql } from "./drive-folder-link.js";
export { reviewerChoices, reviewerFor } from "./analysis-reviewer.js";
export { enqueueAnalysisRun, type EnqueueAnalysisResult } from "./analysis-enqueue.js";

// --- segnali di progetto condivisi (Fase 4) ---
//
// Spostati da `apps/worker/src/pulse/signals.ts`: li usa il poller del pulse
// (worker, via il re-export sottile in `apps/worker/src/pulse/signals.ts`) e
// `summarizeProject` qui sotto (server, `GET /api/projects/pulse`).
export {
  isProjectIdle,
  listCandidates,
  PULSE_HELD_STATUS,
  PULSE_IN_FLIGHT_STATUSES,
  PULSE_BLOCKING_JOB_STATUSES,
  type IdleBlocker,
  type ProjectIdleness,
  type PulseCandidate,
} from "./project-signals.js";

export {
  summarizeProject,
  stalledReasonFor,
  CLOSED_TICKET_STATUSES,
  type ProjectPulseSummary,
  type PulseStalledItem,
  type PulseStalledReason,
  type PulseWaitingForMergeItem,
  type PulseViewer,
  type PulseWaitingKind,
  type PulseWaitingForYouItem,
  type PulseWaitingForOthersItem,
  type PulseWaitingWho,
  type PulseRunningItem,
} from "./project-pulse-summary.js";

export {
  permissionForMailAction,
  permissionForMailAlreadyDone,
  permissionForProposalAction,
  permissionsForProposalActions,
} from "./proposal-permissions.js";

export {
  audienceFor,
  deciderPermissionsFor,
  permissionForKind,
  recipientsFor,
  PERMISSION_FOR_KIND,
  type Audience,
  type KindPermission,
  type RoutingContext,
} from "./routing.js";

// --- gli indirizzi della posta ---
//
// Puri, usati da server e worker. Le regole della posta e il cancello
// d'ammissione non ci sono più dal 29 nov 2026 (la classificazione nuova è l'unica).
export { normalizeAddress, parseAddressList } from "./email-address.js";

// --- push (Fase 4) ---
//
// NON sono nell'entry `./pure`: a costruire un payload e a parlare col relay è
// il WORKER, non un client. Il mobile riceve le push, non le manda.
export {
  buildPushPayload,
  PUSH_TITLE_KEY,
  type PushPayloadContext,
} from "./push/payload.js";

export {
  createPushRelayClient,
  PushRelayRejected,
  PushRelayUnavailable,
  type PushRelayClient,
  type PushRelayClientOptions,
} from "./push/relay-client.js";

export {
  DEFAULT_PUSH_RELAY_URL,
  loadPushConfig,
  type PushConfig,
} from "./push/config.js";

export {
  briefHeadline,
  buildProjectTimeline,
  type TimelineViewer,
  type TimelineWindow,
} from "./project-timeline.js";

export {
  buildTicketHistory,
  type HistoryCorrectionRow,
  type HistoryDecisionRow,
  type HistoryJobRow,
  type HistoryPrUrlRow,
  type HistoryQuestionRow,
  type HistoryReviewRow,
  type HistoryStatusEventRow,
  type TicketHistoryRows,
} from "./ticket-history.js";

export {
  escapeSlackMrkdwn,
  eventSummary,
  formatNotification,
  formatNotificationText,
  isProductDocEvent,
  isReviewFailedEvent,
  reviewOutcomeOf,
  sampleEvents,
  type AgentQuestionOption,
  type DocsLimitPausedEvent,
  type DocsNightlyAttentionEvent,
  type RequestCreatedEvent,
  type FormattedNotification,
  type GoogleProposalAction,
  type GoogleProposalActionType,
  type GoogleProposalEvent,
  type GoogleProposalHandedEvent,
  type JobAwaitingInputEvent,
  type JobFailedEvent,
  type JobHeldEvent,
  type JobPlanReviewEvent,
  type MonitorAlertEvent,
  type MonitorCondition,
  type MonitorRecoveredEvent,
  type NotificationEvent,
  type NotificationFormat,
  type NotificationKind,
  type PrOpenedEvent,
  type ProductDocEvent,
  type ProductDocMentionEvent,
  type ProjectBriefEvent,
  type ProjectPulseEvent,
  type PulseProposal,
  type PulseUrgency,
  type ReviewCompletedEvent,
  type SecurityAlertEvent,
  type SecurityAlertSubject,
  type DecisionRequestedEvent,
  type DecisionAnsweredEvent,
  type TicketActivityEvent,
  type PlanningChangedEvent,
  type TaskAssignedEvent,
  type TicketActivityChange,
  type TicketCreatedEvent,
} from "./format.js";

// --- ciclo di correzione post-PR ---
//
// Condiviso fra SERVER (bottone, webhook del provider, riga di stato sul
// ticket) e WORKER (review che chiede modifiche, correzione che ha pushato):
// una coda con due writer in due app sta in un posto solo. `jobBlocksCorrection`
// e `hasJobInFlight` sono l'UNICA definizione di «job che blocca»: si
// riusano, non si ricopiano.
export {
  colleagueCorrectionPermitted,
  autoRoundsInCurrentSeries,
  cancelOpenCorrections,
  cancelPendingCorrection,
  markPrRowsClosed,
  releaseAdoptionsOnPrClose,
  reopenPrRows,
  canResumeCorrection,
  correctionActionAllowed,
  completeCorrection,
  correctionManualTrigger,
  derivePrCycle,
  enqueueCorrection,
  hasJobInFlight,
  jobBlocksCorrection,
  prHasOpenCorrection,
  promotePendingCorrection,
  promotePendingForTicket,
  promoteStalePendings,
  reconcileOrphanCorrections,
  resolvePrCycleState,
  TERMINAL_JOB_STATUSES,
  type ActorPermissions,
  type EnqueueCorrectionInput,
  type EnqueueCorrectionResult,
  type PrCorrectionOutcome,
  type PrCycleFacts,
  type PrRef,
} from "./pr-correction-cycle.js";

// Identità degli account di Stubwise e fotografia dei commenti (A8b): il
// webhook del server e il worker devono dire la stessa cosa su «cosa ha già
// letto l'AI».
export {
  decryptGitCredentials,
  isAuthorPermitted,
  isTrustedAuthorAssociation,
  MAX_PERMISSION_LOOKUPS_PER_SNAPSHOT,
  PERMITTED_PERMISSIONS,
  providerFeedbackCutoff,
  resolveProviderUserId,
  selectProviderFeedback,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  WEBHOOK_REVIEW_BODY_ID,
  type AuthorPermissionVerdict,
  type ExcludedAuthor,
  type FetchAuthorPermission,
  type FetchPlatformIdentity,
  type PlatformPermission,
  type ProviderFeedbackSelection,
  type GitCredentials,
  type IdentityAccount,
} from "./pr-correction-feedback.js";

// Revisore EFFETTIVO di una repository (esplicito, altrimenti il predefinito
// del suo ambito): una sola regola per worker, webhook, proiezione e Validate.
export {
  pickReviewAccount,
  resolveReviewAccount,
  resolveReviewAccounts,
  resolveReviewAccountsWithCredentials,
  resolveReviewAccountWithCredentials,
  REVIEW_ACCOUNT_VIEW_KEYS,
  reviewScopeKey,
  type GitAccountRow,
  type ReviewAccountView,
  type ReviewAccountResolution,
  type ReviewAccountSource,
} from "./review-account.js";
export { resolveRecipientUserIds, resolveTeamAddresses } from "./mail-recipients.js";
export { canSeeMeeting, meetingAudienceEmails, meetingViewerIds } from "./meeting-visibility.js";
export { productionForStatus, releaseProductionOf, type ReleaseProduction } from "./release-production.js";
export { resolveCatalogRecipients } from "./publish.js";
export { publishSupportRequestAlert } from "./support-alerts.js";
export { catalogRecipients, type CatalogRecipients, type CatalogRecipientsContext } from "./alert-recipients.js";

// Area 8, F4b: i comandi firmati verso l'agente (server e worker; UN posto che firma).
export { commandPublicKey, signCommand } from "./server-ops/signing.js";
export {
  cancelServerCommands,
  COMMAND_OUTPUT_MAX,
  COMMAND_TTL_MS,
  commandsByIds,
  issueServerCommand,
  ServerCommandError,
  seenContainers,
  type IssueServerCommandInput,
} from "./server-ops/commands.js";
export { attributionContext } from "./server-ops/context.js";
export { waitingCandidates, waitingCandidatesPage, type WaitingCandidate, type WaitingCandidatesInput } from "./waiting-customers.js";
// Area 9, F3: i webhook in uscita (firma, invio, chi riceve cosa, esempi).
export {
  contentLanguageOf,
  sampleEventFor,
  sendableWebhook,
  sendToWebhook,
  webhookBody,
  webhookIdsForKind,
  webhookWantsKind,
  webhookSignature,
  type SendableWebhook,
  type WebhookFormat,
  type WebhookSendOptions,
} from "./webhooks.js";
export { failFirstVersion, writeFirstVersionPage, type FirstVersionDraftPage, type FirstVersionStep } from "./product-first-version.js";
export { agentUserId, freshIds, withAnchorText, writeClaudeFacts, type ClaudeFactOutcome, type ClaudeWriteInput, type ClaudeWriteResult, type ProductSourceKind } from "./product-docs-write.js";
export { ignoreProposalOption, sharedProposalOptions } from "./shared-proposal-options.js";
export { backlogItemAppUrl, linkContextsFor, projectAppUrl, projectCodeOf, repositoryDocsAppUrl, requestsAppUrl, serverAppUrl, taskTarget, ticketAppUrl, type CardLinkContext, type CardLinkRow } from "./app-link-targets.js";
// Fetta 3 di «API pubbliche» (7 dic 2026): le richieste verso l'esterno, anti-SSRF.
export * from "./net/public-address.js";
export * from "./net/public-https.js";
export { publishWebhookDisabled } from "./api-key-webhook-notice.js";
export {
  applyTaskPatch,
  assertNotBlocked,
  BlockedByOpenError,
  canUserSeeTicket,
  effectiveWeekOf,
  excerpt,
  follow,
  notifyTaskActivity,
  notifyTaskPeople,
  personName,
  StartAfterDueError,
  updatesFor,
} from "./task-patch.js";
export { askDecision, canDecideOn, insertDecisionRequest, type AskDecisionResult, type DecisionRequestInput, type DecisionRequestRow } from "./decision-requests.js";

export {
  loadServiceAccount,
  resetServiceAccountTokenCache,
  serviceAccountAccessToken,
  type ServiceAccountState,
  type ServiceAccountTokenResult,
} from "./google-service-account.js";

export {
  checkParentFolder,
  createMilestoneFolder,
  CREATION_PROPERTY,
  MILESTONE_PROPERTY,
  folderOfMilestone,
  recordFolderCreatedByAutomation,
  serviceAccountTokenFor,
  type DriveCreateError,
  type DriveCreationVia,
  type MilestoneFolder,
  type RecordFolderCreated,
  type DriveCreateDeps,
  type DriveParentError,
} from "./drive-folder-create.js";
