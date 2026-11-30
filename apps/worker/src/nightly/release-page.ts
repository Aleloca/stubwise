import { releaseNotesWritten, type Db } from "@stubwise/db";
import type { ExistingPage } from "@stubwise/docs-engine";
import { eq } from "drizzle-orm";

/**
 * Pezzi della nota di rilascio del giro notturno: i link «related» alle pagine
 * dei Docs ({@link buildRelatedLinks} alla scrittura, {@link appendRelatedLinks}
 * a fine fase 4) e la sezione delle aree non documentate. Dai rilasci unici
 * (29 nov 2026) la nota è una riga di `release_notes_written`.
 */

export type RelatedLink = { type: "related"; slug: string; title: string };

/**
 * Risolve gli `affectedSlugs` dell'agente in cross-link "related": tiene solo gli slug
 * che ESISTONO tra le pagine esistenti (scarta quelli inventati), risolve il titolo e
 * deduplica. Formato del campo `links` (jsonb): array `{ type, slug, title }`.
 */
export function buildRelatedLinks(
  affectedSlugs: string[],
  existingPages: ExistingPage[],
): RelatedLink[] {
  const bySlug = new Map(existingPages.map((p) => [p.slug, p.title]));
  const seen = new Set<string>();
  const links: RelatedLink[] = [];
  for (const slug of affectedSlugs) {
    const title = bySlug.get(slug);
    if (title === undefined || seen.has(slug)) continue;
    seen.add(slug);
    links.push({ type: "related", slug, title });
  }
  return links;
}

/**
 * Completa i link «related» di una pagina `releases` con le pagine aggiornate o
 * create dalla fase 4 (la nota notturna si scrive PRIMA delle pagine, quindi al
 * suo inserimento conosce solo gli `affectedSlugs` dell'agente). Unione
 * deduplicata per slug, nell'ordine: link già presenti, poi i nuovi. Un UPDATE
 * solo, e nessuna scrittura se non c'è niente di nuovo o la pagina è sparita.
 * Restituisce quanti link ha aggiunto.
 */
export async function appendRelatedLinks(
  db: Db,
  noteId: string,
  pages: { slug: string; title: string }[],
): Promise<number> {
  // Rilasci unici: la nota è una riga di `release_notes_written`, non più una pagina.
  const [page] = await db
    .select({ links: releaseNotesWritten.links })
    .from(releaseNotesWritten)
    .where(eq(releaseNotesWritten.id, noteId));
  if (!page) return 0;
  const current = Array.isArray(page.links) ? (page.links as RelatedLink[]) : [];
  const seen = new Set(current.map((l) => l.slug));
  const added: RelatedLink[] = [];
  for (const p of pages) {
    if (seen.has(p.slug)) continue;
    seen.add(p.slug);
    added.push({ type: "related", slug: p.slug, title: p.title });
  }
  if (added.length === 0) return 0;
  await db
    .update(releaseNotesWritten)
    .set({ links: [...current, ...added] })
    .where(eq(releaseNotesWritten.id, noteId));
  return added.length;
}

/** Sezione markdown DETERMINISTICA appesa alla entry quando ci sono aree nuove/troncate. */
export function newAreasSection(newAreas: string[], truncated: number): string {
  if (newAreas.length === 0 && truncated === 0) return "";
  const lines: string[] = ["", "## Aree nuove non documentate"];
  if (newAreas.length > 0) {
    lines.push("");
    for (const area of newAreas) lines.push(`- ${area}`);
  }
  if (truncated > 0) {
    lines.push(
      "",
      `_${truncated} pagina/e impattata/e oltre il tetto non sono state rigenerate in questo ciclo._`,
    );
  }
  if (newAreas.length > 0) {
    lines.push("", "_Valuta una rigenerazione completa per coprirle._");
  }
  return lines.join("\n");
}
