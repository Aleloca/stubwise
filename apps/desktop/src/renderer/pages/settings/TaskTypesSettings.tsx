import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useArchiveProjectTaskType,
  useCreateProjectTaskType,
  useProjectSettingsAccess,
  useProjectTaskTypes,
  useReorderProjectTaskTypes,
  useUpdateProjectTaskType,
} from "../../data/queries/projectSettings";
import type { Project, ProjectTaskType } from "../../data/types";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { PageError } from "../../tasks-ui/PageStates";
import { useToast } from "../../tasks-ui/Toast";
import { Switch } from "../preferences/SubscriptionRow";
import { dangerSolidButton, primaryButton, quietButton, secondaryButton } from "../tasks/controls";
import { SettingsFrame } from "./SettingsFrame";
import { ViewOnlyLine } from "./ViewOnly";
import { TaskTypeClaudeDialog } from "./TaskTypeClaudeDialog";

// Progetto → Settings → Task types (Sviluppo prodotti, fetta 1a, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1a-tipi-task-plan.md`, Task 8): i tipi di task
// del progetto, sottotipi dell'«attività». Ogni membro li legge; chi gestisce
// le impostazioni li aggiunge, li rinomina, li riordina e li archivia. Niente
// elimina e niente riattiva (decisioni di 46, D2 e D3).

type Refusal = { ok: false; error: string; reason?: string };

/** Il messaggio di un rifiuto (`invalid` col motivo del server). */
function useTaskTypeErrorText() {
  const { t } = useTranslation();
  return (r: Refusal, name?: string): string => {
    if (r.error === "forbidden") return t("taskTypes.errors.forbidden");
    if (r.error === "not_found") return t("taskTypes.errors.notFound");
    switch (r.reason) {
      case "name_taken":
        return t("taskTypes.errors.nameTaken", { name: name ?? "" });
      case "name":
        return t("taskTypes.errors.name");
      case "task_type_archived":
        return t("taskTypes.errors.archived");
      case "invalid_order":
        return t("taskTypes.errors.order");
      default:
        return t("taskTypes.errors.failed");
    }
  };
}

export function TaskTypesSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const toast = useToast();
  const errorText = useTaskTypeErrorText();
  const access = useProjectSettingsAccess(project.id)["task-types"];
  const [archived, setArchived] = useState(false);
  const types = useProjectTaskTypes(project.id, { includeArchived: archived });
  const create = useCreateProjectTaskType();
  const update = useUpdateProjectTaskType();
  const archive = useArchiveProjectTaskType();
  const reorder = useReorderProjectTaskTypes();
  const [editing, setEditing] = useState<ProjectTaskType | "new" | null>(null);
  const [archiving, setArchiving] = useState<ProjectTaskType | null>(null);
  const [claudeOf, setClaudeOf] = useState<ProjectTaskType | null>(null);
  const canEdit = access.canEdit;
  const result = types.data;
  const items = result && result.ok ? result.items : [];
  const live = items.filter((x) => x.archivedAt === null);

  /** Sposta un tipo vivo di un posto: il server vuole l'elenco intero dei vivi. */
  function move(taskType: ProjectTaskType, delta: -1 | 1) {
    const ids = live.map((x) => x.id);
    const from = ids.indexOf(taskType.id);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    void reorder
      .mutateAsync({ projectId: project.id, ids })
      .then((r) => {
        if (!r.ok) toast.error(errorText(r));
      })
      // Un 5xx o la rete giù (review della #215): il messaggio, non una promessa persa.
      .catch(() => toast.error(t("taskTypes.errors.failed")));
  }

  return (
    <SettingsFrame
      title={t("settings.sections.task-types")}
      intro={t("taskTypes.intro", { project: project.name })}
      action={
        canEdit ? (
          <button type="button" className={primaryButton} onClick={() => setEditing("new")}>
            {t("taskTypes.new")}
          </button>
        ) : undefined
      }
    >
      {!canEdit && (
        <ViewOnlyLine action={access.editAction ?? "manageProjectSettings"} projectId={project.id} code={project.code} />
      )}
      <div className="flex items-center gap-2 pb-3">
        <Switch checked={archived} label={t("taskTypes.showArchived")} onChange={setArchived} />
        <span aria-hidden="true" className="text-sm text-ink-muted">
          {t("taskTypes.showArchived")}
        </span>
      </div>
      {types.isError || (result && !result.ok) ? (
        <PageError message={t("taskTypes.errors.load")} onRetry={() => void types.refetch()} />
      ) : items.length === 0 && result ? (
        <p className="border-t border-rule py-6 text-md text-ink-muted">{t("taskTypes.empty")}</p>
      ) : (
        <ul aria-label={t("settings.sections.task-types")} className="border-t border-rule">
          {items.map((x) => {
            const at = live.findIndex((l) => l.id === x.id);
            return (
              <li key={x.id} aria-label={x.name} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-rule py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-md font-semibold text-ink">{x.name}</span>
                    {x.archivedAt && <span className="text-xs text-ink-faint">{t("taskTypes.archived")}</span>}
                  </span>
                  <span className="text-sm text-ink-muted">{t("taskTypes.tasks", { count: x.taskCount })}</span>
                  {x.claudeWork === "analysis" && <span className="text-sm text-ink-muted">{t("taskTypes.claude.rowAnalysis")}</span>}
                </div>
                {canEdit && !x.archivedAt && (
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className={`${quietButton} compact:min-h-11`}
                      aria-label={t("taskTypes.moveUpLabel", { name: x.name })}
                      disabled={at <= 0 || reorder.isPending}
                      onClick={() => move(x, -1)}
                    >
                      {t("taskTypes.moveUp")}
                    </button>
                    <button
                      type="button"
                      className={`${quietButton} compact:min-h-11`}
                      aria-label={t("taskTypes.moveDownLabel", { name: x.name })}
                      disabled={at === -1 || at >= live.length - 1 || reorder.isPending}
                      onClick={() => move(x, 1)}
                    >
                      {t("taskTypes.moveDown")}
                    </button>
                    <button
                      type="button"
                      className={`${quietButton} compact:min-h-11`}
                      aria-label={t("taskTypes.renameLabel", { name: x.name })}
                      onClick={() => setEditing(x)}
                    >
                      {t("taskTypes.rename")}
                    </button>
                    <button
                      type="button"
                      className={`${quietButton} compact:min-h-11`}
                      aria-label={t("taskTypes.claude.openLabel", { name: x.name })}
                      onClick={() => setClaudeOf(x)}
                    >
                      {t("taskTypes.claude.open")}
                    </button>
                    <button
                      type="button"
                      className={`${quietButton} compact:min-h-11`}
                      aria-label={t("taskTypes.archiveLabel", { name: x.name })}
                      onClick={() => setArchiving(x)}
                    >
                      {t("taskTypes.archive")}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {editing && (
        <TaskTypeDialog
          taskType={editing === "new" ? undefined : editing}
          errorText={errorText}
          onSave={(name) =>
            editing === "new"
              ? create.mutateAsync({ projectId: project.id, name })
              : update.mutateAsync({ projectId: project.id, taskTypeId: editing.id, name })
          }
          onClose={() => setEditing(null)}
        />
      )}
      {claudeOf && (
        <TaskTypeClaudeDialog
          taskType={claudeOf}
          onSave={(settings) => update.mutateAsync({ projectId: project.id, taskTypeId: claudeOf.id, ...settings })}
          onClose={() => setClaudeOf(null)}
        />
      )}
      {archiving && (
        <Dialog
          title={t("taskTypes.archiveTitle", { name: archiving.name })}
          description={t("taskTypes.archiveBody")}
          onClose={() => setArchiving(null)}
          width={440}
          footer={
            <>
              <button type="button" className={secondaryButton} onClick={() => setArchiving(null)}>
                {t("taskTypes.dialog.cancel")}
              </button>
              <button
                type="button"
                data-autofocus
                className={dangerSolidButton}
                disabled={archive.isPending}
                onClick={() => {
                  const x = archiving;
                  void archive
                    .mutateAsync({ projectId: project.id, taskTypeId: x.id })
                    .then((r) => {
                      if (r.ok) toast.show(t("taskTypes.archivedToast", { name: x.name }));
                      else toast.error(errorText(r));
                    })
                    .catch(() => toast.error(t("taskTypes.errors.failed")))
                    .finally(() => setArchiving(null));
                }}
              >
                {t("taskTypes.archive")}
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

/** Aggiunge o rinomina un tipo: un campo solo, il nome. Esportato per i test. */
export function TaskTypeDialog({
  taskType,
  errorText,
  onSave,
  onClose,
}: {
  /** Assente: un tipo nuovo. */
  taskType?: ProjectTaskType;
  errorText: (r: Refusal, name?: string) => string;
  onSave: (name: string) => Promise<{ ok: true } | Refusal>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState(taskType?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    const clean = name.trim();
    // Un nome vuoto si ferma qui (review della #215): al server arriverebbe come
    // errore di validazione, che la pagina leggerebbe come «Couldn't save».
    if (!clean) return setError(errorText({ ok: false, error: "invalid", reason: "name" }));
    setPending(true);
    setError(null);
    try {
      const r = await onSave(clean);
      if (!r.ok) return setError(errorText(r, clean));
      onClose();
    } catch {
      // Un 5xx o la rete giù: il dialogo non resta bloccato.
      setError(t("taskTypes.errors.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={taskType ? t("taskTypes.dialog.renameTitle", { name: taskType.name }) : t("taskTypes.dialog.newTitle")}
      onClose={onClose}
      width={440}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("taskTypes.dialog.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending}>
            {taskType ? t("taskTypes.dialog.save") : t("taskTypes.dialog.create")}
          </button>
        </>
      )}
    >
      <form
        id={id}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <DialogField label={t("taskTypes.dialog.name")} htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            data-autofocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </DialogField>
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
