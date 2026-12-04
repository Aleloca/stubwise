import { sql } from "drizzle-orm";
import type { Db } from "@stubwise/db";
import { DRIVE_FOLDER_MAX_DEPTH } from "@stubwise/shared";

/**
 * I percorsi delle cartelle native del Drive (cartelle del Drive, 4 dic 2026):
 * stanno in un modulo a sé perché li leggono sia il servizio dei file
 * (`service.ts`, `driveFolderPath` su ogni riga) sia quello delle cartelle
 * (`folders.ts`), che a sua volta usa il servizio dei file.
 */

type Tx = Pick<Db, "execute">;

/**
 * Il percorso («Clienti/Acme») di ogni cartella data, dalla radice, in UNA
 * query per pagina (una CTE ricorsiva che sale ai padri). Una cartella che non
 * c'è non compare nella mappa. Il percorso si legge anche attraverso un padre
 * con la lapide: non succede (una cartella non vuota non si elimina), e se
 * succedesse il nome resta il più onesto da mostrare. La salita si ferma a un
 * ciclo (l'array del percorso) e al tetto di profondità (review della fetta 1):
 * dati sbagliati non la fanno girare all'infinito.
 */
export async function drivePathsFor(tx: Tx, folderIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(folderIds)];
  if (ids.length === 0) return new Map();
  const rows = (await tx.execute(sql`
    with recursive up(start_id, id, parent_id, name, depth, seen) as (
      select f.id, f.id, f.parent_id, f.name, 0, array[f.id]
        from drive_folders f
       where f.id in (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
      union all
      select up.start_id, p.id, p.parent_id, p.name, up.depth + 1, up.seen || p.id
        from up join drive_folders p on p.id = up.parent_id
       where up.depth + 1 < ${DRIVE_FOLDER_MAX_DEPTH} and not p.id = any(up.seen)
    )
    select start_id as "id", string_agg(name, '/' order by depth desc) as "path"
      from up
     group by start_id
  `)) as unknown as { id: string; path: string }[];
  return new Map([...rows].map((r) => [r.id, r.path]));
}
