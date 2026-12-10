import { eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "./client.js";
import { projectCodeAliases, projects } from "./schema.js";

/**
 * Cercare un progetto per codice (10 dic 2026): il codice attuale OPPURE uno
 * dei suoi codici vecchi (`project_code_aliases`). Chi cerca per codice passa
 * da qui, così /tasks/WIL2-12 apre ancora la task dopo WIL2 → NEW. La
 * visibilità resta di chi chiama: un alias di un progetto invisibile non
 * rivela nulla più del suo codice attuale.
 */

/** La condizione su `projects`: il progetto ha `code` come codice attuale o come alias. */
export function projectHasCode(code: string): SQL {
  return or(
    eq(projects.code, code),
    sql`exists (select 1 from ${projectCodeAliases} where ${projectCodeAliases.code} = ${code} and ${projectCodeAliases.projectId} = ${projects.id})`,
  )!;
}

/**
 * Il codice attuale di ogni codice di progetto dato (attuale o alias), in UNA
 * query. Un codice che non è di nessun progetto non c'è nella mappa.
 */
export async function currentProjectCodes(db: Pick<Db, "select">, codes: Iterable<string>): Promise<Map<string, string>> {
  const wanted = [...new Set([...codes].map((c) => c.toUpperCase()))];
  const out = new Map<string, string>();
  if (wanted.length === 0) return out;
  const [current, aliased] = await Promise.all([
    db.select({ code: projects.code }).from(projects).where(inArray(projects.code, wanted)),
    db
      .select({ alias: projectCodeAliases.code, code: projects.code })
      .from(projectCodeAliases)
      .innerJoin(projects, eq(projects.id, projectCodeAliases.projectId))
      .where(inArray(projectCodeAliases.code, wanted)),
  ]);
  for (const r of current) out.set(r.code, r.code);
  for (const r of aliased) out.set(r.alias, r.code);
  return out;
}

/**
 * Un codice col prefisso di progetto attuale: «WIL2-12» → «NEW-12», «WIL2-V3»
 * → «NEW-V3», «WIL2» → «NEW». Per i codici salvati col prefisso (rilasci,
 * automazioni), che il cambio di codice riscrive. Maiuscolo; un prefisso che
 * non è un alias lascia il codice com'è.
 */
export async function withCurrentProjectCode(db: Pick<Db, "select">, code: string): Promise<string> {
  const upper = code.trim().toUpperCase();
  const dash = upper.indexOf("-");
  const prefix = dash === -1 ? upper : upper.slice(0, dash);
  if (!/^[A-Z][A-Z0-9]{1,5}$/.test(prefix)) return upper;
  const [hit] = await db
    .select({ code: projects.code })
    .from(projectCodeAliases)
    .innerJoin(projects, eq(projects.id, projectCodeAliases.projectId))
    .where(eq(projectCodeAliases.code, prefix));
  return hit ? hit.code + upper.slice(prefix.length) : upper;
}

type TxLike = Pick<Db, "execute">;

/**
 * Il lock dei codici di progetto, CONDIVISO (l'ordine è nella migrazione
 * 0264): chi blocca righe di releases, automations o closures e poi inserisce
 * un codice col prefisso del progetto lo prende PER PRIMO, all'inizio della
 * transazione, o va in deadlock con un cambio di codice.
 */
export async function holdProjectCodes(tx: TxLike): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('stubwise_project_code'))`);
}

/** Lo stesso lock, ESCLUSIVO: chi cambia un codice, all'inizio della transazione e prima di bloccare il progetto. */
export async function lockProjectCodes(tx: TxLike): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('stubwise_project_code'))`);
}
