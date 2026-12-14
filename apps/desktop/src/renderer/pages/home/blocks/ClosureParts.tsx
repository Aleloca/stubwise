import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { ClosureView } from "../../../data/closures/types";
import { featureIntegrated } from "../../../data/integration";
import { formatDateTime } from "../../../notifications/time";
import { closureEvidenceLabel } from "../../../tasks-ui/closureEvidence";

// Pezzi comuni alla card «Sembra fatta: chiudere?» (Decide) e al blocco
// «Chiuse da sole»: la voce (codice e titolo, che la aprono) e il motivo.

const targetClass =
  "flex min-w-0 items-baseline gap-2 self-start rounded-sm text-left text-md text-ink hover:underline hover:underline-offset-4 compact:min-h-11 compact:items-center";

/** La voce: una task si apre nel pannello, una richiesta nel suo progetto. */
export function ClosureTarget({
  closure: c,
  onOpenTask,
}: {
  closure: ClosureView;
  onOpenTask: (code: string) => void;
}) {
  const { t } = useTranslation();
  const code = (
    <span className="num shrink-0 text-xs font-semibold tracking-[0.02em] text-ink">
      {c.target.code}
    </span>
  );
  const title = (
    <span className="min-w-0 truncate" title={c.target.title}>
      {c.target.title}
    </span>
  );
  if (c.target.kind === "task" && c.target.code) {
    const taskCode = c.target.code;
    return (
      <button
        type="button"
        data-closure-target
        aria-label={t("home.closures.openTask", { code: taskCode, title: c.target.title })}
        onClick={() => onOpenTask(taskCode)}
        className={targetClass}
      >
        {code}
        {title}
      </button>
    );
  }
  if (c.target.kind === "request" && c.projectCode) {
    return (
      <Link
        to="/p/$code/$section"
        params={{ code: c.projectCode, section: "requests" }}
        search={{ request: c.target.id } as never}
        data-closure-target
        aria-label={t("home.closures.openRequest", {
          code: c.target.code ?? "",
          title: c.target.title,
        })}
        className={targetClass}
      >
        {code}
        {title}
      </Link>
    );
  }
  return (
    <span data-closure-target className="flex min-w-0 items-baseline gap-2 text-md text-ink">
      {code}
      {title}
    </span>
  );
}

/**
 * Il motivo, sempre dai dati: per la posta chi l'ha scritta, quando, e
 * l'estratto (contenuto non fidato: solo testo); per un rilascio il suo
 * codice, che apre la nota dove la sezione Releases c'è; per il controllo
 * delle voci aperte (`backfill`) la prova in breve.
 */
export function ClosureReasonLine({ closure: c }: { closure: ClosureView }) {
  const { t, i18n } = useTranslation();
  const r = c.reason;
  if (r.source === "release") {
    const releaseCode = r.releaseCode;
    return (
      <p data-closure-reason="release" className="max-w-[72ch] text-sm text-ink-muted">
        {t("home.closures.reason.release")}{" "}
        {releaseCode && c.projectCode && featureIntegrated("releases") ? (
          <Link
            to="/p/$code/releases/$release"
            params={{ code: c.projectCode, release: releaseCode }}
            className="num font-semibold text-ink underline decoration-ink/30 underline-offset-2 hover:decoration-ink"
          >
            {releaseCode}
          </Link>
        ) : (
          <span className="num font-semibold text-ink">
            {releaseCode ?? t("home.closures.reason.aRelease")}
          </span>
        )}
      </p>
    );
  }
  if (r.source === "backfill") {
    // Il controllo delle voci aperte: la prova, dai dati come codice, tradotta qui.
    return (
      <p data-closure-reason="backfill" className="max-w-[72ch] text-sm text-ink-muted">
        {t("home.closures.reason.backfill")}
        {r.evidence ? (
          <>
            {": "}
            <span className="num font-semibold text-ink [overflow-wrap:anywhere]">
              {closureEvidenceLabel(r.evidence, t)}
            </span>
          </>
        ) : (
          "."
        )}
      </p>
    );
  }
  // Senza mittente: una mail di un ALTRO thread su cui chi guarda non era (il
  // server non manda il testo, `docs/invariants/closures.md`). Si dice «una mail».
  const who = r.fromName || r.fromAddress;
  const when = r.receivedAt ? formatDateTime(r.receivedAt, i18n.language) : null;
  return (
    <div
      data-closure-reason="email"
      className="flex max-w-[72ch] flex-col gap-1 text-sm text-ink-muted"
    >
      <p>
        {who
          ? when
            ? t("home.closures.reason.emailOn", { name: who, when })
            : t("home.closures.reason.email", { name: who })
          : when
            ? t("home.closures.reason.emailHiddenOn", { when })
            : t("home.closures.reason.emailHidden")}
      </p>
      {r.excerpt && (
        <blockquote className="line-clamp-3 border-l-2 border-rule pl-2 text-ink [overflow-wrap:anywhere]">
          {r.excerpt}
        </blockquote>
      )}
    </div>
  );
}
