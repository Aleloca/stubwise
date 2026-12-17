import type { AiModelChoice, AiOperation } from "@stubwise/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import * as api from "@backend/api";
import { featureIntegrated } from "../integration";
import { RUN_AREAS, useSessionPersonId, useWrite } from "../queries";

// Gli hook dell'istanza (area 9b); `data/queries` li ri-esporta. L'import
// circolare con `../queries` è innocuo: gli helper si usano solo dentro le
// funzioni. I Task 3–7 ci aggiungono i loro.

export type { UsageDimension, UsageRange, UsageRow, UsageView } from "../instance/usage";
export { OTHER_PROJECTS_KEY } from "../instance/constants";
export type {
  ApiKeyWebhookDelivery,
  ApiKeyWebhookInput,
  ApiKeyWebhookPatch,
  ApiKeyWebhookView,
  DeliveryStatus,
  ApiKeyInput,
  ApiKeyPatch,
  ApiKeyView,
  OAuthAppInput,
  OAuthAppView,
  AutomationRule,
  AutomationSettings,
  BudgetSaveEffect,
  BudgetView,
  ContentLanguage,
  GitAccountView,
  GoogleAppView,
  InstanceJob,
  InstanceResult,
  InstanceStatusView,
  StorageStatus,
  StorageView,
  WebhookEventId,
  WebhookFormat,
  WebhookGroup,
  WebhookInput,
  WebhookView,
  DetachedRepositoryRow,
  InstanceRepositoryGroup,
  InstanceRepositoryRow,
  PluginView,
  ModelRow,
  ModelSource,
  ProviderView,
  QuotaView,
  TestOutcome,
  WebhookTestOutcome,
} from "../instance";
export { BACKGROUND_WEEKLY_THRESHOLD } from "../instance/constants";
export { GOOGLE_SETUP } from "../instance/constants";
export { WEBHOOK_EVENTS, WEBHOOK_LIMIT } from "../instance/constants";

/**
 * I repository dei progetti dove chi guarda ha `repos.view`, per progetto
 * (Amministrazione → Repositories; errore `forbidden` senza `repos.manage`).
 */
export function useAllRepositories() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "repositories"] as const,
    queryFn: () => api.instance.listAllRepositories(),
  });
}

/**
 * I repository rimasti senza progetto (area 9c, Task 5): il gruppo «Not in
 * any project» (errore `forbidden` senza `repos.manage` in nessun progetto,
 * salvo il full admin).
 */
export function useDetachedRepositories() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "detached-repositories"] as const,
    queryFn: () => api.instance.listDetachedRepositories(),
  });
}

/** Collegare cambia i repository del progetto e i suoi spazi dei Docs. */
const LINK_WRITE_AREAS: readonly string[] = ["instance", "projectSettings", "docs", "changelog"];

/** Collega un repository senza progetto a un progetto (`repos.manage` lì, o full admin). */
export function useLinkRepository() {
  return useWrite(
    (input: { repositoryId: string; projectId: string }) =>
      api.instance.linkRepository(input.repositoryId, input.projectId),
    LINK_WRITE_AREAS,
  );
}

/** Elimina un repository senza progetto (+R, full admin): l'account git non lo conta più. */
export function useDeleteDetachedRepository() {
  return useWrite(
    (repositoryId: string) => api.instance.deleteDetachedRepository(repositoryId),
    ["instance", "changelog"],
  );
}

/** I consumi della scheda Usage (errore `forbidden` senza `usage.view`). */
export function useUsage(input: {
  range: api.instance.UsageRange;
  groupBy: api.instance.UsageDimension;
  thenBy?: api.instance.UsageDimension;
}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "usage", input] as const,
    queryFn: () => api.instance.getUsage(input),
  });
}

/**
 * Le aree che un cambio dei blocchi d'istanza (budget, pausa, archiviazione)
 * tocca nelle altre aree: i blocchi stessi e il lavoro delle task
 * (`TaskWork.blocked`, le sessioni in attesa), le esecuzioni delle automazioni.
 */
const INSTANCE_EFFECT_AREAS: readonly string[] = [
  "instance",
  "conversations",
  "automations",
  // I segnali delle tessere del binario e il polso: «Claude waiting».
  "projects",
  "pulse",
];

/**
 * Rilegge i blocchi quando cambiano (Task 6, shape EF §5): alzato il budget o
 * ripresa la coda, i controlli tornano accesi al giro dopo, senza un
 * ricaricamento a mano.
 */
export function useInstanceChanges(): void {
  const client = useQueryClient();
  // Lo stato dell'istanza (area 9b) non è integrato nella build app.
  const on = featureIntegrated("instance");
  useEffect(
    () =>
      on
        ? api.onInstanceChange(() => {
            void client.invalidateQueries({
              predicate: (query) =>
                query.queryKey[0] === "as" &&
                INSTANCE_EFFECT_AREAS.includes(query.queryKey[2] as string),
            });
          })
        : undefined,
    [client, on],
  );
}

/**
 * Perché un lavoro nuovo di Claude non partirebbe adesso nel progetto
 * (ruling 6): budget del mese esaurito o coda in pausa; `projectId` nullo
 * per «Chiedi a Claude» (solo il budget). Le pagine non lo deducono da sole.
 */
export function useAiBlock(projectId: string | null) {
  const me = useSessionPersonId();
  useInstanceChanges();
  return useQuery({
    queryKey: ["as", me, "instance", "ai-block", projectId] as const,
    queryFn: () => api.instance.getAiBlock(projectId),
    // Il budget del mese lo legge anche la chat con Claude (che ha solo quello: `projectId` null).
    // Area 9, F4: per un progetto anche con `queue-pause` (budget e coda dal server).
    enabled:
      featureIntegrated("instance") ||
      featureIntegrated("queue-pause") ||
      (projectId === null && featureIntegrated("claude-chat")),
  });
}

/**
 * La sola pausa della coda del progetto (chi, da quando): la testata del
 * progetto e la riga di All projects la dicono anche col budget raggiunto,
 * che invece vince sugli avvii (shape [EF 4]).
 */
export function useQueuePause(projectId: string) {
  const me = useSessionPersonId();
  useInstanceChanges();
  return useQuery({
    queryKey: ["as", me, "instance", "queue-pause", projectId] as const,
    queryFn: () => api.instance.getQueuePause(projectId),
    // Area 9, F4: la pausa arriva dalla vista del progetto (`queue-pause`),
    // prima del resto dello stato dell'istanza.
    enabled: featureIntegrated("instance") || featureIntegrated("queue-pause"),
  });
}

/** Se si possono caricare file adesso (ruling 6): il Drive e gli allegati dei composer. */
export function useStorageAllowsUploads() {
  const me = useSessionPersonId();
  useInstanceChanges();
  return useQuery({
    queryKey: ["as", me, "instance", "uploads-allowed"] as const,
    queryFn: () => api.instance.getUploadsAllowed(),
    enabled: featureIntegrated("instance"),
  });
}

// --- AI: Providers, Models, Automation, Budget & language (Task 8) -----------
//
// Le letture stanno nell'area «instance»; ogni scrittura la ricarica, insieme
// al registro («changelog»). Il budget e la sua simulazione cambiano i
// blocchi delle altre aree: ricaricano anche quelle. Nessuna lettura porta un
// segreto: la chiave scritta passa solo come argomento di una scrittura.

const AI_WRITE_AREAS: readonly string[] = ["instance", "changelog"];
const BUDGET_WRITE_AREAS: readonly string[] = [...INSTANCE_EFFECT_AREAS, "changelog"];

/** La catena dei provider (errore `forbidden` senza `ai_providers.manage` né `settings.manage`). */
export function useProviders() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "providers"] as const,
    queryFn: () => api.instance.listProviders(),
  });
}

/** Aggiunge un account (+R, da `useReauth`). */
export function useCreateProvider() {
  return useWrite(
    (input: Parameters<typeof api.instance.createProvider>[0]) => api.instance.createProvider(input),
    AI_WRITE_AREAS,
    // La chiave sta negli argomenti: la cache delle mutazioni non la tiene.
    { secret: true },
  );
}

/** Rinomina un account, senza riconferma (F3, come il server). */
export function useRenameProvider() {
  return useWrite(
    ([id, name]: [string, string]) => api.instance.renameProvider(id, name),
    AI_WRITE_AREAS,
  );
}

export function useSetProviderEnabled() {
  return useWrite(
    ([id, enabled]: [string, boolean]) => api.instance.setProviderEnabled(id, enabled),
    AI_WRITE_AREAS,
  );
}

export function useMoveProvider() {
  return useWrite(
    ([id, toIndex]: [string, number]) => api.instance.moveProvider(id, toIndex),
    AI_WRITE_AREAS,
  );
}

export function useTestProvider() {
  return useWrite((id: string) => api.instance.testProvider(id), AI_WRITE_AREAS);
}

/** Sostituisce la chiave (+R). */
export function useReplaceProviderCredential() {
  return useWrite(
    ([id, credential]: [string, string]) => api.instance.replaceProviderCredential(id, credential),
    AI_WRITE_AREAS,
    { secret: true },
  );
}

/** Elimina un account (+R). */
export function useDeleteProvider() {
  return useWrite((id: string) => api.instance.deleteProvider(id), AI_WRITE_AREAS);
}

/** SOLO PROTOTIPO: l'esito della prossima prova (un provider, un account, "storage" o "webhook"). */
export function useSimulateNextTest() {
  return useWrite(
    ([target, outcome]: [string, api.instance.WebhookTestOutcome]) =>
      api.instance.simulateNextTest(target, outcome),
    ["instance"],
  );
}

/** Il modello per operazione, con la fonte e il ritorno di «Use default». */
export function useModels() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "models"] as const,
    queryFn: () => api.instance.listModels(),
  });
}

/** Imposta il modello; `null` torna all'env o al default. */
export function useSetModel() {
  return useWrite(
    ([operation, model]: [AiOperation, AiModelChoice | null]) =>
      api.instance.setModel(operation, model),
    AI_WRITE_AREAS,
  );
}

export function useAiAutomation() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "automation"] as const,
    queryFn: () => api.instance.getAutomation(),
  });
}

export function useSaveAiAutomation() {
  return useWrite(
    (input: api.instance.AutomationSettings) => api.instance.saveAutomation(input),
    AI_WRITE_AREAS,
  );
}

/** Budget, speso del mese, se è raggiunto e lingua dei contenuti. */
export function useBudget() {
  const me = useSessionPersonId();
  useInstanceChanges();
  return useQuery({
    queryKey: ["as", me, "instance", "budget"] as const,
    queryFn: () => api.instance.getBudget(),
  });
}

export function useSaveBudget() {
  return useWrite(
    (input: Parameters<typeof api.instance.saveBudget>[0]) => api.instance.saveBudget(input),
    BUDGET_WRITE_AREAS,
  );
}

/** I tetti dell'analisi dei server (area 8, F4b, R0-C), `settings.manage`. */
export function useServerAnalysisSettings() {
  const me = useSessionPersonId();
  useInstanceChanges();
  return useQuery({
    queryKey: ["as", me, "instance", "serverAnalysis"] as const,
    queryFn: () => api.instance.getServerAnalysisSettings(),
  });
}

export function useSaveServerAnalysisSettings() {
  return useWrite(
    (input: Parameters<typeof api.instance.saveServerAnalysisSettings>[0]) =>
      api.instance.saveServerAnalysisSettings(input),
    ["instance", "changelog"] as const,
  );
}

/** SOLO PROTOTIPO: il budget raggiunto, nel riquadro. */
export function useSimulateBudgetReached() {
  return useWrite(
    (on: boolean) => api.instance.simulateBudgetReached(on),
    INSTANCE_EFFECT_AREAS,
  );
}

// --- Git accounts e Plugins (Task 10) ----------------------------------------
//
// Ogni scrittura ricarica l'istanza e il registro. Il token passa solo come
// argomento di una scrittura: nessuna lettura lo porta (RF 1). Le transizioni
// dei plugin (preparazione, smoke test) non passano da una chiamata: mentre
// un plugin ha un passo in corso (`busy`, dal livello dati) le letture si
// ripetono da sole.

/** Quanto spesso si rilegge un plugin con un passo in corso (il passo dura `PLUGIN_STEP_MS`). */
const PLUGIN_REFRESH_MS = 300;
const INTEGRATION_WRITE_AREAS: readonly string[] = ["instance", "changelog"];

/** Gli account git, coi repository che li usano (errore `forbidden` senza `git_accounts.view` né `.manage`). */
export function useGitAccounts() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "git-accounts"] as const,
    queryFn: () => api.instance.listGitAccounts(),
  });
}

/**
 * Aggiunge un account (+R). Il token sta negli argomenti: `secret` toglie la
 * mutazione dalla cache appena finisce (`gcTime: 0`), come nella 9a.
 */
export function useCreateGitAccount() {
  return useWrite(
    (input: Parameters<typeof api.instance.createGitAccount>[0]) =>
      api.instance.createGitAccount(input),
    INTEGRATION_WRITE_AREAS,
    { secret: true },
  );
}

export function useUpdateGitAccount() {
  return useWrite(
    ([id, input]: [string, Parameters<typeof api.instance.updateGitAccount>[1]]) =>
      api.instance.updateGitAccount(id, input),
    INTEGRATION_WRITE_AREAS,
  );
}

/** Sostituisce il token (+R). */
export function useReplaceGitToken() {
  return useWrite(
    ([id, token]: [string, string]) => api.instance.replaceGitToken(id, token),
    INTEGRATION_WRITE_AREAS,
    { secret: true },
  );
}

export function useValidateGitAccount() {
  return useWrite((id: string) => api.instance.validateGitAccount(id), INTEGRATION_WRITE_AREAS);
}

/** Elimina un account (+R); in uso → `in_use` coi repository visibili e gli altri contati. */
export function useDeleteGitAccount() {
  return useWrite((id: string) => api.instance.deleteGitAccount(id), INTEGRATION_WRITE_AREAS);
}

export function useSetDefaultReviewer() {
  return useWrite(
    ([id, on]: [string, boolean]) => api.instance.setDefaultReviewer(id, on),
    INTEGRATION_WRITE_AREAS,
  );
}

/** I plugin del registro; si rileggono da soli finché uno ha un passo in corso. */
export function usePlugins() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "plugins"] as const,
    queryFn: () => api.instance.listPlugins(),
    refetchInterval: (query) =>
      query.state.data?.some((p) => p.busy) ? PLUGIN_REFRESH_MS : false,
  });
}

/** Un plugin con l'inventario intero; si rilegge da solo finché ha un passo in corso. */
export function usePlugin(id: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "plugin", id] as const,
    queryFn: () => api.instance.getPlugin(id),
    refetchInterval: (query) => (query.state.data?.busy ? PLUGIN_REFRESH_MS : false),
  });
}

/** Registra un plugin (casella «Mi fido» e +R). */
export function useRegisterPlugin() {
  return useWrite(
    (input: Parameters<typeof api.instance.registerPlugin>[0]) =>
      api.instance.registerPlugin(input),
    INTEGRATION_WRITE_AREAS,
  );
}

/** Aggiorna a un ref (casella «Mi fido» e +R). */
export function useUpdatePluginRef() {
  return useWrite(
    ([id, input]: [string, Parameters<typeof api.instance.updatePluginRef>[1]]) =>
      api.instance.updatePluginRef(id, input),
    INTEGRATION_WRITE_AREAS,
  );
}

export function useRerunSmoke() {
  return useWrite((id: string) => api.instance.rerunSmoke(id), INTEGRATION_WRITE_AREAS);
}

export function useRemovePlugin() {
  return useWrite((id: string) => api.instance.removePlugin(id), INTEGRATION_WRITE_AREAS);
}

/** SOLO PROTOTIPO: come finirà la prossima preparazione, per il riquadro. */
export function useNextPluginOutcome() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "plugin-outcome"] as const,
    queryFn: () => api.instance.getNextPluginOutcome(),
  });
}

export function useSimulateNextPluginOutcome() {
  return useWrite(
    (outcome: "ready" | "failed") => api.instance.simulateNextPluginOutcome(outcome),
    ["instance"],
  );
}

// --- Google Workspace, Storage, Outgoing webhooks (Task 11) -------------------
//
// Come le integrazioni del Task 10: ogni scrittura ricarica l'istanza e il
// registro. Client secret e chiave S3 passano solo come argomento di una
// scrittura (`secret`: la cache delle mutazioni non li tiene). L'archiviazione
// decide se si può caricare (Drive, allegati dei composer): le sue scritture
// e le sue prove ricaricano anche quei blocchi. L'URL del webhook non è un
// segreto (maintainer, 30 ott 2026).

const STORAGE_WRITE_AREAS: readonly string[] = [...INSTANCE_EFFECT_AREAS, "changelog"];

/** Le app Google, con chi ha una casella collegata (errore `forbidden` senza `integrations.manage`). */
export function useGoogleApps() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "google-apps"] as const,
    queryFn: () => api.instance.listGoogleApps(),
  });
}

/** L'indirizzo di ritorno OAuth da dare a Google (F3: nella build app è del server). */
export function useGoogleRedirectUri() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "google-redirect-uri"] as const,
    queryFn: () => api.instance.getGoogleRedirectUri(),
  });
}

/** Aggiunge un'app (+R). Il client secret sta negli argomenti. */
export function useCreateGoogleApp() {
  return useWrite(
    (input: Parameters<typeof api.instance.createGoogleApp>[0]) =>
      api.instance.createGoogleApp(input),
    INTEGRATION_WRITE_AREAS,
    { secret: true },
  );
}

/** Nome, domini e client ID, senza riconferma; togliere un dominio con caselle → `in_use`. */
export function useUpdateGoogleApp() {
  return useWrite(
    ([id, input]: [string, Parameters<typeof api.instance.updateGoogleApp>[1]]) =>
      api.instance.updateGoogleApp(id, input),
    INTEGRATION_WRITE_AREAS,
  );
}

/** Sostituisce il client secret (+R). */
export function useReplaceGoogleSecret() {
  return useWrite(
    ([id, secret]: [string, string]) => api.instance.replaceGoogleSecret(id, secret),
    INTEGRATION_WRITE_AREAS,
    { secret: true },
  );
}

/** Elimina un'app (+R); con caselle → `in_use`. */
export function useDeleteGoogleApp() {
  return useWrite((id: string) => api.instance.deleteGoogleApp(id), INTEGRATION_WRITE_AREAS);
}

/** L'archiviazione, senza la chiave, con la riga di stato (`status`). */
export function useStorage() {
  const me = useSessionPersonId();
  useInstanceChanges();
  return useQuery({
    queryKey: ["as", me, "instance", "storage"] as const,
    queryFn: () => api.instance.getStorage(),
  });
}

/** Salva la configurazione; con una chiave nuova (+R), che sta negli argomenti. */
export function useSaveStorage() {
  return useWrite(
    (input: Parameters<typeof api.instance.saveStorage>[0]) => api.instance.saveStorage(input),
    STORAGE_WRITE_AREAS,
    { secret: true },
  );
}

export function useSetAttachments() {
  return useWrite((on: boolean) => api.instance.setAttachments(on), STORAGE_WRITE_AREAS);
}

export function useTestStorage() {
  return useWrite(() => api.instance.testStorage(), STORAGE_WRITE_AREAS);
}

/** I webhook in uscita (F3: un elenco), con l'URL in chiaro; mai il segreto. */
export function useWebhooks() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "webhooks"] as const,
    queryFn: () => api.instance.listWebhooks(),
  });
}

/** Un webhook (la sua pagina); errore `not_found` se non c'è. */
export function useWebhook(id: string | undefined) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "webhooks", id ?? ""] as const,
    queryFn: () => api.instance.getWebhook(id!),
    enabled: !!id,
  });
}

/** Un webhook nuovo, con la riconferma: il risultato porta il segreto, una volta. */
export function useCreateWebhook() {
  return useWrite(
    (input: api.instance.WebhookInput) => api.instance.createWebhook(input),
    INTEGRATION_WRITE_AREAS,
    // Il segreto nel risultato: la cache delle mutazioni non lo tiene (review F3, I1).
    { secret: true },
  );
}

/** Cambia un webhook, senza riconferma. */
export function useUpdateWebhook() {
  return useWrite(
    ([id, patch]: [string, Partial<api.instance.WebhookInput>]) =>
      api.instance.updateWebhook(id, patch),
    INTEGRATION_WRITE_AREAS,
  );
}

/** Un segreto nuovo, con la riconferma: il risultato lo porta, una volta. */
export function useRegenerateOutgoingWebhookSecret() {
  return useWrite(
    (id: string) => api.instance.regenerateWebhookSecret(id),
    INTEGRATION_WRITE_AREAS,
    // Il segreto nel risultato: la cache delle mutazioni non lo tiene (review F3, I1).
    { secret: true },
  );
}

/** Elimina un webhook, con la riconferma. */
export function useDeleteWebhook() {
  return useWrite((id: string) => api.instance.deleteWebhook(id), INTEGRATION_WRITE_AREAS);
}

/** Una prova a un webhook, anche spento. */
export function useTestWebhook() {
  return useWrite((id: string) => api.instance.testWebhook(id), INTEGRATION_WRITE_AREAS);
}

/**
 * Il messaggio d'esempio di un evento in un formato, nella lingua dei
 * contenuti d'istanza (si rilegge con l'area «instance»).
 */
export function useWebhookPreview(
  eventId: api.instance.WebhookEventId,
  format: api.instance.WebhookFormat,
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "webhook-preview", eventId, format] as const,
    queryFn: () => api.instance.previewWebhook(eventId, format),
    // Passando da un evento all'altro l'anteprima non si svuota.
    placeholderData: (previous) => previous,
  });
}

// --- Instance status (Task 13) -----------------------------------------------
//
// Lo Stato dell'istanza si rilegge da solo ogni 10 secondi (shape
// admin-instance.md, «Confine, aggiornamento»): un cambio fatto altrove — un
// lavoro partito, un budget alzato — compare al giro dopo, anche senza un
// avviso dal livello dati. Pause e Resume cambiano i blocchi delle altre aree
// (testata del progetto, avvii); «Rimetti in coda» avvia una sessione come
// «Avvia».

/** Ogni quanto si rilegge lo Stato dell'istanza. */
export const INSTANCE_STATUS_REFRESH_MS = 10_000;

const QUEUE_WRITE_AREAS: readonly string[] = [...INSTANCE_EFFECT_AREAS, "changelog"];

/** Cosa sta facendo Stubwise adesso (errore `forbidden` senza `instance.status.view` né `settings.manage`). */
export function useInstanceStatus() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "instance", "status"] as const,
    queryFn: () => api.instance.getInstanceStatus(),
    refetchInterval: INSTANCE_STATUS_REFRESH_MS,
  });
}

/** Mette in pausa la coda di un progetto (`settings.manage`). */
export function usePauseQueue() {
  return useWrite((projectId: string) => api.instance.pauseQueue(projectId), QUEUE_WRITE_AREAS);
}

/** Riprende la coda di un progetto: i lavori in attesa partono nell'ordine d'arrivo. */
export function useResumeQueue() {
  return useWrite((projectId: string) => api.instance.resumeQueue(projectId), QUEUE_WRITE_AREAS);
}

/** Rimette in coda il lavoro fallito di una task: una sessione nuova, a nome di chi preme. */
export function useRetryJob() {
  // `RUN_AREAS` si legge qui dentro, non al caricamento: l'import con
  // `../queries` è circolare.
  return useWrite(
    (jobId: string) => api.instance.retryJob(jobId),
    [...QUEUE_WRITE_AREAS, ...RUN_AREAS],
  );
}

// --- Chiavi API (API pubbliche, fetta 1) ---------------------------------------

/**
 * Le aree che una scrittura di una chiave tocca: gli elenchi delle chiavi
 * (istanza e progetto), il registro e le persone (l'utente di servizio porta
 * il nome della chiave).
 */
export const API_KEY_WRITE_AREAS: readonly string[] = ["apiKeys", "changelog", "people"];

/** Le chiavi che chi guarda vede; le revocate con `includeRevoked`. Mai il segreto. */
export function useApiKeys({ includeRevoked = false }: { includeRevoked?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "apiKeys", "instance", includeRevoked] as const,
    queryFn: () => api.instance.listApiKeys({ includeRevoked }),
  });
}

/** Una chiave (la sua pagina, fetta 3); errore `not_found` se chi guarda non la vede. */
export function useApiKey(id: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "apiKeys", "one", id] as const,
    queryFn: () => api.instance.getApiKey(id),
  });
}

/** Una chiave nuova, con la riconferma: il risultato porta il segreto, una volta. */
export function useCreateApiKey() {
  return useWrite((input: api.instance.ApiKeyInput) => api.instance.createApiKey(input), API_KEY_WRITE_AREAS, {
    secret: true,
  });
}

/** Un segreto nuovo, con la riconferma: il risultato lo porta, una volta. */
export function useRegenerateApiKey() {
  return useWrite((id: string) => api.instance.regenerateApiKey(id), API_KEY_WRITE_AREAS, { secret: true });
}

/** Cambia nome, perimetro, ruoli, tetto o scadenza. */
export function useUpdateApiKey() {
  return useWrite(
    ([id, patch]: [string, api.instance.ApiKeyPatch]) => api.instance.updateApiKey(id, patch),
    API_KEY_WRITE_AREAS,
  );
}

/** Revoca una chiave: smette alla richiesta dopo. */
export function useRevokeApiKey() {
  return useWrite((id: string) => api.instance.revokeApiKey(id), API_KEY_WRITE_AREAS);
}

// --- «Accedi con Stubwise» (sviluppo prodotti, fetta 6): le app esterne OAuth ---

const OAUTH_APP_WRITE_AREAS = ["oauthApps", "changelog"] as const;

/** Le app esterne (con `oauth_apps.manage`): mai il segreto. */
export function useOAuthApps() {
  const me = useSessionPersonId();
  return useQuery({ queryKey: ["as", me, "oauthApps"] as const, queryFn: () => api.instance.listOAuthApps() });
}

/** Un'app nuova, con la riconferma: il risultato porta il segreto, una volta. */
export function useCreateOAuthApp() {
  return useWrite((input: api.instance.OAuthAppInput) => api.instance.createOAuthApp(input), OAUTH_APP_WRITE_AREAS, { secret: true });
}

/** Cambia nome, URL di ritorno, progetti o tetto, con la riconferma. */
export function useUpdateOAuthApp() {
  return useWrite(
    ([id, patch]: [string, Partial<api.instance.OAuthAppInput>]) => api.instance.updateOAuthApp(id, patch),
    OAUTH_APP_WRITE_AREAS,
  );
}

/** Un segreto nuovo, con la riconferma: il vecchio smette subito. */
export function useRegenerateOAuthAppSecret() {
  return useWrite((id: string) => api.instance.regenerateOAuthAppSecret(id), OAUTH_APP_WRITE_AREAS, { secret: true });
}

/** Disattiva o riattiva un'app. */
export function useSetOAuthAppDisabled() {
  return useWrite(([id, disabled]: [string, boolean]) => api.instance.setOAuthAppDisabled(id, disabled), OAUTH_APP_WRITE_AREAS);
}

/** «Revoca per tutti», con la riconferma. */
export function useRevokeOAuthAppForAll() {
  return useWrite((id: string) => api.instance.revokeOAuthAppForAll(id), OAUTH_APP_WRITE_AREAS);
}

// --- Webhook delle chiavi API (API pubbliche, fetta 3) -------------------------

/** I webhook di una chiave (solo chi la gestisce su tutto il perimetro; gli altri: errore `not_found`). */
export function useKeyWebhooks(keyId: string | undefined, { enabled = true }: { enabled?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "apiKeys", "webhooks", keyId ?? ""] as const,
    queryFn: () => api.instance.listKeyWebhooks(keyId!),
    enabled: !!keyId && enabled,
  });
}

/** Un webhook di una chiave (la sua pagina). */
export function useKeyWebhook(keyId: string, webhookId: string | undefined) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "apiKeys", "webhooks", keyId, webhookId ?? ""] as const,
    queryFn: () => api.instance.getKeyWebhook(keyId, webhookId!),
    enabled: !!webhookId,
  });
}

/** Lo storico delle consegne di un webhook, filtrato per stato (prima pagina). */
export function useKeyWebhookDeliveries(keyId: string, webhookId: string, status?: api.instance.DeliveryStatus) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "apiKeys", "webhooks", keyId, webhookId, "deliveries", status ?? "all"] as const,
    queryFn: () => api.instance.listKeyWebhookDeliveries(keyId, webhookId, status ? { status } : {}),
  });
}

/** Un webhook nuovo, con la riconferma: il risultato porta il segreto, una volta. */
export function useCreateKeyWebhook() {
  return useWrite(
    ([keyId, input]: [string, api.instance.ApiKeyWebhookInput]) => api.instance.createKeyWebhook(keyId, input),
    API_KEY_WRITE_AREAS,
    { secret: true },
  );
}

/** Nome, URL (con la riconferma), eventi, acceso. */
export function useUpdateKeyWebhook() {
  return useWrite(
    ([keyId, webhookId, patch]: [string, string, api.instance.ApiKeyWebhookPatch]) =>
      api.instance.updateKeyWebhook(keyId, webhookId, patch),
    API_KEY_WRITE_AREAS,
  );
}

/** Un segreto nuovo, con la riconferma: il risultato lo porta, una volta. */
export function useRotateKeyWebhookSecret() {
  return useWrite(
    ([keyId, webhookId]: [string, string]) => api.instance.rotateKeyWebhookSecret(keyId, webhookId),
    API_KEY_WRITE_AREAS,
    { secret: true },
  );
}

export function useDeleteKeyWebhook() {
  return useWrite(([keyId, webhookId]: [string, string]) => api.instance.deleteKeyWebhook(keyId, webhookId), API_KEY_WRITE_AREAS);
}

/** La prova: un ping in coda. */
export function useTestKeyWebhook() {
  return useWrite(([keyId, webhookId]: [string, string]) => api.instance.testKeyWebhook(keyId, webhookId), API_KEY_WRITE_AREAS);
}

/** Rinvia una consegna: una nuova in coda. */
export function useResendKeyWebhookDelivery() {
  return useWrite(
    ([keyId, webhookId, deliveryId]: [string, string, string]) =>
      api.instance.resendKeyWebhookDelivery(keyId, webhookId, deliveryId),
    API_KEY_WRITE_AREAS,
  );
}
