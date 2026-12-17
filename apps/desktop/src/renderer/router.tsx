import { releasesIntegrated } from "./data/queries/releases";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  redirect,
  useRouter,
  useRouterState,
  useSearch,
  type RouterHistory,
} from "@tanstack/react-router";
import { AppLayout } from "./layout/AppLayout";
import { ComingSoon, Placeholder } from "./pages/Placeholder";
import { buildTarget, isAppBuild } from "./data/build";
import { isIntegrated, landingSearch } from "./data/integration";
import { NotFound } from "./pages/NotFound";
import { ProjectNotFound } from "./pages/ProjectNotFound";
import { useTranslation } from "react-i18next";
import { useApiKey, useChatChannels, useEntryGate, useProject, useProjects } from "./data/queries";
import { DesktopLoginPage, type DesktopLoginParams } from "./pages/entry/DesktopLoginPage";
import { OAuthAuthorizePage } from "./pages/entry/OAuthAuthorizePage";
import { DesktopGooglePage, type DesktopGoogleParams } from "./pages/entry/DesktopGooglePage";
import { LoginPage } from "./pages/entry/LoginPage";
import { RegisterPage } from "./pages/entry/RegisterPage";
import { ResetPasswordPage } from "./pages/entry/ResetPasswordPage";
import { EmailChangePage } from "./pages/entry/EmailChangePage";
import { SetupPage } from "./pages/entry/SetupPage";
import {
  APP_ROUTES,
  AUDIT_SEARCH_KEYS,
  INSTANCE_ONLY,
  PEOPLE_SEARCH_KEYS,
  PROJECT_SECTIONS,
  PROJECT_SETTINGS_SECTIONS,
  STATUS_SEARCH_KEYS,
  isAuditSearchValue,
  isPeopleSearchValue,
  isProjectSection,
  isProjectSettingsSection,
  isStatusSearchValue,
  isValidSearchParam,
} from "./data/routes";
import { canSeeAdminSection, projectSettingsAccess } from "./data/adminSections";
import { ApiKeyPage } from "./pages/admin/integrations/ApiKeyPage";
import { ApiKeyWebhookPage } from "./pages/admin/integrations/ApiKeyWebhookPage";
import { can, useViewer } from "./data/viewing";
import {
  AdminIndex,
  AdminSectionPage,
  AdminInvitePage,
  AdminPersonPage,
  AdminPluginPage,
  AdminWebhookPage,
  AdminRolePage,
  AdminServerPage,
} from "./pages/admin/AdminLayout";
import type { FilterCriteria, Project } from "./data/types";
import { useCompact } from "./layout/compact";
import { ProjectChannelDirectory, ProjectSettingsList } from "./layout/ProjectColumn";
import { parseCriteria } from "./domain/filters";
import { TasksPage } from "./pages/tasks/TasksPage";
import { AllFiltersPage } from "./pages/filters/AllFiltersPage";
import { FilterPage } from "./pages/filters/FilterPage";
import { HomePage } from "./pages/home/HomePage";
import { MyWeekPage } from "./pages/week/MyWeekPage";
import { PlanningPage } from "./pages/planning/PlanningPage";
import { RequestsPage } from "./pages/requests/RequestsPage";
import { OverviewPage } from "./pages/overview/OverviewPage";
import { AllProjectsPage } from "./pages/projects/AllProjectsPage";
import { ArchivedProjectPage } from "./pages/projects/ArchivedProjectPage";
import { ProjectSettingsPage } from "./pages/settings/ProjectSettingsPage";
import { ClaudePage, ConversationPage } from "./pages/claude/ClaudePage";
import { ChannelView, chatHref, type ChannelHref } from "./pages/chat/ChannelView";
import { ChatPage } from "./pages/chat/ChatPage";
import { rememberLastChannel } from "./pages/chat/column";
import { SEARCH_PARAM_KEYS, isSearchParamValue } from "./pages/chat/search";
import { useChatChannel } from "./data/queries";
import { useEffect, useRef, type ReactNode } from "react";
import { DocsHome, DocsProjectGate } from "./pages/docs/DocsHome";
import { DocSpace, RepoIndex } from "./pages/docs/DocSpace";
import { DocPageRoute } from "./pages/docs/DocPageView";
import { DocGraph } from "./pages/docs/DocGraph";
import { RepoBrief } from "./pages/docs/RepoBrief";
import { EditManualPageRoute, NewManualPageRoute } from "./pages/docs/ManualPageForm";
import { ProductSpace } from "./pages/productDocs/ProductSpace";
import { ProductIndex } from "./pages/productDocs/ProductIndex";
import { ProductPageRoute } from "./pages/productDocs/ProductPageRoute";
import { DrivePage } from "./pages/drive/DrivePage";
import { VaultPage } from "./pages/vault/VaultPage";
import { DRIVE_SEARCH_KEYS, isDriveSearchValue } from "./pages/drive/driveFilters";
import { MailPage } from "./pages/mail/MailPage";
import { MAIL_SEARCH_KEYS, NO_PROJECT, isMailSearchValue } from "./pages/mail/mailFilters";
import { CalendarPage } from "./pages/calendar/CalendarPage";
import { CALENDAR_SEARCH_KEYS } from "./pages/calendar/calendarParams";
import {
  AutomationRoutePage,
  AutomationsPage,
  RunRoutePage,
} from "./pages/automations/AutomationsPage";
import {
  AUTOMATION_SEARCH_KEYS,
  isAutomationSearchValue,
} from "./pages/automations/automationParams";
import { ProjectAutomationsPage } from "./pages/automations/ProjectAutomations";
import { SourcesPage } from "./pages/automations/SourcesPage";
import { BuilderRoutePage } from "./pages/automations/builder/BuilderPage";
import { TestRoutePage } from "./pages/automations/test/TestPage";
import {
  PreferencesColumn,
  PreferencesPage,
  isPreferenceSection,
} from "./pages/preferences/PreferencesPage";
import { ReleasesPage } from "./pages/releases/ReleasesPage";
import { ReleaseDetail } from "./pages/releases/ReleaseDetail";
import { MilestonePage } from "./pages/milestone/MilestonePage";
import { ServerDetail } from "./pages/servers/ServerDetail";
import { ServersPage } from "./pages/servers/ServersPage";
import { CredentialsSection } from "./pages/vault/CredentialsSection";
import { ConversationNotFound, SupportPage } from "./pages/support/SupportPage";
import { PageError } from "./tasks-ui/PageStates";
import { useSupportConversation } from "./data/queries";
import { trackNavigation } from "./layout/backToParent";
import { MorePage } from "./pages/more/MorePage";

/** La ricerca che ogni route accetta (`?task=` apre il pannello, gli altri li montano i dialoghi). */
export interface AppSearch {
  task?: string;
  newTask?: string;
  project?: string;
  newRequest?: string;
  request?: string;
  /** Con `request`: la richiesta si apre nella conversazione di refine (`1`). */
  refine?: string;
  /** Il brief settimanale aperto nel pannello (Overview). */
  brief?: string;
  /**
   * «Record a decision» dell'Overview aperto all'arrivo (`1`, area 10a: il
   * link di una riga D di Claude); con `task` la task scelta, testo vuoto.
   */
  recordDecision?: string;
  /**
   * La riga del registro decisioni da portare in vista nell'Overview (l'id):
   * «Open in the register» di un blocco decisione (area 11a).
   */
  decision?: string;
  view?: string;
  group?: string;
  /** Criteri di una pagina di task (oggetto JSON nell'indirizzo). */
  filters?: FilterCriteria;
  /** Destinazione «Claude»: l'elenco aperto (`live`, `mine`, `public`, `finished`). */
  scope?: string;
  /** Destinazione «Claude»: la domanda scritta nella palette («Ask Claude…»), da rivedere e mandare. */
  ask?: string;
  /** All projects → Activity, per persona: il giorno (YYYY-MM-DD). */
  date?: string;
  /** All projects → Activity, per persona: il reparto. */
  dept?: string;
  /** Chat: il thread aperto nel pannello (l'id della radice). */
  thread?: string;
  /** Chat: il messaggio da portare in vista (link, menzione, ricerca). */
  message?: string;
  /** Chat: le impostazioni del canale aperte nel pannello (`1`). */
  settings?: string;
  /** Chat: il dialogo «New message» (`1`). */
  newMessage?: string;
  /** Chat: il dialogo «New channel» (`1`, `company` o il codice del progetto). */
  newChannel?: string;
  /** Chat → ricerca: la query e i filtri (`pages/chat/search.ts`). */
  q?: string;
  in?: string;
  by?: string;
  when?: string;
  since?: string;
  until?: string;
  att?: string;
  cit?: string;
  ppl?: string;
  /** Il dettaglio di un file del Drive (`AUD-F7`): vale ovunque, come `task`. */
  file?: string;
  /** Drive: ordinamento e filtri (`pages/drive/driveFilters.ts`). */
  sort?: string;
  type?: string;
  source?: string;
  addedBy?: string;
  prj?: string;
  hidden?: string;
  /** Drive: la cartella nativa aperta (4 dic 2026). */
  dir?: string;
  /** Posta: la casella e l'importanza (`pages/mail/mailFilters.ts`); `project` e `q` sopra. */
  mailbox?: string;
  importance?: string;
  /** Posta: la nuova email nel pannello di lettura (`new`). */
  compose?: string;
  /** Calendario: l'evento e la serie aperti nel pannello (`view` e `date` sopra). */
  event?: string;
  series?: string;
  /** Calendario: ⌘K «New meeting» apre il dialogo all'arrivo (`1`). */
  newMeeting?: string;
  /** Automations: i filtri dell'elenco, la riga del registro, la sorgente aperta (`automationParams.ts`). */
  general?: string;
  /** Automations: lo stato; Instance status (area 9b): lo stato dei lavori, con `project` e `kind`. */
  status?: string;
  owner?: string;
  automation?: string;
  mine?: string;
  entry?: string;
  /** Automations: porta alla sezione Problems di un'automazione (`1`). */
  problems?: string;
  /** Automations: il passo selezionato nel costruttore (percorso R-J5 o `trigger`). */
  step?: string;
  /** Automations: si arriva al costruttore dall'elenco (`list`); AI → Usage: l'inizio dell'intervallo libero (`AAAA-MM-GG`). */
  from?: string;
  /** Automations: la prova di Claude da adottare nella pagina della prova (area 10b, D2). */
  sim?: string;
  /** AI → Usage (area 9b): la fine dell'intervallo libero e la seconda dimensione della tabella. */
  to?: string;
  then?: string;
  /** Releases: il pannello di una PR aperta (l'id). */
  pr?: string;
  /** Credentials e Vault: il dettaglio di una credenziale (lotto 10). */
  credential?: string;
  /** Con `credential`: il dettaglio si apre già in modifica (`1`, dal «⋯» della riga). */
  edit?: string;
  /** Vault: la ricerca a fuoco all'apertura (`1`, dal comando ⌘K «Find a credential»). */
  findCredential?: string;
  /** Credentials: il registro degli accessi del progetto (`1`, dal «⋯» della sezione). */
  log?: string;
  /** Credentials e Vault: il pannello degli accessi da confermare (`1`). */
  pending?: string;
  /** Vault: il filtro per progetto, i codici separati da virgola (`ACQ,MKX`). */
  projects?: string;
  /** Support → Widget: il pannello di un widget (l'id, o `new`). */
  widget?: string;
  /**
   * Il dettaglio di un server: intervallo dei grafici (`1h|24h|7d|30d|90d`), controllo
   * selezionato, parte in vista. AI → Usage: il periodo (`7d|30d|90d|month|custom`).
   */
  range?: string;
  check?: string;
  section?: string;
  /** Una pagina di prodotto (area 11a): il filo di un commento da aprire (l'id della radice). */
  comment?: string;
  /** Area 11, F5 (build app): col filo di `comment`, la scheda «Open a request» aperta (`1`). */
  requestCard?: string;
  /** 11b (P43): il segno di Claude da aprire (l'id d'ancora) e la riga della cronologia (la revisione). */
  mark?: string;
  history?: string;
  /** Departments (area 9a): il pannello del reparto aperto. */
  department?: string;
  /** Amministrazione → AI (area 9b): la scheda aperta (`AI_TABS`; una sconosciuta apre la prima visibile). */
  tab?: string;
  /** Members del progetto (area 9a): il pannello del membro e «Add member» (`1` o la persona). */
  member?: string;
  addMember?: string;
  /** Repositories del progetto (area 9c, Task 8): la creazione guidata (`1`) e la pagina di un repository (l'id). */
  new?: string;
  repo?: string;
  /** Il registro e «Who can?» (area 9a, `data/routes.ts`): chi, tipo, periodo, azione, persona. */
  actor?: string;
  kind?: string;
  period?: string;
  action?: string;
  person?: string;
  /** Il registro (area 10a): solo le voci fatte con Claude (`claude`). */
  via?: string;
  /** People (area 9a): i filtri dell'elenco e «Invite someone» (`data/routes.ts`). */
  find?: string;
  depts?: string;
  roles?: string;
  statuses?: string;
  invite?: string;
  /** Area 10b (S5, P9): l'invito compilato da Claude — un codice di progetto e l'id di un ruolo. */
  inviteProject?: string;
  inviteRole?: string;
}

const SEARCH_KEYS = [
  "task",
  "comment",
  "requestCard",
  "mark",
  "history",
  "newTask",
  "project",
  "newRequest",
  "request",
  "refine",
  "brief",
  "recordDecision",
  "decision",
  "view",
  "group",
  "scope",
  "ask",
  "date",
  "dept",
  "thread",
  "message",
  "settings",
  "newMessage",
  "newChannel",
  ...SEARCH_PARAM_KEYS,
  "file",
  ...DRIVE_SEARCH_KEYS,
  ...MAIL_SEARCH_KEYS,
  ...CALENDAR_SEARCH_KEYS,
  ...AUTOMATION_SEARCH_KEYS,
  "pr",
  "credential",
  "edit",
  "log",
  "findCredential",
  "pending",
  "projects",
  "widget",
  "range",
  "to",
  "then",
  "check",
  "section",
  "department",
  "tab",
  "member",
  "addMember",
  "new",
  "repo",
  ...PEOPLE_SEARCH_KEYS,
  ...AUDIT_SEARCH_KEYS,
] as const;

/**
 * Un parametro malformato si scarta in silenzio (non rompe la route). `request`,
 * `view`, `group` e `filters` valgono solo sulla loro route: lì vengono
 * riletti dal componente. `filters` arriva già come oggetto (il parser
 * dell'indirizzo legge il JSON): si tiene ciò che ha la forma di criteri.
 */
function validateSearch(search: Record<string, unknown>): AppSearch {
  const out: AppSearch = {};
  for (const key of SEARCH_KEYS) {
    // Il parser dell'indirizzo legge `1` come numero: si rilegge come testo.
    const raw = search[key];
    const value = typeof raw === "number" ? String(raw) : raw;
    // Esplicitamente `undefined`: il router fonde la ricerca grezza con questa,
    // e una chiave solo omessa resterebbe com'era scritta nell'indirizzo.
    out[key] = undefined;
    if (typeof value !== "string") continue;
    // `request` e `view` dipendono dal percorso: qui si controlla la forma, la route decide.
    const shapeOk = (PEOPLE_SEARCH_KEYS as readonly string[]).includes(key)
      ? isPeopleSearchValue(key, value)
      : (AUDIT_SEARCH_KEYS as readonly string[]).includes(key) ||
          (key === "project" && value === INSTANCE_ONLY)
        ? isAuditSearchValue(key, value) || key === "project"
        : (key === "from" || key === "to") && /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? true
          : (AUTOMATION_SEARCH_KEYS as readonly string[]).includes(key)
            ? isAutomationSearchValue(key, value)
            : (SEARCH_PARAM_KEYS as readonly string[]).includes(key)
              ? isSearchParamValue(key, value)
              : (DRIVE_SEARCH_KEYS as readonly string[]).includes(key)
                ? // `source` è anche il pannello di una sorgente delle Automations (un id).
                  isDriveSearchValue(key, value) || (key === "source" && /^[\w-]+$/.test(value))
                : (MAIL_SEARCH_KEYS as readonly string[]).includes(key) ||
                    (key === "project" && value === NO_PROJECT)
                  ? isMailSearchValue(key, value)
                  : key === "request" ||
                      key === "event" ||
                      key === "series" ||
                      key === "brief" ||
                      key === "dept" ||
                      key === "department" ||
                      key === "member" ||
                      key === "addMember" ||
                      key === "repo" ||
                      key === "thread" ||
                      key === "message" ||
                      key === "widget" ||
                      key === "check" ||
                      key === "comment" ||
                      key === "mark" ||
                      key === "history" ||
                      key === "decision" ||
                      key === "credential" ||
                      key === "pending"
                    ? /^[\w-]+$/.test(value)
                    : key === "projects"
                      ? /^[A-Z][A-Z0-9]{1,5}(,[A-Z][A-Z0-9]{1,5})*$/.test(value)
                      : // Releases: l'id della PR; nella build app è `<repository>#<numero>`
                        // (`data/backend/real/releasePrs.ts`).
                        key === "pr"
                        ? /^[\w-]+(#\d+)?$/.test(value)
                        : key === "range"
                          ? /^(1h|24h|7d|30d|90d|month|custom)$/.test(value)
                          : key === "section" || key === "tab" || key === "then"
                            ? /^[a-z]+$/.test(value)
                            : key === "date"
                              ? /^\d{4}-\d{2}-\d{2}$/.test(value)
                              : key === "view" || key === "group" || key === "scope"
                                ? /^[a-z-]+$/.test(value)
                                : key === "ask"
                                  ? value.trim().length > 0 && value.length <= ASK_MAX
                                  : key === "refine" ||
                                      key === "requestCard" ||
                                      key === "recordDecision" ||
                                      key === "settings" ||
                                      key === "newMeeting" ||
                                      key === "new" ||
                                      key === "edit" ||
                                      key === "log" ||
                                      key === "findCredential"
                                    ? value === "1"
                                    : false;
    // I filtri di WORK dello Stato dell'istanza (area 9b, ruling 10) hanno la
    // loro forma: non dipendono da quelle omonime di Automations e registro.
    const workFilter =
      (STATUS_SEARCH_KEYS as readonly string[]).includes(key) && isStatusSearchValue(key, value);
    if (shapeOk || workFilter || isValidSearchParam("", key, value)) out[key] = value;
  }
  out.filters = parseCriteria(search.filters) ?? undefined;
  return out;
}

/** Quanto può essere lunga una domanda portata dalla palette. */
const ASK_MAX = 2000;

/** Le rotte d'ingresso: fuori dall'intelaiatura (niente binario né colonna). */
const ENTRY_PATH =
  /^\/(login|setup|desktop-login|desktop-google|oauth\/authorize|register\/[^/]+|reset-password\/[^/]+|email-change\/[^/]+)\/?$/;

/**
 * Il cancello dell'ingresso (area 9a, shape `entry.md`). Con l'istanza vuota
 * ogni rotta porta al primo avvio, e `/setup` con l'istanza piena porta al
 * login (o alla Home, se si è dentro). Fuori, ogni rotta dell'app porta al
 * login. Le rotte d'ingresso si disegnano da sole, senza `AppLayout`.
 */
function EntryGate() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { stage, empty } = useEntryGate();
  if (empty) return pathname === "/setup" ? <Outlet /> : <Navigate to="/setup" replace />;
  if (pathname === "/setup")
    return stage === "in" ? (
      <Navigate to="/home" search={landingSearch()} replace />
    ) : (
      <Navigate to="/login" replace />
    );
  if (ENTRY_PATH.test(pathname)) return <Outlet />;
  if (stage !== "in") return <Navigate to="/login" replace />;
  return <AppLayout />;
}

const rootRoute = createRootRoute({
  component: EntryGate,
  notFoundComponent: NotFound,
  validateSearch,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  // I-2: il ritorno alla pagina a sé della cassaforte; lo valida `vaultReturn`, da un elenco chiuso.
  validateSearch: (search: Record<string, unknown>): { next?: string; state?: string } => ({
    next: typeof search.next === "string" ? search.next : undefined,
    state: typeof search.state === "string" ? search.state : undefined,
  }),
  component: LoginPage,
});

/** I parametri che l'app desktop mette nel link: solo testo, la pagina li valida. */
function validateDesktopLoginSearch(search: Record<string, unknown>): DesktopLoginParams {
  const text = (key: string) =>
    typeof search[key] === "string" ? (search[key] as string) : undefined;
  return { challenge: text("challenge"), state: text("state"), device: text("device") };
}

function DesktopLoginRoutePage() {
  const params = desktopLoginRoute.useSearch();
  return <DesktopLoginPage {...params} />;
}

/**
 * `/desktop-login` (integrazione area 2, «Aggiunta del 9 nov 2026: il
 * login»): nel browser, la conferma del login dell'app desktop. Una pagina
 * dell'ingresso, fuori dall'intelaiatura.
 */
const desktopLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/desktop-login",
  validateSearch: validateDesktopLoginSearch,
  component: DesktopLoginRoutePage,
});

/**
 * I parametri OAuth dalla query GREZZA della rotta (review della #226,
 * rilievo 6: il `parseSearch` del router altera uno `state` numerico o fra
 * virgolette); se è vuota, quella prima del frammento (`/?…#/oauth/authorize`).
 */
function OAuthAuthorizeRoutePage() {
  // La `history` del router tiene la query come è arrivata; `location.searchStr`
  // è già passata da `parseSearch`/`stringifySearch`, che tolgono le virgolette.
  const history = useRouter().history;
  useRouterState({ select: (s) => s.location.href });
  const historySearch = history.location.search;
  const raw = historySearch && historySearch !== "?" ? historySearch : typeof window !== "undefined" ? window.location.search : "";
  return <OAuthAuthorizePage rawSearch={raw} />;
}

/**
 * `/oauth/authorize` («Accedi con Stubwise», sviluppo prodotti, fetta 6): il
 * consenso di una persona a un'app esterna. Una pagina dell'ingresso, fuori
 * dall'intelaiatura, come `/desktop-login`.
 */
const oauthAuthorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/oauth/authorize",
  component: OAuthAuthorizeRoutePage,
});

function DesktopGoogleRoutePage() {
  const params = desktopGoogleRoute.useSearch();
  return <DesktopGooglePage {...params} />;
}

/**
 * `/desktop-google` (lotto 4, §6): nel browser, il ritorno dal consenso di
 * Google per una casella collegata dal desktop. Una pagina dell'ingresso,
 * fuori dall'intelaiatura e senza sessione.
 */
const desktopGoogleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/desktop-google",
  validateSearch: (search: Record<string, unknown>): DesktopGoogleParams => ({
    outcome: typeof search.outcome === "string" ? search.outcome : undefined,
    state: typeof search.state === "string" ? search.state : undefined,
  }),
  component: DesktopGoogleRoutePage,
});

function RegisterRoutePage() {
  const { token } = registerRoute.useParams();
  // Un altro link rimonta la pagina: niente modulo a metà dell'invito di prima.
  return <RegisterPage key={token} token={token} />;
}

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/register/$token",
  component: RegisterRoutePage,
});

function ResetPasswordRoutePage() {
  const { token } = resetPasswordRoute.useParams();
  return <ResetPasswordPage key={token} token={token} />;
}

/** Il link di reset della password (area 9a): una pagina dell'ingresso, come l'invito. */
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password/$token",
  component: ResetPasswordRoutePage,
});

function EmailChangeRoutePage() {
  const { token } = emailChangeRoute.useParams();
  return <EmailChangePage key={token} token={token} />;
}

/** Area 9, R2: il link del cambio dell'email di login, pubblico come il reset. */
const emailChangeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/email-change/$token",
  component: EmailChangeRoutePage,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/home", search: landingSearch(), replace: true });
  },
});

/** Cambiare persona rimonta la pagina: nessuna carta presa né menu a metà resta aperto. */
function PlanningRoutePage() {
  const { viewer } = useViewer();
  // «Planning» trasversale: solo a chi ha `planning.others` in almeno un progetto.
  // Chi non ce l'ha torna dove si atterra (nella build app La mia settimana).
  if (!can(viewer, "planning.others"))
    return <Navigate to="/home" search={landingSearch()} replace />;
  return <PlanningPage key={viewer.personId} />;
}

function FilterRoutePage() {
  const { id } = filterRoute.useParams();
  return <FilterPage id={id} />;
}

/**
 * `/home`: la Home a blocchi; `?view=week` è La mia settimana a pagina
 * intera (Task 10). Cambiare persona rimonta la Home: nessuna modifica a
 * metà della persona precedente resta aperta.
 */
function HomeRoutePage() {
  const { viewer } = useViewer();
  const search = useSearch({ strict: false }) as { view?: string };
  if (search.view === "week") return <MyWeekPage key={viewer.personId} />;
  return <HomePage key={viewer.personId} />;
}

/** Cambiare persona rimonta il portafoglio: filtri e dialoghi della persona di prima non restano. */
function ProjectsRoutePage() {
  const { viewer } = useViewer();
  return <AllProjectsPage key={viewer.personId} />;
}

/** Il Drive di tutti i progetti: cambiare persona lo rimonta (caricamenti, selezione e menu via). */
function DriveRoutePage() {
  const { viewer } = useViewer();
  return <DrivePage key={viewer.personId} />;
}

/**
 * La Posta (`/mail`, `/mail/<threadId>`): cambiare persona la rimonta —
 * schede in modifica, passi «fuori dal progetto», menu e conversazione
 * della persona di prima non restano.
 */
function MailRoutePage() {
  const { viewer } = useViewer();
  // Sopravvive al rimontaggio: la pagina nuova sa che la persona è appena cambiata.
  const switchedPersona = useRef(false);
  return <MailPage key={viewer.personId} switchedPersona={switchedPersona} />;
}

/**
 * Il Calendario (`/calendar?view&date&event&series`): cambiare persona lo
 * rimonta — dialoghi, spostamenti e menu della persona di prima non restano.
 */
function CalendarRoutePage() {
  const { viewer } = useViewer();
  return <CalendarPage key={viewer.personId} />;
}

/** `/preferences` porta alla sola sezione costruita, Notifiche, tenendo la ricerca. */
function PreferencesLanding() {
  return (
    <Navigate
      to="/preferences/$section"
      params={{ section: "notifications" }}
      search={(prev: Record<string, unknown>) => prev}
      replace
    />
  );
}

/** `/preferences`: nel compatto (tappa 5) l'elenco delle sezioni, il primo livello; largo, Notifiche. */
function PreferencesIndex() {
  const compact = useCompact();
  return compact ? <PreferencesColumn /> : <PreferencesLanding />;
}

/**
 * Una sezione delle Preferenze (`/preferences/notifications`); una sezione
 * che non c'è torna a Notifiche. `?project=AUD` apre quel gruppo.
 */
function PreferencesRoutePage() {
  const { section } = preferencesSectionRoute.useParams();
  const search = useSearch({ strict: false }) as { project?: string };
  if (!isPreferenceSection(section)) return <PreferencesLanding />;
  return <PreferencesPage section={section} focusCode={search.project} />;
}

function pageOf(name: (typeof APP_ROUTES)[number]) {
  if (name === "admin") return AdminIndex;
  if (name === "planning") return PlanningRoutePage;
  if (name === "filters") return AllFiltersPage;
  if (name === "home") return HomeRoutePage;
  if (name === "projects") return ProjectsRoutePage;
  if (name === "claude") return ClaudePage;
  if (name === "chat") return ChatPage;
  if (name === "drive") return DriveRoutePage;
  if (name === "vault") return VaultPage;
  if (name === "mail") return MailRoutePage;
  if (name === "calendar") return CalendarRoutePage;
  if (name === "automations") return AutomationsPage;
  if (name === "preferences") return PreferencesIndex;
  return () => <Placeholder titleKey={`nav.${name}`} bodyKey={`placeholder.pages.${name}`} />;
}

const appRoutes = APP_ROUTES.map((name) =>
  createRoute({ getParentRoute: () => rootRoute, path: `/${name}`, component: pageOf(name) }),
);

/**
 * Una conversazione aperta nella Posta: figlia di `/mail`, così la pagina
 * (elenco, scorrimento, filtri) resta montata cambiando conversazione. La
 * legge `MailPage` dai parametri; qui non si disegna nulla.
 */
const mailRoute = appRoutes[APP_ROUTES.indexOf("mail")]!;

/**
 * «Altro» del formato compatto (`/more`): sopra i 900 px rimanda alla Home.
 * Non è una destinazione del binario (non sta in `APP_ROUTES`).
 */
const moreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/more",
  component: MorePage,
});
const mailThreadRoute = createRoute({
  getParentRoute: () => mailRoute,
  path: "$threadId",
  component: () => null,
});

function ConversationRoutePage() {
  const { id } = conversationRoute.useParams();
  return <ConversationPage id={id} />;
}

/** Una conversazione o una sessione di lavoro con Claude. */
const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/claude/$id",
  component: ConversationRoutePage,
});

/**
 * Un canale della Chat. Cambiare persona (o canale) lo rimonta: nessun
 * messaggio, bozza, riga «New» o invio a metà di chi guardava prima resta.
 * La colonna e l'atterraggio di `/chat` arrivano con la destinazione.
 */
function ChatChannelRoutePage() {
  const { channelId } = chatChannelRoute.useParams();
  const { viewer } = useViewer();
  const search = useSearch({ strict: false }) as { message?: string; thread?: string };
  // L'atterraggio di `#/chat` riapre l'ultimo canale aperto (shape chat.md §6).
  useEffect(() => rememberLastChannel(viewer.personId, channelId), [viewer.personId, channelId]);
  return (
    <ChannelView
      key={`${viewer.personId}:${channelId}`}
      channelId={channelId}
      focusMessageId={search.message}
      openThreadId={search.thread}
    />
  );
}

const chatChannelRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat/$channelId",
  component: ChatChannelRoutePage,
});

/** I link del canale dentro la sezione Chat del progetto: restano nel progetto. */
const projectChatHref =
  (code: string, channelId: string): ChannelHref =>
  (params) =>
    chatHref(channelId)(params).replace(/^#\/chat\//, `#/p/${code}/chat/`);

/**
 * La sezione Chat del progetto (`/p/<CODE>/chat`): atterra sul «general»
 * del progetto. Lo stesso `ChannelView` e gli stessi letti della Chat.
 */
function ProjectChatLanding({ project }: { project: Project }) {
  const { t } = useTranslation();
  const { id: projectId, code } = project;
  const { data } = useChatChannels({ scope: "project", projectId });
  // Nel compatto (tappa 2) i canali sono il primo livello della Chat del progetto.
  const compact = useCompact();
  if (!data) {
    return (
      <p role="status" className="p-8 text-sm text-ink-muted">
        {t("chat.channel.loading")}
      </p>
    );
  }
  const general = data.find((c) => c.isGeneral) ?? data.find((c) => c.isMember && !c.archived);
  if (!general) {
    return <Placeholder titleKey="project.sections.chat" bodyKey="chat.project.noChannels" />;
  }
  if (compact) return <ProjectChannelDirectory project={project} />;
  return (
    <Navigate to="/p/$code/chat/$channelId" params={{ code, channelId: general.id }} replace />
  );
}

function ProjectChatChannelRoutePage() {
  const { code, channelId } = projectChatChannelRoute.useParams();
  const { viewer } = useViewer();
  const search = useSearch({ strict: false }) as { message?: string; thread?: string };
  const { data: project, isPending } = useProject(code);
  const channel = useChatChannel(channelId);
  if (isPending) return null;
  if (!project) return <ProjectNotFound />;
  // Un canale di un altro ambito si apre nella Chat, non qui.
  if (channel.data && channel.data.projectId !== project.id) {
    return (
      <Navigate
        to="/chat/$channelId"
        params={{ channelId }}
        search={(prev: Record<string, unknown>) => prev}
        replace
      />
    );
  }
  return (
    <ChannelView
      key={`${viewer.personId}:${channelId}`}
      channelId={channelId}
      hrefFor={projectChatHref(project.code, channelId)}
      focusMessageId={search.message}
      openThreadId={search.thread}
    />
  );
}

const projectChatChannelRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/chat/$channelId",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.code)) {
      throw redirect({
        to: "/p/$code/chat/$channelId",
        params: { code: params.code.toUpperCase(), channelId: params.channelId },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: ProjectChatChannelRoutePage,
});

/**
 * Il dettaglio di un rilascio (`#/p/AUD/releases/AUD-V3`, area 8a). Un
 * rilascio inesistente, di un progetto che non si vede o di un altro
 * progetto risponde allo stesso modo (R-G5): lo decide `ReleaseDetail`.
 * Cambiare persona rimonta la pagina.
 */
function ReleaseRoutePage() {
  const { code, release } = releaseRoute.useParams();
  const { viewer } = useViewer();
  // Area 8, F1: con le sole PR accese (`releases-prs`) il rilascio è «in arrivo».
  if (!releasesIntegrated()) return <ComingSoon titleKey="releases.title" />;
  return <ReleaseDetail key={`${release}:${viewer.personId}`} projectCode={code} code={release} />;
}

/**
 * La pagina di un traguardo (`#/p/MKX/milestones/<id>`, sviluppo prodotti, fetta 1d): i campi
 * personalizzati, le task e la storia. Un traguardo che non c'è o di un
 * progetto che non si vede risponde uguale. Cambiare persona rimonta la pagina.
 */
function MilestoneRoutePage() {
  const { code, milestone } = milestoneRoute.useParams();
  const { viewer } = useViewer();
  return <MilestonePage key={`${milestone}:${viewer.personId}`} projectCode={code} milestoneId={milestone} />;
}

const milestoneRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/milestones/$milestone",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.code)) {
      throw redirect({
        to: "/p/$code/milestones/$milestone",
        params: { code: params.code.toUpperCase(), milestone: params.milestone },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: MilestoneRoutePage,
});

/**
 * La pagina di un progetto archiviato (`#/archived/RNC`, area 9c, Task 11),
 * fuori da `/p/` perché il progetto non è più «visibile» (scelta del
 * controller). Chi non può vederlo legge «not found» come per un codice che
 * non c'è (R-G5): lo decide la lettura. Cambiare persona rimonta la pagina.
 */
function ArchivedRoutePage() {
  const { code } = archivedRoute.useParams();
  const { viewer } = useViewer();
  return <ArchivedProjectPage key={`${code}:${viewer.personId}`} code={code} />;
}

const archivedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/archived/$code",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.code)) {
      throw redirect({
        to: "/archived/$code",
        params: { code: params.code.toUpperCase() },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: ArchivedRoutePage,
});

const releaseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/releases/$release",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.code) || upperCaseCode(params.release)) {
      throw redirect({
        to: "/p/$code/releases/$release",
        params: { code: params.code.toUpperCase(), release: params.release.toUpperCase() },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: ReleaseRoutePage,
});

/**
 * Il dettaglio di un server (`#/p/ACQ/servers/SRV-1`, area 8b). Un server
 * inesistente, invisibile o di un altro progetto risponde allo stesso modo
 * (R-G5): lo decide `ServerDetail`. Senza il modulo Servers il progetto
 * torna alla panoramica. Cambiare persona rimonta la pagina: le parti di
 * gestione compaiono o spariscono, un server non più visibile diventa «non
 * trovato».
 */
function ServerRoutePage() {
  const { t } = useTranslation();
  const { code, server } = serverRoute.useParams();
  const { viewer } = useViewer();
  const project = useProject(code);
  if (project.isError) {
    return (
      <section className="p-8">
        <PageError message={t("project.error")} onRetry={() => void project.refetch()} />
      </section>
    );
  }
  if (project.isPending) return <section className="h-full" aria-busy="true" />;
  if (!project.data) return <ProjectNotFound />;
  if (!project.data.modules.includes("servers")) {
    return <Navigate to="/p/$code/$section" params={{ code, section: "overview" }} replace />;
  }
  return <ServerDetail key={`${server}:${viewer.personId}`} projectCode={code} code={server} />;
}

const serverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/servers/$server",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.code) || upperCaseCode(params.server)) {
      throw redirect({
        to: "/p/$code/servers/$server",
        params: { code: params.code.toUpperCase(), server: params.server.toUpperCase() },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: ServerRoutePage,
});

/**
 * Una conversazione di Support aperta (`#/p/ACQ/support/ACQ-S2`, area 8a).
 * Una conversazione che non esiste, di un progetto che non si vede o di un
 * altro progetto danno la STESSA pagina (R-G5). Cambiare persona rimonta.
 */
function SupportConversationRoutePage() {
  const { t } = useTranslation();
  const { code, conversation } = supportConversationRoute.useParams();
  const { viewer } = useViewer();
  const project = useProject(code);
  const conv = useSupportConversation(conversation);
  // Un errore di caricamento non è «non esiste»: si dice, con «Retry».
  if (project.isError || conv.isError) {
    return (
      <section className="p-8">
        <PageError
          message={t("support.detail.error")}
          onRetry={() => {
            if (project.isError) void project.refetch();
            if (conv.isError) void conv.refetch();
          }}
        />
      </section>
    );
  }
  if (project.isPending || conv.isPending) {
    return <section className="h-full" aria-busy="true" />;
  }
  if (!project.data || !conv.data || conv.data.projectCode !== project.data.code) {
    return <ConversationNotFound />;
  }
  if (!project.data.modules.includes("support")) {
    return <Navigate to="/p/$code/$section" params={{ code, section: "overview" }} replace />;
  }
  return (
    <SupportPage
      key={`${code}:${viewer.personId}`}
      projectCode={code}
      conversationCode={conversation}
    />
  );
}

const supportConversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/support/$conversation",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.code) || upperCaseCode(params.conversation)) {
      throw redirect({
        to: "/p/$code/support/$conversation",
        params: {
          code: params.code.toUpperCase(),
          conversation: params.conversation.toUpperCase(),
        },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: SupportConversationRoutePage,
});

const filterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/filters/$id",
  component: FilterRoutePage,
});

/** Un codice progetto in minuscolo (`#/p/aud`) si riporta alle maiuscole, conservando la ricerca. */
function upperCaseCode(code: string): boolean {
  return code !== code.toUpperCase();
}

const projectIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/p/$code/$section",
      params: { code: params.code.toUpperCase(), section: landingSection() },
      search: (prev) => prev,
      replace: true,
    });
  },
});

/**
 * Dove atterra un progetto: l'Overview, o Tasks nella build app finché
 * l'Overview non è integrata (integrazione area 2, fetta 1).
 */
function landingSection(): "overview" | "tasks" {
  return isIntegrated({ kind: "projectSection", name: "overview" }) ? "overview" : "tasks";
}

/** La prima sezione delle impostazioni di progetto integrata in questa build. */
function firstSettingsSection() {
  return (
    PROJECT_SETTINGS_SECTIONS.find((s) => isIntegrated({ kind: "projectSettings", name: s.id })) ??
    PROJECT_SETTINGS_SECTIONS[0]
  ).id;
}

function ProjectSectionPage() {
  const { code, section } = projectSectionRoute.useParams();
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const compact = useCompact();
  const { data: project, isPending, isError, refetch } = useProject(code);
  if (isError) {
    return (
      <section role="alert" className="flex h-full flex-col items-start gap-3 p-8">
        <p className="text-md text-ink">{t("project.error")}</p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="rounded-md border border-rule-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-ink/6"
        >
          {t("project.retry")}
        </button>
      </section>
    );
  }
  if (isPending) {
    return (
      <p role="status" className="p-8 text-sm text-ink-muted">
        {t("project.loading")}
      </p>
    );
  }
  if (!project) return <ProjectNotFound />;
  const def = PROJECT_SECTIONS.find((s) => s.id === section);
  const needed = def && "module" in def ? def.module : undefined;
  if (needed && !project.modules.includes(needed)) {
    return <Navigate to="/p/$code/$section" params={{ code, section: landingSection() }} replace />;
  }
  if (section === "tasks") return <TasksPage projectCode={project.code} />;
  if (section === "planning") {
    return <PlanningPage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  if (section === "overview") {
    return <OverviewPage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  if (section === "requests") {
    return <RequestsPage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  if (section === "chat") return <ProjectChatLanding project={project} />;
  if (section === "automations") {
    return (
      <ProjectAutomationsPage
        key={`${project.code}:${viewer.personId}`}
        projectCode={project.code}
      />
    );
  }
  if (section === "releases") {
    return <ReleasesPage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  if (section === "support") {
    return <SupportPage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  if (section === "drive") {
    return <DrivePage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  // Settings è un elenco di sezioni (area 9a, [RM 4]): l'indirizzo nudo apre la prima.
  // Nel compatto (tappa 5) l'indirizzo nudo è l'elenco, il primo livello.
  if (section === "settings" && compact) return <ProjectSettingsList project={project} />;
  if (section === "settings") {
    return (
      <Navigate
        to="/p/$code/settings/$section"
        params={{ code: project.code, section: firstSettingsSection() }}
        replace
      />
    );
  }
  if (section === "servers") {
    return <ServersPage key={`${project.code}:${viewer.personId}`} projectCode={project.code} />;
  }
  if (section === "credentials") {
    return (
      <CredentialsSection key={`${project.code}:${viewer.personId}`} projectCode={project.code} />
    );
  }
  return (
    <Placeholder
      titleKey={`project.sections.${section}`}
      bodyKey={`placeholder.sections.${section}`}
    />
  );
}

const projectSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/$section",
  beforeLoad: ({ params, search }) => {
    const section = isProjectSection(params.section) ? params.section : landingSection();
    // Elenco unico dei rilasci (30 nov 2026): la vista Storico non c'è più, e
    // `?view=history` (con o senza `&note=`) porta all'elenco intero.
    const oldHistory = section === "releases" && (search as { view?: string }).view === "history";
    if (section !== params.section || upperCaseCode(params.code) || oldHistory) {
      throw redirect({
        to: "/p/$code/$section",
        params: { code: params.code.toUpperCase(), section },
        search: ((prev: Record<string, unknown>) =>
          oldHistory ? { ...prev, view: "releases" } : prev) as never,
        replace: true,
      });
    }
  },
  component: ProjectSectionPage,
});

/**
 * Una sezione di Progetto → Settings (area 9a, [RM 4]; le undici del 9c).
 * Una sezione sconosciuta, o che chi guarda non vede
 * (`projectSettingsAccess`), porta alla prima che vede. Cambiare persona
 * rimonta la pagina: niente bozza della persona di prima.
 */
function ProjectSettingsRoutePage() {
  const { code, section } = projectSettingsRoute.useParams();
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const { data: project, isPending, isError, refetch } = useProject(code);
  if (isError) {
    return (
      <section role="alert" className="flex h-full flex-col items-start gap-3 p-8">
        <p className="text-md text-ink">{t("project.error")}</p>
        <button
          type="button"
          onClick={() => void refetch()}
          className="rounded-md border border-rule-strong px-3 py-1.5 text-sm font-medium text-ink hover:bg-ink/6"
        >
          {t("project.retry")}
        </button>
      </section>
    );
  }
  if (isPending) {
    return (
      <p role="status" className="p-8 text-sm text-ink-muted">
        {t("project.loading")}
      </p>
    );
  }
  if (!project) return <ProjectNotFound />;
  const access = projectSettingsAccess(viewer, project.id);
  const def = PROJECT_SETTINGS_SECTIONS.find((s) => s.id === section);
  if (!def || !access[def.id].visible) {
    // Senza messaggio, come [AI 3]: la prima sezione che chi guarda vede.
    const first = PROJECT_SETTINGS_SECTIONS.find(
      (s) => access[s.id].visible && isIntegrated({ kind: "projectSettings", name: s.id }),
    )?.id;
    return (
      <Navigate
        to="/p/$code/settings/$section"
        params={{ code, section: first ?? firstSettingsSection() }}
        replace
      />
    );
  }
  return (
    <ProjectSettingsPage
      key={`${project.code}:${viewer.personId}`}
      projectCode={project.code}
      section={def.id}
    />
  );
}

const projectSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/settings/$section",
  beforeLoad: ({ params }) => {
    const section = isProjectSettingsSection(params.section)
      ? params.section
      : PROJECT_SETTINGS_SECTIONS[0].id;
    if (section !== params.section || upperCaseCode(params.code)) {
      throw redirect({
        to: "/p/$code/settings/$section",
        params: { code: params.code.toUpperCase(), section },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: ProjectSettingsRoutePage,
});

/**
 * La sezione Docs del progetto (area 5): pagina iniziale, e lo spazio di un
 * repository (per nome) con le sue viste — indice, pagina per slug, pagina
 * manuale nuova e modifica. Le route letterali (`docs`, `new`, `edit`)
 * vincono sulle parametriche (`$section`, `$slug`) per specificità; uno
 * slug `new` non può esistere (riservato dal livello dati). Cambiare
 * persona rimonta la vista: niente form né stato della persona di prima.
 */
function DocsHomeRoutePage() {
  const { code } = docsHomeRoute.useParams();
  const { viewer } = useViewer();
  return (
    <DocsProjectGate code={code}>
      {(project) => <DocsHome key={`${project.code}:${viewer.personId}`} project={project} />}
    </DocsProjectGate>
  );
}

function DocSpaceRoutePage() {
  const { code, repo } = docSpaceRoute.useParams();
  const { viewer } = useViewer();
  return (
    <DocsProjectGate code={code}>
      {(project) => (
        <DocSpace
          key={`${project.code}:${repo}:${viewer.personId}`}
          project={project}
          repo={repo}
        />
      )}
    </DocsProjectGate>
  );
}

/** Un codice progetto in minuscolo nelle route dei Docs: si riporta alle maiuscole. */
function upperCaseDocsCode(code: string, pathname: string) {
  if (upperCaseCode(code)) {
    throw redirect({
      href: pathname.replace(`/p/${code}/`, `/p/${code.toUpperCase()}/`),
      replace: true,
    });
  }
}

const docsHomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/docs",
  beforeLoad: ({ params, location }) => upperCaseDocsCode(params.code, location.pathname),
  component: DocsHomeRoutePage,
});

/**
 * Lo spazio Prodotto (area 11a): l'indice e una pagina per codice. La rotta
 * letterale `docs/product` vince su `docs/$repo` per specificità, come le
 * altre letterali qui sopra; un repository chiamato «product» non può
 * esistere (riservato dal livello dati). Cambiare persona rimonta lo spazio:
 * la `key` porta la persona, così le pagine non leggono chi guarda (P25).
 */
function ProductSpaceRoutePage() {
  const { code } = productSpaceRoute.useParams();
  const { viewer } = useViewer();
  return <ProductSpace key={`${code}:${viewer.personId}`} code={code} />;
}

const productSpaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/docs/product",
  beforeLoad: ({ params, location }) => upperCaseDocsCode(params.code, location.pathname),
  component: ProductSpaceRoutePage,
});

const productIndexRoute = createRoute({
  getParentRoute: () => productSpaceRoute,
  path: "/",
  component: ProductIndex,
});

function ProductPageRoutePage() {
  const { page } = productPageRoute.useParams();
  return <ProductPageRoute key={page} code={page} />;
}

const productPageRoute = createRoute({
  getParentRoute: () => productSpaceRoute,
  path: "$page",
  component: ProductPageRoutePage,
});

const docSpaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/docs/$repo",
  beforeLoad: ({ params, location }) => upperCaseDocsCode(params.code, location.pathname),
  component: DocSpaceRoutePage,
});

const docSpaceIndexRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "/",
  component: RepoIndex,
});

const docNewPageRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "new",
  component: NewManualPageRoute,
});

// Le viste dello spazio (Task 3): letterali, vincono su `$slug` (slug riservati).
const docBriefRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "brief",
  component: RepoBrief,
});

/**
 * Rilasci unici (29 nov 2026): le note di rilascio escono dai Docs. Il
 * vecchio indirizzo `…/docs/<repo>/releases` (link salvati, avvisi di
 * prima) apre l'elenco unico dei rilasci del progetto, dove stanno anche le
 * note dello storico; lo slug `releases` resta riservato
 * (`RESERVED_DOC_PAGE_SLUGS`).
 */
const docReleasesRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "releases",
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/p/$code/$section",
      params: { code: params.code.toUpperCase(), section: "releases" },
      search: { view: "releases" } as never,
      replace: true,
    });
  },
});

const docGraphRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "graph",
  component: DocGraph,
});

function DocPageRoutePage() {
  const { slug } = docPageRoute.useParams();
  return <DocPageRoute slug={slug} />;
}

const docPageRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "$slug",
  component: DocPageRoutePage,
});

function DocEditRoutePage() {
  const { slug } = docEditRoute.useParams();
  return <EditManualPageRoute slug={slug} />;
}

const docEditRoute = createRoute({
  getParentRoute: () => docSpaceRoute,
  path: "$slug/edit",
  component: DocEditRoutePage,
});

/**
 * Le Automations (area 7): sorgenti, un'automazione, un'esecuzione, e il
 * costruttore e la prova (Task 6 e 7). `sources` è letterale: vince sul
 * codice per costruzione del router.
 */
function SourcesRoutePage() {
  const { viewer } = useViewer();
  return <SourcesPage key={viewer.personId} />;
}

const preferencesSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/preferences/$section",
  component: PreferencesRoutePage,
});

/**
 * L'Amministrazione (area 9a): una voce (`/admin/people`), una persona, un
 * invito. `invites` è letterale: vince su `$personId` per costruzione del
 * router.
 */
function AdminSectionRoutePage() {
  const { section } = adminSectionRoute.useParams();
  return <AdminSectionPage section={section} />;
}

const adminSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/$section",
  component: AdminSectionRoutePage,
});

function AdminPersonRoutePage() {
  const { personId } = adminPersonRoute.useParams();
  return <AdminPersonPage personId={personId} />;
}

const adminPersonRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/people/$personId",
  component: AdminPersonRoutePage,
});

function AdminInviteRoutePage() {
  const { inviteId } = adminInviteRoute.useParams();
  return <AdminInvitePage inviteId={inviteId} />;
}

const adminInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/people/invites/$inviteId",
  component: AdminInviteRoutePage,
});

/** La pagina di un ruolo (`/admin/roles/$roleId`), dentro Roles. */
function AdminRoleRoutePage() {
  const { roleId } = adminRoleRoute.useParams();
  return <AdminRolePage roleId={roleId} />;
}

const adminRoleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/roles/$roleId",
  component: AdminRoleRoutePage,
});

/** La pagina di un plugin (`/admin/plugins/$pluginId`, area 9b), dentro Plugins. */
function AdminPluginRoutePage() {
  const { pluginId } = adminPluginRoute.useParams();
  return <AdminPluginPage pluginId={pluginId} />;
}

const adminPluginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/plugins/$pluginId",
  component: AdminPluginRoutePage,
});

/** La pagina di un webhook in uscita (`/admin/webhooks/$webhookId`, F3), dentro Outgoing webhooks. */
function AdminWebhookRoutePage() {
  const { webhookId } = adminWebhookRoute.useParams();
  return <AdminWebhookPage webhookId={webhookId} />;
}

const adminWebhookRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/webhooks/$webhookId",
  component: AdminWebhookRoutePage,
});

/**
 * La pagina di una chiave API e quella di un suo webhook (API pubbliche,
 * fetta 3, Task 10): sotto l'Amministrazione con `api_keys.manage`, sotto
 * Progetto → Settings per chi vede la sezione «API keys» del progetto (chi ne
 * gestisce le impostazioni). La pagina decide il resto: la sezione dei
 * webhook solo a chi gestisce la chiave su tutto il perimetro, e il livello
 * dati dà 404 agli altri. Cambiare persona rimonta la pagina.
 */
function AdminApiKeyRoutePage() {
  const { keyId } = adminApiKeyRoute.useParams();
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "api-keys")) return <NotFound />;
  return <ApiKeyPage key={`${viewer.personId}:${keyId}`} keyId={keyId} base={{ kind: "admin" }} />;
}

function AdminApiKeyWebhookRoutePage() {
  const { keyId, webhookId } = adminApiKeyWebhookRoute.useParams();
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "api-keys")) return <NotFound />;
  return (
    <ApiKeyWebhookPage
      key={`${viewer.personId}:${webhookId}`}
      keyId={keyId}
      webhookId={webhookId}
      base={{ kind: "admin" }}
    />
  );
}

const adminApiKeyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/api-keys/$keyId",
  component: AdminApiKeyRoutePage,
});

const adminApiKeyWebhookRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/api-keys/$keyId/webhooks/$webhookId",
  component: AdminApiKeyWebhookRoutePage,
});

/** Il progetto della rotta, se chi guarda vede la sezione «API keys»; altrimenti la pagina che lo dice. */
function ProjectApiKeysGate({
  code,
  children,
}: {
  code: string;
  children: (projectCode: string) => ReactNode;
}) {
  const { viewer } = useViewer();
  const { data: project, isPending } = useProject(code);
  if (isPending) return null;
  if (!project) return <ProjectNotFound />;
  if (!projectSettingsAccess(viewer, project.id)["api-keys"].visible) return <NotFound />;
  return <>{children(project.code)}</>;
}

function ProjectApiKeyRoutePage() {
  const { code, keyId } = projectApiKeyRoute.useParams();
  const { viewer } = useViewer();
  return (
    <ProjectApiKeysGate code={code}>
      {(projectCode) => (
        <ApiKeyPage
          key={`${viewer.personId}:${keyId}`}
          keyId={keyId}
          base={{ kind: "project", code: projectCode }}
        />
      )}
    </ProjectApiKeysGate>
  );
}

function ProjectApiKeyWebhookRoutePage() {
  const { code, keyId, webhookId } = projectApiKeyWebhookRoute.useParams();
  const { viewer } = useViewer();
  return (
    <ProjectApiKeysGate code={code}>
      {(projectCode) => (
        <ApiKeyWebhookPage
          key={`${viewer.personId}:${webhookId}`}
          keyId={keyId}
          webhookId={webhookId}
          base={{ kind: "project", code: projectCode }}
        />
      )}
    </ProjectApiKeysGate>
  );
}

/**
 * Il link della card «webhook spento» (`api_key.webhook_disabled`):
 * `#/api-keys/<chiave>/webhooks/<webhook>`. La radice si sceglie qui, a
 * LETTURA, coi permessi calcolati dal server per chi apre: con
 * `api_keys.manage` l'Amministrazione; altrimenti il primo progetto della
 * chiave di cui gestisce le impostazioni (per una chiave «tutti», il primo
 * che vede); nessuno, la pagina d'errore. Il link nel jsonb non dipende dai
 * permessi del momento della publish (la trappola delle card vecchie).
 */
function ApiKeyWebhookLinkRoutePage() {
  const { keyId, webhookId } = apiKeyWebhookLinkRoute.useParams();
  const { viewer } = useViewer();
  const admin = canSeeAdminSection(viewer, "api-keys");
  const key = useApiKey(keyId);
  const projects = useProjects().data;
  if (admin)
    return (
      <Navigate
        to="/admin/api-keys/$keyId/webhooks/$webhookId"
        params={{ keyId, webhookId }}
        replace
      />
    );
  if (key.isPending || !projects) return null;
  if (key.isError || !key.data) return <NotFound />;
  const candidates = key.data.allProjects
    ? projects
    : projects.filter((p) => key.data.projects.some((k) => k.id === p.id));
  const project = candidates.find((p) => projectSettingsAccess(viewer, p.id)["api-keys"].visible);
  if (!project) return <NotFound />;
  return (
    <Navigate
      to="/p/$code/settings/api-keys/$keyId/webhooks/$webhookId"
      params={{ code: project.code, keyId, webhookId }}
      replace
    />
  );
}

const apiKeyWebhookLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/api-keys/$keyId/webhooks/$webhookId",
  component: ApiKeyWebhookLinkRoutePage,
});

const projectApiKeyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/settings/api-keys/$keyId",
  component: ProjectApiKeyRoutePage,
});

const projectApiKeyWebhookRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/p/$code/settings/api-keys/$keyId/webhooks/$webhookId",
  component: ProjectApiKeyWebhookRoutePage,
});

/**
 * Il dettaglio di un server dall'Amministrazione (`/admin/servers/SRV-2`,
 * area 9b), dentro Servers, con `monitor.manage`: lo stesso dell'8b.
 */
function AdminServerRoutePage() {
  const { server } = adminServerRoute.useParams();
  return <AdminServerPage code={server} />;
}

const adminServerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/servers/$server",
  beforeLoad: ({ params }) => {
    if (upperCaseCode(params.server)) {
      throw redirect({
        to: "/admin/servers/$server",
        params: { server: params.server.toUpperCase() },
        search: (prev) => prev,
        replace: true,
      });
    }
  },
  component: AdminServerRoutePage,
});

const automationSourcesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/automations/sources",
  component: SourcesRoutePage,
});

function AutomationDetailRoutePage() {
  const { code } = automationRoute.useParams();
  return <AutomationRoutePage code={code} />;
}

const automationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/automations/$code",
  component: AutomationDetailRoutePage,
});

function AutomationRunRoutePage() {
  const { code, n } = automationRunRoute.useParams();
  return <RunRoutePage code={code} n={n} />;
}

const automationRunRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/automations/$code/runs/$n",
  component: AutomationRunRoutePage,
});

function AutomationEditRoutePage() {
  const { code } = automationEditRoute.useParams();
  return <BuilderRoutePage code={code} />;
}

const automationEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/automations/$code/edit",
  component: AutomationEditRoutePage,
});

function AutomationTestRoutePage() {
  const { code } = automationTestRoute.useParams();
  return <TestRoutePage code={code} />;
}

const automationTestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/automations/$code/test",
  component: AutomationTestRoutePage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  desktopLoginRoute,
  // Solo nel browser (e nel prototipo): nel desktop impacchettato il consenso non c'è (rilievo 11).
  ...(isAppBuild() && buildTarget() === "electron" ? [] : [oauthAuthorizeRoute]),
  desktopGoogleRoute,
  registerRoute,
  resetPasswordRoute,
  emailChangeRoute,
  setupRoute,
  ...appRoutes.map((r) => (r === mailRoute ? mailRoute.addChildren([mailThreadRoute]) : r)),
  moreRoute,
  conversationRoute,
  preferencesSectionRoute,
  adminSectionRoute,
  adminPersonRoute,
  adminInviteRoute,
  adminRoleRoute,
  adminPluginRoute,
  adminWebhookRoute,
  adminApiKeyRoute,
  adminApiKeyWebhookRoute,
  adminServerRoute,
  automationSourcesRoute,
  automationRoute,
  automationRunRoute,
  automationEditRoute,
  automationTestRoute,
  chatChannelRoute,
  filterRoute,
  projectIndexRoute,
  projectSectionRoute,
  projectSettingsRoute,
  projectApiKeyRoute,
  projectApiKeyWebhookRoute,
  apiKeyWebhookLinkRoute,
  projectChatChannelRoute,
  releaseRoute,
  milestoneRoute,
  archivedRoute,
  serverRoute,
  supportConversationRoute,
  docsHomeRoute,
  productSpaceRoute.addChildren([productIndexRoute, productPageRoute]),
  docSpaceRoute.addChildren([
    docSpaceIndexRoute,
    docNewPageRoute,
    docBriefRoute,
    docReleasesRoute,
    docGraphRoute,
    docPageRoute,
    docEditRoute,
  ]),
]);

export function createAppRouter(history: RouterHistory) {
  const router = createRouter({ routeTree, history });
  // La traccia della cronologia: chiudere un pannello nel formato compatto
  // torna indietro quando la voce prima è il livello sopra (backToParent.ts).
  trackNavigation(router);
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
