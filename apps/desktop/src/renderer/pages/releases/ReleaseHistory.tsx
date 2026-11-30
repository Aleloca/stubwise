import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useReleaseHistory,
  useReleaseHistoryNote,
  useRepositorySettings,
} from "../../data/queries";
import { useDebounced } from "../../lib/useDebounced";
import { formatDate } from "../../notifications/time";
import { PageError, PageSkeleton } from "../../tasks-ui/PageStates";
import { ghostButton } from "../task/parts";
import { MinorNoteMark, ReleaseNoteBody } from "./ReleaseNote";

// Lo STORICO delle note di rilascio (rilasci unici, 29 nov 2026;
// `#/p/AUD/releases?view=history`): le note che il giro notturno scriveva
// nei Docs prima che ogni rilascio avesse la sua. Elenco per data (dalla più
// recente), filtro per repository, ricerca nel testo, «Significant only» e
// «Load more» col cursore del server. `&note=<id>` apre una nota in sola
// lettura. La nota di un rilascio vero sta nel rilascio, non qui.

/** Quanto si aspetta dopo l'ultima lettera prima di cercare. */
const SEARCH_DEBOUNCE_MS = 250;

export function ReleaseHistory({
  projectId,
  projectCode,
  noteId,
}: {
  projectId: string;
  projectCode: string;
  noteId: string | null;
}) {
  return noteId ? (
    <HistoryNote projectCode={projectCode} noteId={noteId} />
  ) : (
    <HistoryList projectId={projectId} projectCode={projectCode} />
  );
}

const backClass =
  "self-start rounded-sm text-sm text-ink-muted underline-offset-4 hover:text-ink hover:underline";

function HistoryList({ projectId, projectCode }: { projectId: string; projectCode: string }) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const [significant, setSignificant] = useState(false);
  const toggleId = useId();
  const q = useDebounced(query, SEARCH_DEBOUNCE_MS);
  const filter = useMemo(
    () => ({ q: q.trim(), repositoryId, significant }),
    [q, repositoryId, significant],
  );
  const history = useReleaseHistory(projectId, filter);
  const repos = useRepositorySettings(projectId).data?.repositories;
  const rows = useMemo(() => history.data?.pages.flatMap((p) => p.items) ?? [], [history.data]);
  // Le repository del filtro: quelle del progetto, o quelle che lo storico nomina.
  const options = useMemo(() => {
    const byId = new Map<string, string>();
    for (const r of repos ?? []) byId.set(r.id, r.name);
    for (const r of rows) if (!byId.has(r.repositoryId)) byId.set(r.repositoryId, r.repositoryName);
    return [...byId].map(([id, name]) => ({ id, name }));
  }, [repos, rows]);
  const filtered = filter.q !== "" || filter.repositoryId !== "" || filter.significant;

  return (
    <section aria-labelledby="history-part-title" className="flex flex-col">
      <h2 id="history-part-title" className="sr-only">
        {t("releases.parts.history")}
      </h2>
      <p className="max-w-[72ch] pb-4 text-md text-ink-muted">{t("releases.history.intro")}</p>
      <div className="flex flex-wrap items-center gap-4 pb-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t("releases.history.search")}
          placeholder={t("releases.history.search")}
          className="h-8 w-[280px] max-w-full rounded-md border border-rule-strong bg-transparent px-2.5 text-md text-ink outline-none placeholder:text-ink-faint focus-visible:border-ink/45"
        />
        {options.length > 1 && (
          <select
            value={repositoryId}
            onChange={(e) => setRepositoryId(e.target.value)}
            aria-label={t("releases.history.repository")}
            className="h-8 rounded-md border border-rule-strong bg-transparent px-2 text-md text-ink outline-none focus-visible:border-ink/45"
          >
            <option value="">{t("releases.history.allRepositories")}</option>
            {options.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        <span className="flex items-center gap-2 text-sm text-ink">
          <button
            id={toggleId}
            type="button"
            role="switch"
            aria-checked={significant}
            onClick={() => setSignificant((v) => !v)}
            className="group relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-rule-strong bg-ink/8 transition-colors duration-[var(--duration-fast)] ease-out outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-checked:border-ink aria-checked:bg-ink"
          >
            <span className="ml-[2px] size-2.5 rounded-full bg-ink-muted transition-transform duration-[var(--duration-fast)] ease-out group-aria-checked:translate-x-3 group-aria-checked:bg-ground motion-reduce:transition-none" />
          </button>
          <label htmlFor={toggleId} className="cursor-pointer">
            {t("releases.history.significant")}
          </label>
        </span>
      </div>

      {history.isError ? (
        <div role="alert" className="border-t border-rule">
          <PageError
            message={t("releases.history.error")}
            onRetry={() => void history.refetch()}
          />
        </div>
      ) : !history.data ? (
        <div className="border-t border-rule">
          <PageSkeleton rows={4} />
        </div>
      ) : rows.length === 0 ? (
        <p role="status" className="border-t border-rule px-2 py-4 text-md text-ink-muted">
          {!filtered
            ? t("releases.history.empty", { code: projectCode })
            : filter.q
              ? t("releases.history.noMatch", { query: filter.q })
              : t("releases.history.noMatchSignificant")}
        </p>
      ) : (
        <>
          <ul aria-label={t("releases.parts.history")} className="border-t border-rule">
            {rows.map((r) => (
              <li key={r.id} data-history-note={r.id} className="border-b border-rule">
                <Link
                  to="."
                  search={((prev: Record<string, unknown>) => ({ ...prev, note: r.id })) as never}
                  className="flex flex-col gap-1 rounded-md px-2 py-3 transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 focus-visible:bg-ink/6"
                >
                  <span className="flex min-w-0 items-baseline gap-3">
                    <span className="min-w-0 truncate text-md font-semibold text-ink">
                      {r.title}
                    </span>
                    <span className="num shrink-0 text-xs text-ink-muted">
                      {formatDate(r.writtenAt, i18n.language)}
                    </span>
                    <span className="min-w-0 truncate text-xs text-ink-muted">
                      {r.repositoryName}
                    </span>
                    {!r.significant && <MinorNoteMark />}
                  </span>
                  {r.excerpt && (
                    <span className="max-w-[72ch] truncate text-sm text-ink-muted">{r.excerpt}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {history.hasNextPage && (
            <button
              type="button"
              className={`${ghostButton} mt-1 self-start`}
              disabled={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              {t("releases.history.loadMore")}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function HistoryNote({ projectCode, noteId }: { projectCode: string; noteId: string }) {
  const { t, i18n } = useTranslation();
  const q = useReleaseHistoryNote(noteId);
  const back = (
    <Link
      to="."
      search={((prev: Record<string, unknown>) => ({ ...prev, note: undefined })) as never}
      className={backClass}
    >
      {t("releases.parts.history")}
    </Link>
  );
  if (q.isError) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <PageError message={t("releases.history.noteError")} onRetry={() => void q.refetch()} />
      </div>
    );
  }
  if (q.data === undefined) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <PageSkeleton rows={3} />
      </div>
    );
  }
  const note = q.data;
  // R-G5: inesistente, invisibile o di un altro progetto rispondono uguale.
  if (!note || note.projectCode !== projectCode) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <p role="status" className="text-md text-ink-muted">
          {t("releases.history.notFound")}
        </p>
      </div>
    );
  }
  return (
    <article aria-label={note.title} data-history-open={note.id} className="flex flex-col gap-3">
      {back}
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
  );
}
