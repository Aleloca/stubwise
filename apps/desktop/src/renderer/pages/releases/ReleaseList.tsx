import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  usePeople,
  useReleaseHistory,
  useReleaseSearch,
  useRepositorySettings,
} from "../../data/queries";
import type { ReleaseHistoryRowView, ReleaseView } from "../../data/releases";
import { useDebounced } from "../../lib/useDebounced";
import { PageSkeleton } from "../../tasks-ui/PageStates";
import { ghostButton, smallSecondary } from "../task/parts";
import { ago, mergedBy, releaseWord } from "./format";
import { ReleaseStatusWord } from "./glyphs";
import { HistoryMark } from "./HistoryNote";
import { MinorNoteMark } from "./ReleaseNote";
import { filterReleases, mergeFeed, NO_FEED_FILTER, type FeedFilter } from "./releaseFeed";

// I rilasci del progetto (shape releases.md §6, «Releases»): una riga da
// 44px — codice · titolo della PR · glifo + parola · chi e quando; fuori da
// Stubwise «· outside Stubwise»; un push diretto «Direct push · chi»; con la task di riparazione «· AUD-140
// fixing», che non si troncano mai (si va a capo).
//
// Elenco UNICO (30 nov 2026): i rilasci e le note dello storico in una lista
// sola, per data (`releaseFeed.ts`); una nota dice «History» al posto del
// codice e non ha stato, e si apre in sola lettura (`?note=`). Nella pagina
// le prime 10 righe e «Show all» (`?view=releases`); lì repository, ricerca,
// «Significant only» e «Load more» (la pagina dopo dello storico).

export const RELEASES_PAGE = 10;

/** Quanto si aspetta dopo l'ultima lettera prima di cercare. */
const SEARCH_DEBOUNCE_MS = 250;

const rowGrid =
  "grid min-h-11 grid-cols-[72px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-md px-3 py-1.5 @[560px]:grid-cols-[72px_minmax(0,1fr)_auto_minmax(0,240px)] compact:grid-cols-[minmax(0,1fr)_auto] compact:gap-y-1 compact:py-2.5";

export function ReleaseRow({ release }: { release: ReleaseView }) {
  const { t, i18n } = useTranslation();
  const people = usePeople().data;
  const person = (id: string | null) =>
    id ? (people?.find((p) => p.id === id)?.name ?? null) : null;
  // Rilasci unici: un push diretto non ha una PR, e lo dice al posto suo; poi chi ha pushato.
  const push = release.origin === "push";
  const who = [
    ...(push ? [t("releases.list.directPush")] : []),
    mergedBy(release, t, person),
    ago(release.mergedAt, t, i18n.language),
  ].join(" · ");
  const fixing = release.fixTask?.open ? release.fixTask.code : null;
  const label = [release.code, release.title, releaseWord(release, t), who]
    .concat(fixing ? [t("releases.list.fixing", { task: fixing })] : [])
    .join(", ");
  return (
    <li className="border-b border-rule">
      <Link
        to="/p/$code/releases/$release"
        params={{ code: release.projectCode, release: release.code }}
        data-release-row={release.code}
        aria-label={label}
        className={`${rowGrid} transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 focus-visible:bg-ink/6`}
      >
        <span className="num text-xs font-semibold tracking-[0.02em] text-ink">{release.code}</span>
        {/* Nel compatto: codice e stato sopra, il titolo intero sotto, poi chi e quando. */}
        <span
          data-release-title
          className="min-w-0 truncate text-md text-ink compact:col-span-2 compact:row-start-2 compact:line-clamp-2 compact:whitespace-normal"
          title={release.title}
        >
          {release.title}
        </span>
        <ReleaseStatusWord release={release} />
        {/* Chi e quando va a capo invece di troncarsi: «outside Stubwise» e
            «AUD-140 fixing» sono il punto della riga, non un dettaglio. */}
        <span className="col-start-2 min-w-0 text-sm text-ink-muted [overflow-wrap:anywhere] @[560px]:col-start-auto @[560px]:text-right compact:col-span-2 compact:col-start-1">
          {who}
          {fixing && (
            <>
              {" · "}
              <span className="num font-semibold text-ink">{fixing}</span>{" "}
              {t("releases.list.fixingWord")}
            </>
          )}
        </span>
      </Link>
    </li>
  );
}

/** Una nota dello storico nell'elenco: «History», titolo ed estratto, repository e quando; nessuno stato. */
export function NoteRow({ note }: { note: ReleaseHistoryRowView }) {
  const { t, i18n } = useTranslation();
  const when = [note.repositoryName, ago(note.writtenAt, t, i18n.language)]
    .filter(Boolean)
    .join(" · ");
  const label = [t("releases.history.badge"), note.title]
    .concat(note.significant ? [] : [t("releases.note.minor")])
    .concat(note.excerpt ? [note.excerpt] : [], [when])
    .join(", ");
  return (
    <li className="border-b border-rule">
      <Link
        to="."
        search={((prev: Record<string, unknown>) => ({ ...prev, note: note.id })) as never}
        data-history-note={note.id}
        aria-label={label}
        className={`${rowGrid} transition-colors duration-[var(--duration-fast)] ease-out hover:bg-ink/6 focus-visible:bg-ink/6`}
      >
        <span className="flex">
          <HistoryMark />
        </span>
        <span className="flex min-w-0 items-baseline gap-2 compact:col-span-2 compact:row-start-2">
          <span className="shrink-0 text-md text-ink">{note.title}</span>
          {!note.significant && <MinorNoteMark />}
          {note.excerpt && (
            <span className="min-w-0 truncate text-sm text-ink-muted" title={note.excerpt}>
              {note.excerpt}
            </span>
          )}
        </span>
        {/* Nessuno stato: la colonna resta vuota, le righe restano allineate. */}
        <span aria-hidden="true" className="compact:hidden" />
        <span className="col-start-2 min-w-0 text-sm text-ink-muted [overflow-wrap:anywhere] @[560px]:col-start-auto @[560px]:text-right compact:col-span-2 compact:col-start-1">
          {when}
        </span>
      </Link>
    </li>
  );
}

/**
 * L'elenco unico: rilasci (`releases`, già letti dalla pagina) e note dello
 * storico, intrecciati per data. `full` = la vista `?view=releases`, coi
 * filtri e «Load more»; se no le prime righe e «Show all».
 */
export function ReleaseFeed({
  releases,
  projectId,
  projectCode,
  full = false,
}: {
  releases: ReleaseView[];
  projectId: string;
  projectCode: string;
  full?: boolean;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [repositoryId, setRepositoryId] = useState("");
  const [significant, setSignificant] = useState(false);
  const toggleId = useId();
  const q = useDebounced(query, SEARCH_DEBOUNCE_MS);
  const filter: FeedFilter = useMemo(
    () => (full ? { q: q.trim(), repositoryId, significant } : NO_FEED_FILTER),
    [full, q, repositoryId, significant],
  );
  const history = useReleaseHistory(projectId, filter);
  // La ricerca dei rilasci trova anche nel testo della nota: i suoi rilasci di questo progetto.
  const search = useReleaseSearch(filter.q, full && filter.q !== "");
  const foundIds = useMemo(
    () =>
      new Set(
        filter.q && !search.isPlaceholderData
          ? (search.data ?? []).flatMap((r) => (r.kind === "release" ? [r.id] : []))
          : [],
      ),
    [filter.q, search.data, search.isPlaceholderData],
  );
  // Lo storico non nasconde MAI i rilasci (revisione della #169): finché non
  // risponde, o se è in errore, l'elenco ha i soli rilasci (nessuna nota,
  // nessun confine di pagina) e lo stato dello storico è una riga a parte.
  const historyReady = history.data !== undefined && !history.isError;
  const notes = useMemo(
    () => (historyReady ? (history.data?.pages.flatMap((p) => p.items) ?? []) : []),
    [historyReady, history.data],
  );
  const hasMoreNotes = historyReady && history.hasNextPage;
  const items = useMemo(
    () => mergeFeed(filterReleases(releases, filter, foundIds), notes, hasMoreNotes),
    [releases, filter, foundIds, notes, hasMoreNotes],
  );
  // La ricerca dei rilasci per il testo della nota non ha ancora risposto: lo si dice, invece di far sparire e ricomparire righe.
  const searching = full && filter.q !== "" && (search.isPending || search.isPlaceholderData);
  const repos = useRepositorySettings(projectId).data?.repositories;
  // Le repository del filtro: quelle del progetto, o quelle che lo storico nomina.
  const options = useMemo(() => {
    const byId = new Map<string, string>();
    for (const r of repos ?? []) byId.set(r.id, r.name);
    for (const n of notes)
      if (!byId.has(n.repositoryId)) byId.set(n.repositoryId, n.repositoryName);
    return [...byId].map(([id, name]) => ({ id, name }));
  }, [repos, notes]);
  const filtered = filter.q !== "" || filter.repositoryId !== "" || filter.significant;
  const visible = full ? items : items.slice(0, RELEASES_PAGE);

  const filters = full && (
    <div className="flex flex-wrap items-center gap-4 pb-3">
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label={t("releases.feed.search")}
        placeholder={t("releases.feed.search")}
        className="h-8 w-[280px] compact:h-11 max-w-full rounded-md border border-rule-strong bg-transparent px-2.5 text-md text-ink outline-none placeholder:text-ink-faint focus-visible:border-ink/45"
      />
      {options.length > 1 && (
        <select
          value={repositoryId}
          onChange={(e) => setRepositoryId(e.target.value)}
          aria-label={t("releases.feed.repository")}
          className="h-8 rounded-md border border-rule-strong bg-transparent px-2 compact:h-11 text-md text-ink outline-none focus-visible:border-ink/45"
        >
          <option value="">{t("releases.feed.allRepositories")}</option>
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
          {t("releases.feed.significant")}
        </label>
      </span>
    </div>
  );

  return (
    <div className="@container flex flex-col">
      {filters}
      {searching && (
        <p role="status" className="pb-2 text-sm text-ink-muted">
          {t("releases.feed.searching")}
        </p>
      )}
      {items.length === 0 && !historyReady ? null : items.length === 0 ? (
        <p role="status" className="border-t border-rule py-3 pl-3 text-md text-ink-muted">
          {!filtered
            ? t("releases.empty.releases")
            : filter.q
              ? t("releases.feed.noMatch", { query: filter.q })
              : t("releases.feed.noMatchSignificant")}
        </p>
      ) : (
        <>
          <ul
            aria-label={t("releases.parts.releases")}
            className="flex flex-col border-t border-rule"
          >
            {visible.map((item) =>
              item.kind === "release" ? (
                <ReleaseRow key={`r-${item.release.id}`} release={item.release} />
              ) : (
                <NoteRow key={`n-${item.note.id}`} note={item.note} />
              ),
            )}
          </ul>
          {full && hasMoreNotes && (
            <button
              type="button"
              className={`${ghostButton} mt-1 self-start`}
              disabled={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              {t("releases.feed.loadMore")}
            </button>
          )}
          {!full && (items.length > RELEASES_PAGE || hasMoreNotes) && (
            <Link
              to="/p/$code/$section"
              params={{ code: projectCode, section: "releases" }}
              search={{ view: "releases" } as never}
              className="mt-2 self-start rounded-sm px-3 text-sm text-ink-muted underline-offset-4 hover:text-ink hover:underline"
            >
              {t("releases.feed.showAll")}
            </Link>
          )}
        </>
      )}
      {/* Lo stato dello storico, sotto l'elenco: mai al posto dei rilasci. */}
      {history.isError ? (
        <div role="alert" className="flex items-center gap-3 border-t border-rule py-3 pl-3">
          <p className="text-md text-ink">{t("releases.feed.error")}</p>
          <button type="button" className={smallSecondary} onClick={() => void history.refetch()}>
            {t("taskUi.states.retry")}
          </button>
        </div>
      ) : history.data === undefined ? (
        <div className="border-t border-rule">
          <PageSkeleton rows={items.length === 0 ? 3 : 1} />
        </div>
      ) : null}
    </div>
  );
}
