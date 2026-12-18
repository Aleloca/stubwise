import { Link, Navigate } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { adminSections, canSeeAdminSection } from "../../data/adminSections";
import { isIntegrated } from "../../data/integration";
import { useAdminPeople } from "../../data/queries";
import { isAdminSection, type AdminSection } from "../../data/routes";
import { useViewer } from "../../data/viewing";
import { ONE_LINE, columnItemClass } from "../../layout/ProjectColumn";
import { useCompact } from "../../layout/compact";
import { NotFound } from "../NotFound";
import { AiPage } from "./ai/AiPage";
import { ChangeLogPage } from "./ChangeLogPage";
import { DepartmentsPage } from "./DepartmentsPage";
import { GitAccountsPage } from "./integrations/GitAccountsPage";
import { GooglePage } from "./integrations/GooglePage";
import { PluginPage } from "./integrations/PluginPage";
import { WebhookPage } from "./integrations/WebhooksPage";
import { PluginsPage } from "./integrations/PluginsPage";
import { StoragePage } from "./integrations/StoragePage";
import { WebhooksPage } from "./integrations/WebhooksPage";
import { ApiKeysPage } from "./integrations/ApiKeysPage";
import { OAuthAppsPage } from "./integrations/OAuthAppsPage";
import { ServerDetail } from "../servers/ServerDetail";
import { InstanceStatusPage } from "./instance/InstanceStatusPage";
import { RepositoriesAdminPage } from "./instance/RepositoriesAdminPage";
import { ServersAdminPage } from "./instance/ServersAdminPage";
import { InvitePage } from "./InvitePage";
import { PeoplePage } from "./PeoplePage";
import { PersonDetail } from "./PersonDetail";
import { RoleEditor } from "./RoleEditor";
import { RolesPage } from "./RolesPage";
import { WhoCanPage } from "./WhoCanPage";

// L'intelaiatura dell'Amministrazione (area 9a, shape admin-people.md §3):
// la colonna con le voci che chi guarda vede (`adminSections`), raggruppate
// in ACCESS e RECORDS, poi INSTANCE e ACROSS PROJECTS dell'area 9b (shape
// admin-ai.md [AI 2]), senza titolo (l'h1 della pagina è il titolo); `/admin`
// apre la prima voce visibile; una voce aperta per indirizzo senza permesso è
// la pagina «not found» dell'app (R-G5), non un «forbidden».

/** Il numero di persone attive accanto a People, in cifre tabellari. */
function PeopleCount() {
  const people = useAdminPeople({ statuses: ["active"] });
  if (!people.data) return null;
  return (
    <span className="num ml-auto shrink-0 pl-2 text-xs text-ink-faint">{people.data.length}</span>
  );
}

/** La colonna dell'Amministrazione: le voci per gruppo, un gruppo senza voci non c'è. */
export function AdminColumn() {
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const sections = adminSections(viewer);
  const baseId = useId();
  const groups = (["access", "records", "instance", "estate"] as const)
    .map((group) => ({ group, items: sections.filter((s) => s.group === group) }))
    .filter((g) => g.items.length > 0);
  return (
    <nav
      aria-label={t("admin.columnLabel")}
      className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-2"
    >
      {groups.map(({ group, items }) => (
        <div key={group}>
          {/* Non un titolo (la colonna non ne ha): dà il nome al gruppo. */}
          <p id={`${baseId}-${group}`} className="heading-group px-2.5 pt-4 pb-1.5">
            {t(`admin.groups.${group}`)}
          </p>
          <ul aria-labelledby={`${baseId}-${group}`} className="flex flex-col gap-px">
            {items.map((s) => (
              <li key={s.id}>
                <Link
                  to="/admin/$section"
                  params={{ section: s.id }}
                  // La persona e l'invito restano dentro People.
                  activeOptions={{ exact: false }}
                  style={{ whiteSpace: "nowrap" }}
                  className={columnItemClass}
                >
                  <span style={ONE_LINE} className="min-w-0">
                    {t(`admin.sections.${s.id}`)}
                  </span>
                  {s.id === "people" && <PeopleCount />}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * `/admin`: la prima voce visibile; senza voci, «not found». Nel compatto
 * (tappa 5) l'elenco delle voci, il primo livello.
 */
export function AdminIndex() {
  const { viewer } = useViewer();
  const compact = useCompact();
  // Nella build app, la prima voce integrata (fetta 1: Reparti).
  const first = adminSections(viewer).find((s) => isIntegrated({ kind: "admin", name: s.id }));
  if (!first) return <NotFound />;
  if (compact) return <AdminColumn />;
  return <Navigate to="/admin/$section" params={{ section: first.id }} replace />;
}

/**
 * Una voce dell'Amministrazione. Cambiare persona («vedi come») la rimonta:
 * filtri, dialoghi e valori mostrati una volta della persona di prima non
 * restano.
 */
export function AdminSectionPage({ section }: { section: string }) {
  const { viewer } = useViewer();
  if (!isAdminSection(section) || !canSeeAdminSection(viewer, section)) return <NotFound />;
  return <SectionBody key={viewer.personId} section={section} />;
}

function SectionBody({ section }: { section: AdminSection }) {
  if (section === "people") return <PeoplePage />;
  if (section === "departments") return <DepartmentsPage />;
  if (section === "roles") return <RolesPage />;
  if (section === "changelog") return <ChangeLogPage />;
  if (section === "who-can") return <WhoCanPage />;
  if (section === "ai") return <AiPage />;
  if (section === "git-accounts") return <GitAccountsPage />;
  if (section === "plugins") return <PluginsPage />;
  if (section === "google") return <GooglePage />;
  if (section === "storage") return <StoragePage />;
  if (section === "webhooks") return <WebhooksPage />;
  if (section === "api-keys") return <ApiKeysPage />;
  if (section === "oauth-apps") return <OAuthAppsPage />;
  if (section === "servers") return <ServersAdminPage />;
  if (section === "repositories") return <RepositoriesAdminPage />;
  // L'ultima voce: Instance status (area 9b, Task 13).
  return <InstanceStatusPage />;
}

/** La pagina di un ruolo (`/admin/roles/$roleId`): dentro Roles, con `roles.manage`. */
export function AdminRolePage({ roleId }: { roleId: string }) {
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "roles")) return <NotFound />;
  return <RoleEditor key={`${viewer.personId}:${roleId}`} roleId={roleId} />;
}

/** La pagina di un plugin (`/admin/plugins/$pluginId`): dentro Plugins, con `plugins.manage`. */
/** La pagina di un webhook in uscita (`/admin/webhooks/$webhookId`, `new` per crearne uno; F3). */
export function AdminWebhookPage({ webhookId }: { webhookId: string }) {
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "webhooks")) return <NotFound />;
  return <WebhookPage key={`${viewer.personId}:${webhookId}`} webhookId={webhookId} />;
}

export function AdminPluginPage({ pluginId }: { pluginId: string }) {
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "plugins")) return <NotFound />;
  return <PluginPage key={`${viewer.personId}:${pluginId}`} pluginId={pluginId} />;
}

/**
 * Il dettaglio di un server (`/admin/servers/$server`, area 9b): dentro
 * Servers, con `monitor.manage`; la pagina dell'8b senza progetto. Senza il
 * permesso, «not found» come la voce (R-G5).
 */
export function AdminServerPage({ code }: { code: string }) {
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "servers")) return <NotFound />;
  return <ServerDetail key={`${viewer.personId}:${code}`} projectCode={null} code={code} />;
}

/** La pagina di una persona (`/admin/people/$personId`): dentro People, che legge chiunque. */
export function AdminPersonPage({ personId }: { personId: string }) {
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "people")) return <NotFound />;
  return <PersonDetail key={`${viewer.personId}:${personId}`} personId={personId} />;
}

/** La pagina di un invito (`/admin/people/invites/$inviteId`). */
export function AdminInvitePage({ inviteId }: { inviteId: string }) {
  const { viewer } = useViewer();
  if (!canSeeAdminSection(viewer, "people")) return <NotFound />;
  return <InvitePage key={`${viewer.personId}:${inviteId}`} inviteId={inviteId} />;
}
