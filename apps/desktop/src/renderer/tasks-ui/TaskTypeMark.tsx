import { useTranslation } from "react-i18next";
import { useProjectTaskTypes } from "../data/queries/projectSettings";

// Il tipo di task del progetto su una riga (Sviluppo prodotti, fetta 1a, 14 dic 2026): il nome,
// «(archived)» se il tipo è archiviato. Legge l'elenco del progetto (anche gli
// archiviati), che la cache tiene uno per progetto: le righe non moltiplicano
// le letture. Come `ClientMark`.

export function TaskTypeMark({ projectId, taskTypeId }: { projectId: string; taskTypeId: string }) {
  const { t } = useTranslation();
  const result = useProjectTaskTypes(projectId, { includeArchived: true }).data;
  const taskType = result && result.ok ? result.items.find((x) => x.id === taskTypeId) : undefined;
  if (!taskType) return null;
  const label = taskType.archivedAt ? t("taskTypes.archivedMark", { name: taskType.name }) : taskType.name;
  return (
    <span data-task-type-mark={taskType.id} title={label} className="min-w-0 truncate text-sm text-ink-muted">
      {label}
    </span>
  );
}
