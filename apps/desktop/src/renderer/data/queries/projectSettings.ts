import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { canSeeAdminSection, projectSettingsAccess, type SectionAccess } from "../adminSections";
import * as api from "@backend/api";
import { featureIntegrated } from "../integration";
import { PROJECT_AREAS, useSessionPersonId, useWrite } from "../queries";
import type { ProjectSettingsSection } from "../routes";
import { useViewer } from "../viewing";

// Gli hook di Progetto → Settings (area 9c); `data/queries` li ri-esporta.
// L'import circolare con `../queries` è innocuo: gli helper si usano solo
// dentro le funzioni (per questo le aree che nominano `PROJECT_AREAS` sono
// funzioni, non costanti di modulo). Le letture stanno nell'area «projectSettings»; ogni
// scrittura la ricarica insieme al registro e a ciò che il cambio tocca
// altrove. I Task 4, 5 ci aggiungono i loro.

export type {
  EnvFileView,
  IntegrationView,
  ProjectResult,
  ProjectPluginsView,
  ProjectSettingsView,
  ProjectSwitch,
  ProjectUsageDimension,
  RemoteRepository,
  RepositorySaveWarning,
  RepositoryView,
} from "../projectSettings";
// Valori puri, ciascuno dal suo modulo: l'indice `../projectSettings` porta
// con sé lo stato finto (integrazione area 2, fetta 1: niente seme nella
// build app).
export {
  CORRECTION_CAP_MAX,
  CORRECTION_CAP_MIN,
  PROJECT_SWITCHES,
  PULSE_DAYS_MAX,
  PULSE_DAYS_MIN,
  pulseNeedsBacklogFor,
} from "../projectSettings/state";
export { DESCRIPTION_MAX, NAME_MAX } from "../projectSettings/limits";
export {
  applyPluginPreset,
  pluginBothChanged,
  pluginChangedKeys,
  pluginChoosable,
  pluginDisabledInput,
  pluginEnabledInput,
  pluginHookKey,
  pluginKey,
  pluginOffKeys,
  pluginPresetApplied,
  pluginSkillKey,
  reconcilePluginDraft,
} from "../projectSettings/pluginDraft";
export { reviewAccountChoices } from "../projectSettings/reviewers";

export type { SectionAccess } from "../adminSections";

/**
 * Chi vede e chi scrive le sezioni di Settings del progetto, come le dice il
 * livello dati (`projectSettingsAccess`): la colonna, «View only» e le
 * pagine delle impostazioni leggono da qui, mai `can()` (ruling del
 * controller (pre-flight), P13). Si rilegge a ogni cambio di persona o di
 * permessi (il contesto di chi guarda cambia).
 */
export function useProjectSettingsAccess(
  projectId: string,
): Record<ProjectSettingsSection, SectionAccess> {
  return projectSettingsAccess(useViewer().viewer, projectId);
}

const SETTINGS_AREAS: readonly string[] = ["projectSettings", "changelog"];
/** Il nome del progetto si legge ovunque: binario, testate, ⌘K, liste. */
const generalWriteAreas = (): readonly string[] => [
  ...SETTINGS_AREAS,
  ...PROJECT_AREAS,
  "conversations",
  "conversation",
  "search",
];
/** L'account del progetto lo leggono le partenze del lavoro di Claude (Task 6). */
const AI_WRITE_AREAS: readonly string[] = [...SETTINGS_AREAS, "conversations", "task"];
/** Interruttori e tetto si vedono nel polso, nelle PR, nei Docs, nei report e nel brief (Task 6). */
const automationsWriteAreas = (): readonly string[] => [
  ...SETTINGS_AREAS,
  ...PROJECT_AREAS,
  "releases",
  "docs",
  "dailyReports",
  "latestBrief",
];

// --- Clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026) ---

/** Un cliente scritto si vede nella sezione, nel Drive (la sua cartella), su task e richieste. */
const CLIENT_WRITE_AREAS: readonly string[] = [...SETTINGS_AREAS, "projectClients", "drive", "tasks", "task", "requests", "request"];

/** I clienti del progetto (`includeArchived` anche gli archiviati); i contatti solo a chi gestisce. */
export function useProjectClients(projectId: string, { includeArchived = false } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectClients", projectId, includeArchived] as const,
    queryFn: () => api.projectSettings.listProjectClients(projectId, { includeArchived }),
    enabled: projectId !== "",
  });
}

/** Chi può essere responsabile di un cliente (membri e full admin). */
export function useClientResponsibles(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectClients", "responsibles", projectId] as const,
    queryFn: () => api.projectSettings.listClientResponsibles(projectId),
    enabled: projectId !== "",
  });
}

export function useCreateProjectClient() {
  return useWrite(
    ({ projectId, input }: { projectId: string; input: Parameters<typeof api.projectSettings.createProjectClient>[1] }) =>
      api.projectSettings.createProjectClient(projectId, input),
    CLIENT_WRITE_AREAS,
  );
}

export function useUpdateProjectClient() {
  return useWrite(
    ({ projectId, clientId, patch }: { projectId: string; clientId: string; patch: Parameters<typeof api.projectSettings.updateProjectClient>[2] }) =>
      api.projectSettings.updateProjectClient(projectId, clientId, patch),
    CLIENT_WRITE_AREAS,
  );
}

export function useArchiveProjectClient() {
  return useWrite(
    ({ projectId, clientId }: { projectId: string; clientId: string }) =>
      api.projectSettings.archiveProjectClient(projectId, clientId),
    CLIENT_WRITE_AREAS,
  );
}

export function useAddProjectClientContact() {
  return useWrite(
    ({ projectId, clientId, contact }: { projectId: string; clientId: string; contact: { kind: "email" | "domain"; value: string } }) =>
      api.projectSettings.addProjectClientContact(projectId, clientId, contact),
    CLIENT_WRITE_AREAS,
  );
}

export function useRemoveProjectClientContact() {
  return useWrite(
    ({ projectId, clientId, contactId }: { projectId: string; clientId: string; contactId: string }) =>
      api.projectSettings.removeProjectClientContact(projectId, clientId, contactId),
    CLIENT_WRITE_AREAS,
  );
}

// --- Tipi di task del progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026) ---

/** Un tipo scritto si vede nella sezione, nelle task (nome, filtri, gruppi) e nel registro. */
const TASK_TYPE_WRITE_AREAS: readonly string[] = [...SETTINGS_AREAS, "projectTaskTypes", "tasks", "task"];

/** I tipi di task del progetto nell'ordine (`includeArchived` anche gli archiviati). */
export function useProjectTaskTypes(projectId: string, { includeArchived = false } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectTaskTypes", projectId, includeArchived] as const,
    queryFn: () => api.projectSettings.listProjectTaskTypes(projectId, { includeArchived }),
    enabled: projectId !== "",
  });
}

/**
 * I tipi di task (archiviati compresi) di più progetti insieme, per i gruppi e
 * l'ordinamento di un insieme di task. Lettura accessoria: finché carica, o se
 * un progetto non risponde, quei tipi mancano (le task finiscono in «Other»).
 */
export function useTaskTypesOf(projectIds: readonly string[]) {
  const me = useSessionPersonId();
  return useQueries({
    queries: projectIds.map((id) => ({
      queryKey: ["as", me, "projectTaskTypes", id, true] as const,
      queryFn: () => api.projectSettings.listProjectTaskTypes(id, { includeArchived: true }),
    })),
    combine: combineTaskTypes,
  });
}

/** Fuori dal componente: una `combine` stabile, così il risultato resta lo stesso finché le letture non cambiano. */
function combineTaskTypes(results: { data?: Awaited<ReturnType<typeof api.projectSettings.listProjectTaskTypes>> }[]) {
  return results.flatMap((r) => (r.data && r.data.ok ? r.data.items : []));
}

/** Chi può rivedere un'analisi di Claude (fetta 4b, C2): lo decide il server, la finestra lo legge. */
export function useTaskTypeReviewerChoices(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectTaskTypes", projectId, "reviewerChoices"] as const,
    queryFn: () => api.projectSettings.listTaskTypeReviewerChoices(projectId),
    enabled: projectId !== "",
  });
}

export function useCreateProjectTaskType() {
  return useWrite(
    ({ projectId, name }: { projectId: string; name: string }) => api.projectSettings.createProjectTaskType(projectId, { name }),
    TASK_TYPE_WRITE_AREAS,
  );
}

export function useUpdateProjectTaskType() {
  return useWrite(
    ({ projectId, taskTypeId, ...patch }: { projectId: string; taskTypeId: string } & Parameters<typeof api.projectSettings.updateProjectTaskType>[2]) =>
      api.projectSettings.updateProjectTaskType(projectId, taskTypeId, patch),
    TASK_TYPE_WRITE_AREAS,
  );
}

export function useArchiveProjectTaskType() {
  return useWrite(
    ({ projectId, taskTypeId }: { projectId: string; taskTypeId: string }) => api.projectSettings.archiveProjectTaskType(projectId, taskTypeId),
    TASK_TYPE_WRITE_AREAS,
  );
}

export function useReorderProjectTaskTypes() {
  return useWrite(
    ({ projectId, ids }: { projectId: string; ids: string[] }) => api.projectSettings.reorderProjectTaskTypes(projectId, ids),
    TASK_TYPE_WRITE_AREAS,
  );
}

// --- Campi personalizzati (Sviluppo prodotti, fetta 1b, 14 dic 2026) ---

/** Un campo o un gruppo scritto si vede nella sezione e nel registro. */
const CUSTOM_FIELD_WRITE_AREAS: readonly string[] = [...SETTINGS_AREAS, "customFields"];

/** Gruppi e campi del progetto (`includeArchived` anche gli archiviati), nell'ordine del server. */
export function useCustomFields(projectId: string, { includeArchived = false } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "customFields", projectId, includeArchived] as const,
    queryFn: () => api.projectSettings.listCustomFields(projectId, { includeArchived }),
    enabled: projectId !== "",
  });
}

/** Le scritture della sezione, una per funzione del livello dati (stessi argomenti). */
export function useCustomFieldWrites() {
  const area = CUSTOM_FIELD_WRITE_AREAS;
  return {
    createGroup: useWrite((v: { projectId: string; input: Parameters<typeof api.projectSettings.createCustomFieldGroup>[1] }) => api.projectSettings.createCustomFieldGroup(v.projectId, v.input), area),
    updateGroup: useWrite((v: { projectId: string; groupId: string; name: string }) => api.projectSettings.updateCustomFieldGroup(v.projectId, v.groupId, { name: v.name }), area),
    archiveGroup: useWrite((v: { projectId: string; groupId: string }) => api.projectSettings.archiveCustomFieldGroup(v.projectId, v.groupId), area),
    reorderGroups: useWrite((v: { projectId: string; input: Parameters<typeof api.projectSettings.reorderCustomFieldGroups>[1] }) => api.projectSettings.reorderCustomFieldGroups(v.projectId, v.input), area),
    createField: useWrite((v: { projectId: string; input: Parameters<typeof api.projectSettings.createCustomField>[1] }) => api.projectSettings.createCustomField(v.projectId, v.input), area),
    updateField: useWrite(
      (v: { projectId: string; fieldId: string; patch: Parameters<typeof api.projectSettings.updateCustomField>[2] }) => api.projectSettings.updateCustomField(v.projectId, v.fieldId, v.patch),
      area,
    ),
    archiveField: useWrite((v: { projectId: string; fieldId: string }) => api.projectSettings.archiveCustomField(v.projectId, v.fieldId), area),
    reorderFields: useWrite((v: { projectId: string; input: Parameters<typeof api.projectSettings.reorderCustomFields>[1] }) => api.projectSettings.reorderCustomFields(v.projectId, v.input), area),
  };
}

/** Le impostazioni di General, AI e Automations; `null` su un progetto invisibile o archiviato. */
export function useProjectSettings(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "settings", projectId] as const,
    queryFn: () => api.projectSettings.getProjectSettings(projectId),
  });
}

/**
 * Gli interruttori del progetto (Task 6): le frasi «off» di brief, Docs
 * notturni, pulse e report. Stessa area delle impostazioni: un salvataggio
 * in Automations la ricarica, senza ricaricare la pagina.
 */
export function useProjectSwitches(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "switches", projectId] as const,
    queryFn: () => api.projectSettings.getProjectSwitches(projectId),
    enabled: featureIntegrated("project-switches"),
  });
}

/** Gli interruttori di più progetti (le righe del report in Activity), per id. */
export function useProjectsSwitches(projectIds: readonly string[]) {
  const me = useSessionPersonId();
  return useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: ["as", me, "projectSettings", "switches", projectId] as const,
      queryFn: () => api.projectSettings.getProjectSwitches(projectId),
      enabled: featureIntegrated("project-switches"),
    })),
    combine: (results) =>
      new Map(projectIds.map((id, i) => [id, results[i]?.data ?? undefined] as const)),
  });
}

export function useUpdateProjectGeneral() {
  const client = useQueryClient();
  return useWrite(async ({ projectId, ...input }: { projectId: string; name?: string; description?: string; code?: string }) => {
    const result = await api.projectSettings.updateProjectGeneral(projectId, input);
    // Un codice nuovo (10 dic 2026) cambia il nome di task, richieste,
    // rilasci e automazioni, e le chiavi indicizzate per codice: si rilegge tutto.
    if (input.code !== undefined && result.ok) await client.invalidateQueries();
    return result;
  }, generalWriteAreas());
}

export function useSetProjectAi() {
  return useWrite(
    ({
      projectId,
      ...input
    }: {
      projectId: string;
      providerId: string | null;
      exclusive: boolean;
    }) => api.projectSettings.setProjectAi(projectId, input),
    AI_WRITE_AREAS,
  );
}

export function useSaveProjectAutomations() {
  return useWrite(
    ({
      projectId,
      ...input
    }: { projectId: string } & Parameters<typeof api.projectSettings.saveProjectAutomations>[1]) =>
      api.projectSettings.saveProjectAutomations(projectId, input),
    automationsWriteAreas(),
  );
}

/** I consumi del progetto (errore `forbidden` senza `project.usage.view`; `null` se invisibile). */
export function useProjectUsage(
  projectId: string,
  input: Parameters<typeof api.projectSettings.getProjectUsage>[1],
) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "usage", projectId, input] as const,
    queryFn: () => api.projectSettings.getProjectUsage(projectId, input),
  });
}

// --- Repositories (Task 8) ---------------------------------------------------
//
// Gli hook del Task 4 (ruling del controller (pre-flight), P26). Un
// repository si legge anche altrove: negli spazi dei Docs (il nome), in
// Amministrazione → Repositories e Git accounts (chi usa un account), nelle
// parti dell'8a (Releases): creare e modificare ricaricano anche quelle.

/** Dove si legge un repository oltre che qui. */
const REPOSITORY_WRITE_AREAS: readonly string[] = [...SETTINGS_AREAS, "docs", "instance", "releases"];

/** I repository del progetto; `null` senza `repos.view` o su un progetto invisibile o archiviato. */
export function useProjectRepositories(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "repositories", projectId] as const,
    queryFn: () => api.projectSettings.listProjectRepositories(projectId),
  });
}

/** I repository che un account vede (passo 2 della creazione), con quelli già nel progetto. */
export function useRemoteRepositories(accountId: string | null, projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "remote", accountId, projectId] as const,
    queryFn: () => api.projectSettings.listRemoteRepositories(accountId!, projectId),
    enabled: accountId !== null,
  });
}

/**
 * I rami del repository scelto nella creazione guidata (il predefinito per
 * primo): sul server l'elenco dei repository della piattaforma non li porta.
 */
export function useRemoteBranches(accountId: string | null, fullName: string | null) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "remoteBranches", accountId, fullName] as const,
    queryFn: () => api.projectSettings.listRemoteBranches(accountId!, fullName!),
    enabled: accountId !== null && fullName !== null,
  });
}

/** La verifica degli accessi della creazione guidata: non è una modifica, nessuna voce. */
export function useCheckRepositoryAccess() {
  return useWrite(
    (input: Parameters<typeof api.projectSettings.checkRepositoryAccess>[0]) =>
      api.projectSettings.checkRepositoryAccess(input),
    [],
  );
}

export function useCreateRepository() {
  return useWrite(
    ({
      projectId,
      ...input
    }: { projectId: string } & Parameters<typeof api.projectSettings.createRepository>[1]) =>
      api.projectSettings.createRepository(projectId, input),
    REPOSITORY_WRITE_AREAS,
  );
}

export function useUpdateRepository() {
  return useWrite(
    ({
      repositoryId,
      ...patch
    }: { repositoryId: string } & Parameters<typeof api.projectSettings.updateRepository>[1]) =>
      api.projectSettings.updateRepository(repositoryId, patch),
    REPOSITORY_WRITE_AREAS,
  );
}

export function useConfigureRepositoryWebhook() {
  return useWrite(
    (repositoryId: string) => api.projectSettings.configureRepositoryWebhook(repositoryId),
    REPOSITORY_WRITE_AREAS,
  );
}

/** SOLO PROTOTIPO: l'esito della prossima verifica degli accessi. */
export function useSimulateNextRepositoryCheck() {
  return useWrite(
    (outcome: Parameters<typeof api.projectSettings.simulateNextRepositoryCheck>[0]) =>
      api.projectSettings.simulateNextRepositoryCheck(outcome),
    [],
  );
}

/** SOLO PROTOTIPO: come finisce la prossima configurazione del webhook. */
export function useSimulateNextWebhookSetup() {
  return useWrite(
    (outcome: "configured" | "failed") => api.projectSettings.simulateNextWebhookSetup(outcome),
    [],
  );
}

/**
 * Se chi guarda vede Amministrazione → Git accounts: senza account la
 * creazione guidata ci porta con un link, oltre al «Who?».
 */
export function useSeesGitAccounts(): boolean {
  return canSeeAdminSection(useViewer().viewer, "git-accounts");
}

// --- File d'ambiente e Integration (Task 9) ----------------------------------
//
// Le scritture con un segreto negli argomenti (un valore d'ambiente, il testo
// importato) o nel risultato (la chiave d'ingestione, il secret del webhook)
// hanno `{ secret: true }`: la cache delle mutazioni non le tiene (shape
// project-repositories.md §7). Chi le usa le monta nel dialogo che mostra o
// raccoglie il valore, così il risultato sparisce con lui.

/** I file d'ambiente di un repository; errore `forbidden` senza `repos.manage`. */
export function useEnvFiles(repositoryId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "envFiles", repositoryId] as const,
    queryFn: () => api.projectSettings.listEnvFiles(repositoryId),
  });
}

/** Un file vuoto: nessun segreto. */
export function useCreateEnvFile() {
  return useWrite(
    ({
      repositoryId,
      ...input
    }: { repositoryId: string } & Parameters<typeof api.projectSettings.createEnvFile>[1]) =>
      api.projectSettings.createEnvFile(repositoryId, input),
    SETTINGS_AREAS,
  );
}

export function useImportEnvFile() {
  return useWrite(
    ({ fileId, content }: { fileId: string; content: string }) =>
      api.projectSettings.importEnvFile(fileId, content),
    SETTINGS_AREAS,
    { secret: true },
  );
}

export function useSetEnvVar() {
  return useWrite(
    ({ fileId, key, value }: { fileId: string; key: string; value: string }) =>
      api.projectSettings.setEnvVar(fileId, key, value),
    SETTINGS_AREAS,
    { secret: true },
  );
}

export function useRemoveEnvVar() {
  return useWrite(
    ({ fileId, key }: { fileId: string; key: string }) =>
      api.projectSettings.removeEnvVar(fileId, key),
    SETTINGS_AREAS,
    { secret: true },
  );
}

export function useDeleteEnvFile() {
  return useWrite(
    (fileId: string) => api.projectSettings.deleteEnvFile(fileId),
    SETTINGS_AREAS,
    { secret: true },
  );
}

/** Integration come la legge chi guarda; `null` su un progetto invisibile o archiviato. */
export function useProjectIntegration(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "integration", projectId] as const,
    queryFn: () => api.projectSettings.getIntegration(projectId),
  });
}

export function useRegenerateIngestionKey() {
  return useWrite(
    (projectId: string) => api.projectSettings.regenerateIngestionKey(projectId),
    SETTINGS_AREAS,
    { secret: true },
  );
}

/** Il secret del webhook si legge anche nella pagina del repository (le ultime 4). */
export function useRegenerateWebhookSecret() {
  return useWrite(
    (repositoryId: string) => api.projectSettings.regenerateWebhookSecret(repositoryId),
    REPOSITORY_WRITE_AREAS,
    { secret: true },
  );
}

// --- Plugins (Task 10) -------------------------------------------------------
//
// Gli hook del Task 4 (ruling del controller (pre-flight), P26). Le scelte
// dei plugin decidono le skill delle sessioni nuove e di «/» nel progetto:
// salvare ricarica anche i comandi.

const PLUGIN_WRITE_AREAS: readonly string[] = [...SETTINGS_AREAS, "commands"];

/** I plugin del progetto come li legge chi guarda; `null` su un progetto invisibile o archiviato. */
export function useProjectPlugins(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "plugins", projectId] as const,
    queryFn: () => api.projectSettings.getProjectPlugins(projectId),
  });
}

/** Salva ciò che è spento, con la `version` letta: `conflict` se nel frattempo qualcuno ha salvato. */
export function useSaveProjectPlugins() {
  return useWrite(
    ({
      projectId,
      ...input
    }: { projectId: string } & Parameters<typeof api.projectSettings.saveProjectPlugins>[1]) =>
      api.projectSettings.saveProjectPlugins(projectId, input),
    PLUGIN_WRITE_AREAS,
  );
}

/**
 * Se chi guarda vede una voce d'Amministrazione (Task 11): «Open Repositories»
 * dopo un Delete, «Its change log» sulla pagina dell'archiviato.
 */
export function useSeesAdminSection(section: Parameters<typeof canSeeAdminSection>[1]): boolean {
  return canSeeAdminSection(useViewer().viewer, section);
}

/** Se chi guarda vede Amministrazione → Plugins: la riga sotto la prosa ci porta con un link. */
export function useSeesAdminPlugins(): boolean {
  return canSeeAdminSection(useViewer().viewer, "plugins");
}

// --- Archive, la scheda «Archived», Delete (Task 11) -------------------------
//
// Gli hook del Task 5 (ruling del controller (pre-flight), P26).
// Archiviare, riaprire ed eliminare cambiano chi vede il progetto OVUNQUE
// (binario, liste, ⌘K, Home, notifiche, Amministrazione): la scrittura
// ricarica ogni lettura di chi guarda. Salvo quelle del progetto stesso
// (`project`, `projectSettings`, la pagina dell'archiviato), che diventano
// solo vecchie: la pagina da cui parte la scrittura la lascia chi l'ha fatta
// (All projects, `/p/RNC`, Archived), e ricaricarla prima mostrerebbe per un
// attimo «not found» al posto della pagina che si sta lasciando.

/** Le letture della pagina da cui parte la scrittura: vecchie, non ricaricate. */
const subjectOfLifecycle = (key: readonly unknown[]): boolean =>
  key[2] === "project" ||
  key[2] === "projectSettings" ||
  (key[2] === "archived" && key[3] === "project");

function useLifecycleWrite<TVars, TData>(mutationFn: (vars: TVars) => Promise<TData>) {
  const client = useQueryClient();
  const me = useSessionPersonId();
  return useMutation({
    mutationFn,
    onSettled: async () => {
      const mine = (key: readonly unknown[]) => key[0] === "as" && key[1] === me;
      await client.invalidateQueries({
        predicate: (q) => mine(q.queryKey) && !subjectOfLifecycle(q.queryKey),
      });
      await client.invalidateQueries({
        predicate: (q) => mine(q.queryKey) && subjectOfLifecycle(q.queryKey),
        refetchType: "none",
      });
      // Anche i permessi di chi guarda (review F6, I1): `/api/auth/me` esclude
      // gli archiviati, e il viewer non scade da solo (staleTime Infinity).
      await client.invalidateQueries({ queryKey: ["viewer"] });
    },
  });
}

export type {
  ArchivedProjectRow,
  ArchivedProjectView,
  BusyReason,
  DeletionCountKey,
  DeletionCounts,
} from "../projectSettings";

/** Prima di archiviare ([AR 3]): le esecuzioni aperte da annullare e le ragioni di `busy`. */
export function useArchivePreview(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "archivePreview", projectId] as const,
    queryFn: () => api.projectSettings.getArchivePreview(projectId),
  });
}

/** La scheda «Archived»: gli archiviati che chi guarda vede (ex membri e full admin). */
export function useArchivedProjects() {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "archived", "list"] as const,
    queryFn: () => api.projectSettings.listArchivedProjects(),
    enabled: featureIntegrated("archive"),
  });
}

/** La pagina dell'archiviato; `null` per chi non può vederlo, come per un codice che non c'è (R-G5). */
export function useArchivedProject(code: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "archived", "project", code] as const,
    queryFn: () => api.projectSettings.getArchivedProject(code),
  });
}

/** Cosa toglie Delete e cosa resta senza progetto (solo il full admin, solo su un archiviato). */
export function useDeletionPreview(projectId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "projectSettings", "deletionPreview", projectId] as const,
    queryFn: () => api.projectSettings.getDeletionPreview(projectId),
  });
}

export function useArchiveProject() {
  return useLifecycleWrite((projectId: string) => api.projectSettings.archiveProject(projectId));
}

export function useReopenProject() {
  return useLifecycleWrite((projectId: string) => api.projectSettings.reopenProject(projectId));
}

/** +R: con la riconferma (`useReauth`). */
export function useDeleteProject() {
  return useLifecycleWrite(({ projectId, confirmCode }: { projectId: string; confirmCode: string }) =>
    api.projectSettings.deleteProject(projectId, { confirmCode }),
  );
}

/** Le chiavi API del progetto (anche quelle su «tutti»), per chi ne gestisce le impostazioni. */
export function useProjectApiKeys(projectId: string, { includeRevoked = false }: { includeRevoked?: boolean } = {}) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "apiKeys", "project", projectId, includeRevoked] as const,
    queryFn: () => api.projectSettings.listProjectApiKeys(projectId, { includeRevoked }),
    enabled: !!projectId,
  });
}

// --- Valori dei campi sulle task (Sviluppo prodotti, fetta 1c, 14 dic 2026) ---

/** Le aree che un valore scritto cambia: i valori, le bozze, la task (la vista) e la sua storia. */
const TASK_FIELD_WRITE_AREAS: readonly string[] = ["taskFields", "taskFieldDrafts", "task", "tasks", "activity"];

/** Il confermato e il segnale delle bozze di una task. */
export function useTaskFieldValues(taskId: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "taskFields", taskId] as const,
    queryFn: () => api.projectSettings.listTaskFieldValues(taskId),
    // Solo una task con un tipo di progetto ha campi (review della #217, K10).
    enabled,
  });
}

/** Il contenuto delle bozze: si chiede solo quando la task ne ha. */
export function useTaskFieldDrafts(taskId: string, enabled: boolean) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "taskFieldDrafts", taskId] as const,
    queryFn: () => api.projectSettings.listTaskFieldDrafts(taskId),
    enabled,
  });
}

/** Scrivere, confermare e scartare (stessi argomenti del livello dati). */
export function useTaskFieldWrites() {
  const area = TASK_FIELD_WRITE_AREAS;
  return {
    set: useWrite((v: { taskId: string; values: Parameters<typeof api.projectSettings.setTaskFieldValues>[1] }) => api.projectSettings.setTaskFieldValues(v.taskId, v.values), area),
    confirm: useWrite((v: { taskId: string; keys?: string[] }) => api.projectSettings.confirmTaskFieldDrafts(v.taskId, v.keys), area),
    discard: useWrite((v: { taskId: string; keys?: string[] }) => api.projectSettings.discardTaskFieldDrafts(v.taskId, v.keys), area),
  };
}

// --- Valori dei campi sui traguardi (Sviluppo prodotti, fetta 1d, 15 dic 2026) ---

/** Le aree che un valore scritto su un traguardo cambia: i valori, le bozze, la storia del traguardo e i traguardi. */
const MILESTONE_FIELD_WRITE_AREAS: readonly string[] = ["milestoneFields", "milestoneFieldDrafts", "milestoneActivity", "milestones"];

/** Il confermato e il segnale delle bozze di un traguardo. */
export function useMilestoneFieldValues(milestoneId: string, enabled = true) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "milestoneFields", milestoneId] as const,
    queryFn: () => api.projectSettings.listMilestoneFieldValues(milestoneId),
    enabled,
  });
}

/** Il contenuto delle bozze del traguardo: si chiede solo quando ne ha. */
export function useMilestoneFieldDrafts(milestoneId: string, enabled: boolean) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "milestoneFieldDrafts", milestoneId] as const,
    queryFn: () => api.projectSettings.listMilestoneFieldDrafts(milestoneId),
    enabled,
  });
}

/** La storia del traguardo (per ora i cambi dei campi). */
export function useMilestoneActivity(milestoneId: string) {
  const me = useSessionPersonId();
  return useQuery({
    queryKey: ["as", me, "milestoneActivity", milestoneId] as const,
    queryFn: () => api.projectSettings.listMilestoneActivity(milestoneId),
  });
}

/** Scrivere, confermare e scartare sul traguardo (stessi argomenti del livello dati). */
export function useMilestoneFieldWrites() {
  const area = MILESTONE_FIELD_WRITE_AREAS;
  return {
    set: useWrite((v: { milestoneId: string; values: Parameters<typeof api.projectSettings.setMilestoneFieldValues>[1] }) => api.projectSettings.setMilestoneFieldValues(v.milestoneId, v.values), area),
    confirm: useWrite((v: { milestoneId: string; keys?: string[] }) => api.projectSettings.confirmMilestoneFieldDrafts(v.milestoneId, v.keys), area),
    discard: useWrite((v: { milestoneId: string; keys?: string[] }) => api.projectSettings.discardMilestoneFieldDrafts(v.milestoneId, v.keys), area),
  };
}
