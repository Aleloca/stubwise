import { useState } from "react";
import { useTranslation } from "react-i18next";
import { usePeople } from "../../data/queries";
import {
  useAddProjectClientContact,
  useArchiveProjectClient,
  useClientResponsibles,
  useCreateProjectClient,
  useProjectClients,
  useProjectSettingsAccess,
  useRemoveProjectClientContact,
  useUpdateProjectClient,
} from "../../data/queries/projectSettings";
import type { Project, ProjectClient } from "../../data/types";
import { Dialog } from "../../tasks-ui/Dialog";
import { PageError } from "../../tasks-ui/PageStates";
import { useToast } from "../../tasks-ui/Toast";
import { Switch } from "../preferences/SubscriptionRow";
import { dangerSolidButton, primaryButton, quietButton, secondaryButton } from "../tasks/controls";
import { ClientDialog, useClientErrorText } from "./ClientDialog";
import { SettingsFrame } from "./SettingsFrame";
import { ViewOnlyLine } from "./ViewOnly";

// Progetto → Settings → Companies (Sviluppo prodotti, fetta 3: le aziende coi ruoli; prima
// «Clients», fetta 2 di clienti e cartelle del Drive,
// Task 7; shape `apps/desktop/.impeccable/shape/project-clients.md`): i
// clienti del progetto, non il committente. Ogni membro li legge (senza
// contatti); chi gestisce le impostazioni li crea, li modifica, ne cura i
// contatti e li archivia. Ogni cliente ha la sua cartella nel Drive, sotto
// «Clienti»: il link la apre.

export function ClientsSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorText = useClientErrorText();
  const access = useProjectSettingsAccess(project.id).clients;
  const [archived, setArchived] = useState(false);
  const clients = useProjectClients(project.id, { includeArchived: archived });
  const people = usePeople().data ?? [];
  // I responsabili possibili: membri e full admin (il server li accetta tutti).
  const responsibleIds = useClientResponsibles(project.id).data ?? project.memberIds;
  const members = people.filter((p) => responsibleIds.includes(p.id) && !p.isClaude);
  const personName = (id: string | null) => (id ? people.find((p) => p.id === id)?.name : undefined);
  const create = useCreateProjectClient();
  const update = useUpdateProjectClient();
  const archive = useArchiveProjectClient();
  const addContact = useAddProjectClientContact();
  const removeContact = useRemoveProjectClientContact();
  const [editing, setEditing] = useState<ProjectClient | "new" | null>(null);
  const [archiving, setArchiving] = useState<ProjectClient | null>(null);
  const canEdit = access.canEdit;
  const result = clients.data;
  const items = result && result.ok ? result.items : [];

  return (
    <SettingsFrame
      title={t("settings.sections.clients")}
      intro={t("clients.intro", { project: project.name })}
      action={
        canEdit ? (
          <button type="button" className={primaryButton} onClick={() => setEditing("new")}>
            {t("clients.new")}
          </button>
        ) : undefined
      }
    >
      {!canEdit && (
        <ViewOnlyLine action={access.editAction ?? "manageProjectSettings"} projectId={project.id} code={project.code} />
      )}
      <div className="flex items-center gap-2 pb-3">
        <Switch checked={archived} label={t("clients.showArchived")} onChange={setArchived} />
        <span aria-hidden="true" className="text-sm text-ink-muted">
          {t("clients.showArchived")}
        </span>
      </div>
      {clients.isError || (result && !result.ok) ? (
        <PageError message={t("clients.errors.load")} onRetry={() => void clients.refetch()} />
      ) : items.length === 0 && result ? (
        <p className="border-t border-rule py-6 text-md text-ink-muted">{t("clients.empty")}</p>
      ) : (
        <ul aria-label={t("settings.sections.clients")} className="border-t border-rule">
          {items.map((c) => {
            const responsible = personName(c.responsibleUserId);
            return (
              <li
                key={c.id}
                aria-label={c.name}
                className="flex flex-wrap items-start gap-x-4 gap-y-1 border-b border-rule py-3"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-md font-semibold text-ink">{c.name}</span>
                    <span data-company-roles className="shrink-0 text-xs text-ink-muted">
                      {c.roles.map((r) => t(`clients.roles.${r}`)).join(" · ")}
                    </span>
                    {c.archivedAt && <span className="text-xs text-ink-faint">{t("clients.archived")}</span>}
                  </span>
                  <span className="text-sm text-ink-muted">
                    {responsible ? t("clients.responsible", { name: responsible }) : t("clients.noResponsible")}
                  </span>
                  {c.contacts && c.contacts.length > 0 && (
                    <span className="text-sm text-ink-muted [overflow-wrap:anywhere]">
                      {c.contacts.map((k) => k.value).join(" · ")}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={`#/p/${project.code}/drive?dir=${encodeURIComponent(c.rootFolderId)}`}
                    className={quietButton}
                  >
                    {t("clients.openFolder")}
                  </a>
                  {canEdit && (
                    <button
                      type="button"
                      className={quietButton}
                      aria-label={t("clients.editLabel", { name: c.name })}
                      onClick={() => setEditing(c)}
                    >
                      {t("clients.edit")}
                    </button>
                  )}
                  {canEdit && !c.archivedAt && (
                    <button
                      type="button"
                      className={quietButton}
                      aria-label={t("clients.archiveLabel", { name: c.name })}
                      onClick={() => setArchiving(c)}
                    >
                      {t("clients.archive")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing && (
        <ClientDialog
          client={editing === "new" ? undefined : editing}
          members={members}
          personName={(id) => personName(id) ?? ""}
          onCreate={(input) => create.mutateAsync({ projectId: project.id, input })}
          onUpdate={(patch) =>
            update.mutateAsync({ projectId: project.id, clientId: (editing as ProjectClient).id, patch })
          }
          onAddContact={(contact) =>
            addContact.mutateAsync({ projectId: project.id, clientId: (editing as ProjectClient).id, contact })
          }
          onRemoveContact={(contactId) =>
            removeContact.mutateAsync({ projectId: project.id, clientId: (editing as ProjectClient).id, contactId })
          }
          onClose={() => setEditing(null)}
        />
      )}
      {archiving && (
        <Dialog
          title={t("clients.archiveTitle", { name: archiving.name })}
          description={t("clients.archiveBody")}
          onClose={() => setArchiving(null)}
          width={440}
          footer={
            <>
              <button type="button" className={secondaryButton} onClick={() => setArchiving(null)}>
                {t("clients.dialog.cancel")}
              </button>
              <button
                type="button"
                data-autofocus
                className={dangerSolidButton}
                disabled={archive.isPending}
                onClick={() => {
                  const c = archiving;
                  void archive.mutateAsync({ projectId: project.id, clientId: c.id }).then((r) => {
                    setArchiving(null);
                    if (r.ok) toast.show(t("clients.archivedToast", { name: c.name }));
                    else toast.error(errorText(r));
                  });
                }}
              >
                {t("clients.archive")}
              </button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </SettingsFrame>
  );
}
