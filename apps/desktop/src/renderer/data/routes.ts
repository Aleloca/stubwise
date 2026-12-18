import { googleCallbackOutcomes } from "@stubwise/shared";
import { parseCriteria } from "../domain/filters";
import { isSearchParamValue } from "../pages/chat/search";
import { FILE_CODE_RE, isDrivePath, isDriveSearchValue } from "../pages/drive/driveFilters";
// I predicati dell'indirizzo di Posta e Calendario stanno con le loro pagine,
// come quelli di Chat e Drive (precedente dell'area 5): la grammatica delle
// route li riusa senza duplicarli. Eccezione dichiarata alla regola «il
// livello dati non importa le pagine».
import { isMailPath, isMailSearchValue } from "../pages/mail/mailFilters";
import { isCalendarSearchValue } from "../pages/calendar/calendarParams";
import {
  AUTOMATION_SEARCH_KEYS,
  AUTOMATION_VIEWS,
  isAutomationSearchParam,
  isAutomationSourceParam,
  isAutomationsPath,
} from "../pages/automations/automationParams";
import type { GroupBy, ProjectModule, TaskView } from "./types";

const GOOGLE_OUTCOMES: ReadonlySet<string> = new Set(googleCallbackOutcomes);

/** Grammatica delle route hash dell'app: un'unica fonte, riusata dal router. */
export const APP_ROUTES = [
  "home",
  "chat",
  "mail",
  "calendar",
  "drive",
  "vault",
  "claude",
  "automations",
  "projects",
  "filters",
  "planning",
  "preferences",
  "admin",
] as const;

/**
 * Le sezioni delle Preferenze, nell'ordine della colonna (area 8a: Notifiche;
 * area 9a: le Preferenze personali). `#/preferences/<sezione>`.
 */
export const PREFERENCE_SECTIONS = [
  "notifications",
  "account",
  "security",
  "tokens",
  // «Accedi con Stubwise» (fetta 6): le app esterne collegate al mio account.
  "connected-apps",
  "claude-code",
  "look",
] as const;

export type PreferenceSection = (typeof PREFERENCE_SECTIONS)[number];

export const isPreferenceSection = (value: string): value is PreferenceSection =>
  (PREFERENCE_SECTIONS as readonly string[]).includes(value);

/**
 * Le voci dell'Amministrazione, nell'ordine della colonna, coi loro gruppi:
 * ACCESS (People, Departments, Roles) e RECORDS (Change log, Who can?) del
 * 9a; INSTANCE (AI, Git accounts, Plugins, Google Workspace, Storage,
 * Outgoing webhooks) e ACROSS PROJECTS (`estate`: Servers, Repositories,
 * Instance status) del 9b. `#/admin/<voce>`. Chi vede quali lo decide
 * `adminSections`.
 */
export const ADMIN_SECTIONS = [
  { id: "people", group: "access" },
  { id: "departments", group: "access" },
  { id: "roles", group: "access" },
  { id: "changelog", group: "records" },
  { id: "who-can", group: "records" },
  { id: "ai", group: "instance" },
  { id: "git-accounts", group: "instance" },
  { id: "plugins", group: "instance" },
  { id: "google", group: "instance" },
  { id: "storage", group: "instance" },
  { id: "webhooks", group: "instance" },
  // API pubbliche, fetta 1: le chiavi API (tutte, con `api_keys.manage`).
  { id: "api-keys", group: "instance" },
  // «Accedi con Stubwise» (sviluppo prodotti, fetta 6): le app esterne OAuth.
  { id: "oauth-apps", group: "instance" },
  { id: "servers", group: "estate" },
  { id: "repositories", group: "estate" },
  { id: "status", group: "estate" },
] as const;

/**
 * Le schede della voce AI (area 9b, shape admin-ai.md), `?tab=`. Chi vede
 * quali lo decide `aiTabsFor`.
 */
export const AI_TABS = ["providers", "models", "automation", "budget", "usage"] as const;

export type AdminSection = (typeof ADMIN_SECTIONS)[number]["id"];

export const isAdminSection = (value: string): value is AdminSection =>
  ADMIN_SECTIONS.some((s) => s.id === value);

/**
 * I filtri di People nell'indirizzo (shape admin-people.md): `find` (nome o
 * email), `depts`, `roles` e `statuses` (id separati da virgola); `invite=1`
 * apre «Invite someone» (⌘K). Con `inviteProject` (un codice) e `inviteRole`
 * (l'id di un ruolo) il dialogo nasce con quel progetto e quel ruolo: è la
 * riga D di Claude (area 10b, S5) — mai un'email né un link d'invito.
 */
export const PEOPLE_SEARCH_KEYS = [
  "find",
  "depts",
  "roles",
  "statuses",
  "invite",
  "inviteProject",
  "inviteRole",
] as const;

export const PEOPLE_STATUSES = ["active", "invited", "deactivated"] as const;

/** La forma di un parametro di People; la pagina rilegge i valori. */
export function isPeopleSearchValue(key: string, value: string): boolean {
  switch (key) {
    case "find":
      return value.length > 0 && value.length <= 200;
    case "depts":
    case "roles":
      return /^[\w-]+(,[\w-]+)*$/.test(value);
    case "statuses":
      return value.split(",").every((s) => (PEOPLE_STATUSES as readonly string[]).includes(s));
    case "invite":
      return value === "1";
    case "inviteProject":
      return /^[A-Z][A-Z0-9]{1,5}$/.test(value);
    case "inviteRole":
      return /^[\w-]+$/.test(value);
    default:
      return false;
  }
}

/** Le sezioni di un progetto, nell'ordine della colonna; `module` = serve quel modulo attivo. */
export const PROJECT_SECTIONS = [
  { id: "overview" },
  { id: "tasks" },
  { id: "planning" },
  { id: "requests" },
  { id: "docs", module: "docs" },
  { id: "drive" },
  { id: "chat" },
  // Le automazioni (area 7): la voce c'è solo se c'è qualcosa o chi guarda può crearne [A 22].
  { id: "automations" },
  { id: "releases", module: "releases" },
  { id: "support", module: "support" },
  { id: "servers", module: "servers" },
  // La Cassaforte (lotto 10, shape `vault.md`): la voce c'è solo se chi guarda vede o può creare una credenziale.
  { id: "credentials" },
  { id: "settings" },
] as const satisfies readonly { id: string; module?: ProjectModule }[];

export type ProjectSection = (typeof PROJECT_SECTIONS)[number]["id"];

export const PROJECT_SECTIONS_IDS: readonly ProjectSection[] = PROJECT_SECTIONS.map((s) => s.id);

export function isProjectSection(value: string): value is ProjectSection {
  return (PROJECT_SECTIONS_IDS as readonly string[]).includes(value);
}

/**
 * Le sezioni di Progetto → Settings (area 9a, [RM 4]; le undici dell'area
 * 9c): voci rientrate sotto «Settings» nella colonna, una pagina ciascuna
 * (`/p/$code/settings/$section`), nell'ordine della colonna. La prima,
 * General, è quella che apre `/p/$code/settings` ([PS 2]). Chi vede e chi
 * scrive cosa lo dice `projectSettingsAccess` (`adminSections.ts`), in UN
 * posto: Repositories non dipende più dal modulo Releases (i repository
 * servono anche ai Docs).
 */
export const PROJECT_SETTINGS_SECTIONS = [
  { id: "general" },
  { id: "statuses" },
  { id: "members" },
  // Clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026).
  { id: "clients" },
  // Tipi di task del progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026).
  { id: "task-types" },
  // Campi personalizzati (Sviluppo prodotti, fetta 1b, 14 dic 2026).
  { id: "fields" },
  // La cartella madre del Drive e il modello delle sottocartelle (Sviluppo prodotti, fetta 5, 18 dic 2026).
  { id: "drive" },
  { id: "ai" },
  { id: "automations" },
  { id: "repositories" },
  { id: "integration" },
  // API pubbliche, fetta 1: le chiavi API che toccano il progetto.
  { id: "api-keys" },
  { id: "plugins" },
  { id: "usage" },
  { id: "changelog" },
  { id: "archive" },
] as const satisfies readonly { id: string }[];

export type ProjectSettingsSection = (typeof PROJECT_SETTINGS_SECTIONS)[number]["id"];

export function isProjectSettingsSection(value: string): value is ProjectSettingsSection {
  return PROJECT_SETTINGS_SECTIONS.some((s) => s.id === value);
}

/**
 * Il registro e «Who can?» nell'indirizzo (area 9a, shape admin-audit.md):
 * - registro (`admin/changelog`, `p/<CODE>/settings/changelog`): `actor` (chi
 *   ha agito), `kind` (il gruppo di tipi), `period` (con `since`/`until` per
 *   «Custom…»), e in Amministrazione `project` (un codice o `instance`);
 * - «Who can?» (`admin/who-can`): `view` (`who`/`what`), `action`, `person`
 *   e `project`.
 */
export const AUDIT_SEARCH_KEYS = ["actor", "kind", "period", "action", "person", "via"] as const;

export const CHANGELOG_PERIODS = ["7d", "30d", "90d", "custom"] as const;
export type ChangelogPeriod = (typeof CHANGELOG_PERIODS)[number];

/** Il valore di `project` nel registro d'Amministrazione per «Instance only». */
export const INSTANCE_ONLY = "instance";

/** La forma di un parametro del registro o di «Who can?»; la pagina rilegge i valori. */
export function isAuditSearchValue(key: string, value: string): boolean {
  switch (key) {
    case "actor":
    case "person":
      return /^[\w-]+$/.test(value);
    case "kind":
      return /^[a-z][\w-]*$/.test(value);
    case "period":
      return (CHANGELOG_PERIODS as readonly string[]).includes(value);
    case "action":
      return /^[A-Za-z]+$/.test(value);
    // Area 10a: il filtro «Made with Claude» del registro.
    case "via":
      return value === "claude";
    default:
      return false;
  }
}

/**
 * I filtri di WORK nello Stato dell'istanza (area 9b, Task 13, ruling 10):
 * `status` (lo stato del lavoro), `project` (il codice) e `kind` (il tipo; il
 * giro notturno sta solo nella colonna laterale, non si filtra).
 */
export const STATUS_SEARCH_KEYS = ["status", "project", "kind"] as const;
export const WORK_STATES = ["running", "waiting", "failed"] as const;
export const WORK_KINDS = [
  "task_run",
  "correction",
  "pr_review",
  "server_analysis",
  "server_fix",
  "automation",
  "product_doc_update",
] as const;

/** La forma di un filtro di WORK; la pagina rilegge i valori (un progetto che non vede si ignora). */
export function isStatusSearchValue(key: string, value: string): boolean {
  switch (key) {
    case "status":
      return (WORK_STATES as readonly string[]).includes(value);
    case "project":
      return /^[A-Z][A-Z0-9]{1,5}$/.test(value);
    case "kind":
      return (WORK_KINDS as readonly string[]).includes(value);
    default:
      return false;
  }
}

function isChangelogPath(path: string): boolean {
  return path === "admin/changelog" || /^p\/[A-Z][A-Z0-9]{1,5}\/settings\/changelog$/.test(path);
}

/** Members di un progetto: il pannello del membro (`?member=`) e «Add member» (`?addMember=`). */
function isMembersPath(path: string): boolean {
  return /^p\/[A-Z][A-Z0-9]{1,5}\/settings\/members$/.test(path);
}

/**
 * Una pagina di prodotto (area 11a): `p/ACQ/docs/product/ACQ-D5`. La sua
 * route è del Task 7 (`router.tsx`); il link di una menzione (`?comment=`) ci porta.
 */
function isProductPagePath(path: string): boolean {
  return /^p\/[A-Z][A-Z0-9]{1,5}\/docs\/product\/[A-Z][A-Z0-9]{1,5}-D\d+$/.test(path);
}

/** Il codice di una task: `<CODE>-<n>`. */
export const TASK_CODE_RE = /^[A-Z][A-Z0-9]{1,5}-\d+$/;

/**
 * La ricerca (`?…`) valida per route. `task` apre il pannello di dettaglio e
 * vale OVUNQUE; `newTask`/`project`/`newRequest` li scrive la palette (⌘K) e
 * li montano i dialoghi; `request` solo sulle richieste di un progetto; `view`
 * sulla Home (`week`) e, con `group` e `filters` (criteri in JSON), sulle
 * pagine di task (Tasks di progetto, filtro salvato); su All projects `view`
 * (`person`), `date` e `dept` sono la rassegna per persona. Fonte unica: la usa
 * anche il router per validare.
 */
export function isValidSearchParam(path: string, key: string, value: string): boolean {
  // Lo Stato dell'istanza (area 9b): i filtri di WORK, prima delle chiavi
  // omonime delle Automations (`status`) e del registro (`kind`).
  if (path === "admin/status" && (STATUS_SEARCH_KEYS as readonly string[]).includes(key)) {
    return isStatusSearchValue(key, value);
  }
  // Le Automations: filtri dell'elenco, la riga del registro, la sorgente aperta.
  if ((AUTOMATION_SEARCH_KEYS as readonly string[]).includes(key)) {
    return isAutomationSearchParam(path, key, value);
  }
  // Il registro e «Who can?» (area 9a, Task 11).
  if ((AUDIT_SEARCH_KEYS as readonly string[]).includes(key)) {
    if (!isAuditSearchValue(key, value)) return false;
    return key === "action" || key === "person" ? path === "admin/who-can" : isChangelogPath(path);
  }
  if (isChangelogPath(path) && (key === "since" || key === "until"))
    return /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (path === "admin/changelog" && key === "project")
    return value === INSTANCE_ONLY || /^[A-Z][A-Z0-9]{1,5}$/.test(value);
  if (path === "admin/who-can" && key === "view") return value === "who" || value === "what";
  // Il ritorno dal consenso Google nella build web (link della nuova app):
  // l'esito del callback, solo su Account e solo un esito conosciuto.
  if (key === "google") return path === "preferences/account" && GOOGLE_OUTCOMES.has(value);
  // People (area 9a): i filtri e «Invite someone», solo sul suo elenco.
  if ((PEOPLE_SEARCH_KEYS as readonly string[]).includes(key)) {
    return path === "admin/people" && isPeopleSearchValue(key, value);
  }
  switch (key) {
    case "task":
      return TASK_CODE_RE.test(value);
    // Il dettaglio di un file del Drive: vale ovunque, come `task`.
    case "file":
      return FILE_CODE_RE.test(value);
    // Il Drive: ordinamento e filtri; il progetto (`prj`) solo nella destinazione.
    case "source":
      // Il Drive (filtro per provenienza) e le sorgenti delle Automations (il pannello).
      return (
        (isDrivePath(path) && isDriveSearchValue(key, value)) ||
        isAutomationSourceParam(path, value)
      );
    case "sort":
    case "type":
    case "addedBy":
    case "hidden":
      return isDrivePath(path) && isDriveSearchValue(key, value);
    case "prj":
      return path === "drive" && isDriveSearchValue(key, value);
    // La cartella nativa aperta (4 dic 2026): solo nel Drive di un progetto.
    case "dir":
      return isDrivePath(path) && path !== "drive" && isDriveSearchValue(key, value);
    case "newTask":
      return value === "1";
    // Il codice di un progetto (palette, filtro della Posta); `none` solo nella Posta.
    case "project":
      return /^[A-Z][A-Z0-9]{1,5}$/.test(value) || (isMailPath(path) && isMailSearchValue(key, value));
    // La Posta: la casella e l'importanza (`project` e `q` sopra e sotto).
    case "mailbox":
    case "importance":
      return isMailPath(path) && isMailSearchValue(key, value);
    // La nuova email nel pannello di lettura (shape mail-compose [A 2]): solo su `#/mail`.
    case "compose":
      return path === "mail" && isMailSearchValue(key, value);
    case "newRequest":
      return value === "1" || /^[A-Z][A-Z0-9]{1,5}$/.test(value);
    // I dialoghi della Chat (nuovo messaggio diretto, nuovo canale) e le impostazioni di un canale.
    case "newMessage":
      return value === "1";
    case "newChannel":
      return value === "1" || value === "company" || /^[A-Z][A-Z0-9]{1,5}$/.test(value);
    case "settings":
      return isChannelPath(path) && value === "1";
    case "thread":
      return isChannelPath(path) && /^[\w-]+$/.test(value);
    case "message":
      // La Chat: il messaggio da portare in vista. La Posta (10 dic 2026): il
      // messaggio di una conversazione da aprire, l'id della riga (un uuid).
      return (
        (isChannelPath(path) && /^[\w-]+$/.test(value)) ||
        (isMailPath(path) && path !== "mail" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
      );
    // La ricerca del Drive (`#/drive?q=…`, `#/p/AUD/drive?q=…`): solo la query.
    case "q":
      if (isDrivePath(path)) return value.length > 0 && value.length <= 200;
      if (isMailPath(path)) return isMailSearchValue(key, value);
      return path === "chat" && isSearchParamValue(key, value);
    // La ricerca della Chat (`#/chat?view=search&q=…`): la query e i filtri.
    case "in":
    case "by":
    case "when":
    case "since":
    case "until":
    case "att":
    case "cit":
    case "ppl":
      return path === "chat" && isSearchParamValue(key, value);
    case "request":
      return /^p\/[A-Z][A-Z0-9]{1,5}\/requests$/.test(path) && /^[\w-]+$/.test(value);
    case "refine":
      return /^p\/[A-Z][A-Z0-9]{1,5}\/requests$/.test(path) && value === "1";
    // «Record a decision» dell'Overview, aperto da una riga D di Claude (area 10a).
    // Una pagina di prodotto aperta sul filo di un commento (area 11a, P19).
    // 11b, Task 9 (P43): il segno aperto (`mark`, un id d'ancora) e la riga della cronologia (`history`).
    case "mark":
    case "history":
    case "comment":
      return isProductPagePath(path) && /^[\w-]+$/.test(value);
    case "recordDecision":
      return /^p\/[A-Z][A-Z0-9]{1,5}\/overview$/.test(path) && value === "1";
    case "brief":
      return /^p\/[A-Z][A-Z0-9]{1,5}\/overview$/.test(path) && /^[\w-]+$/.test(value);
    // Releases (area 8a): il pannello di una PR aperta.
    case "pr":
      return isReleasesPath(path) && /^[\w-]+$/.test(value);
    // Rilasci unici: una nota dello storico aperta nell'elenco unico (`?note=<id>`).
    case "note":
      return isReleasesPath(path) && /^[\w-]+$/.test(value);
    // Support (area 8a): il pannello di un widget (l'id, o `new`).
    case "widget":
      return isSupportPath(path) && /^[\w-]+$/.test(value);
    // Il dettaglio di un server (area 8b): intervallo, controllo, parte in vista.
    case "range":
      return isServerPath(path) && /^(1h|24h|7d|30d|90d)$/.test(value);
    case "check":
      return isServerPath(path) && /^[\w-]+$/.test(value);
    case "section":
      return isServerPath(path) && (SERVER_PARTS as readonly string[]).includes(value);
    // Il Calendario: l'evento e la serie aperti nel pannello (shape calendar.md §7).
    case "event":
    case "series":
    // ⌘K «New meeting»: il dialogo si apre all'arrivo sul Calendario.
    case "newMeeting":
      return path === "calendar" && isCalendarSearchValue(key, value);
    case "view":
      if (path === "home") return value === "week";
      if (path === "calendar") return isCalendarSearchValue(key, value);
      // `pinned`: All projects coi soli fissati (Preferenze → Account, «Followed projects»).
      // `stalled`: la scheda Stalled, dove porta «open the list» di Claude (area 10b, S2).
      if (path === "projects")
        return value === "person" || value === "pinned" || value === "stalled";
      if (path === "chat") return (CHAT_VIEWS as readonly string[]).includes(value);
      if (path === "automations") return (AUTOMATION_VIEWS as readonly string[]).includes(value);
      if (isReleasesPath(path)) return (RELEASES_VIEWS as readonly string[]).includes(value);
      if (isSupportPath(path)) return value === "widgets";
      return isTasksPath(path) && (TASK_VIEWS as readonly string[]).includes(value);
    case "date":
      if (path === "calendar") return isCalendarSearchValue(key, value);
      return path === "projects" && /^\d{4}-\d{2}-\d{2}$/.test(value);
    case "dept":
      return path === "projects" && /^[\w-]+$/.test(value);
    // Il pannello di un membro e «Add member» (area 9a): solo su Members.
    // `addMember` è `1`, o la persona da aggiungere (dalla sua pagina in People).
    case "member":
      return isMembersPath(path) && /^[\w-]+$/.test(value);
    case "addMember":
      return isMembersPath(path) && /^[\w-]+$/.test(value);
    // Il pannello di un reparto (area 9a): solo su Departments.
    case "department":
      return path === "admin/departments" && /^[\w-]+$/.test(value);
    case "group":
      return isTasksPath(path) && (GROUP_BYS as readonly string[]).includes(value);
    case "filters":
      return isTasksPath(path) && parseCriteria(parseJson(value)) !== null;
    case "scope":
      return path === "claude" && (CLAUDE_SCOPES as readonly string[]).includes(value);
    case "ask":
      return path === "claude" && value.trim().length > 0;
    default:
      return false;
  }
}

/**
 * Gli elenchi interi della sezione Releases (`?view=`, shape releases.md
 * [R 3]). `history` era lo storico delle note (rilasci unici, 29 nov 2026):
 * dall'elenco unico (30 nov 2026) il router lo riporta a `releases`, e resta
 * qui perché i link di prima restino indirizzi dell'app.
 */
/**
 * Le viste intere della sezione Rilasci. `history` resta SOLO per
 * compatibilità: la vista Storico separata non c'è più (elenco unico, #169), e
 * il router la manda su `releases` (con `&note=` apre la nota). Tenerla fra i
 * valori accettati fa restare validi gli indirizzi che i link di prima scrivono.
 */
export const RELEASES_VIEWS = ["prs", "releases", "environments", "history"] as const;

/** La sezione Support di un progetto. */
function isSupportPath(path: string): boolean {
  return /^p\/[A-Z][A-Z0-9]{1,5}\/support$/.test(path);
}

/** Le parti del dettaglio di un server, per `?section=` (shape servers.md §3). */
export const SERVER_PARTS = [
  "charts",
  "services",
  "disks",
  "checks",
  "access",
  "thresholds",
  "settings",
] as const;

/** Il dettaglio di un server, dal progetto o dall'Amministrazione (area 9b). */
function isServerPath(path: string): boolean {
  return /^p\/[A-Z][A-Z0-9]{1,5}\/servers\/SRV-\d+$/.test(path) || /^admin\/servers\/SRV-\d+$/.test(path);
}

/** La sezione Releases di un progetto. */
function isReleasesPath(path: string): boolean {
  return /^p\/[A-Z][A-Z0-9]{1,5}\/releases$/.test(path);
}

/** Le viste della colonna della Chat (`#/chat?view=`). */
export const CHAT_VIEWS = ["threads", "mentions", "browse", "search"] as const;

/** Un canale della Chat, nella Chat o nella sezione del progetto. */
function isChannelPath(path: string): boolean {
  return /^chat\/[\w-]+$/.test(path) || /^p\/[A-Z][A-Z0-9]{1,5}\/chat\/[\w-]+$/.test(path);
}

/** Gli elenchi della destinazione «Claude» (`#/claude?scope=`). */
export const CLAUDE_SCOPES = ["live", "mine", "public", "finished"] as const;
export type ClaudeScope = (typeof CLAUDE_SCOPES)[number];

/** Le viste di un insieme di task (Tasks di progetto e filtri salvati). */
export const TASK_VIEWS = ["list", "board", "timeline"] as const satisfies readonly TaskView[];
export const GROUP_BYS = [
  "none",
  "status",
  "assignee",
  "department",
  "milestone",
  "week",
  // Solo fuori da un progetto (filtri salvati su più progetti).
  "project",
  // Il tipo di task del progetto (Sviluppo prodotti, fetta 1a).
  "taskType",
] as const satisfies readonly GroupBy[];

/** Le pagine che mostrano un insieme di task: accettano `view`, `group`, `filters`. */
function isTasksPath(path: string): boolean {
  return /^p\/[A-Z][A-Z0-9]{1,5}\/tasks$/.test(path) || /^filters\/[\w-]+$/.test(path);
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** `route` è nella grammatica: `#/<app>`, `#/filters/<id>` oppure `#/p/<CODE>(/<sezione>)?`, con la ricerca valida. */
export function isAppRoute(route: string): boolean {
  const m = /^#\/([^?]+)(?:\?(.*))?$/.exec(route);
  if (!m) return false;
  const path = m[1]!;
  const query = m[2];
  if (query !== undefined) {
    const params = [...new URLSearchParams(query)];
    if (params.length === 0) return false;
    if (!params.every(([k, v]) => isValidSearchParam(path, k, v))) return false;
  }
  if ((APP_ROUTES as readonly string[]).includes(path)) return true;
  if (/^filters\/[\w-]+$/.test(path)) return true;
  if (/^claude\/[\w-]+$/.test(path)) return true;
  if (/^mail\/[\w-]+$/.test(path)) return true;
  // Le sezioni delle Preferenze (aree 8a e 9a).
  const pref = /^preferences\/([a-z-]+)$/.exec(path);
  if (pref) return isPreferenceSection(pref[1]!);
  // L'Amministrazione (area 9a): una voce, una persona, un invito.
  const admin = /^admin\/([a-z-]+)$/.exec(path);
  if (admin) return isAdminSection(admin[1]!);
  if (/^admin\/people\/(invites\/)?[\w-]+$/.test(path)) return true;
  if (/^admin\/roles\/[\w-]+$/.test(path)) return true;
  // La pagina di un plugin (area 9b): `#/admin/plugins/plg-superpowers`.
  if (/^admin\/plugins\/[\w-]+$/.test(path)) return true;
  // Il dettaglio di un server dall'Amministrazione (area 9b): `#/admin/servers/SRV-2`.
  if (/^admin\/servers\/SRV-\d+$/.test(path)) return true;
  // API pubbliche, fetta 3: la pagina di una chiave e di un suo webhook, sotto
  // l'Amministrazione o Progetto → Settings; e il link delle card, che sceglie da sé la radice.
  if (/^(admin\/api-keys|p\/[A-Z][A-Z0-9]{1,5}\/settings\/api-keys)\/[\w-]+(\/webhooks\/[\w-]+)?$/.test(path)) return true;
  if (/^api-keys\/[\w-]+\/webhooks\/[\w-]+$/.test(path)) return true;
  if (isChannelPath(path)) return true;
  if (isAutomationsPath(path)) return true;
  // Il dettaglio di un rilascio (area 8a): `#/p/AUD/releases/AUD-V3`.
  if (/^p\/[A-Z][A-Z0-9]{1,5}\/releases\/[A-Z][A-Z0-9]{1,5}-V\d+$/.test(path)) return true;
  // Una pagina di prodotto (area 11a): `#/p/ACQ/docs/product/ACQ-D5`; e
  // l'indice dello spazio (Task 7): `#/p/ACQ/docs/product`.
  if (isProductPagePath(path)) return true;
  if (/^p\/[A-Z][A-Z0-9]{1,5}\/docs\/product$/.test(path)) return true;
  // Una conversazione di Support (area 8a): `#/p/ACQ/support/ACQ-S2`.
  if (/^p\/[A-Z][A-Z0-9]{1,5}\/support\/[A-Z][A-Z0-9]{1,5}-S\d+$/.test(path)) return true;
  // Il dettaglio di un server (area 8b): `#/p/STW/servers/SRV-2` (codice d'istanza).
  if (/^p\/[A-Z][A-Z0-9]{1,5}\/servers\/SRV-\d+$/.test(path)) return true;
  // Le sezioni di Settings (area 9a): `#/p/ACQ/settings/members`.
  const settings = /^p\/[A-Z][A-Z0-9]{1,5}\/settings\/([a-z][a-z-]*)$/.exec(path);
  if (settings) return isProjectSettingsSection(settings[1]!);
  const p = /^p\/([A-Z][A-Z0-9]{1,5})(?:\/([a-z]+))?$/.exec(path);
  if (!p) return false;
  return !p[2] || (PROJECT_SECTIONS_IDS as readonly string[]).includes(p[2]);
}

/** L'indirizzo di un'automazione (notifiche, ⌘K): `#/automations/AUD-A1`. */
export const automationHref = (code: string) => `#/automations/${code}`;

/**
 * L'indirizzo di un'esecuzione, «AUD-A1 #2» → `#/automations/AUD-A1/runs/2`;
 * con `entry` (un percorso R-J5) porta alla riga del registro.
 */
export const runHref = (code: string, n: number, entry?: string) =>
  `#/automations/${code}/runs/${n}${entry ? `?entry=${encodeURIComponent(entry)}` : ""}`;
