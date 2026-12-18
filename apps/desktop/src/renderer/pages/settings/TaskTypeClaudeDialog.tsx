import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePeople } from "../../data/queries";
import type { ProjectTaskType } from "../../data/types";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "../tasks/controls";

/**
 * Le impostazioni di Claude di un tipo di task (sviluppo prodotti, fetta 4b):
 * la strada del lavoro (codice o analisi), le istruzioni per Claude e chi
 * rivede (una persona o un ruolo del progetto; nessuno = chi ha assegnato
 * Claude). Le regole le dice il server (`invalid_reviewer`).
 */
export const REVIEWER_ROLE_KEYS = ["project_lead", "developer", "contributor", "legacy_member", "viewer"] as const;
const INSTRUCTIONS_MAX = 4000;

type Refusal = { ok: false; error: string; reason?: string };
export type ClaudeSettings = Pick<ProjectTaskType, "claudeWork" | "claudeInstructions" | "reviewer">;

export function TaskTypeClaudeDialog({
  taskType,
  onSave,
  onClose,
}: {
  taskType: ProjectTaskType;
  onSave: (settings: ClaudeSettings) => Promise<{ ok: true } | Refusal>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const people = usePeople();
  const [work, setWork] = useState<ProjectTaskType["claudeWork"]>(taskType.claudeWork);
  const [instructions, setInstructions] = useState(taskType.claudeInstructions ?? "");
  const [reviewer, setReviewer] = useState<string>(
    taskType.reviewer === null ? "" : "personId" in taskType.reviewer ? `person:${taskType.reviewer.personId}` : `role:${taskType.reviewer.role}`,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const choices = (people.data ?? []).filter((p) => !p.isClaude && !p.isApiKey && !p.deactivated);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const r = await onSave({
        claudeWork: work,
        claudeInstructions: instructions.trim() === "" ? null : instructions.trim(),
        reviewer: reviewer === "" ? null : reviewer.startsWith("person:") ? { personId: reviewer.slice(7) } : { role: reviewer.slice(5) },
      });
      if (!r.ok) return setError(r.reason === "invalid_reviewer" ? t("taskTypes.claude.errors.reviewer") : t("taskTypes.errors.failed"));
      onClose();
    } catch {
      setError(t("taskTypes.errors.failed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={t("taskTypes.claude.title", { name: taskType.name })}
      description={t("taskTypes.claude.description")}
      onClose={onClose}
      width={520}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("taskTypes.dialog.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending}>
            {t("taskTypes.dialog.save")}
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
        <DialogField label={t("taskTypes.claude.work")} htmlFor={`${id}-work`} hint={t(`taskTypes.claude.workHint.${work}`)}>
          <select id={`${id}-work`} data-autofocus className={inputClass} value={work} onChange={(e) => setWork(e.target.value === "analysis" ? "analysis" : "code")}>
            <option value="code">{t("taskTypes.claude.workCode")}</option>
            <option value="analysis">{t("taskTypes.claude.workAnalysis")}</option>
          </select>
        </DialogField>
        {work === "analysis" && (
          <>
            <DialogField label={t("taskTypes.claude.instructions")} htmlFor={`${id}-instructions`} hint={t("taskTypes.claude.instructionsHint")}>
              <textarea
                id={`${id}-instructions`}
                rows={6}
                maxLength={INSTRUCTIONS_MAX}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className={inputClass}
              />
            </DialogField>
            <DialogField label={t("taskTypes.claude.reviewer")} htmlFor={`${id}-reviewer`} hint={t("taskTypes.claude.reviewerHint")}>
              <select id={`${id}-reviewer`} className={inputClass} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
                <option value="">{t("taskTypes.claude.reviewerAssigner")}</option>
                <optgroup label={t("taskTypes.claude.reviewerRoles")}>
                  {REVIEWER_ROLE_KEYS.map((key) => (
                    <option key={key} value={`role:${key}`}>
                      {t(`automations.roles.${key}`, key)}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={t("taskTypes.claude.reviewerPeople")}>
                  {choices.map((p) => (
                    <option key={p.id} value={`person:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </DialogField>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-critical">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
