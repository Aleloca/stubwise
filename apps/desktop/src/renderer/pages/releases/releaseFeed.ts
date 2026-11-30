import { fold } from "../../domain/textSearch";
import type { ReleaseHistoryRowView, ReleaseView } from "../../data/releases";

// L'elenco UNICO dei rilasci (30 nov 2026): i rilasci veri (tutti, da
// `listReleases`, al più 100) e le note dello storico (a pagine, col cursore
// del server) in una lista sola, dalla più recente. Le regole, pure, stanno
// qui; la pagina le applica (`ReleaseFeed.tsx`). Nessuna rotta nuova: i
// filtri dello storico vanno al server, quelli dei rilasci si applicano qui.

export type FeedItem =
  | { kind: "release"; at: string; release: ReleaseView }
  | { kind: "note"; at: string; note: ReleaseHistoryRowView };

export interface FeedFilter {
  q: string;
  repositoryId: string;
  significant: boolean;
}

export const NO_FEED_FILTER: FeedFilter = { q: "", repositoryId: "", significant: false };

/**
 * I rilasci che passano i filtri: repository; ricerca su codice e titolo, o
 * fra gli id che la ricerca dei rilasci ha trovato (trova anche nel testo
 * della nota); «Significant only» toglie solo i rilasci con una nota minore
 * (quelli senza nota ancora restano).
 */
export function filterReleases(
  releases: readonly ReleaseView[],
  filter: FeedFilter,
  foundIds: ReadonlySet<string> = new Set(),
): ReleaseView[] {
  const needle = fold(filter.q.trim());
  return releases.filter(
    (r) =>
      (!filter.repositoryId || r.repositoryId === filter.repositoryId) &&
      (!filter.significant || r.noteSignificant !== false) &&
      (!needle ||
        foundIds.has(r.id) ||
        needle.split(/\s+/).every((w) => fold(`${r.code} ${r.title}`).includes(w))),
  );
}

const time = (iso: string) => Date.parse(iso);

/**
 * Rilasci e note intrecciati per data (il merge del rilascio, la scrittura
 * della nota), dal più recente. Finché lo storico ha altre pagine si mostra
 * solo ciò che non è più vecchio dell'ultima nota caricata: un rilascio più
 * vecchio aspetta «Load more», o starebbe sopra note non ancora lette.
 */
export function mergeFeed(
  releases: readonly ReleaseView[],
  notes: readonly ReleaseHistoryRowView[],
  historyHasMore: boolean,
): FeedItem[] {
  const oldestNote = notes.reduce<number | null>((min, n) => {
    const t = time(n.writtenAt);
    return min === null || t < min ? t : min;
  }, null);
  const shown = (iso: string) => !historyHasMore || oldestNote === null || time(iso) >= oldestNote;
  const items: FeedItem[] = [
    ...releases
      .filter((r) => shown(r.mergedAt))
      .map((release) => ({ kind: "release" as const, at: release.mergedAt, release })),
    ...notes.map((note) => ({ kind: "note" as const, at: note.writtenAt, note })),
  ];
  // A parità di data il rilascio sta sopra la nota (l'ordine è stabile).
  return items.sort((a, b) => time(b.at) - time(a.at));
}
