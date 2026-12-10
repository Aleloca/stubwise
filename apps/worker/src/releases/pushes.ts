import { appUrl } from "@stubwise/shared";
import { nightlyItems, projects, releaseCiRuns, releaseCodeSeqs, releaseNotesWritten, releasePushes, releases, repositories, holdProjectCodes, type Db } from "@stubwise/db";
import { changesUrl } from "@stubwise/git";
import { publishNotification } from "@stubwise/notifications";
import { and, asc, desc, eq, exists, gt, isNull, lte, or, sql } from "drizzle-orm";

/**
 * RILASCI UNICI (29 nov 2026, `docs/plans/2026-11-29-rilasci-unici-design.md`
 * §2): un push sul ramo di rilascio diventa un RILASCIO, come il merge di una
 * PR. Il webhook registra il push (`release_pushes`); questo giro lo
 * trasforma, dopo la grazia:
 *
 * - **assorbito** se `after_sha` è il commit di un rilascio del repository:
 *   è il push del merge di una PR, e il rilascio è quello della PR;
 * - **estende** il rilascio da push aperto, se c'è: i push ravvicinati fanno
 *   UN rilascio (pausa {@link RELEASE_GROUP_QUIET_MS}, tetto
 *   {@link RELEASE_GROUP_MAX_MS}). Mai uno su cui qualcuno ha già agito
 *   (visto in produzione, task di correzione, nota scritta), mai con un force
 *   push. Estendere sposta la testa (`merge_sha`) e azzera ciò che il poller
 *   deriva da lei: le run e i loro avvisi;
 * - altrimenti un rilascio **nuovo** (`<PRJ>-V<n>`, `release.merged` una
 *   volta), che parte dalla testa del precedente (`from_sha`): i rilasci
 *   consecutivi piastrellano la storia del ramo.
 *
 * `pr_url` resta un URL anche qui (il confronto sul provider): il server del
 * rollback lo valida. Stubwise LEGGE: nessun deploy.
 */
export const RELEASE_PUSH_GRACE_MS = 2 * 60_000;
export const RELEASE_GROUP_QUIET_MS = 60 * 60_000;
export const RELEASE_GROUP_MAX_MS = 4 * 60 * 60_000;
const BATCH = 200;
const ZERO = /^0+$/;

export interface ReleasePushDeps {
  db: Db;
  publicUrl: string | null;
  now?: () => Date;
  log?: (msg: string) => void;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type PushRow = typeof releasePushes.$inferSelect;

/** Un giro; ritorna quanti push ha trattato. Un push che fallisce si lascia `pending` per il giro dopo. */
export async function processReleasePushes(deps: ReleasePushDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const log = deps.log ?? (() => {});
  const due = await deps.db
    .select()
    .from(releasePushes)
    .where(and(eq(releasePushes.state, "pending"), lte(releasePushes.receivedAt, new Date(now.getTime() - RELEASE_PUSH_GRACE_MS))))
    .orderBy(asc(releasePushes.receivedAt))
    .limit(BATCH);
  let done = 0;
  // In ordine d'arrivo: per uno stesso repository l'ordine dei push è l'ordine del ramo.
  for (const row of due) {
    try {
      await deps.db.transaction((tx) => handlePush(tx, row, deps));
      done++;
    } catch (err) {
      log(`[stubwise-worker] releases: push ${row.afterSha.slice(0, 12)} non trattato: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return done;
}

async function handlePush(tx: Tx, row: PushRow, deps: ReleasePushDeps): Promise<void> {
  // PER PRIMO il lock dei codici di progetto, condiviso: sotto si bloccano
  // righe di `releases` (il force push chiude il gruppo aperto) e POI se ne
  // inserisce una; preso dopo, andrebbe in deadlock con un cambio di codice
  // (ordine dei lock nella migrazione 0264).
  await holdProjectCodes(tx as unknown as Db);
  // Un push alla volta per repository: estendere e creare leggono «il rilascio aperto».
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`release-push:${row.repositoryId}`}))`);
  const [fresh] = await tx.select({ state: releasePushes.state }).from(releasePushes).where(eq(releasePushes.id, row.id)).for("update");
  if (fresh?.state !== "pending") return;

  const [repo] = await tx
    .select({ projectId: projects.id, projectCode: projects.code, provider: repositories.provider, repoUrl: repositories.repoUrl })
    .from(repositories)
    .innerJoin(projects, eq(projects.id, repositories.projectId))
    .where(eq(repositories.id, row.repositoryId));
  // Staccato da ogni progetto: niente sezione Rilasci, niente rilascio.
  if (!repo) return settle(tx, row.id, "absorbed", null);

  // Il push del merge di una PR (o un push già visto): il rilascio c'è già.
  const [known] = await tx
    .select({ id: releases.id })
    .from(releases)
    .where(
      and(
        eq(releases.repositoryId, row.repositoryId),
        or(sql`starts_with(${releases.mergeSha}, ${row.afterSha})`, sql`starts_with(${row.afterSha}, ${releases.mergeSha})`),
      ),
    )
    .limit(1);
  if (known) return settle(tx, row.id, "absorbed", known.id);

  const open = row.forced ? null : await openReleaseAt(tx, row.repositoryId, row.receivedAt);
  if (row.forced) {
    // Un force push chiude il gruppo aperto: la storia di prima resta nel suo rilascio.
    await tx
      .update(releases)
      .set({ openUntil: row.receivedAt })
      .where(and(eq(releases.repositoryId, row.repositoryId), eq(releases.origin, "push"), gt(releases.openUntil, row.receivedAt)));
  }

  if (open) {
    await tx.delete(releaseCiRuns).where(eq(releaseCiRuns.releaseId, open.id));
    await tx
      .update(releases)
      .set({
        mergeSha: row.afterSha,
        mergedAt: row.receivedAt,
        openUntil: new Date(row.receivedAt.getTime() + RELEASE_GROUP_QUIET_MS),
        prUrl: changesLink(repo, open.fromSha, row.afterSha),
        mergedGitName: row.pusherGitName ?? open.mergedGitName,
        // Ciò che il poller deriva dalla testa riparte da zero: la CI che conta è quella nuova.
        runsSettledAt: null,
        ciUnreadableAt: null,
        failedNotifiedAt: null,
        succeededNotifiedAt: null,
        lastPolledAt: null,
      })
      .where(eq(releases.id, open.id));
    await settle(tx, row.id, "released", open.id);
    await retitle(tx, open.id, row);
    return;
  }

  const [previous] = await tx
    .select({ mergeSha: releases.mergeSha })
    .from(releases)
    .where(eq(releases.repositoryId, row.repositoryId))
    .orderBy(desc(releases.mergedAt), desc(releases.createdAt))
    .limit(1);
  const fromSha = previous?.mergeSha ?? (ZERO.test(row.beforeSha) ? null : row.beforeSha);
  const seq = await nextSeq(tx, repo.projectId);
  const code = `${repo.projectCode}-V${seq}`;
  const title = titleOf(row.headSubject, row.commitCount);
  const [created] = await tx
    .insert(releases)
    .values({
      code,
      seq,
      projectId: repo.projectId,
      repositoryId: row.repositoryId,
      prNumber: null,
      prUrl: changesLink(repo, fromSha, row.afterSha),
      title,
      mergeSha: row.afterSha,
      mergedAt: row.receivedAt,
      mergedBy: null,
      mergedGitName: row.pusherGitName,
      viaStubwise: false,
      origin: "push",
      fromSha,
      openUntil: new Date(row.receivedAt.getTime() + RELEASE_GROUP_QUIET_MS),
      groupStartedAt: row.receivedAt,
      rewritten: row.forced,
    })
    .returning({ id: releases.id, code: releases.code });
  await settle(tx, row.id, "released", created!.id);
  // Il codice COME È NATO: il trigger mette il prefisso attuale anche se il
  // codice letto sopra era quello di prima di un cambio.
  const releaseCode = created!.code;
  const projectCode = releaseCode.slice(0, releaseCode.lastIndexOf("-"));
  // `release.merged`, UNA volta per rilascio (alla nascita; le estensioni non avvisano).
  const base = (deps.publicUrl ?? "").replace(/\/+$/, "");
  await publishNotification(
    tx as unknown as Db,
    {
      kind: "release.merged",
      projectId: repo.projectId,
      releaseId: created!.id,
      releaseCode,
      title,
      url: appUrl(base, { to: "release", projectCode, releaseCode }),
    },
    { projectId: repo.projectId },
  );
}

/**
 * Il rilascio da push aperto del repository al momento del push: il gruppo
 * non è in pausa da più di 60′ né più vecchio di 4 h, e nessuno ci ha ancora
 * agito sopra (produzione, correzione, nota).
 */
async function openReleaseAt(tx: Tx, repositoryId: string, at: Date) {
  const [row] = await tx
    .select({ id: releases.id, fromSha: releases.fromSha, mergedGitName: releases.mergedGitName })
    .from(releases)
    .where(
      and(
        eq(releases.repositoryId, repositoryId),
        eq(releases.origin, "push"),
        gt(releases.openUntil, at),
        gt(releases.groupStartedAt, new Date(at.getTime() - RELEASE_GROUP_MAX_MS)),
        isNull(releases.seenInProductionAt),
        isNull(releases.fixTicketId),
        sql`not ${exists(tx.select({ one: sql`1` }).from(releaseNotesWritten).where(eq(releaseNotesWritten.releaseId, releases.id)))}`,
        // Nemmeno uno la cui nota è già in coda (revisione): la nota copre la foto presa all'accodamento.
        sql`not exists (select 1 from ${nightlyItems} where ${nightlyItems.repositoryId} = ${releases.repositoryId} and ${nightlyItems.phase} = 'release' and ${nightlyItems.status} = 'pending' and ${nightlyItems.payload} -> 'releases' @> jsonb_build_array(jsonb_build_object('id', ${releases.id}::text)))`,
      ),
    )
    .orderBy(desc(releases.createdAt))
    .limit(1)
    .for("update");
  return row ?? null;
}

async function settle(tx: Tx, pushId: string, state: "absorbed" | "released", releaseId: string | null): Promise<void> {
  await tx.update(releasePushes).set({ state, releaseId }).where(eq(releasePushes.id, pushId));
}

/** Il titolo provvisorio (lo sostituisce quello della nota): l'oggetto della testa, e quanti commit in più. */
function titleOf(subject: string | null, commits: number): string {
  const head = subject?.trim() || "Direct push";
  return commits > 1 ? `${head} (+${commits - 1} commits)` : head;
}

async function retitle(tx: Tx, releaseId: string, row: PushRow): Promise<void> {
  const [sum] = await tx
    .select({ n: sql<number>`coalesce(sum(${releasePushes.commitCount}), 0)::int` })
    .from(releasePushes)
    .where(eq(releasePushes.releaseId, releaseId));
  await tx.update(releases).set({ title: titleOf(row.headSubject, sum?.n ?? row.commitCount) }).where(eq(releases.id, releaseId));
}

function changesLink(repo: { provider: "github" | "bitbucket"; repoUrl: string }, from: string | null, to: string): string {
  try {
    return changesUrl(repo.provider, repo.repoUrl, from, to);
  } catch {
    // Un URL del repository che non si scompone: resta un link valido, il repository.
    return repo.repoUrl;
  }
}

/** La sequenza dei codici del progetto, la stessa di `recordRelease` (server): un codice non torna mai. */
async function nextSeq(tx: Tx, projectId: string): Promise<number> {
  const [row] = await tx
    .insert(releaseCodeSeqs)
    .values({ projectId, next: 2 })
    .onConflictDoUpdate({ target: releaseCodeSeqs.projectId, set: { next: sql`${releaseCodeSeqs.next} + 1` } })
    .returning({ next: releaseCodeSeqs.next });
  return row!.next - 1;
}
