import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTaskTypeReviewerChoices } from "../../data/queries/projectSettings";
import type { ProjectTaskType } from "../../data/types";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "../tasks/controls";

/**
 * Le impostazioni di Claude di un tipo di task (sviluppo prodotti, fetta 4b):
 * la strada del lavoro (codice o analisi), le istruzioni per Claude e chi
 * rivede (una persona o un ruolo del progetto; nessuno = chi ha assegnato
 * Claude). Le regole le dice il server (`invalid_reviewer`).
 *
 * Review C2 e la sua verifica: chi rivede deve poter CONFERMARE (`tickets.edit`,
 * B1), e chi può lo decide il SERVER coi permessi effettivi (ruolo, permessi in
 * più, reparto, full admin; i ruoli di progetto preset e fatti a mano): la
 * finestra legge le scelte (`useTaskTypeReviewerChoices`) e non le deduce. Un
 * revisore attuale che non è fra le scelte compare disattivato, «non più
 * valido», e non blocca il salvataggio: `reviewer` si manda SOLO se è cambiato.
 * Finché le scelte non sono arrivate, l'attuale non si dice «non più valido».
 */
const INSTRUCTIONS_MAX = 4000;

type Refusal = { ok: false; error: string; reason?: string };
export type ClaudeSettings = Partial<Pick<ProjectTaskType, "claudeWork" | "claudeInstructions" | "reviewer">>;

const reviewerValue = (r: ProjectTaskType["reviewer"]) => (r === null ? "" : "personId" in r ? `person:${r.personId}` : `role:${r.role}`);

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
  const choicesQuery = useTaskTypeReviewerChoices(taskType.projectId);
  const choices = choicesQuery.data?.ok ? choicesQuery.data : null;
  const people = choices?.people ?? [];
  const roles = choices?.roles ?? [];
  const [work, setWork] = useState<ProjectTaskType["claudeWork"]>(taskType.claudeWork);
  const [instructions, setInstructions] = useState(taskType.claudeInstructions ?? "");
  const initialReviewer = reviewerValue(taskType.reviewer);
  const [reviewer, setReviewer] = useState<string>(initialReviewer);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const validValues = new Set(["", ...roles.map((r) => `role:${r.role}`), ...people.map((p) => `person:${p.id}`)]);
  const stale = choices !== null && initialReviewer !== "" && !validValues.has(initialReviewer);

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
                {/* Finché le scelte caricano, l'attuale resta selezionabile così com'è. */}
                {choices === null && initialReviewer !== "" && <option value={initialReviewer}>…</option>}
                <optgroup label={t("taskTypes.claude.reviewerRoles")}>
                  {roles.map((r) => (
                    <option key={r.role} value={`role:${r.role}`}>
                      {r.presetKey ? t(`automations.roles.${r.presetKey}`, r.name) : r.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={t("taskTypes.claude.reviewerPeople")}>
                  {people.map((p) => (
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
