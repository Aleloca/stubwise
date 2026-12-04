import type { DriveFileRow, DriveSort } from "../types";

// L'ordine dei file del Drive, in UN posto (review della PR #192): le regole
// del server (`listDriveFiles` di `apps/server/src/drive/service.ts`), che è
// la fonte. Lo usano il finto (`reads.ts`) e la vista a cartelle della pagina,
// che ordina in casa il contenuto di una cartella.
// - `name`: lower(name) confrontato per codice (collation C), poi l'id;
// - `recent`: aggiunto più di recente (`addedAt`), poi l'id;
// - `most_used`: aperture degli ultimi 90 giorni, poi `addedAt`, poi l'id.
// Niente dipendenze dallo stato: si importa anche dalle pagine.

const byCode = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const byId = (a: DriveFileRow, b: DriveFileRow) => byCode(a.id, b.id);
const newest = (a: DriveFileRow, b: DriveFileRow) => byCode(b.addedAt, a.addedAt);

export const DRIVE_SORTS: Record<DriveSort, (a: DriveFileRow, b: DriveFileRow) => number> = {
  name: (a, b) => byCode(a.name.toLowerCase(), b.name.toLowerCase()) || byId(a, b),
  recent: (a, b) => newest(a, b) || byId(a, b),
  most_used: (a, b) => b.opens90d - a.opens90d || newest(a, b) || byId(a, b),
};

/** Le righe nell'ordinamento scelto, come le darebbe il server. */
export function sortDriveRows(rows: readonly DriveFileRow[], sort: DriveSort): DriveFileRow[] {
  return [...rows].sort(DRIVE_SORTS[sort]);
}
