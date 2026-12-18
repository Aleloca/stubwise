// Il catalogo di «Chi può farlo?» (area 9a, shape admin-audit.md) e i gruppi
// dei permessi, gli stessi della tabella dei ruoli: gli 11 gruppi del web
// (`apps/web/src/lib/permission-groups.ts`) più «prototype» per i permessi
// che vivono solo nel prototipo. Solo presentazione: chi può davvero lo dice
// `can()`. Un test fallisce se un permesso non sta in nessun gruppo.

export type AccessScope = "project" | "instance";

export interface PermissionGroup {
  /** L'etichetta è `whoCan.groups.<key>`. */
  key: string;
  permissions: readonly string[];
}

export const INSTANCE_GROUPS: readonly PermissionGroup[] = [
  {
    key: "administration",
    // `changelog.view` è nel registro condiviso dalla F2 dell'area 9 (come il web).
    // `instance.status.view` dalla F4 (nel registro condiviso, come `changelog.view`).
    permissions: [
      "instance.full_admin",
      "roles.manage",
      "settings.manage",
      "changelog.view",
      "instance.status.view",
      // API pubbliche, fetta 1 (7 dic 2026): le chiavi su «tutti i progetti» o con ruolo d'istanza.
      "api_keys.manage",
      // «Accedi con Stubwise» (sviluppo prodotti, fetta 6): le app esterne OAuth.
      "oauth_apps.manage",
    ],
  },
  {
    key: "people",
    // `people.activity.view` (lo standup) è nel registro vero dall'area 3;
    // `claude.public.view` dalla fetta 5 della chat (come il web).
    permissions: [
      "users.view_all",
      "users.invite",
      "users.manage",
      "departments.manage",
      // Workspace (0239, D4): il catalogo del server.
      "workspaces.manage",
      "people.activity.view",
      "claude.public.view",
      // Area 4 della Chat: i canali generali (come il web).
      "chat.general.create",
      "chat.general.manage",
    ],
  },
  // Area 7, F4: la chiave delle generali (come il web); `automations.manage`
  // resta solo di progetto.
  { key: "projects", permissions: ["projects.create", "automations.general.manage"] },
  {
    key: "integrations",
    permissions: [
      "ai_providers.manage",
      "git_accounts.view",
      "git_accounts.manage",
      "plugins.manage",
      "integrations.manage",
    ],
  },
  // `servers.ssh.manage` (area 8, F4b) è nel registro condiviso: nel gruppo del monitor, come il web.
  {
    key: "monitoring",
    permissions: ["monitor.view", "monitor.manage", "servers.ssh.manage", "usage.view"],
  },
  {
    key: "prototype",
    permissions: [],
  },
];

export const PROJECT_GROUPS: readonly PermissionGroup[] = [
  {
    key: "project",
    permissions: ["project.settings.manage", "project.members.manage", "project.usage.view"],
  },
  {
    key: "tickets",
    permissions: [
      "tickets.view_all",
      "tickets.create",
      "tickets.edit",
      "tickets.comment",
      "tickets.moderate",
      "planning.others",
    ],
  },
  {
    key: "runs",
    permissions: [
      "runs.start",
      "plans.approve",
      "corrections.request",
      "release.merge",
      "prs.adopt",
      "agent_sessions.intervene",
    ],
  },
  {
    key: "backlog",
    permissions: ["backlog.view_all", "backlog.create", "backlog.edit", "decisions.record"],
  },
  { key: "docs", permissions: ["docs.view", "docs.edit", "docs.generate"] },
  {
    key: "code",
    permissions: ["repos.view", "repos.manage", "environments.manage", "widget.manage"],
  },
  // Area 8, F4b: `servers.operate` è nel registro condiviso, nel gruppo «servers» come il web.
  { key: "servers", permissions: ["servers.operate"] },
  // La cassaforte delle credenziali (main, 23 ott 2026): lo stesso gruppo del web.
  { key: "credentials", permissions: ["credentials.create", "credentials.edit", "credentials.share"] },
  // Area 4, Chat: i canali del progetto (registro condiviso, come il web).
  { key: "chat", permissions: ["chat.channels.create", "chat.channels.manage"] },
  // Area 5, il Drive dei progetti (registro condiviso dalla fetta 2, come il web).
  { key: "drive", permissions: ["drive.upload", "drive.manage", "drive.history"] },
  // Area 7, le automazioni del progetto (registro condiviso dalla fetta 1, come il web).
  { key: "automations", permissions: ["automations.manage"] },
  // Area 8, F3: Support, gestire le conversazioni (registro condiviso dalla fetta 3, come il web).
  { key: "support", permissions: ["support.manage"] },
];

export const groupsFor = (scope: AccessScope): readonly PermissionGroup[] =>
  scope === "instance" ? INSTANCE_GROUPS : PROJECT_GROUPS;

/** Il gruppo di un permesso a quel livello; `null` se non c'è (un test lo impedisce). */
export function groupOf(scope: AccessScope, permission: string): string | null {
  return groupsFor(scope).find((g) => g.permissions.includes(permission))?.key ?? null;
}

/**
 * Raggruppa dei permessi come la tabella dei ruoli: i gruppi nel loro
 * ordine, i permessi nell'ordine del gruppo, senza gruppi vuoti.
 */
export function groupPermissions<T extends { permission: string }>(
  scope: AccessScope,
  entries: readonly T[],
): { groupKey: string; permissions: T[] }[] {
  const byPerm = new Map(entries.map((e) => [e.permission, e]));
  return groupsFor(scope)
    .map((g) => ({
      groupKey: g.key,
      permissions: g.permissions.flatMap((p) => {
        const e = byPerm.get(p);
        return e ? [e] : [];
      }),
    }))
    .filter((g) => g.permissions.length > 0);
}

export interface AccessAction {
  id: string;
  permission: string;
  scope: AccessScope;
  /** Un'etichetta all'infinito («approve a plan»), per comporsi in «Who can … in ACQ?». */
  labelKey: string;
}

const project = (id: string, permission: string): AccessAction => ({
  id,
  permission,
  scope: "project",
  labelKey: `whoCan.actions.${id}`,
});
const instance = (id: string, permission: string): AccessAction => ({
  id,
  permission,
  scope: "instance",
  labelKey: `whoCan.actions.${id}`,
});

/**
 * Le azioni in parole. Le automazioni sono due azioni distinte (area 7):
 * quelle del progetto (`automations.manage`) e quelle generali
 * (`automations.general.manage`, d'istanza).
 */
export const ACTIONS: readonly AccessAction[] = [
  // progetto
  project("manageMembers", "project.members.manage"),
  project("manageProjectSettings", "project.settings.manage"),
  project("seeProjectUsage", "project.usage.view"),
  // task
  project("createTasks", "tickets.create"),
  project("editTasks", "tickets.edit"),
  // Area 10a: il «Who?» di un commento scritto da Claude per conto di qualcuno.
  project("commentTasks", "tickets.comment"),
  project("moderateComments", "tickets.moderate"),
  // Area 10a: eliminare le task create da altri (le proprie: `editTasks`). Claude mai (R-L9).
  project("deleteTasks", "tickets.moderate"),
  // run e rilasci
  project("startRun", "runs.start"),
  project("approvePlan", "plans.approve"),
  project("requestCorrection", "corrections.request"),
  project("release", "release.merge"),
  project("adoptPr", "prs.adopt"),
  project("interveneSession", "agent_sessions.intervene"),
  // backlog
  project("addRequests", "backlog.create"),
  project("editBacklog", "backlog.edit"),
  project("recordDecision", "decisions.record"),
  // docs e codice
  project("editDocs", "docs.edit"),
  project("generateDocs", "docs.generate"),
  project("manageRepos", "repos.manage"),
  project("manageEnvironments", "environments.manage"),
  project("manageWidget", "widget.manage"),
  // del prototipo
  project("planOthers", "planning.others"),
  project("manageChannels", "chat.channels.manage"),
  project("manageDrive", "drive.manage"),
  project("manageProjectAutomations", "automations.manage"),
  project("manageSupport", "support.manage"),
  project("fixServer", "servers.operate"),
  // istanza
  instance("manageRoles", "roles.manage"),
  instance("manageSettings", "settings.manage"),
  instance("invitePeople", "users.invite"),
  instance("managePeople", "users.manage"),
  instance("createProjects", "projects.create"),
  instance("manageMonitor", "monitor.manage"),
  instance("manageIntegrations", "integrations.manage"),
  instance("seeUsage", "usage.view"),
  instance("manageGeneralAutomations", "automations.general.manage"),
  instance("manageSshAccess", "servers.ssh.manage"),
  instance("manageDepartments", "departments.manage"),
  // Le workspace (shape workspaces.md, D4): il «Who?» delle voci di Claude.
  instance("manageWorkspaces", "workspaces.manage"),
  instance("readChangeLog", "changelog.view"),
  // API pubbliche, fetta 1: le chiavi API su «tutti i progetti» o con un ruolo d'istanza.
  instance("manageApiKeys", "api_keys.manage"),
  // «Accedi con Stubwise» (fetta 6): le app esterne OAuth.
  instance("manageOAuthApps", "oauth_apps.manage"),
  // istanza, area 9b: i «Who?» delle voci d'istanza
  instance("manageAiProviders", "ai_providers.manage"),
  instance("manageGitAccounts", "git_accounts.manage"),
  instance("managePlugins", "plugins.manage"),
  instance("viewInstanceStatus", "instance.status.view"),
  // istanza, area 9c: il «Who?» di Delete (solo il full admin; Claude mai, R-L9)
  instance("deleteProjects", "instance.full_admin"),
];

export const actionById = (id: string): AccessAction | undefined =>
  ACTIONS.find((a) => a.id === id);
