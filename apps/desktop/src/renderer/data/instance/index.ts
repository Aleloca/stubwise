// L'istanza (area 9b) come la espone `api.ts`: `api.instance.<funzione>`.
// I Task 2–7 ci aggiungono le loro funzioni (consumi, AI, integrazioni,
// coda e Stato dell'istanza, repository). `changeTypes.ts` si importa per
// il suo effetto: registra i tipi di voce del registro prima della prima
// scrittura. Lo stato (`state.ts`) e il seme (`seed.ts`) non si esportano:
// li legge solo il livello dati.
import "./changeTypes";

export {
  getUsage,
  recordUsage,
  spentThisMonthUsd,
  type UsageDimension,
  type UsageRange,
  type UsageRow,
  type UsageView,
} from "./usage";
export {
  BACKGROUND_WEEKLY_THRESHOLD,
  QUOTA_NEAR_PCT,
  createProvider,
  deleteProvider,
  listProviders,
  moveProvider,
  pickProvider,
  replaceProviderCredential,
  renameProvider,
  setProviderEnabled,
  simulateNextTest,
  testProvider,
  type ProviderView,
  type QuotaView,
} from "./providers";
export {
  DEFAULT_MODELS,
  OPERATION_OF_KIND,
  listModels,
  modelFor,
  modelIdFor,
  setModel,
  type ModelRow,
  type ModelSource,
} from "./models";
export { getAutomation, saveAutomation, type AutomationSettings } from "./automation";
export { getServerAnalysisSettings, saveServerAnalysisSettings } from "./serverAnalysis";
export {
  budgetReached,
  getBudget,
  saveBudget,
  simulateBudgetReached,
  type BudgetSaveEffect,
  type BudgetView,
  type ContentLanguage,
} from "./budget";
export {
  createGitAccount,
  deleteGitAccount,
  listGitAccounts,
  replaceGitToken,
  setDefaultReviewer,
  updateGitAccount,
  validateGitAccount,
  type GitAccountView,
} from "./git";
export {
  PLUGIN_STEP_MS,
  getNextPluginOutcome,
  getPlugin,
  listPlugins,
  registerPlugin,
  removePlugin,
  rerunSmoke,
  simulateNextPluginOutcome,
  updatePluginRef,
  type PluginView,
} from "./plugins";
export {
  GOOGLE_SETUP,
  createGoogleApp,
  deleteGoogleApp,
  listGoogleApps,
  getGoogleRedirectUri,
  getGoogleServiceAccount,
  removeGoogleServiceAccount,
  replaceGoogleSecret,
  setGoogleServiceAccount,
  updateGoogleApp,
  type GoogleAppView,
  type GoogleServiceAccountView,
} from "./google";
export {
  getStorage,
  saveStorage,
  setAttachments,
  storageAllowsUploads,
  testStorage,
  type StorageStatus,
  type StorageView,
} from "./storage";
export {
  WEBHOOK_EVENTS,
  WEBHOOK_LIMIT,
  createWebhook,
  deleteWebhook,
  getWebhook,
  listWebhooks,
  previewWebhook,
  regenerateWebhookSecret,
  testWebhook,
  updateWebhook,
  type WebhookEventId,
  type WebhookFormat,
  type WebhookGroup,
  type WebhookInput,
  type WebhookView,
} from "./webhook";
// Webhook delle chiavi API (API pubbliche, fetta 3).
export {
  PING_PROJECT_ID,
  createKeyWebhook,
  deleteKeyWebhook,
  getKeyWebhook,
  listKeyWebhookDeliveries,
  listKeyWebhooks,
  resendKeyWebhookDelivery,
  rotateKeyWebhookSecret,
  testKeyWebhook,
  updateKeyWebhook,
  type ApiKeyWebhookDelivery,
  type ApiKeyWebhookInput,
  type ApiKeyWebhookPatch,
  type ApiKeyWebhookView,
  type DeliveryStatus,
} from "./apiKeyWebhooks";
// Chiavi API (API pubbliche, fetta 1).
export {
  API_KEY_RATE_LIMIT_DEFAULT,
  API_KEY_RATE_LIMIT_MAX,
  createApiKey,
  getApiKey,
  listApiKeys,
  regenerateApiKey,
  revokeApiKey,
  updateApiKey,
  type ApiKeyInput,
  type ApiKeyPatch,
  type ApiKeyView,
} from "./apiKeys";
// «Accedi con Stubwise» (sviluppo prodotti, fetta 6): le app esterne OAuth.
export {
  createOAuthApp,
  listOAuthApps,
  regenerateOAuthAppSecret,
  revokeOAuthAppForAll,
  setOAuthAppDisabled,
  updateOAuthApp,
  type OAuthAppInput,
  type OAuthAppView,
} from "./oauthApps";
export { getAiBlock, getQueuePause, getUploadsAllowed } from "./blocks";
export {
  aiBlockFor,
  dropHeld,
  holdJob,
  pauseQueue,
  queuePauseOf,
  releaseBudgetHolds,
  resumeQueue,
  type AiBlock,
  type HeldJob,
  type JobKind,
} from "./queue";
export {
  getInstanceStatus,
  type InstanceJob,
  type InstanceNightlyRow,
  type InstanceStatusView,
} from "./status";
export { retryJob } from "./retry";
export {
  deleteDetachedRepository,
  linkRepository,
  listAllRepositories,
  listDetachedRepositories,
  type DetachedRepositoryRow,
  type InstanceRepositoryGroup,
  type InstanceRepositoryRow,
} from "./repositories";
export type { InstanceRefusal, InstanceResult } from "./types";
export type {
  AiProvider,
  ApiKeyRecord,
  AutomationRule,
  GitAccount,
  NightlyRow,
  OutgoingWebhook,
  QueuePause,
  RegisteredPlugin,
  StorageSettings,
  TestOutcome,
  WebhookTestOutcome,
  UsageRecord,
} from "./state";
