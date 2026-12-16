import { useTranslation } from "react-i18next";
import { useTasks } from "../data/queries";
import type { Task } from "../data/types";

// Il blocco vero nelle pagine (Sviluppo prodotti, fetta 2, D8 e D11): la frase che dice da chi
// è bloccata una task (o «da una task che non vedi»), e il messaggio di un
// cambio di stato rifiutato dal livello dati (`blocked_by_open`, anche dal 409
// del server) o di un inizio dopo la scadenza (`start_after_due`).

type T = (key: string, opts?: Record<string, unknown>) => string;

/** La frase del blocco di `task`, o null se non è bloccata. */
export function useBlockedReason(task: Pick<Task, "blockedBy">): string | null {
  const { t } = useTranslation();
  const tasks = useTasks().data;
  const blocked = task.blockedBy;
  if (!blocked) return null;
  // Mentre la lista non c'è, una frase neutra (review della #220, D5): «da una task che non vedi» sarebbe falso.
  if (!tasks) return t("tasks.blocked.pending");
  const codeOf = (id: string | null) => (id ? (tasks.find((x) => x.id === id)?.code ?? null) : null);
  const blocker = codeOf(blocked.taskId);
  const parent = codeOf(blocked.viaParentId);
  if (!blocker) return t("tasks.blocked.hidden");
  return parent ? t("tasks.blocked.viaParent", { code: blocker, parent }) : t("tasks.blocked.by", { code: blocker });
}

/** Il codice di un rifiuto del livello dati (il finto e l'`ApiError` della build app portano `code`). */
const codeOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

/** Il messaggio di un rifiuto del blocco o della data di inizio, o null se è un altro errore. */
export function blockRefusalText(t: T, error: unknown, taskCode: string): string | null {
  switch (codeOf(error)) {
    case "blocked_by_open":
      return t("tasks.blocked.refused", { code: taskCode });
    case "start_after_due":
      return t("tasks.startAfterDue");
    case "second_parent":
      return t("tasks.links.secondParent");
    case "link_cycle":
      return t("tasks.links.cycle");
    default:
      return null;
  }
}
