import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { Person, Project, ProjectRequest } from "../../../data/types";
import { smallSecondary } from "../../task/parts";

/**
 * Una richiesta da trasformare: progetto e titolo (che apre la richiesta
 * nel suo progetto), chi l'ha chiesta o quante volte, «Turn into task».
 * Sta in «New requests» (dal 1° dic 2026 non più in «Decide»).
 */
export function RequestItem({
  request,
  project,
  requester,
  onConvert,
}: {
  request: ProjectRequest;
  project: Project | undefined;
  requester: Person | undefined;
  onConvert: () => void;
}) {
  const { t } = useTranslation();
  const times = request.requesterIds.length;
  return (
    <div
      data-request={request.id}
      className="flex items-center gap-3 border-b border-rule py-2.5 pr-3 pl-4"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          {/* Il codice della richiesta porta già quello del progetto (STW-R3). */}
          <span className="num shrink-0 text-xs font-semibold tracking-[0.02em] text-ink">
            {request.code}
          </span>
          {project ? (
            <Link
              to="/p/$code/$section"
              params={{ code: project.code, section: "requests" }}
              search={{ request: request.id }}
              aria-label={t("home.decide.openRequest", { title: request.title })}
              title={request.title}
              className="min-w-0 truncate text-md text-ink hover:underline compact:leading-11 hover:underline-offset-4"
            >
              {request.title}
            </Link>
          ) : (
            <span className="min-w-0 truncate text-md text-ink">{request.title}</span>
          )}
        </span>
        <span className="text-xs text-ink-muted">
          {times > 1
            ? t("home.decide.requestedTimes", { count: times })
            : t("home.decide.requestedBy", { name: requester?.name ?? t("taskUi.stall.someone") })}
        </span>
      </div>
      <button
        type="button"
        aria-label={t("home.decide.turnIntoTaskLabel", { title: request.title })}
        className={smallSecondary}
        onClick={onConvert}
      >
        {t("home.decide.turnIntoTask")}
      </button>
    </div>
  );
}
