import { Outlet, useRouterState } from "@tanstack/react-router";
import { integrationTargetOf, isIntegrated } from "../data/integration";
import { NotificationsPanel } from "../notifications/NotificationsPanel";
import { DepartmentPanelHost } from "../pages/admin/DepartmentPanel";
import { NewAutomationHost } from "../pages/automations/NewAutomationHost";
import { SourceDetailHost } from "../pages/automations/SourcePanel";
import { ChannelSettingsHost } from "../pages/chat/ChannelSettings";
import { ChatDialogsHost } from "../pages/chat/ChatDialogsHost";
import { ThreadPanelHost } from "../pages/chat/ThreadPanel";
import { DriveDetailHost } from "../pages/drive/DriveDetail";
import { FilePreviewHost } from "../pages/drive/FilePreview";
import { GoogleAccountHost } from "../pages/drive/GoogleAccountCard";
import { WhichProjectHost } from "../pages/drive/WhichProjectDialog";
import { BriefPanelHost } from "../pages/overview/BriefCard";
import { ComingSoon } from "../pages/Placeholder";
import { PrPanelHost } from "../pages/releases/PrPanel";
import { NewRequestHost } from "../pages/requests/NewRequestDialog";
import { RequestDetailHost } from "../pages/requests/RequestDetail";
import { MemberPanelHost } from "../pages/settings/MembersSettings";
import { NewTaskHost } from "../pages/task/NewTaskDialog";
import { TaskDetailHost } from "../pages/task/TaskDetail";
import { CredentialPanelHost } from "../pages/vault/CredentialPanel";
import { PendingPanelHost } from "../pages/vault/PendingAccess";
import { ProjectAccessLogHost } from "../pages/vault/ProjectAccessLog";
import { VaultCommandHost } from "../pages/vault/VaultCommandHost";
import { CommandPalette } from "../palette/CommandPalette";
import { ToastRegion } from "../tasks-ui/Toast";
import { ClaudePanelHost } from "./claudePanel/ClaudePanel";
import { ReauthHost } from "./ReauthDialog";

/**
 * Gli host montati dal layout, gli STESSI per il guscio largo (`AppLayout`)
 * e per quello compatto (`CompactShell`): così un pannello, un dialogo o la
 * palette non possono esistere in un formato e mancare nell'altro.
 *
 * Nella riga di lavoro, accanto alla pagina: i pannelli di dettaglio
 * (`?task=`, `?request=`, `?brief=`, `?file=`…), che affiancati occupano la
 * loro larghezza, sovrapposti o a tutto schermo la coprono.
 */
export function WorkRowHosts() {
  return (
    <>
      <TaskDetailHost />
      <RequestDetailHost />
      <BriefPanelHost />
      <ThreadPanelHost />
      <ChannelSettingsHost />
      <DriveDetailHost />
      <SourceDetailHost />
      <PrPanelHost />
      <CredentialPanelHost />
      <PendingPanelHost />
      <ProjectAccessLogHost />
      <VaultCommandHost />
      <DepartmentPanelHost />
      <MemberPanelHost />
      {/* L'anteprima intera di un file del Drive copre l'area di lavoro (binario e colonna restano). */}
      <FilePreviewHost />
    </>
  );
}

/**
 * Sopra tutto: il riquadro di Claude (area 10a: montato una volta, chiuso
 * resta montato), i dialoghi aperti da un parametro (`?newTask=1`,
 * `?newRequest=`…), la palette, la riconferma, le notifiche, i messaggi.
 */
export function GlobalHosts() {
  return (
    <>
      <ClaudePanelHost />
      <NewTaskHost />
      <NewRequestHost />
      <ChatDialogsHost />
      <GoogleAccountHost />
      <WhichProjectHost />
      <NewAutomationHost />
      <CommandPalette />
      <ReauthHost />
      <NotificationsPanel />
      <ToastRegion />
    </>
  );
}

/**
 * L'area di lavoro: la pagina dell'indirizzo, o «Coming soon» quando la
 * build app non l'ha ancora integrata (nel prototipo sempre la pagina). La
 * pagina non integrata non si monta proprio: nessuna sua lettura parte.
 */
export function IntegrationGate() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const view = useRouterState({ select: (s) => (s.location.search as { view?: unknown }).view });
  const gate = integrationTargetOf(pathname, { view });
  if (gate && !isIntegrated(gate.target)) return <ComingSoon titleKey={gate.titleKey} />;
  return <Outlet />;
}
