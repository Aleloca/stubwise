import { appUrl } from "@stubwise/shared";
import { comments, prReleaseNotes, prReviews, projects, releaseCiRuns, releaseCodeSeqs, releaseNotesWritten, releasePushes, releases, repositories, servers, ticketRepositories, tickets, withCurrentProjectCode, holdProjectCodes, type Db } from "@stubwise/db";
import { aiBudgetState, createTicket, productionForStatus, publishNotification, releaseProductionOf } from "@stubwise/notifications";
import {
  countedReleaseRuns,
  releaseStatusOf,
  sameCommit,
  type ProjectPermission,
  type ReleaseDetail,
  type ReleaseFixResult,
  type ReleasePipeline,
  type ReleaseRow,
  type ReleaseNoteSearchResult,
  type ReleaseSearchResult,
  type ReleaseStatus,
} from "@stubwise/shared";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { inProjectsStrict, isAllProjects, projectPermissionsFor, visibleProjectIds } from "../auth/access.js";
import type { SessionUser } from "../auth/session.js";
import { startRun } from "./jobs.js";
import { releaseNoteOf } from "./release-history.js";

/**
 * IL RILASCIO NASCE DAL MERGE (area 8, F1, S3). Un rilascio = un merge di una
 * PR sul ramo di rilascio del repository (`release_branch`, null = il ramo di
 * default), da Stubwise o da fuori (S-3 = a *(M)*). Lo creano DUE strade che
 * possono arrivare in qualunque ordine:
 *
 * - il merge da Stubwise (`releasePullRequest`), che sa chi l'ha fatto
 *   (`merged_by`, `via_stubwise`);
 * - il webhook `merged` del provider (anche per il merge da Stubwise, che lo
 *   fa scattare), che sa il ramo di destinazione e il nome git di chi ha
 *   mergiato.
 *
 * Una funzione sola per entrambe, IDEMPOTENTE: una PR si mergia una volta sola
 * (`(repository_id, pr_number)` unico; senza numero, `(repository_id,
 * merge_sha)`), e sul conflitto non si duplica ma si UNISCONO i fatti —
 * `via_stubwise` vero se una delle due lo sa, la persona se nota, il nome git
 * se arriva. Il codice `<PRJ>-V<n>` si prende da `release_code_seqs` solo per
 * un rilascio nuovo (un numero consumato da una corsa persa non torna: come
 * le automazioni, un codice non si riusa). Le note della PR si fermano qui.
 */

export interface RecordReleaseInput {
  repositoryId: string;
  /** Il ramo su cui è stata mergiata la PR: se non è quello di rilascio, non è un rilascio. */
  targetBranch: string;
  prNumber: number | null;
  prUrl: string;
  title: string;
  mergeSha: string;
  mergedAt: Date;
  mergedBy: string | null;
  mergedGitName: string | null;
  viaStubwise: boolean;
  /** Area 8, F2: la radice pubblica dell'istanza, per il link della card `release.merged` (assente = senza link). */
  publicUrl?: string | null;
}

export type RecordReleaseResult = { recorded: true; releaseId: string; code: string; created: boolean } | { recorded: false; reason: "not_release_branch" | "repository_gone" };

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function nextSeq(tx: Tx, projectId: string): Promise<number> {
  const [row] = await tx
    .insert(releaseCodeSeqs)
    .values({ projectId, next: 2 })
    .onConflictDoUpdate({ target: releaseCodeSeqs.projectId, set: { next: sql`${releaseCodeSeqs.next} + 1` } })
    .returning({ next: releaseCodeSeqs.next });
  return row!.next - 1;
}

export async function recordRelease(db: Db, input: RecordReleaseInput): Promise<RecordReleaseResult> {
  return db.transaction(async (tx) => {
    // PER PRIMO il lock dei codici di progetto, condiviso (ordine nella
    // migrazione 0264): qui si inserisce un rilascio e si aggiornano righe di
    // `releases`.
    await holdProjectCodes(tx as unknown as Db);
    // Rilasci unici (revisione): lo STESSO lock del worker che trasforma i
    // push in rilasci (`releases/pushes.ts`): il merge e il push dello stesso
    // commit non si incrociano mai fra il controllo e l'insert.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`release-push:${input.repositoryId}`}))`);
    const [repo] = await tx
      .select({ projectId: projects.id, defaultBranch: repositories.defaultBranch, releaseBranch: repositories.releaseBranch, projectCode: projects.code })
      .from(repositories)
      .innerJoin(projects, eq(projects.id, repositories.projectId))
      .where(eq(repositories.id, input.repositoryId));
    if (!repo) return { recorded: false, reason: "repository_gone" } as const;
    if (input.targetBranch !== (repo.releaseBranch ?? repo.defaultBranch)) return { recorded: false, reason: "not_release_branch" } as const;

    // Già c'è (l'altra strada è arrivata prima): si uniscono i fatti, non si duplica.
    const existing = await findExisting(tx, input);
    if (existing) {
      await mergeFacts(tx, existing.id, input);
      return { recorded: true, releaseId: existing.id, code: existing.code, created: false } as const;
    }
    // Rilasci unici: il push dello stesso merge è già diventato un rilascio
    // (il webhook `merged` è arrivato oltre la grazia). Quel rilascio È la PR:
    // lo si CONVERTE, tenendo codice, run e nota.
    const pushed = await findPushRelease(tx, input);
    if (pushed) {
      await convertPushRelease(tx, pushed.id, input);
      return { recorded: true, releaseId: pushed.id, code: pushed.code, created: false } as const;
    }

    const [notes] = input.prNumber !== null
      ? await tx.select({ body: prReleaseNotes.body }).from(prReleaseNotes).where(and(eq(prReleaseNotes.repositoryId, input.repositoryId), eq(prReleaseNotes.prNumber, input.prNumber)))
      : [];
    const seq = await nextSeq(tx, repo.projectId);
    const code = `${repo.projectCode}-V${seq}`;
    // Rilasci unici: la nota copre `from_sha..merge_sha`; da qui in avanti i
    // rilasci consecutivi del repository piastrellano la storia del ramo.
    const [previous] = await tx
      .select({ mergeSha: releases.mergeSha })
      .from(releases)
      .where(eq(releases.repositoryId, input.repositoryId))
      .orderBy(desc(releases.mergedAt), desc(releases.createdAt))
      .limit(1);
    const [row] = await tx
      .insert(releases)
      .values({
        code,
        seq,
        projectId: repo.projectId,
        repositoryId: input.repositoryId,
        prNumber: input.prNumber,
        prUrl: input.prUrl,
        title: input.title,
        mergeSha: input.mergeSha,
        mergedAt: input.mergedAt,
        mergedBy: input.mergedBy,
        mergedGitName: input.mergedGitName,
        viaStubwise: input.viaStubwise,
        releaseNotes: notes?.body?.trim() ? notes.body : null,
        fromSha: previous?.mergeSha ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: releases.id, code: releases.code });
    if (row) {
      // Rilasci unici: una PR mergiata chiude il raggruppamento dei push
      // aperto sullo stesso repository (i push di prima restano il loro rilascio).
      await tx
        .update(releases)
        .set({ openUntil: sql`now()` })
        .where(and(eq(releases.repositoryId, input.repositoryId), eq(releases.origin, "push"), sql`${releases.openUntil} > now()`));
      // Area 8, F2 (S4): `release.merged`, UNA volta per rilascio — solo per uno
      // NUOVO, nella stessa transazione (le riconsegne e il merge da Stubwise
      // della stessa PR trovano quello esistente e non avvisano di nuovo).
      // `publishNotification` gira in un savepoint e non lancia mai.
      const base = (input.publicUrl ?? "").replace(/\/+$/, "");
      await publishNotification(
        tx,
        {
          kind: "release.merged",
          projectId: repo.projectId,
          releaseId: row.id,
          releaseCode: row.code,
          title: input.title,
          // Senza radice pubblica il link resta RELATIVO: l'app lo apre lo stesso (94, `app-links`).
          url: appUrl(base, { to: "release", projectCode: row.code.slice(0, row.code.lastIndexOf("-")), releaseCode: row.code }),
        },
        { projectId: repo.projectId },
      );
      // Il codice COME È NATO (il trigger mette il prefisso attuale, anche dopo un cambio di codice).
      return { recorded: true, releaseId: row.id, code: row.code, created: true } as const;
    }
    // Una corsa persa fra il controllo e l'insert: l'altra strada l'ha creato, si uniscono i fatti.
    const raced = await findExisting(tx, input);
    if (!raced) throw new Error("release conflict without a row");
    await mergeFacts(tx, raced.id, input);
    return { recorded: true, releaseId: raced.id, code: raced.code, created: false } as const;
  });
}

/** Unisce ai fatti del rilascio quelli che questa strada conosce (mai li toglie). */
async function mergeFacts(tx: Tx, releaseId: string, input: RecordReleaseInput): Promise<void> {
  await tx
    .update(releases)
    .set({
      viaStubwise: sql`${releases.viaStubwise} OR ${input.viaStubwise}`,
      ...(input.mergedBy ? { mergedBy: sql`coalesce(${releases.mergedBy}, ${input.mergedBy}::uuid)` } : {}),
      ...(input.mergedGitName ? { mergedGitName: sql`coalesce(${releases.mergedGitName}, ${input.mergedGitName})` } : {}),
    })
    .where(eq(releases.id, releaseId));
}

/**
 * Il rilascio da push dello stesso commit (rilasci unici): lo sha si confronta
 * per prefisso nei due versi, come `sameCommit`, perché una strada può dare lo
 * sha abbreviato. Solo `origin = 'push'`: una PR non si converte in un'altra.
 */
async function findPushRelease(tx: Tx, input: RecordReleaseInput): Promise<{ id: string; code: string } | null> {
  const [row] = await tx
    .select({ id: releases.id, code: releases.code })
    .from(releases)
    .where(
      and(
        eq(releases.repositoryId, input.repositoryId),
        eq(releases.origin, "push"),
        or(
          sql`starts_with(${releases.mergeSha}, ${input.mergeSha})`,
          sql`starts_with(${input.mergeSha}, ${releases.mergeSha})`,
          // Il push del merge può stare DENTRO il gruppo, con la testa già
          // avanzata oltre (revisione): conta ogni push del rilascio.
          sql`exists (select 1 from ${releasePushes} where ${releasePushes.releaseId} = ${releases.id} and (starts_with(${releasePushes.afterSha}, ${input.mergeSha}) or starts_with(${input.mergeSha}, ${releasePushes.afterSha})))`,
        ),
      ),
    )
    .limit(1)
    .for("update");
  return row ?? null;
}

/** Il rilascio da push diventa quello della PR: i dati della PR, il raggruppamento chiuso, i fatti uniti. */
async function convertPushRelease(tx: Tx, releaseId: string, input: RecordReleaseInput): Promise<void> {
  await tx
    .update(releases)
    .set({ origin: "pr", prNumber: input.prNumber, prUrl: input.prUrl, title: input.title, openUntil: null })
    .where(eq(releases.id, releaseId));
  await mergeFacts(tx, releaseId, input);
}

async function findExisting(tx: Tx, input: RecordReleaseInput): Promise<{ id: string; code: string } | null> {
  const where =
    input.prNumber !== null
      ? and(eq(releases.repositoryId, input.repositoryId), eq(releases.prNumber, input.prNumber))
      : and(eq(releases.repositoryId, input.repositoryId), eq(releases.mergeSha, input.mergeSha));
  const [row] = await tx.select({ id: releases.id, code: releases.code }).from(releases).where(where).for("update");
  return row ?? null;
}

// --- le letture (S5) ---------------------------------------------------------------------

/**
 * LE LETTURE DEI RILASCI (area 8, F1, S5). Nascosto = inesistente: un
 * rilascio di un progetto che chi guarda non vede risponde come uno che non
 * esiste (404). Lo stato si DERIVA a ogni lettura (`releaseStatusOf`) dalle
 * run salvate e dalla produzione (`releaseProductionOf`, la stessa lettura del
 * worker), mai da una colonna.
 */

type Viewer = Pick<SessionUser, "id" | "instancePermissions">;
type ReleaseRecord = typeof releases.$inferSelect;

export class ReleaseError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const notFound = () => new ReleaseError(404, "not_found", "Not found");

async function sees(db: Db, viewer: Viewer, projectId: string): Promise<boolean> {
  return (await projectPermissionsFor(db, viewer, projectId)) !== null;
}

type RunRow = typeof releaseCiRuns.$inferSelect;
const runLike = (r: RunRow) => ({ name: r.name, status: r.status, startedAt: (r.startedAt ?? r.updatedAt).toISOString(), endedAt: r.endedAt?.toISOString() ?? null, group: r.runGroup, row: r });

/** Le righe delle run che contano per lo stato (`countedReleaseRuns`), nello stesso ordine. */
function countedRunRows(runs: readonly RunRow[], pipeline: unknown): RunRow[] {
  return countedReleaseRuns(runs.map(runLike), pipeline as ReleasePipeline).map((x) => x.row);
}

/** Lo stato derivato di un rilascio, dalle righe e dalla produzione di adesso. */
async function statusOf(
  db: Db,
  release: ReleaseRecord,
  repo: { ciProvider: string | null; releasePipeline: unknown },
  runs: (typeof releaseCiRuns.$inferSelect)[],
  now: Date,
  /** Già letta (le letture in blocco, una per repository); assente = si legge qui. */
  known?: Awaited<ReturnType<typeof releaseProductionOf>>,
): Promise<ReleaseStatus> {
  const production = known ?? (await releaseProductionOf(db, release.projectId, release.repositoryId));
  const seen = release.seenInProductionAt ?? (production.services.some((s) => sameCommit(s.commitSha, release.mergeSha)) ? now : null);
  return releaseStatusOf({
    // Una CI che il poller non è riuscito a leggere (e di cui non c'è nessuna
    // run letta prima) è «non leggibile»: mai indovinare «in corso» o «non in
    // produzione» (review F1; la stessa regola del worker).
    runs:
      repo.ciProvider === null
        ? []
        : runs.length === 0 && release.ciUnreadableAt !== null
          ? "unknown"
          : runs.map(runLike),
    mergedAt: release.mergedAt.toISOString(),
    mergeSha: release.mergeSha,
    seenInProductionAt: seen?.toISOString() ?? null,
    now: now.toISOString(),
    pipeline: repo.ciProvider === null ? null : (repo.releasePipeline as ReleasePipeline),
    production: productionForStatus(production),
  });
}

/** I fatti di chi guarda in un progetto, letti una volta: permessi e budget. */
interface ViewerScope {
  perms: ReadonlySet<string> | null;
  /**
   * Il budget del mese finito FERMA chi guarda: solo senza `plans.approve` nel
   * progetto (D-7.1; review del lotto 4, I-1). Chi lo scavalca avvia lo stesso.
   */
  budgetExhausted: boolean;
}
async function scopeOf(db: Db, viewer: Viewer, projectId: string): Promise<ViewerScope> {
  const perms = await projectPermissionsFor(db, viewer, projectId);
  return { perms, budgetExhausted: !(perms?.has("plans.approve") ?? false) && (await aiBudgetState(db)).exhausted };
}

/** C'è la nota del rilascio, e se è significativa (l'elenco unico la filtra con «Significant only»). */
async function noteFlagsOf(db: Db, releaseId: string): Promise<{ hasNote: boolean; noteSignificant: boolean | null }> {
  const [note] = await db.select({ significant: releaseNotesWritten.significant }).from(releaseNotesWritten).where(eq(releaseNotesWritten.releaseId, releaseId)).limit(1);
  return { hasNote: note !== undefined, noteSignificant: note?.significant ?? null };
}

/** `owner/repo` da un indirizzo https del provider. */
const fullNameOf = (url: string) => url.replace(/\.git$/, "").replace(/\/+$/, "").split("/").slice(-2).join("/");

async function rowOf(
  db: Db,
  viewer: Viewer,
  release: ReleaseRecord,
  now: Date,
  scope: ViewerScope,
  /** Già lette per tutto l'elenco (una query sola); assenti = si leggono qui. */
  noteFlags?: { hasNote: boolean; noteSignificant: boolean | null },
): Promise<{ row: ReleaseRow; runs: (typeof releaseCiRuns.$inferSelect)[] }> {
  const [repo] = await db.select({ name: repositories.name, repoUrl: repositories.repoUrl, ciProvider: repositories.ciProvider, releasePipeline: repositories.releasePipeline }).from(repositories).where(eq(repositories.id, release.repositoryId));
  const runs = await db.select().from(releaseCiRuns).where(eq(releaseCiRuns.releaseId, release.id)).orderBy(releaseCiRuns.name);
  const status = await statusOf(db, release, repo ?? { ciProvider: null, releasePipeline: null }, runs, now);
  let fixTask: ReleaseRow["fixTask"] = null;
  let fixOpen = false;
  if (release.fixTicketId) {
    const [tk] = await db
      .select({ id: tickets.id, number: tickets.number, title: tickets.title, closedAt: tickets.closedAt, projectId: tickets.projectId, code: projects.code })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(eq(tickets.id, release.fixTicketId));
    fixOpen = !!tk && tk.closedAt === null;
    if (tk && (await sees(db, viewer, tk.projectId))) fixTask = { id: tk.id, code: `${tk.code}-${tk.number}`, title: tk.title, open: fixOpen };
  }
  const fix = status.kind === "failed" && !fixOpen && scope.perms?.has("tickets.create") === true;
  return {
    runs,
    row: {
      id: release.id,
      code: release.code,
      projectId: release.projectId,
      repositoryId: release.repositoryId,
      repositoryName: repo?.name ?? "",
      ...(repo ? { repositoryFullName: fullNameOf(repo.repoUrl) } : {}),
      prNumber: release.prNumber,
      prUrl: release.prUrl,
      title: release.title,
      mergeSha: release.mergeSha,
      mergedAt: release.mergedAt.toISOString(),
      mergedById: release.mergedBy,
      mergedGitName: release.mergedGitName,
      viaStubwise: release.viaStubwise,
      status,
      fixTask,
      permissions: { fix, startFix: fix && scope.perms?.has("runs.start") === true && !scope.budgetExhausted },
      waitsOnViewer: status.kind === "failed" && !fixOpen && release.mergedBy === viewer.id,
      origin: release.origin,
      fromSha: release.fromSha,
      rewritten: release.rewritten,
      open: release.openUntil !== null && release.openUntil.getTime() > now.getTime(),
      ...(noteFlags ?? (await noteFlagsOf(db, release.id))),
    },
  };
}

/** I rilasci di un progetto, dal più recente; 404 se chi guarda non lo vede. */
export async function listProjectReleases(db: Db, viewer: Viewer, projectId: string, now = new Date()): Promise<ReleaseRow[]> {
  const scope = await scopeOf(db, viewer, projectId);
  if (!scope.perms) throw notFound();
  const records = await db.select().from(releases).where(eq(releases.projectId, projectId)).orderBy(desc(releases.mergedAt)).limit(100);
  // Le note di tutto l'elenco in UNA query (revisione della #169), non una per riga.
  const notes = records.length === 0 ? [] : await db.select({ releaseId: releaseNotesWritten.releaseId, significant: releaseNotesWritten.significant }).from(releaseNotesWritten).where(inArray(releaseNotesWritten.releaseId, records.map((r) => r.id)));
  const significantOf = new Map(notes.map((n) => [n.releaseId, n.significant]));
  const out: ReleaseRow[] = [];
  for (const r of records) {
    const flags = { hasNote: significantOf.has(r.id), noteSignificant: significantOf.get(r.id) ?? null };
    out.push((await rowOf(db, viewer, r, now, scope, flags)).row);
  }
  return out;
}

/** I risultati della ricerca ⌘K al più (il palette ne mostra pochi). */
export const SEARCH_LIMIT = 20;
/** Da 2 caratteri, come il prototipo (`MIN_QUERY`). */
export const SEARCH_MIN_CHARS = 2;

/** Un pezzo di testo come motivo di `ilike`: `%` e `_` dell'utente sono letterali. */
export const likeNeedle = (q: string) => `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * ⌘K (rimandi, lotto 5): i rilasci per codice o titolo, SOLO nei progetti
 * che chi cerca vede — il filtro sta nella WHERE (permissions.md), quindi un
 * rilascio di un progetto invisibile non esce nemmeno come conteggio. Dal più
 * recente; lo stato è quello derivato delle pagine.
 */
export async function searchReleases(db: Db, viewer: Viewer, q: string, now = new Date()): Promise<(ReleaseSearchResult | ReleaseNoteSearchResult)[]> {
  if (q.trim().length < SEARCH_MIN_CHARS) return [];
  const scope = await visibleProjectIds(db, viewer);
  if (!isAllProjects(scope) && scope.length === 0) return [];
  const needle = likeNeedle(q);
  // Rilasci unici: anche il testo della nota del rilascio (full-text).
  const tsq = sql`websearch_to_tsquery('english', ${q.trim()})`;
  const noteMatches = sql`exists (select 1 from ${releaseNotesWritten} where ${releaseNotesWritten.releaseId} = ${releases.id} and ${releaseNotesWritten.searchTsv} @@ ${tsq})`;
  const rows = await db
    .select({ release: releases, projectCode: projects.code })
    .from(releases)
    .innerJoin(projects, eq(projects.id, releases.projectId))
    .where(and(inProjectsStrict(releases.projectId, scope), or(ilike(releases.code, needle), ilike(releases.title, needle), noteMatches)))
    .orderBy(desc(releases.mergedAt))
    .limit(SEARCH_LIMIT);
  // E le note dello STORICO (senza rilascio), nello stesso filtro dei progetti.
  const history = await db
    .select({ id: releaseNotesWritten.id, title: releaseNotesWritten.title, projectId: projects.id, writtenAt: releaseNotesWritten.writtenAt, projectCode: projects.code })
    .from(releaseNotesWritten)
    // Il progetto ATTUALE del repository (una nota segue il repository spostato).
    .innerJoin(repositories, eq(repositories.id, releaseNotesWritten.repositoryId))
    .innerJoin(projects, eq(projects.id, repositories.projectId))
    .where(and(inProjectsStrict(projects.id, scope), isNull(releaseNotesWritten.releaseId), sql`${releaseNotesWritten.searchTsv} @@ ${tsq}`))
    .orderBy(sql`ts_rank_cd(${releaseNotesWritten.searchTsv}, ${tsq}, 32) desc`, desc(releaseNotesWritten.writtenAt))
    .limit(Math.max(0, SEARCH_LIMIT - rows.length));
  // In blocco (review del lotto 5, M-9): repository e run in due query, la
  // produzione una volta per repository; lo stato con la regola delle pagine.
  const statuses = await releaseStatusesOf(db, rows.map((r) => r.release), now);
  const found: (ReleaseSearchResult | ReleaseNoteSearchResult)[] = rows.map(({ release, projectCode }) => ({
    kind: "release" as const,
    id: release.id,
    code: release.code,
    label: release.title,
    projectId: release.projectId,
    projectCode,
    status: statuses.get(release.id)?.kind ?? "unknown",
  }));
  for (const n of history) {
    found.push({ kind: "release_note", id: n.id, label: n.title, projectId: n.projectId, projectCode: n.projectCode, writtenAt: n.writtenAt.toISOString() });
  }
  return found;
}

/** Lo stato derivato di più rilasci, letti in blocco: la stessa regola di {@link releaseStatusById}. */
async function releaseStatusesOf(db: Db, list: readonly ReleaseRecord[], now: Date): Promise<Map<string, ReleaseStatus>> {
  const out = new Map<string, ReleaseStatus>();
  if (list.length === 0) return out;
  const repoIds = [...new Set(list.map((r) => r.repositoryId))];
  const repos = new Map(
    (await db.select({ id: repositories.id, ciProvider: repositories.ciProvider, releasePipeline: repositories.releasePipeline }).from(repositories).where(inArray(repositories.id, repoIds))).map((r) => [r.id, r]),
  );
  const runsOf = new Map<string, (typeof releaseCiRuns.$inferSelect)[]>();
  for (const run of await db.select().from(releaseCiRuns).where(inArray(releaseCiRuns.releaseId, list.map((r) => r.id)))) {
    (runsOf.get(run.releaseId) ?? runsOf.set(run.releaseId, []).get(run.releaseId)!).push(run);
  }
  const productionOf = new Map<string, Awaited<ReturnType<typeof releaseProductionOf>>>();
  for (const release of list) {
    const key = `${release.projectId}:${release.repositoryId}`;
    if (!productionOf.has(key)) productionOf.set(key, await releaseProductionOf(db, release.projectId, release.repositoryId));
    out.set(release.id, await statusOf(db, release, repos.get(release.repositoryId) ?? { ciProvider: null, releasePipeline: null }, runsOf.get(release.id) ?? [], now, productionOf.get(key)));
  }
  return out;
}

/**
 * Lo stato derivato di un rilascio, senza permessi (chi chiama ha già deciso
 * che chi guarda vede il progetto): la stessa regola delle pagine. Per la
 * scheda `release_page` della Chat (area 8, F1, S11).
 */
export async function releaseStatusById(db: Db, releaseId: string, now = new Date()): Promise<ReleaseRow["status"] | null> {
  const [release] = await db.select().from(releases).where(eq(releases.id, releaseId));
  if (!release) return null;
  const [repo] = await db.select({ ciProvider: repositories.ciProvider, releasePipeline: repositories.releasePipeline }).from(repositories).where(eq(repositories.id, release.repositoryId));
  const runs = await db.select().from(releaseCiRuns).where(eq(releaseCiRuns.releaseId, release.id));
  return statusOf(db, release, repo ?? { ciProvider: null, releasePipeline: null }, runs, now);
}

async function visibleRelease(db: Db, viewer: Viewer, code: string): Promise<ReleaseRecord> {
  // Prima il codice esatto; poi, dopo WIL2 → NEW, il link a «WIL2-V12» trova «NEW-V12» (alias, 10 dic 2026).
  const upper = code.trim().toUpperCase();
  let [r] = await db.select().from(releases).where(eq(releases.code, upper));
  if (!r) {
    const current = await withCurrentProjectCode(db, upper);
    if (current !== upper) [r] = await db.select().from(releases).where(eq(releases.code, current));
  }
  if (!r || !(await sees(db, viewer, r.projectId))) throw notFound();
  return r;
}

/** Un rilascio intero, per codice; 404 se non c'è o chi guarda non ne vede il progetto. */
export async function getRelease(db: Db, viewer: Viewer, code: string, now = new Date()): Promise<ReleaseDetail> {
  const r = await visibleRelease(db, viewer, code);
  const scope = await scopeOf(db, viewer, r.projectId);
  const { row, runs } = await rowOf(db, viewer, r, now, scope);
  const production = await releaseProductionOf(db, r.projectId, r.repositoryId);
  const [server] = production.serverId ? await db.select({ name: servers.name }).from(servers).where(eq(servers.id, production.serverId)) : [];
  return {
    ...row,
    runs: runs.map((x) => ({ id: x.id, name: x.name, status: x.status, url: x.url, failedStep: x.failedStep, startedAt: x.startedAt?.toISOString() ?? null, endedAt: x.endedAt?.toISOString() ?? null })),
    releaseNotes: r.releaseNotes,
    seenInProductionAt: r.seenInProductionAt?.toISOString() ?? null,
    permissions: row.permissions ?? { fix: false, startFix: false },
    relatedTaskCode: await relatedTaskCodeOf(db, viewer, r),
    fixBlock: scope.budgetExhausted ? { reason: "monthly_budget" } : null,
    productionServer: production.serverId && server ? { serverId: production.serverId, serverName: server.name, reportedSha: production.reportedSha } : null,
    note: await releaseNoteOf(db, r.id),
  };
}

/** La task della PR del rilascio (quella di Stubwise o il ticket della review), se chi guarda la vede. */
async function relatedTaskCodeOf(db: Db, viewer: Viewer, r: ReleaseRecord): Promise<string | null> {
  if (r.prNumber === null) return null;
  const [internal] = await db
    .select({ projectId: tickets.projectId, number: tickets.number, code: projects.code })
    .from(ticketRepositories)
    .innerJoin(tickets, eq(tickets.id, ticketRepositories.ticketId))
    .innerJoin(projects, eq(projects.id, tickets.projectId))
    .where(and(eq(ticketRepositories.repositoryId, r.repositoryId), eq(ticketRepositories.prNumber, r.prNumber)))
    .limit(1);
  const [external] = internal
    ? []
    : await db
        .select({ projectId: tickets.projectId, number: tickets.number, code: projects.code })
        .from(prReviews)
        .innerJoin(tickets, eq(tickets.id, prReviews.ticketId))
        .innerJoin(projects, eq(projects.id, tickets.projectId))
        .where(and(eq(prReviews.repositoryId, r.repositoryId), eq(prReviews.prNumber, r.prNumber)))
        .orderBy(desc(prReviews.createdAt))
        .limit(1);
  const t = internal ?? external;
  if (!t || !(await sees(db, viewer, t.projectId))) return null;
  return `${t.code}-${t.number}`;
}

/**
 * «Fai sistemare a Claude» ([R 16]): una task `bug` NORMALE col rilascio
 * collegato e il passo fallito nella descrizione (più la nota di chi chiede) —
 * da lì il lavoro di sempre (piano, approvazione). Solo per un rilascio
 * fallito, con `tickets.create` nel progetto. Su una task di riparazione già
 * APERTA (un altro clic, un'altra persona) non è un errore: la task esistente
 * (`existing`), e la nota diventa un commento solo con `tickets.comment`
 * (`noteAdded`). Con `start`, Claude parte sulla task (`startRun`, la stessa
 * strada di sempre: `runs.start`, il gate del piano) se il budget del mese non
 * è esaurito. Sotto il lock del rilascio: due clic non fanno due task.
 * Nessuna pipeline rilanciata.
 */
export async function fixRelease(db: Db, viewer: Viewer, code: string, opts: { note?: string; start?: boolean } = {}, now = new Date()): Promise<ReleaseFixResult> {
  const r0 = await visibleRelease(db, viewer, code);
  const scope = await scopeOf(db, viewer, r0.projectId);
  if (!scope.perms?.has("tickets.create")) throw new ReleaseError(403, "forbidden", "You need tickets.create in this project");
  const { row, runs } = await rowOf(db, viewer, r0, now, scope);
  if (row.status.kind !== "failed") throw new ReleaseError(409, "not_failed", "Only a failed release can be fixed");
  const note = opts.note?.trim() ? opts.note.trim().slice(0, 4000) : null;
  const out = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(releases).where(eq(releases.id, r0.id)).for("update");
    const [p] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, r!.projectId));
    if (r!.fixTicketId) {
      const [open] = await tx.select({ id: tickets.id, number: tickets.number, closedAt: tickets.closedAt }).from(tickets).where(eq(tickets.id, r!.fixTicketId));
      if (open && open.closedAt === null) {
        let noteAdded = false;
        if (note && scope.perms?.has("tickets.comment")) {
          await tx.insert(comments).values({ ticketId: open.id, authorType: "user", authorId: viewer.id, body: note });
          noteAdded = true;
        }
        return { taskId: open.id, taskCode: `${p?.code ?? ""}-${open.number}`, existing: true, noteAdded };
      }
    }
    // Revisione del lotto 2, I6: le run fallite fra quelle che CONTANO (non una sostituita dal suo rilancio, né una fuori pipeline).
    const [repo] = await tx.select({ releasePipeline: repositories.releasePipeline }).from(repositories).where(eq(repositories.id, r!.repositoryId));
    const failed = countedRunRows(runs, repo?.releasePipeline ?? null).filter((x) => x.status === "failed");
    const lines = [
      `${r!.code}: ${r!.title}`,
      `PR: ${r!.prUrl}`,
      `Merge: ${r!.mergeSha}`,
      ...failed.map((x) => `- ${x.name}${x.failedStep ? `: ${x.failedStep}` : ""}${x.url ? ` (${x.url})` : ""}`),
      ...(note ? ["", note] : []),
    ];
    const ticket = await createTicket(tx, {
      projectId: r!.projectId,
      title: `Fix ${r!.code}: ${r!.title}`.slice(0, 250),
      body: lines.join("\n"),
      type: "bug",
      priority: "high",
      source: "manual",
      requestedByUserId: viewer.id,
      actorId: viewer.id,
    });
    await tx.update(releases).set({ fixTicketId: ticket.id }).where(eq(releases.id, r!.id));
    return { taskId: ticket.id, taskCode: `${p?.code ?? ""}-${ticket.number}`, existing: false, noteAdded: note !== null };
  });
  let started = false;
  if (opts.start && scope.perms?.has("runs.start") && !scope.budgetExhausted) {
    const res = await startRun(db, { ticketId: out.taskId, actor: { id: viewer.id, permissions: scope.perms as ReadonlySet<ProjectPermission> } });
    started = res.ok;
  }
  return { ...out, started };
}
