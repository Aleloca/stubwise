export * from "./schema.js";
export { createDb, runMigrations, type Db, type DbHandle } from "./client.js";
// Cifratura delle credenziali a riposo: vive qui (non nel server) perché è
// accoppiata a ciò che è salvato nel DB (git_accounts.encryptedCredentials) e
// serve sia al server (encrypt alla creazione/validazione dell'account) sia al
// worker (decrypt dell'account collegato al progetto nel fix).
export { decrypt, encrypt } from "./secrets.js";
export { s3ConfigFromSettings, type S3Config, type S3SettingsLike } from "./storage-config.js";
export { ensureDocPageCodes } from "./doc-page-codes.js";
export { liveSectionHolds, releaseSections, takeSection, type TakeSectionResult } from "./product-holds.js";
// Area 9, F1: ruolo ∪ permessi personali di un membro, come SQL (una regola).
export { inOAuthScopeSql, memberPermissionsSql, projectAccessPermissionsSql, projectAccessRowCounts, projectAccessSql, userIsFullAdmin } from "./member-permissions.js";
export {
  currentOAuthScope,
  runOutsideOAuthScope,
  runWithOAuthScope,
  runWithOAuthScopeStore,
  setOAuthScope,
  type OAuthScope,
} from "./oauth-scope.js";
export { projectNotArchived, projectQueueRunnable, repositoryQueueRunnable } from "./queue-pause.js";
export { isAttachedRepository } from "./repository-attached.js";
export { currentProjectCodes, holdProjectCodes, lockProjectCodes, projectHasCode, withCurrentProjectCode } from "./project-codes.js";
export {
  CHAT_TOOL_TOKEN_PREFIX,
  hashChatToolToken,
  issueChatToolToken,
  purgeChatToolTokens,
  revokeChatToolToken,
} from "./chat-tool-tokens.js";
// Helper di lettura costo (somma agent_runs.cost_usd per ticket / per mese
// corrente): importati da worker e server per i gate di budget.
export {
  AGENT_RUN_PHASES,
  monthlyCostByPhase,
  monthlyCostUsd,
  ticketCostUsd,
  type AgentRunPhase,
} from "./cost.js";
// Retrieval ibrido (semantico pgvector + full-text) sui Docs: vive qui perché
// serve sia al server (ricerca, chat RAG) sia al worker (intake del backlog di
// discovery + similarity search). L'embedder è un tipo strutturale locale
// (`EmbeddingProvider`), così db non dipende da `@stubwise/embeddings`.
export { retrieveChunks, retrieveChunksForProject, retrieveChunksAll } from "./docs-retrieval.js";
export type {
  EmbeddingProvider,
  RetrievedChunk,
  RetrieveChunksOptions,
  RetrievalLogger,
} from "./docs-retrieval.js";
// Audit delle transizioni di stato di un ticket: vive qui perché a scrivere in
// `ticket_events` sono sia il server (rotte e webhook) sia il worker (pipeline
// di fix, intake del backlog), e la regola "una transizione = un evento datato"
// deve essere una sola.
export { recordTicketStatusChange } from "./ticket-events.js";
export { CLOSED_ROLES, roleUpdate, statusIdForRole, ticketColumns, ticketRoleIn, ticketRoleNotIn, ticketStatusSql, type TicketRole } from "./ticket-status.js";
export { insertTicketLink, type InsertLinkResult, type LinkEnd, type LinkKind, type LinkRefusal } from "./ticket-links.js";
export { BLOCKED_BY_OPEN, allowBlockedTransitions, blockerOfTransition, isBlockedByOpen, linkWouldCycle, lockProjectLinks, openBlockerOf, requireBlockChecks, type OpenBlocker } from "./ticket-blocks.js";
// Registro delle DECISIONI di progetto: vive qui perché a scrivere in
// `project_decisions` sono il server (risposta a una domanda, gate del piano,
// "Procedi" del pulse, voci manuali) e, in lettura, il worker che compone il
// brief. ⚠️ Non chiama e non deve mai chiamare un agente: il registro non è mai
// scritto dall'AI (vedi il docblock di `recordDecision`).
export { recordDecision, type DecisionSource, type RecordDecisionParams } from "./decisions.js";
// Area 6, F5b: i riferimenti a Google Drive (server e worker).
export { DriveFolderLinkGone, insertDriveReference, reattachDriveReferences, tombstoneDriveFiles, type DriveReferenceInput } from "./drive-references.js";
// Digest del piano (fase 7, pre-approvazione): vive qui perché server (il
// gate di avvio e la rotta di pre-approvazione) e worker devono confrontare
// esattamente lo stesso digest per lo stesso testo.
export { planDigest } from "./plan-digest.js";
export { CANCEL_REQUEST_CLEARED } from "./ai-job-cancel.js";
export { queueDraftAttachmentObjects } from "./storage-orphans.js";
export { insertTicketRow, ProjectNotFoundError, type TicketRowInput, type Ticket } from "./ticket-create.js";
export {
  createMilestone,
  type CreateMilestoneError,
  type CreateMilestoneInput,
  type CreateMilestoneResult,
  type MilestoneRow,
} from "./milestone-create.js";
export { createRequestItem, type CreateRequestItemInput } from "./request-create.js";
// Chiusure automatiche (0252): lo scrittore UNICO delle chiusure — il worker
// (automatiche e card) e il server (conferma, «Riapri»). Vive qui perché la
// rivalidazione e ciò che cambia sulla voce devono essere una regola sola.
export {
  applyClosure,
  bornClosedSourceCode,
  closureDismissedFor,
  closureTargetsOfThread,
  CLOSURE_BUSY_REASONS,
  CLOSURE_LIVE_JOB_STATUSES,
  CROSS_THREAD_MAX_PROPOSALS,
  CROSS_THREAD_MAX_REQUESTS,
  CROSS_THREAD_MAX_TASKS,
  CROSS_THREAD_WINDOW_DAYS,
  crossThreadClosureTargets,
  executeResolvedProposal,
  reopenClosure,
  revalidateTarget,
  PROPOSAL_CLOSURE_TITLE_MAX,
  proposalActionLabels,
  proposalClosureTitle,
  settleProposalSuggestion,
  suggestClosure,
  type ApplyClosureResult,
  type ClosureRejectReason,
  type ClosureSourceRef,
  type ClosureTarget,
  type ClosureTargetKind,
  type ExecuteResolvedProposalResult,
  type ProposalExecution,
  type ProposalExecutor,
  type ReopenClosureResult,
  type RevalidateResult,
  type SuggestClosureResult,
  type ThreadClosureTarget,
} from "./closures.js";
// Le card di una proposta della posta che non è più da decidere (superata o risolta).
export { closeProposalCards } from "./email-proposal-cards.js";
export { mailboxTakesProposals } from "./mail-classify-gate.js";
// Fetta 3 di «API pubbliche»: il token di resa dei webhook delle chiavi (worker → server).
export * from "./webhook-render-token.js";
