import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClosureView, ClosureWriteResult } from "../../../data/closures/types";
import { useClosureDecide } from "../../../data/queries";
import { relativeTime } from "../../../notifications/time";
import { useToast } from "../../../tasks-ui/Toast";
import { smallPrimary, smallSecondary } from "../../task/parts";
import { ClosureReasonLine, ClosureTarget } from "./ClosureParts";

/**
 * «Sembra fatta: chiudere?» in Decide (chiusure automatiche, design §2.4):
 * la voce (che si apre), il motivo dalla fonte, «Chiudi» e «Lascia aperta».
 * Chi può decidere lo dice il SERVER (`canDecide`): senza, i bottoni ci sono
 * ma spenti, con il perché. Una voce cambiata nel frattempo (409) lo dice in
 * un messaggio, e la rilettura mostra lo stato vero.
 */
export function ClosureDecisionItem({
  closure: c,
  onOpenTask,
}: {
  closure: ClosureView;
  onOpenTask: (code: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const decide = useClosureDecide();
  const [busy, setBusy] = useState(false);
  const code = c.target.code ?? c.target.title;

  const run = async (action: "confirm" | "dismiss") => {
    setBusy(true);
    let r: ClosureWriteResult;
    try {
      r = await decide[action](c.id);
    } catch {
      r = { ok: false, reason: "failed" };
    }
    setBusy(false);
    if (r.ok) {
      toast.show(t(action === "confirm" ? "home.closures.closed" : "home.closures.keptOpen", { code }));
      return;
    }
    toast.error(
      t(r.reason === "changed" || r.reason === "changed_after" ? "home.closures.changed" : "home.closures.failed", {
        code,
      }),
    );
  };

  const off = busy || !c.canDecide;
  return (
    <div data-closure={c.id} className="flex flex-col gap-2 border-b border-rule py-3 pr-3 pl-4">
      <div className="flex min-w-0 items-baseline gap-2 text-sm text-ink-muted">
        <span className="shrink-0">{t(`home.closures.source.${c.reason.source}`)}</span>
        <span aria-hidden="true" className="text-ink-faint">
          ·
        </span>
        <span className="num shrink-0 text-ink-faint">{relativeTime(c.createdAt, t, i18n.language)}</span>
      </div>
      <p className="max-w-[72ch] text-lg font-medium text-ink">{t("home.closures.question")}</p>
      <ClosureTarget closure={c} onOpenTask={onOpenTask} />
      <ClosureReasonLine closure={c} />
      {!c.canDecide && (
        <p data-closure-no-permission className="max-w-[72ch] text-xs text-ink-faint">
          {t("home.closures.noPermission")}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          className={smallPrimary}
          disabled={off}
          aria-busy={busy || undefined}
          aria-label={t("home.closures.closeLabel", { code })}
          onClick={() => void run("confirm")}
        >
          {t("home.closures.close")}
        </button>
        <button
          type="button"
          className={smallSecondary}
          disabled={off}
          aria-label={t("home.closures.keepOpenLabel", { code })}
          onClick={() => void run("dismiss")}
        >
          {t("home.closures.keepOpen")}
        </button>
      </div>
    </div>
  );
}
