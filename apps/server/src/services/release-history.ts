import { releaseNotesWritten, releases, repositories, type Db } from "@stubwise/db";
import type { ReleaseHistoryNote, ReleaseHistoryRow, ReleaseNote, ReleaseNoteLink } from "@stubwise/shared";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { projectPermissionsFor } from "../auth/access.js";
import type { SessionUser } from "../auth/session.js";
import { ReleaseError } from "./releases.js";

/**
 * LE NOTE DEI RILASCI (rilasci unici, 29 nov 2026,
 * `docs/plans/2026-11-29-rilasci-unici-design.md` §3 e §6). La nota di un
 * rilascio esce col rilascio (`getRelease`); lo STORICO — le note del giro
 * notturno di prima, copiate dalla 0251 — si legge qui, per progetto e per
 * data. Sola lettura, nessuna rotta scrive o cancella una nota.
 *
 * Nascosto = inesistente: un progetto che chi guarda non vede risponde 404,
 * e l'elenco filtra nella WHERE sul progetto (permissions.md).
 */

type Viewer = Pick<SessionUser, "id" | "instancePermissions">;
const notFound = () => new ReleaseError(404, "not_found", "Not found");

export const HISTORY_PAGE = 50;
const EXCERPT_CHARS = 220;

/** I link della nota come li scrive il giro (`[{type,slug,title}]`); il resto si scarta. */
export function noteLinksOf(raw: unknown): ReleaseNoteLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((l) => {
    if (typeof l !== "object" || l === null) return [];
    const { slug, title } = l as { slug?: unknown; title?: unknown };
    return typeof slug === "string" && typeof title === "string" ? [{ slug, title }] : [];
  });
}

/** Le prime righe del testo, senza la sintassi del markdown. */
export function excerptOf(body: string): string {
  const plain = body
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[-*>]\s+/gm, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > EXCERPT_CHARS ? `${plain.slice(0, EXCERPT_CHARS - 1).trimEnd()}…` : plain;
}

type NoteRecord = typeof releaseNotesWritten.$inferSelect;

function noteOf(row: NoteRecord): ReleaseNote {
  return { id: row.id, title: row.title, body: row.body, significant: row.significant, links: noteLinksOf(row.links), writtenAt: row.writtenAt.toISOString() };
}

/** La nota di un rilascio (chi chiama ha già deciso che chi guarda vede il progetto). */
export async function releaseNoteOf(db: Db, releaseId: string): Promise<ReleaseNote | null> {
  const [row] = await db.select().from(releaseNotesWritten).where(eq(releaseNotesWritten.releaseId, releaseId));
  return row ? noteOf(row) : null;
}

/**
 * Lo storico delle note di un progetto, dalla più recente. `q` cerca nel
 * testo (full-text), `before` è il cursore (la data dell'ultima riga vista).
 */
export async function listReleaseHistory(
  db: Db,
  viewer: Viewer,
  projectId: string,
  opts: { q?: string; repositoryId?: string; significant?: boolean; before?: string } = {},
): Promise<{ items: ReleaseHistoryRow[]; next: string | null }> {
  if ((await projectPermissionsFor(db, viewer, projectId)) === null) throw notFound();
  const q = opts.q?.trim() ?? "";
  const rows = await db
    .select({ note: releaseNotesWritten, repositoryName: repositories.name })
    .from(releaseNotesWritten)
    .innerJoin(repositories, eq(repositories.id, releaseNotesWritten.repositoryId))
    .where(
      and(
        // Il progetto ATTUALE del repository (decisione del 29 nov 2026): una
        // nota segue il suo repository quando si sposta, come la chat.
        eq(repositories.projectId, projectId),
        // Lo storico: le note di prima. Quella di un rilascio sta nel rilascio.
        isNull(releaseNotesWritten.releaseId),
        opts.repositoryId ? eq(releaseNotesWritten.repositoryId, opts.repositoryId) : undefined,
        opts.significant === true ? eq(releaseNotesWritten.significant, true) : undefined,
        cursorWhere(opts.before),
        q.length > 0 ? sql`${releaseNotesWritten.searchTsv} @@ websearch_to_tsquery('english', ${q})` : undefined,
      ),
    )
    .orderBy(desc(releaseNotesWritten.writtenAt), desc(releaseNotesWritten.id))
    .limit(HISTORY_PAGE + 1);
  const page = rows.slice(0, HISTORY_PAGE);
  return {
    items: page.map(({ note, repositoryName }) => ({
      id: note.id,
      repositoryId: note.repositoryId,
      repositoryName,
      title: note.title,
      significant: note.significant,
      writtenAt: note.writtenAt.toISOString(),
      excerpt: excerptOf(note.body),
    })),
    next: rows.length > HISTORY_PAGE ? `${page.at(-1)!.note.writtenAt.toISOString()}|${page.at(-1)!.note.id}` : null,
  };
}

/**
 * Il cursore dello storico: `<data ISO>|<id>` (l'ordine è data e id
 * decrescenti, e più note possono avere la stessa data, revisione). Una data
 * sola, senza id, vale «prima di quella data». Un cursore illeggibile non
 * filtra niente.
 */
function cursorWhere(before: string | undefined) {
  if (!before) return undefined;
  const [iso, id] = before.split("|");
  const at = new Date(iso ?? "");
  if (Number.isNaN(at.getTime())) return undefined;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return lt(releaseNotesWritten.writtenAt, at);
  return or(lt(releaseNotesWritten.writtenAt, at), and(eq(releaseNotesWritten.writtenAt, at), lt(releaseNotesWritten.id, id)));
}

/** Una nota intera (dello storico o di un rilascio), per id; 404 se chi guarda non ne vede il progetto. */
export async function getReleaseHistoryNote(db: Db, viewer: Viewer, id: string): Promise<ReleaseHistoryNote> {
  const [row] = await db
    .select({ note: releaseNotesWritten, repositoryName: repositories.name, releaseCode: releases.code, projectId: repositories.projectId })
    .from(releaseNotesWritten)
    .innerJoin(repositories, eq(repositories.id, releaseNotesWritten.repositoryId))
    .leftJoin(releases, eq(releases.id, releaseNotesWritten.releaseId))
    .where(eq(releaseNotesWritten.id, id));
  // Il progetto ATTUALE del repository; un repository staccato non ha una sezione Rilasci.
  const projectId = row?.projectId ?? null;
  if (!row || projectId === null || (await projectPermissionsFor(db, viewer, projectId)) === null) throw notFound();
  return {
    ...noteOf(row.note),
    projectId,
    repositoryId: row.note.repositoryId,
    repositoryName: row.repositoryName,
    fromSha: row.note.fromSha,
    toSha: row.note.toSha,
    releaseCode: row.releaseCode ?? null,
  };
}
