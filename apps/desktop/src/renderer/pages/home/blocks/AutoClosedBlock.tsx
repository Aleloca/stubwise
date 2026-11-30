import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClosureView, ClosureWriteResult } from "../../../data/closures/types";
import { useAutoClosures, useClosureDecide } from "../../../data/queries";
import { relativeTime } from "../../../notifications/time";
import { useToast } from "../../../tasks-ui/Toast";
import { smallSecondary } from "../../task/parts";
import { BlockSection, Capped, queryState, useOpenTask } from "./BlockSection";
import { ClosureReasonLine, ClosureTarget } from "./ClosureParts";

/**
 * «Chiuse da sole» (chiusure automatiche, design §5): le task e le richieste
 * che una fonte ha chiuso da sola negli ultimi 7 giorni, col motivo e
 * «Riapri». «Riapri» lo può chi ha il permesso della voce (`canReopen`, dal
 * server); una voce toccata dopo la chiusura non si riapre da qui (409
 * `changed_after`): il messaggio dice di farlo dalla task.
 */
export function AutoClosedBlock() {
  const { t } = useTranslation();
  const closures = useAutoClosures();
  const openTask = useOpenTask();
  const rows = closures.data ?? [];
  // Visibile solo se non vuoto (maintainer, 30 nov 2026): sta nella Home di
  // default di tutti, e un blocco vuoto lì sarebbe solo rumore. Un errore si vede.
  if (!closures.isError && rows.length === 0) return null;
  const state = queryState([closures], {
    when: rows.length === 0,
    text: t("home.closures.autoEmpty"),
    body: t("home.closures.autoEmptyBody"),
  });
  return (
    <BlockSection title={t("home.blocks.autoClosed")} count={rows.length} state={state}>
      <Capped
        items={rows}
        label={t("home.blocks.autoClosed")}
        render={(c) => <AutoClosedRow key={c.id} closure={c} onOpenTask={openTask} />}
      />
    </BlockSection>
  );
}

function AutoClosedRow({ closure: c, onOpenTask }: { closure: ClosureView; onOpenTask: (code: string) => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const decide = useClosureDecide();
  const [busy, setBusy] = useState(false);
  const code = c.target.code ?? c.target.title;

  const reopen = async () => {
    setBusy(true);
    let r: ClosureWriteResult;
    try {
      r = await decide.reopen(c.id);
    } catch {
      r = { ok: false, reason: "failed" };
    }
    setBusy(false);
    if (r.ok) {
      toast.show(t("home.closures.reopened", { code }));
      return;
    }
    toast.error(
      t(
        r.reason === "changed_after"
          ? c.target.kind === "task"
            ? "home.closures.changedAfter"
            : "home.closures.item.changedAfter"
          : r.reason === "changed"
            ? "home.closures.changed"
            : "home.closures.reopenFailed",
        { code },
      ),
    );
  };

  return (
    <li data-auto-closure={c.id} className="flex flex-col gap-1.5 border-b border-rule py-2.5 pr-3 pl-4">
      <div className="flex min-w-0 items-baseline gap-3">
        <div className="min-w-0 flex-1">
          <ClosureTarget closure={c} onOpenTask={onOpenTask} />
        </div>
        {c.decidedAt && (
          <span className="num shrink-0 text-xs text-ink-faint">{relativeTime(c.decidedAt, t, i18n.language)}</span>
        )}
        {c.canReopen && (
          <button
            type="button"
            className={smallSecondary}
            disabled={busy}
            aria-busy={busy || undefined}
            aria-label={t("home.closures.reopenLabel", { code })}
            onClick={() => void reopen()}
          >
            {t("home.closures.reopen")}
          </button>
        )}
      </div>
      <ClosureReasonLine closure={c} />
    </li>
  );
}
