import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClosureWriteResult } from "../data/closures/types";
import { useClosureDecide } from "../data/queries";
import type { ItemClosure } from "../data/types";
import { smallSecondary } from "../pages/task/parts";
import { useToast } from "./Toast";

/**
 * «Riapri» sulla VOCE stessa (chiusure automatiche, revisione del 30 nov
 * 2026, punto 2): la task, la richiesta o la proposta della posta chiusa da
 * una chiusura dice da dove viene la chiusura e, se chi guarda può
 * (`canReopen`, dal server), offre «Riapri». Vale anche per le chiusure
 * confermate da una persona e per quelle più vecchie di 7 giorni, che il
 * blocco «Chiuse da sole» non mostra. Una voce toccata dopo la chiusura dà
 * 409 `changed_after`: il messaggio dice di riaprirla a mano.
 */
export function ItemClosureNote({
  closure,
  code,
  kind,
  inset = true,
}: {
  closure: ItemClosure;
  /** Il codice (o il titolo) della voce, per i messaggi. */
  code: string;
  kind: "task" | "request" | "email_proposal";
  /** Col margine dei pannelli (task, richiesta); `false` dentro una scheda che ha già il suo. */
  inset?: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const decide = useClosureDecide();
  const [busy, setBusy] = useState(false);

  const reopen = async () => {
    setBusy(true);
    let r: ClosureWriteResult;
    try {
      r = await decide.reopen(closure.id);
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
          ? "home.closures.item.changedAfter"
          : r.reason === "changed"
            ? "home.closures.changed"
            : "home.closures.reopenFailed",
        { code },
      ),
    );
  };

  const source = closure.source ?? "unknown";
  const text =
    kind === "email_proposal"
      ? t("home.closures.item.proposal")
      : t(`home.closures.item.${closure.auto ? "auto" : "confirmed"}.${source}`);
  return (
    <div
      role="note"
      data-item-closure={closure.id}
      className={`${inset ? "mx-4 mb-3 " : ""}flex items-center gap-3 rounded-md bg-ink/4 px-3 py-2 text-sm text-ink`}
    >
      <p className="min-w-0 flex-1">{text}</p>
      {closure.canReopen && (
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
  );
}
