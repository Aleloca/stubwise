import { PRESET_ROLES } from "@stubwise/shared";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMembers } from "../../data/queries/admin";
import type { ProjectTaskType } from "../../data/types";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "../tasks/controls";
import { useProjectMembers } from "../tasks/pickers";

/**
 * Le impostazioni di Claude di un tipo di task (sviluppo prodotti, fetta 4b):
 * la strada del lavoro (codice o analisi), le istruzioni per Claude e chi
 * rivede (una persona o un ruolo del progetto; nessuno = chi ha assegnato
 * Claude). Le regole le dice il server (`invalid_reviewer`).
 *
 * Review C2: chi rivede deve poter CONFERMARE (`tickets.edit`, B1). Le scelte
 * sono i membri che ce l'hanno (dalla vista dei membri: ruolo e permessi in
 * più; se chi guarda non la può leggere, i membri del progetto e decide il
 * server) e i ruoli preset di progetto che lo contengono. Un revisore attuale
 * non più valido compare disattivato, «non più valido», e non blocca il
 * salvataggio: `reviewer` si manda SOLO se è cambiato.
 */
export const REVIEWER_ROLE_KEYS: readonly string[] = PRESET_ROLES.filter(
  (r) => r.scope === "project" && (r.permissions as readonly string[]).includes("tickets.edit"),
).map((r) => r.key);
const INSTRUCTIONS_MAX = 4000;

type Refusal = { ok: false; error: string; reason?: string };
export type ClaudeSettings = Partial<Pick<ProjectTaskType, "claudeWork" | "claudeInstructions" | "reviewer">>;

const reviewerValue = (r: ProjectTaskType["reviewer"]) => (r === null ? "" : "personId" in r ? `person:${r.personId}` : `role:${r.role}`);

/** Chi può confermare nel progetto: dalla vista dei membri, o (senza) i membri del progetto. */
function useConfirmers(projectId: string): { id: string; name: string }[] {
  const view = useMembers(projectId);
  const fallback = useProjectMembers(projectId) ?? [];
  if (view.data) {
    return view.data.members
      .filter((m) => m.status === "active" && (m.role.permissions.includes("tickets.edit") || m.extra.some((e) => e.permission === "tickets.edit")))
      .map((m) => ({ id: m.personId, name: m.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return fallback.filter((p) => !p.isClaude && !p.isApiKey).map((p) => ({ id: p.id, name: p.name }));
}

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
  const confirmers = useConfirmers(taskType.projectId);
  const [work, setWork] = useState<ProjectTaskType["claudeWork"]>(taskType.claudeWork);
  const [instructions, setInstructions] = useState(taskType.claudeInstructions ?? "");
  const initialReviewer = reviewerValue(taskType.reviewer);
  const [reviewer, setReviewer] = useState<string>(initialReviewer);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const validValues = new Set(["", ...REVIEWER_ROLE_KEYS.map((k) => `role:${k}`), ...confirmers.map((p) => `person:${p.id}`)]);
  const stale = initialReviewer !== "" && !validValues.has(initialReviewer);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      const changed = reviewer !== initialReviewer;
      const r = await onSave({
        claudeWork: work,
        claudeInstructions: instructions.trim() === "" ? null : instructions.trim(),
        // C2: chi rivede SOLO se è cambiato (uno non più valido non blocca gli altri campi).
        ...(changed ? { reviewer: reviewer === "" ? null : reviewer.startsWith("person:") ? { personId: reviewer.slice(7) } : { role: reviewer.slice(5) } } : {}),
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
                {stale && (
                  <option value={initialReviewer} disabled>
                    {t("taskTypes.claude.reviewerStale")}
                  </option>
                )}
                <optgroup label={t("taskTypes.claude.reviewerRoles")}>
                  {REVIEWER_ROLE_KEYS.map((key) => (
                    <option key={key} value={`role:${key}`}>
                      {t(`automations.roles.${key}`, key)}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={t("taskTypes.claude.reviewerPeople")}>
                  {confirmers.map((p) => (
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
