import { blockRefusalText } from "../../tasks-ui/blocked";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCloseGuard } from "./closeGuard";
import { useUpdateTask } from "../../data/queries";
import type { Task } from "../../data/types";
import { can, useViewer } from "../../data/viewing";
import type { Stall } from "../../domain/stalled";
import { RowMoreMenu } from "../../layout/compact/RowMoreMenu";
import { useToast } from "../../tasks-ui/Toast";
import type { GroupContext } from "./grouping";
import {
  CLOSED_VISIBLE,
  CardBody,
  columnKeyOf,
  statusPatchFor,
  useColumns,
  type BoardColumn,
} from "./TaskBoard";

/**
 * Tasks nel formato compatto (design, «Tasks e My week»): al posto della
 * board e dell'elenco, un gruppo per stato (le colonne della board, nello
 * stesso ordine) con le task come schede una sotto l'altra. Lo stato si
 * cambia dal «⋯» della riga o dal dettaglio, mai trascinando. Niente corsie:
 * sono una vista da schermo largo.
 */
export function CompactTaskGroups({
  tasks,
  projectId,
  ctx,
  stalls,
  openCode,
  onOpen,
}: {
  tasks: Task[];
  projectId?: string;
  ctx: GroupContext;
  stalls: Map<string, Stall>;
  openCode?: string;
  onOpen: (task: Task) => void;
}) {
  const { t } = useTranslation();
  const { viewer } = useViewer();
  const toast = useToast();
  const update = useUpdateTask();
  const closeGuard = useCloseGuard();
  const columns = useColumns(ctx, projectId);
  const [showOlder, setShowOlder] = useState<Set<string>>(new Set());
  const [announcement, setAnnouncement] = useState("");
  const canEdit = (task: Task) => can(viewer, "tickets.edit", task.projectId);

  function moveTo(task: Task, column: BoardColumn) {
    const patch = statusPatchFor(task, column);
    // Gli stessi annunci della board (`move`).
    if (Object.keys(patch).length === 0) {
      setAnnouncement(t("tasks.board.unchanged", { code: task.code, column: column.name }));
      return;
    }
    // Fetta 4b (review C3 e la sua verifica): chiudere con bozze di Claude da confermare chiede
    // conferma, e «spostata» si annuncia solo quando lo spostamento parte.
    const target = patch.statusId ? ctx.statuses.find((s) => s.id === patch.statusId) : undefined;
    closeGuard.guard([task], target, () => {
      setAnnouncement(t("tasks.board.dropped", { code: task.code, column: column.name }));
      update.mutate(
        { id: task.id, patch },
        // Sviluppo prodotti, fetta 2 (review della #220, D1): il blocco vero e gli altri rifiuti dicono il loro perché.
        { onError: (error) => toast.error(blockRefusalText(t, error, task.code) ?? t("tasks.board.moveFailed", { code: task.code })) },
      );
    });
  }

  return (
    <>
    {closeGuard.dialog}
    <div className="flex flex-col gap-5 px-4 pt-2 pb-6">
      <span data-testid="board-announcer" role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
      {columns.map((column) => {
        let all = tasks.filter((task) => columnKeyOf(task, ctx, projectId) === column.key);
        // Come la board: le chiuse dalla più recente.
        if (column.family === "closed") {
          all = [...all].sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""));
        }
        const limited = column.family === "closed" && !showOlder.has(column.key);
        const shown = limited ? all.slice(0, CLOSED_VISIBLE) : all;
        return (
          <section
            key={column.key}
            data-task-group={column.key}
            aria-label={t("tasks.board.column", { name: column.name, count: all.length })}
            className="flex flex-col gap-2"
          >
            <h2 className="flex items-baseline gap-2 text-sm font-semibold text-ink">
              {column.name}
              <span className="num font-normal text-ink-faint">{all.length}</span>
            </h2>
            {all.length === 0 && (
              <span className="text-sm text-ink-faint">
                <span aria-hidden="true">—</span>
                <span className="sr-only">{t("tasks.board.emptyColumn")}</span>
              </span>
            )}
            {shown.map((task) => (
              <div
                key={task.id}
                data-task-row={task.code}
                className={`flex items-start rounded-md border ${task.code === openCode ? "border-rule-strong bg-ink/6" : "border-rule"} bg-surface`}
              >
                <button
                  type="button"
                  data-task-open=""
                  aria-label={t("tasks.board.cardLabel", { code: task.code, title: task.title })}
                  aria-current={task.code === openCode ? "true" : undefined}
                  onClick={() => onOpen(task)}
                  className="relative flex min-w-0 flex-1 flex-col py-2.5 pr-1 pl-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <CardBody task={task} stall={stalls.get(task.id) ?? null} />
                </button>
                {canEdit(task) && (
                  <RowMoreMenu
                    label={t("compact.rowActions", { name: task.code })}
                    groups={[
                      {
                        label: t("compact.moveTo"),
                        items: columns.map((c) => ({
                          kind: "choice" as const,
                          id: c.key,
                          label: c.name,
                          checked: c.key === column.key,
                          onSelect: () => moveTo(task, c),
                        })),
                      },
                    ]}
                  />
                )}
              </div>
            ))}
            {limited && all.length > CLOSED_VISIBLE && (
              <button
                type="button"
                onClick={() => setShowOlder((s) => new Set(s).add(column.key))}
                className="min-h-11 self-start px-2 text-sm text-ink-muted"
              >
                {t("tasks.board.showOlder", { count: all.length - CLOSED_VISIBLE })}
              </button>
            )}
          </section>
        );
      })}
    </div>
    </>
  );
}
