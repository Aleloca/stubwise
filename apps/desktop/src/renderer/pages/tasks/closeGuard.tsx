import * as api from "@backend/api";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSessionPersonId } from "../../data/queries";
import type { ProjectStatus, Task } from "../../data/types";
import { Dialog } from "../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "./controls";

/**
 * L'avviso alla chiusura con bozze di Claude da confermare (sviluppo
 * prodotti, fetta 4b, P2 del maintainer): SOLO un avviso nella UI, nessun
 * blocco. Se lo stato scelto chiude la task e una delle task ha bozze nei
 * campi, prima di chiudere si chiede conferma; altrimenti si chiude subito.
 * Le bozze si leggono solo in quel momento, e solo per le task con un tipo di
 * progetto (le altre non hanno campi): dalla cache se c'è, o una volta.
 */
export function useCloseGuard(): {
  guard: (tasks: readonly Pick<Task, "id" | "taskTypeId">[], target: ProjectStatus | undefined, proceed: () => void) => void;
  dialog: ReactNode;
} {
  const { t } = useTranslation();
  const client = useQueryClient();
  const me = useSessionPersonId();
  const [pending, setPending] = useState<{ count: number; proceed: () => void } | null>(null);

  async function draftsOf(taskId: string): Promise<number> {
    const r = await client.fetchQuery({
      queryKey: ["as", me, "taskFields", taskId] as const,
      queryFn: () => api.projectSettings.listTaskFieldValues(taskId),
      staleTime: 30_000,
    });
    return r.ok ? r.values.filter((v) => v.draft !== null).length : 0;
  }

  function guard(tasks: readonly Pick<Task, "id" | "taskTypeId">[], target: ProjectStatus | undefined, proceed: () => void) {
    const typed = tasks.filter((x) => x.taskTypeId);
    if (target?.family !== "closed" || typed.length === 0) return proceed();
    void Promise.all(typed.map((x) => draftsOf(x.id).catch(() => 0))).then((counts) => {
      const count = counts.reduce((a, b) => a + b, 0);
      if (count === 0) proceed();
      else setPending({ count, proceed });
    });
  }

  const dialog = pending ? (
    <Dialog
      title={t("tasks.closeDrafts.title")}
      description={t("tasks.closeDrafts.body", { count: pending.count })}
      onClose={() => setPending(null)}
      width={440}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("tasks.closeDrafts.cancel")}
          </button>
          <button
            type="button"
            data-autofocus
            className={primaryButton}
            onClick={() => {
              const go = pending.proceed;
              setPending(null);
              go();
            }}
          >
            {t("tasks.closeDrafts.confirm")}
          </button>
        </>
      )}
    >
      {null}
    </Dialog>
  ) : null;

  return { guard, dialog };
}
