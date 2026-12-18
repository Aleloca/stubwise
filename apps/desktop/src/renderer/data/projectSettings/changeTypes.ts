import { registerChangeTypes } from "../changelog/registry";
import type { ChangeType } from "../changelog/types";
import type { ProjectSettingsSection } from "../routes";

// I tipi di voce del registro dell'area 9c, TUTTI qui (Task 1): i Task 2–5
// scrivono solo tipi già registrati. Si importa PER EFFETTO da ogni modulo
// che scrive una di queste voci (`index.ts`, i writer di progetto del Task
// 3) e da `adminSections.ts`, così il filtro «Type» del registro li conosce
// prima della prima scrittura: `recordChange` lancia su un tipo non
// registrato (ruling del controller (pre-flight), P5). La frase sta in
// `changelog.kinds.<kind>`, il gruppo in `changelog.groups.<group>` (il
// test di `Audit.test.tsx` controlla le due lingue).
//
// Il `readPermission` è sempre un permesso di GESTIONE: Claude non ne ha
// nessuno, quindi non legge nessuna di queste voci (test in
// `projectSettings.test.ts`).
// - `project`: le impostazioni del progetto (`project.settings.manage`);
// - `repositories`: repository, file d'ambiente e webhook git
//   (`repos.manage`), ambienti (`environments.manage`) e widget
//   (`widget.manage`). Il nome di una variabile d'ambiente entra nella voce
//   (`params.key`: non è un segreto); il valore mai;
// - `projects`: d'ISTANZA, solo del full admin: un progetto eliminato e un
//   repository senza progetto eliminato. Il nome del progetto da cui
//   vengono si risolve a lettura (Task 5, R-G5);
// - `tasks` (area 10a): una task eliminata (`task.deleted`), letta anche da
//   chi modera le task del progetto (`tickets.moderate`, mai di Claude).

const project =
  (group: string, readPermission: string) =>
  (kind: string): ChangeType => ({
    kind,
    templateKey: `changelog.kinds.${kind}`,
    readPermission,
    scope: "project",
    group,
  });
const projects = (kind: string): ChangeType => ({
  kind,
  templateKey: `changelog.kinds.${kind}`,
  readPermission: "instance.full_admin",
  scope: "instance",
  group: "projects",
});

const settings = project("project", "project.settings.manage");
const drive = project("project", "drive.manage");
// Area 10a: chi gestisce il progetto la legge già; in più chi modera le task lì.
const tasks = project("tasks", "tickets.moderate");
const repos = project("repositories", "repos.manage");
const environments = project("repositories", "environments.manage");
const widget = project("repositories", "widget.manage");

export const PROJECT_CHANGE_TYPES: readonly ChangeType[] = [
  settings("project.renamed"),
  // Sviluppo prodotti, fetta 5: la madre e il modello del Drive, la cartella dei traguardi.
  settings("project.drive_settings_changed"),
  drive("drive.folder_created"),
  drive("drive.folder_milestone_set"),
  drive("drive.folder_milestone_unset"),
  settings("project.description_changed"),
  // Area 11a, Q4: il modulo Docs acceso o spento da General.
  settings("project.docs_toggled"),
  settings("project.ai_account_changed"),
  settings("project.switch_changed"),
  settings("project.pulse_interval_changed"),
  settings("project.correction_cap_changed"),
  settings("project.statuses_changed"),
  settings("project.stall_thresholds_changed"),
  settings("project.plugins_changed"),
  settings("project.ingestion_key_regenerated"),
  settings("project.archived"),
  settings("project.reopened"),
  // Clienti di progetto (4 dic 2026): il catalogo, allineato a `CHANGE_LOG_TYPES`; frasi e sezione le porta il renderer (fetta 2, Task 6–7).
  settings("project.client_created"),
  settings("project.client_updated"),
  settings("project.client_archived"),
  settings("project.client_contact_added"),
  settings("project.client_contact_removed"),
  settings("project.task_type_created"),
  settings("project.task_type_updated"),
  settings("project.task_type_archived"),
  settings("project.task_types_reordered"),
  settings("project.field_group_created"),
  settings("project.field_group_updated"),
  settings("project.field_group_archived"),
  settings("project.field_groups_reordered"),
  settings("project.field_created"),
  settings("project.field_updated"),
  settings("project.field_archived"),
  settings("project.fields_reordered"),
  // Una chiave API a elenco: una voce in ogni progetto del perimetro (fetta 1 di «API pubbliche»).
  settings("project.api_key_created"),
  settings("project.api_key_updated"),
  settings("project.api_key_regenerated"),
  settings("project.api_key_revoked"),
  settings("project.api_key_webhook_created"),
  settings("project.api_key_webhook_updated"),
  settings("project.api_key_webhook_deleted"),
  settings("project.api_key_webhook_secret_rotated"),
  repos("repository.created"),
  repos("repository.updated"),
  repos("repository.pr_mode_changed"),
  repos("repository.release_pipeline_changed"),
  repos("repository.webhook_configured"),
  repos("repository.webhook_secret_regenerated"),
  repos("env_file.created"),
  repos("env_file.deleted"),
  repos("env_file.imported"),
  repos("env_var.set"),
  repos("env_var.removed"),
  // Nel progetto di DESTINAZIONE; non nomina il progetto eliminato da cui viene (R-G5).
  repos("repository.linked"),
  environments("environment.created"),
  environments("environment.updated"),
  environments("environment.deleted"),
  widget("widget.created"),
  widget("widget.updated"),
  widget("widget.deleted"),
  projects("project.deleted"),
  // Confermata dal maintainer il 31 ott 2026 (domanda 4 (b)).
  projects("repository.deleted"),
  // Area 10a, «Elimina task»: `object.label` è il codice, `params.title` il titolo di allora.
  tasks("task.deleted"),
];

/**
 * I parametri che le scritture dei Task 2–5 DEVONO mettere in `params` per
 * questi tipi (le frasi li leggono). Valori stabili, mai parole tradotte:
 * - `project.switch_changed`: `switch`, l'interruttore (`weeklyBrief`);
 * - `repository.updated`: `field`, la chiave del campo (`installCommand`);
 * - `env_file.imported`: `count`, quante variabili, come numero in stringa;
 * - `env_var.set`, `env_var.removed`: `variable`, il nome della variabile
 *   (F5, K-3: come il server, così il test dei segreti non ha eccezioni);
 * - `project.deleted`: `detachedRepositories`, quanti repository restano
 *   senza progetto, come numero in stringa;
 * - `task.deleted`: `title`, il titolo di allora (il codice è `object.label`);
 * - `project.ai_account_changed`: `accountBefore`, `accountAfter`, i nomi di
 *   allora degli account (assenti per «Automatic»): eliminato l'account, la
 *   voce lo dice ancora per nome (Task 12);
 * - `env_file.*`, `env_var.*`: `environment` e `repository`, i nomi di
 *   allora dell'ambiente e del repository del file (Task 12).
 * I prima/dopo seguono `changelog/settingValues.ts` (`SETTING_KINDS`).
 */
interface EnvFileParams {
  environment: string;
  repository: string;
}

export interface ProjectChangeParams {
  "project.switch_changed": { switch: string };
  "repository.updated": { field: string };
  "project.ai_account_changed": { accountBefore?: string; accountAfter?: string };
  "env_file.created": EnvFileParams;
  "env_file.deleted": EnvFileParams;
  "env_file.imported": EnvFileParams & { count: string };
  "env_var.set": EnvFileParams & { variable: string };
  "env_var.removed": EnvFileParams & { variable: string };
  "project.deleted": { detachedRepositories: string };
  "task.deleted": { title: string };
}

/**
 * La sezione di Progetto → Settings in cui sta l'oggetto di una voce di
 * progetto del 9c: il link della voce la apre (`changelog/reads.ts`).
 * Ambienti e widget non stanno nelle impostazioni (sono di Releases e
 * Support): niente link da qui.
 */
export const SECTION_OF_KIND: Readonly<Record<string, ProjectSettingsSection>> = {
  "project.renamed": "general",
  "project.description_changed": "general",
  "project.docs_toggled": "general",
  "project.ai_account_changed": "ai",
  "project.switch_changed": "automations",
  "project.pulse_interval_changed": "automations",
  "project.correction_cap_changed": "automations",
  "project.statuses_changed": "statuses",
  "project.stall_thresholds_changed": "statuses",
  "project.plugins_changed": "plugins",
  "project.ingestion_key_regenerated": "integration",
  "project.archived": "archive",
  "project.reopened": "archive",
  "project.client_created": "clients",
  "project.client_updated": "clients",
  "project.client_archived": "clients",
  "project.client_contact_added": "clients",
  "project.client_contact_removed": "clients",
  "project.drive_settings_changed": "drive",
  "project.task_type_created": "task-types",
  "project.task_type_updated": "task-types",
  "project.task_type_archived": "task-types",
  "project.task_types_reordered": "task-types",
  "project.field_group_created": "fields",
  "project.field_group_updated": "fields",
  "project.field_group_archived": "fields",
  "project.field_groups_reordered": "fields",
  "project.field_created": "fields",
  "project.field_updated": "fields",
  "project.field_archived": "fields",
  "project.fields_reordered": "fields",
  "project.api_key_created": "api-keys",
  "project.api_key_updated": "api-keys",
  "project.api_key_regenerated": "api-keys",
  "project.api_key_revoked": "api-keys",
  "project.api_key_webhook_created": "api-keys",
  "project.api_key_webhook_updated": "api-keys",
  "project.api_key_webhook_deleted": "api-keys",
  "project.api_key_webhook_secret_rotated": "api-keys",
  "repository.created": "repositories",
  "repository.updated": "repositories",
  "repository.pr_mode_changed": "repositories",
  "repository.release_pipeline_changed": "repositories",
  "repository.webhook_configured": "repositories",
  "repository.webhook_secret_regenerated": "integration",
  "env_file.created": "repositories",
  "env_file.deleted": "repositories",
  "env_file.imported": "repositories",
  "env_var.set": "repositories",
  "env_var.removed": "repositories",
  "repository.linked": "repositories",
};

registerChangeTypes(PROJECT_CHANGE_TYPES);
