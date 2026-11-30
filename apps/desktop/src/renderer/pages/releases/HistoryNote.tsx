import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useReleaseHistoryNote } from "../../data/queries";
import { formatDate } from "../../notifications/time";
import { PageError, PageSkeleton } from "../../tasks-ui/PageStates";
import { ReleaseNoteBody } from "./ReleaseNote";

// Una nota dello STORICO aperta dall'elenco unico dei rilasci (rilasci
// unici, 29 nov 2026; elenco unico, 30 nov 2026): `?note=<id>` sulla
// sezione, in sola lettura. Le note che il giro notturno scriveva nei Docs
// prima che ogni rilascio avesse la sua; la nota di un rilascio vero sta nel
// rilascio. «Releases» torna all'elenco da cui si era partiti.

export function HistoryNote({ projectCode, noteId }: { projectCode: string; noteId: string }) {
  const { t, i18n } = useTranslation();
  const q = useReleaseHistoryNote(noteId);
  const header = (
    <header className="page-header flex shrink-0 flex-col gap-1.5 [--page-header-pr:32px] [--page-header-pt:32px]">
      <p className="text-sm text-ink-muted">
        <Link
          to="."
          search={((prev: Record<string, unknown>) => ({ ...prev, note: undefined })) as never}
          className="rounded-sm underline-offset-4 hover:text-ink hover:underline"
        >
          {t("releases.title")}
        </Link>
      </p>
      <h1 className="flex items-baseline gap-2 text-2xl font-semibold text-ink">
        {t("releases.history.heading")}
        <HistoryMark />
      </h1>
    </header>
  );
  const note = q.data;
  return (
    <>
      {header}
      {q.isError ? (
        <PageError message={t("releases.history.noteError")} onRetry={() => void q.refetch()} />
      ) : note === undefined ? (
        <PageSkeleton rows={3} />
      ) : !note || note.projectCode !== projectCode ? (
        // R-G5: inesistente, invisibile o di un altro progetto rispondono uguale.
        <p role="status" className="text-md text-ink-muted">
          {t("releases.history.notFound")}
        </p>
      ) : (
        <article aria-label={note.title} data-history-open={note.id} className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-ink-muted">
            <span className="num">
              {t("releases.history.written", { date: formatDate(note.writtenAt, i18n.language) })}
            </span>
            <span aria-hidden="true">·</span>
            <span>{note.repositoryName}</span>
            {note.releaseCode && (
              <>
                <span aria-hidden="true">·</span>
                <Link
                  to="/p/$code/releases/$release"
                  params={{ code: projectCode, release: note.releaseCode }}
                  className="rounded-sm underline-offset-4 hover:text-ink hover:underline"
                >
                  {t("releases.history.release", { code: note.releaseCode })}
                </Link>
              </>
            )}
          </p>
          <div className="border-t border-rule pt-3">
            <ReleaseNoteBody note={note} projectCode={projectCode} />
          </div>
        </article>
      )}
    </>
  );
}

/** «History» in parola, col filetto: una nota dello storico, senza stato. */
export function HistoryMark() {
  const { t } = useTranslation();
  return (
    <span className="shrink-0 self-center rounded-sm border border-rule-strong px-1.5 text-xs font-normal text-ink-muted">
      {t("releases.history.badge")}
    </span>
  );
}
