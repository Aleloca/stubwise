import {
  backlogItems,
  commitSummaries,
  emailMessages,
  emailProposals,
  nightlyItems,
  projects,
  projectStatuses,
  releaseNotesWritten,
  releases,
  repositories,
  suggestClosure,
  tickets,
  type ClosureTargetKind,
  type Db,
  proposalActionLabels,
  proposalClosureTitle,
} from "@stubwise/db";
import {
  buildReleasesBatchPrompt,
  mapAffectedPages,
  MAX_OPEN_ITEMS,
  MAX_OPEN_PROPOSALS,
  parseReleaseNotesBatch,
  parseReleaseResolvesBatch,
  simpleReleaseNote,
  type BatchRelease,
  type ExistingPage,
  type ReleaseNotes,
} from "@stubwise/docs-engine";
import { and, asc, desc, eq, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { runAgentTextRaw, textFromRun } from "../agent/text.js";
import { limitTextOfRun, runWithProviders, type EmptyReason } from "../providers/select.js";
import { isNoise } from "./noise.js";
import { actionTitle } from "../google/closures.js";
import { loadPageRefs } from "./plan.js";
import { enqueueItems, type NightlyItem } from "./queue.js";
import { buildRelatedLinks, newAreasSection } from "./release-page.js";
import type { NightlyDeps, NightlyRepo } from "./types.js";

/**
 * LA NOTA DI OGNI RILASCIO (rilasci unici, 29 nov 2026,
 * `docs/plans/2026-11-29-rilasci-unici-design.md` §4). Sostituisce la nota
 * giornaliera dei Docs: niente più pagine `doc_pages` di kind `releases`,
 * niente più `docs.release_note`.
 *
 * - Ogni notte, per OGNI repository (non solo quelli con «Docs aggiornati ogni
 *   notte»), i rilasci CHIUSI (il raggruppamento dei push è finito) senza nota
 *   entrano in UN elemento `release`: payload `{ releases: [{ id, code,
 *   fromSha, toSha, commits, rewritten }], toSha, planToSha }`. `toSha` è la
 *   testa più recente: il worker di prima, in un rollback, ne riparte senza
 *   rifare note già coperte.
 * - La nota copre `from_sha..merge_sha` del suo rilascio, dai riassunti dei
 *   commit (MAI dai diff), e si scrive una volta: un rilascio con la nota non si
 *   estende più (`releases/pushes.ts`).
 * - Con i Docs notturni accesi: UN run di solo testo per tutti i rilasci
 *   dell'elemento (`buildReleasesBatchPrompt`). Spenti, o per un rilascio di
 *   solo rumore: la nota SEMPLICE, a zero token (`simpleReleaseNote`).
 * - Un rilascio la cui nota il modello non ha restituito resta senza: l'elemento
 *   fallisce e si riprova la notte dopo, solo per quelli ancora senza nota.
 *
 * PROMPT INJECTION: oggetti e riassunti dei commit sono input NON FIDATO; il
 * run è di solo testo: il caso peggiore è una nota fuorviante, non un'azione.
 *
 * CHIUSURE AUTOMATICHE (30 nov 2026,
 * `docs/plans/2026-11-30-chiusure-automatiche-design.md` §2.2): solo sulla
 * strada del modello, lo stesso run riceve le task e le richieste aperte del
 * progetto ({@link loadOpenItems}) e può restituire il blocco `RESOLVES`. Dopo
 * la nota, quei codici più quelli nominati negli oggetti dei commit non di
 * rumore diventano CARD (`suggestClosure`, fonte `release`): mai una chiusura,
 * perché un riassunto di commit dice cosa è cambiato, non che la richiesta di
 * una persona è soddisfatta. Le card non fanno mai fallire né aspettare la
 * nota: si scrivono dopo la sua transazione, e un errore si scrive nel log.
 * Anche un titolo di task è input non fidato: il caso peggiore resta una card
 * sbagliata, che una persona scarta.
 *
 * PROPOSTE DELLA POSTA (proposte superate, parte C, 9 dic 2026): lo stesso run
 * riceve anche le proposte condivise aperte del progetto, con un codice
 * SINTETICO (`P1`…, mappato qui in memoria) e il riassunto fra i delimitatori.
 * Un codice risolto diventa una riga `suggested` con fonte `release` sulla
 * proposta: non una card a sé, la card della proposta la mostra («Sembra
 * fatta»). Gli oggetti dei commit non nominano le proposte.
 */

const DAY_MS = 24 * 60 * 60_000;
/** Turni del run delle note: è solo testo. */
const RELEASE_MAX_TURNS = 3;
/** Tetto di rilasci col modello per elemento: il prompt resta leggibile; gli altri vanno nell'elemento dopo. */
export const RELEASE_NOTES_PER_ITEM = 20;
/** Tetto delle note semplici per elemento (zero token: solo il mirror). */
const SIMPLE_NOTES_PER_ITEM = 200;
const REWRITTEN_LINE = "_History rewritten: some earlier commits are no longer on the branch._";

export type ReleaseItemOutcome =
  /** Note scritte, elemento chiuso nella stessa transazione. `notes`: quelle del modello, per orientare le pagine. */
  | { status: "done"; notes: ReleaseNotes[]; noteIds: string[] }
  | { status: "unavailable"; reason: EmptyReason | "all_limited_now" }
  /** Un riassunto è ancora da fare: le note aspettano, il chiamante fa `releaseItem`. */
  | { status: "waiting"; reason: "summaries_pending"; missing: string[] }
  | { status: "failed"; error: string };

interface PayloadRelease {
  id: string;
  code: string;
  fromSha: string | null;
  toSha: string;
  commits: string[];
  /** Gli oggetti dei commit dal mirror, allineati a `commits`: la nota semplice si scrive da qui. */
  subjects: string[];
  rewritten: boolean;
  /**
   * La nota SEMPLICE a zero token anche coi Docs accesi: rilascio fuori dalla
   * finestra dei riassunti (decisione (b) del 29 nov 2026) o la cui nota del
   * modello è andata in escalation (decisione (a)): non si ripaga ogni notte.
   */
  simple: boolean;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readReleases(payload: Record<string, unknown>): PayloadRelease[] | null {
  const list = payload.releases;
  if (!Array.isArray(list)) return null;
  const out: PayloadRelease[] = [];
  for (const raw of list) {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.code !== "string" || typeof r.toSha !== "string" || !Array.isArray(r.commits)) return null;
    out.push({
      id: r.id,
      code: r.code,
      fromSha: typeof r.fromSha === "string" ? r.fromSha : null,
      toSha: r.toSha,
      commits: r.commits.filter((c): c is string => typeof c === "string"),
      subjects: Array.isArray(r.subjects) ? r.subjects.map((x) => (typeof x === "string" ? x : "")) : [],
      rewritten: r.rewritten === true,
      simple: r.simple === true,
    });
  }
  return out;
}

/**
 * Accoda l'elemento delle note della notte, se ci sono rilasci chiusi senza
 * nota non già in un elemento in attesa. DENTRO il serializer (legge il mirror
 * con `skipFetch`). Solo i rilasci della finestra dei riassunti: prima non ci
 * sono riassunti da cui scriverli. Restituisce la chiave, o null.
 */
export async function enqueueReleaseNotesItem(
  deps: NightlyDeps,
  repo: NightlyRepo,
  night: string,
  planToSha: string | null,
): Promise<string | null> {
  const now = deps.now?.() ?? new Date();
  const pending = await deps.db
    .select({ payload: nightlyItems.payload })
    .from(nightlyItems)
    .where(and(eq(nightlyItems.repositoryId, repo.repositoryId), eq(nightlyItems.phase, "release"), eq(nightlyItems.status, "pending")));
  // Già in un elemento che aspetta (fallito, o in attesa dei riassunti): li riprova lui.
  const covered = new Set(pending.flatMap((p) => (readReleases(p.payload) ?? []).map((r) => r.id)));
  // In un elemento finito in escalation (tre notti di nota fallita): da qui la nota semplice.
  const escalatedItems = await deps.db
    .select({ payload: nightlyItems.payload })
    .from(nightlyItems)
    .where(and(eq(nightlyItems.repositoryId, repo.repositoryId), eq(nightlyItems.phase, "release"), eq(nightlyItems.status, "escalated")));
  const escalated = new Set(escalatedItems.flatMap((p) => (Array.isArray(p.payload.releases) ? (p.payload.releases as { id?: unknown }[]) : []).map((r) => String(r.id))));
  const windowStart = new Date(now.getTime() - deps.config.summaryWindowDays * DAY_MS);
  const rows = await deps.db
    .select({ id: releases.id, code: releases.code, fromSha: releases.fromSha, mergeSha: releases.mergeSha, rewritten: releases.rewritten, mergedAt: releases.mergedAt })
    .from(releases)
    .where(
      and(
        eq(releases.repositoryId, repo.repositoryId),
        or(isNull(releases.openUntil), lte(releases.openUntil, now)),
        notExists(deps.db.select({ one: sql`1` }).from(releaseNotesWritten).where(eq(releaseNotesWritten.releaseId, releases.id))),
      ),
    )
    .orderBy(asc(releases.mergedAt), asc(releases.seq));
  const open = rows.filter((r) => !covered.has(r.id));
  const isSimple = (r: (typeof rows)[number]) => r.mergedAt < windowStart || escalated.has(r.id);
  const todo = [
    ...open.filter((r) => !isSimple(r)).slice(0, RELEASE_NOTES_PER_ITEM),
    ...open.filter(isSimple).slice(0, SIMPLE_NOTES_PER_ITEM),
  ].sort((a, b) => a.mergedAt.getTime() - b.mergedAt.getTime());
  if (todo.length === 0) return null;
  const list: PayloadRelease[] = [];
  for (const r of todo) {
    const listed = await deps.mirrors.listCommitsBetween(repo.project, r.fromSha, r.mergeSha, { skipFetch: true });
    if (listed.fallback) {
      deps.log(`[stubwise-worker] notte: ${r.code} di ${repo.repositoryName}: l'inizio del rilascio non è nel mirror, la nota copre i commit che porta la testa`);
    }
    list.push({ id: r.id, code: r.code, fromSha: r.fromSha, toSha: r.mergeSha, commits: listed.commits, subjects: listed.subjects, rewritten: r.rewritten, simple: isSimple(r) });
  }
  const key = `notes:${list.map((r) => r.code).join(",")}`;
  await enqueueItems(
    deps.db,
    [
      {
        repositoryId: repo.repositoryId,
        projectId: repo.projectId,
        phase: "release",
        key,
        payload: { releases: list, toSha: list.at(-1)!.toSha, planToSha },
      },
    ],
    night,
  );
  return key;
}

/** Una voce aperta del progetto, come la vede il prompt della nota (codice :: titolo). */
interface OpenItem {
  kind: ClosureTargetKind;
  id: string;
  code: string;
  title: string;
  /** Chiusura per azione (0263): un'azione di una proposta con due o più azioni (`P1.2`). */
  actionIndex?: number;
}

/**
 * Le voci APERTE del progetto per il blocco `RESOLVES` (design §2.2): le task
 * nelle famiglie `todo`/`active` e le richieste `new`/`refining`/`ready`, le
 * più recenti per prime, al più {@link MAX_OPEN_ITEMS} in tutto, coi codici
 * `<PRJ>-<n>` / `<PRJ>-R<n>`. Un progetto senza codice non ne ha: niente
 * elenco, il prompt resta quello di prima.
 *
 * In coda, le proposte della posta (parte C): condivise (`mail_recipients`),
 * `classified`/`proposed`, del progetto, la cui mail NON aspetta «Quale
 * progetto?» (`uncertain_project_ids` vuoto); le più vecchie per prime, al più
 * {@link MAX_OPEN_PROPOSALS}, coi codici sintetici `P1`… e il riassunto della
 * classificazione come titolo (come `closureTargetsOfThread`).
 */
export async function loadOpenItems(db: Db, projectId: string): Promise<OpenItem[]> {
  const [project] = await db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
  const prefix = project?.code;
  if (!prefix) return [];
  const [taskRows, requestRows, proposalRows] = await Promise.all([
    db
      .select({ id: tickets.id, number: tickets.number, title: tickets.title, createdAt: tickets.createdAt })
      .from(tickets)
      .innerJoin(projectStatuses, eq(projectStatuses.id, tickets.statusId))
      .where(and(eq(tickets.projectId, projectId), inArray(projectStatuses.family, ["todo", "active"])))
      .orderBy(desc(tickets.createdAt), desc(tickets.number))
      .limit(MAX_OPEN_ITEMS),
    db
      .select({ id: backlogItems.id, number: backlogItems.number, title: backlogItems.title, createdAt: backlogItems.createdAt })
      .from(backlogItems)
      .where(and(eq(backlogItems.projectId, projectId), inArray(backlogItems.status, ["new", "refining", "ready"])))
      .orderBy(desc(backlogItems.createdAt), desc(backlogItems.number))
      .limit(MAX_OPEN_ITEMS),
    db
      .select({ id: emailProposals.id, classification: emailProposals.classification, autoDone: emailProposals.autoDone })
      .from(emailProposals)
      .innerJoin(emailMessages, eq(emailMessages.id, emailProposals.emailMessageId))
      .where(
        and(
          eq(emailProposals.projectId, projectId),
          eq(emailProposals.audience, "mail_recipients"),
          inArray(emailProposals.status, ["classified", "proposed"]),
          sql`cardinality(${emailMessages.uncertainProjectIds}) = 0`,
        ),
      )
      .orderBy(asc(emailProposals.createdAt), asc(emailProposals.id))
      .limit(MAX_OPEN_PROPOSALS),
  ]);
  return [
    ...taskRows.map((t) => ({ kind: "task" as const, id: t.id, code: `${prefix}-${t.number}`, title: t.title, at: t.createdAt })),
    ...requestRows.map((r) => ({ kind: "request" as const, id: r.id, code: `${prefix}-R${r.number}`, title: r.title, at: r.createdAt })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, MAX_OPEN_ITEMS)
    .map(({ kind, id, code, title }): OpenItem => ({ kind, id, code, title }))
    // Le azioni della proposta, non il riassunto della mail (`proposalClosureTitle`): un commit dice fatto un lavoro.
    // Con due o più azioni (0263), una voce per azione ancora aperta: `P1.2`.
    .concat(
      proposalRows.flatMap((p, i): OpenItem[] => {
        const labels = proposalActionLabels(p.classification);
        if (labels.length < 2) return [{ kind: "email_proposal", id: p.id, code: `P${i + 1}`, title: proposalClosureTitle(p.classification) }];
        const done = new Set((p.autoDone ?? []).map((d) => d.index));
        const summary = typeof p.classification.summary === "string" ? p.classification.summary.replace(/\s+/g, " ").trim() : "";
        return labels.flatMap((label, index) =>
          done.has(index) || label === "" ? [] : [{ kind: "email_proposal" as const, id: p.id, code: `P${i + 1}.${index + 1}`, title: actionTitle(label, summary), actionIndex: index }],
        );
      }),
    );
}

/**
 * I codici dell'elenco nominati negli oggetti dei commit (design §2.2, il
 * segnale gratuito senza modello): confronto a parola intera, senza badare
 * alle maiuscole — `MEE-1` non coincide con `MEE-12` né con `XMEE-1`.
 */
export function codesInSubjects(subjects: readonly string[], items: readonly Pick<OpenItem, "code">[]): string[] {
  const out: string[] = [];
  for (const { code } of items) {
    const re = new RegExp(`(?<![A-Za-z0-9-])${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, "i");
    if (subjects.some((s) => re.test(s))) out.push(code);
  }
  return out;
}

async function loadExistingPages(db: Db, repositoryId: string) {
  const [row] = await db
    .select({ generationId: repositories.currentDocGenerationId })
    .from(repositories)
    .where(eq(repositories.id, repositoryId));
  return row?.generationId ? loadPageRefs(db, row.generationId) : [];
}

/**
 * Scrive le note di un elemento `release` GIÀ reclamato. `done` → una riga di
 * `release_notes_written` per rilascio e l'elemento chiuso nella STESSA
 * transazione (con i `noteIds`, per i link alle pagine a fine fase 4).
 * `unavailable`/`failed` non scrivono niente; `waiting` vuole `releaseItem`.
 */
export async function runReleaseItem(deps: NightlyDeps, repo: NightlyRepo, item: NightlyItem): Promise<ReleaseItemOutcome> {
  // Un elemento del formato di prima (una nota per intervallo, prima dei
  // rilasci unici): non c'è più niente da scrivere da lì, si chiude.
  if (!Array.isArray(item.payload.releases) && typeof item.payload.toSha === "string") {
    await completeWith(deps.db, item.id, item.payload, []);
    return { status: "done", notes: [], noteIds: [] };
  }
  const listed = readReleases(item.payload);
  if (listed === null) return { status: "failed", error: "payload delle note non valido" };
  // Solo i rilasci che esistono ancora e non hanno già la nota (un giro prima ne ha scritte alcune).
  const ids = listed.map((r) => r.id);
  const alive =
    ids.length === 0
      ? []
      : await deps.db
          .select({ id: releases.id, origin: releases.origin, mergeSha: releases.mergeSha })
          .from(releases)
          .where(
            and(
              inArray(releases.id, ids),
              notExists(deps.db.select({ one: sql`1` }).from(releaseNotesWritten).where(eq(releaseNotesWritten.releaseId, releases.id))),
            ),
          );
  const originOf = new Map(alive.map((r) => [r.id, r.origin]));
  const headOf = new Map(alive.map((r) => [r.id, r.mergeSha]));
  // Una testa cambiata dopo l'accodamento (revisione): la nota sul range
  // vecchio mentirebbe. Si salta; la notte dopo il rilascio si riaccoda.
  const todo = listed.filter((r) => originOf.has(r.id) && headOf.get(r.id) === r.toSha);
  if (todo.length === 0) {
    await completeWith(deps.db, item.id, item.payload, []);
    return { status: "done", notes: [], noteIds: [] };
  }

  const allCommits = [...new Set(todo.flatMap((r) => r.commits))];
  // I commit che servono al modello: una nota semplice non aspetta riassunti.
  const modelCommits = repo.docsNightly ? [...new Set(todo.filter((r) => !r.simple).flatMap((r) => r.commits))] : [];
  const rows =
    allCommits.length === 0
      ? []
      : await deps.db
          .select({ sha: commitSummaries.sha, subject: commitSummaries.subject, summary: commitSummaries.summary, files: commitSummaries.files, noise: commitSummaries.noise })
          .from(commitSummaries)
          .where(and(eq(commitSummaries.repositoryId, repo.repositoryId), inArray(commitSummaries.sha, allCommits)));
  // Un commit senza riassunto NON si perde: se il suo `summary` è ancora da
  // fare le note aspettano; si procede senza di lui solo se è in escalation.
  // Con i Docs notturni spenti la nota è quella semplice, dagli oggetti del
  // mirror: non aspetta riassunti (che lì possono non farsi affatto).
  const found = new Set(rows.map((r) => r.sha));
  const missing = modelCommits.filter((c) => !found.has(c));
  if (missing.length > 0) {
    const summaryItems = await deps.db
      .select({ key: nightlyItems.key, status: nightlyItems.status })
      .from(nightlyItems)
      .where(and(eq(nightlyItems.repositoryId, repo.repositoryId), eq(nightlyItems.phase, "summary"), inArray(nightlyItems.key, missing)));
    const given = new Set(summaryItems.filter((i) => i.status === "escalated").map((i) => i.key));
    const waiting = missing.filter((c) => !given.has(c));
    if (waiting.length > 0) {
      deps.log(`[stubwise-worker] notte: note di ${repo.repositoryName} ${item.key}: aspettano i riassunti di ${waiting.length} commit`);
      return { status: "waiting", reason: "summaries_pending", missing: waiting };
    }
    deps.log(`[stubwise-worker] notte: note di ${repo.repositoryName} ${item.key}: ${missing.length} commit col riassunto in escalation, esclusi`);
  }

  const bySha = new Map(rows.map((r) => [r.sha, r]));
  const prepared = todo.map((r) => {
    const summaries = r.commits.map((sha) => bySha.get(sha)).filter((x): x is NonNullable<typeof x> => x !== undefined);
    const material = summaries
      .filter((s) => !s.noise)
      .map((s) => ({ ...s, files: s.files.filter((f) => !isNoise(f)) }))
      .filter((s) => s.files.length > 0);
    return { release: r, summaries, material };
  });

  const refs = await loadExistingPages(deps.db, repo.repositoryId);
  const existingPages: ExistingPage[] = refs.map((p) => ({ slug: p.slug, title: p.title, sourcePath: p.sourcePath }));
  const forModel = repo.docsNightly ? prepared.filter((p) => !p.release.simple && p.material.length > 0) : [];
  // Le voci aperte servono solo al run del modello: la nota semplice non ne carica.
  const openItems = forModel.length > 0 ? await loadOpenItemsSafely(deps, repo) : [];
  const promptItems = openItems.filter((i) => i.kind !== "email_proposal").map((i) => ({ code: i.code, title: i.title }));
  const promptProposals = openItems.filter((i) => i.kind === "email_proposal").map((i) => ({ code: i.code, title: i.title }));
  const batch: (BatchRelease & { newAreas: string[] })[] = forModel.map((p) => {
    const changedFiles = [...new Set(p.material.flatMap((m) => m.files))];
    return {
      code: p.release.code,
      changedFiles,
      newAreas: mapAffectedPages(changedFiles, refs, Number.MAX_SAFE_INTEGER).newAreas,
      commitSummaries: p.material.map((m) => ({ sha: m.sha, subject: m.subject, summary: m.summary })),
      ...(promptItems.length > 0 ? { openItems: promptItems } : {}),
      ...(promptProposals.length > 0 ? { openProposals: promptProposals } : {}),
    };
  });

  let modelNotes = new Map<string, ReleaseNotes>();
  let resolvedByModel = new Map<string, string[]>();
  if (batch.length > 0) {
    let run;
    try {
      run = await runWithProviders(
        deps.select,
        { projectId: repo.projectId, workClass: "background" },
        (provider) =>
          runAgentTextRaw(deps.runner, {
            prompt: buildReleasesBatchPrompt({ existingPages, releases: batch }),
            model: deps.config.releaseNotesModel,
            usage: { operation: "release_notes", projectId: repo.projectId },
            maxTurns: RELEASE_MAX_TURNS,
            timeoutMs: deps.config.docAgentTimeoutMs,
            ...(provider !== undefined ? { provider } : {}),
          }),
        limitTextOfRun,
      );
    } catch (err) {
      return { status: "failed", error: `run delle note fallito: ${errText(err)}` };
    }
    if (run.kind === "legacy_limited") return { status: "unavailable", reason: "all_limited_now" };
    if (run.kind === "unavailable") return { status: "unavailable", reason: run.reason };
    const text = textFromRun(run.value);
    modelNotes = text === null ? new Map() : parseReleaseNotesBatch(text, batch.map((b) => b.code));
    // Accanto alla nota, mai al posto suo: un `RESOLVES` rotto vale [].
    resolvedByModel = text === null || openItems.length === 0 ? new Map() : parseReleaseResolvesBatch(text, batch);
  }

  const written: { release: PayloadRelease; notes: ReleaseNotes; fromModel: boolean; newAreas: string[] }[] = [];
  const lost: string[] = [];
  for (const p of prepared) {
    const fromBatch = batch.find((b) => b.code === p.release.code);
    if (fromBatch) {
      const notes = modelNotes.get(p.release.code);
      if (notes) written.push({ release: p.release, notes, fromModel: true, newAreas: fromBatch.newAreas });
      else lost.push(p.release.code);
      continue;
    }
    const commits = repo.docsNightly && !p.release.simple
      ? p.summaries.map((s) => ({ subject: s.subject, noise: s.noise || s.files.every((f) => isNoise(f)) }))
      : p.release.commits.map((sha, i) => {
          const known = bySha.get(sha);
          return { subject: p.release.subjects[i] ?? known?.subject ?? "", noise: known ? known.noise || known.files.every((f) => isNoise(f)) : false };
        });
    written.push({ release: p.release, notes: simpleReleaseNote(commits), fromModel: false, newAreas: [] });
  }

  const stored: string[] = [];
  const noteIds = await deps.db.transaction(async (tx) => {
    const ids: string[] = [];
    for (const w of written) {
      const links = w.fromModel ? buildRelatedLinks(w.notes.affectedSlugs, existingPages) : [];
      const body = [w.release.rewritten ? REWRITTEN_LINE : null, w.notes.body + (w.fromModel ? newAreasSection(w.newAreas, 0) : "")]
        .filter((x): x is string => x !== null)
        .join("\n\n");
      const [row] = await tx
        .insert(releaseNotesWritten)
        .values({
          projectId: repo.projectId,
          repositoryId: repo.repositoryId,
          releaseId: w.release.id,
          title: w.notes.title,
          body,
          significant: w.notes.significant,
          fromSha: w.release.fromSha,
          toSha: w.release.toSha,
          commits: w.release.commits,
          links: links.length > 0 ? links : null,
          source: "release",
        })
        .onConflictDoNothing()
        .returning({ id: releaseNotesWritten.id });
      if (!row) continue;
      ids.push(row.id);
      stored.push(w.release.id);
      // Un rilascio da push non ha un titolo suo: prende quello della nota (una PR tiene il suo).
      if (originOf.get(w.release.id) === "push") {
        await tx.update(releases).set({ title: w.notes.title }).where(eq(releases.id, w.release.id));
      }
    }
    if (lost.length === 0) await completeWith(tx as unknown as Db, item.id, item.payload, ids);
    return ids;
  });
  // Le card «Sembra fatta» DOPO la nota, fuori dalla sua transazione: un errore
  // qui non la tocca. Solo i rilasci la cui nota del modello è stata scritta ora.
  const storedSet = new Set(stored);
  for (const w of written) {
    if (!w.fromModel || !storedSet.has(w.release.id)) continue;
    const p = prepared.find((x) => x.release.id === w.release.id)!;
    // Un oggetto di commit non nomina una proposta: il suo codice è sintetico.
    const named = codesInSubjects(p.material.map((m) => m.subject), openItems.filter((i) => i.kind !== "email_proposal"));
    const codes = new Set([...(resolvedByModel.get(w.release.code) ?? []), ...named]);
    await suggestFromRelease(deps, repo, w.release, openItems.filter((i) => codes.has(i.code)));
  }

  deps.log(
    `[stubwise-worker] notte: note di ${repo.repositoryName}: ${noteIds.length} scritte (${written.filter((w) => w.fromModel).length} dal modello)${lost.length > 0 ? `, mancano ${lost.join(", ")}` : ""}`,
  );
  if (lost.length > 0) return { status: "failed", error: `note senza i marcatori del contratto: ${lost.join(", ")}` };
  return { status: "done", notes: written.filter((w) => w.fromModel).map((w) => w.notes), noteIds };
}

/** {@link loadOpenItems} che non ferma la nota: un errore vuol dire «nessuna voce», col log. */
async function loadOpenItemsSafely(deps: NightlyDeps, repo: NightlyRepo): Promise<OpenItem[]> {
  try {
    return await loadOpenItems(deps.db, repo.projectId);
  } catch (err) {
    deps.log(`[stubwise-worker] notte: voci aperte del progetto ${repo.projectId} non lette, note senza RESOLVES: ${errText(err)}`);
    return [];
  }
}

/**
 * Una card per voce (fonte `release`, col codice del rilascio): SEMPRE una
 * proposta, mai una chiusura (design §2.2, scelta 5). Ogni voce a sé, ogni
 * errore nel log (solo id) senza fermare le altre né la nota.
 */
async function suggestFromRelease(deps: NightlyDeps, repo: NightlyRepo, release: PayloadRelease, resolved: readonly OpenItem[]): Promise<void> {
  // Per azione (0263): le azioni della stessa proposta fanno UNA card con i loro indici.
  const items: (OpenItem & { actionIndices?: number[] })[] = [];
  for (const item of resolved) {
    const same = item.actionIndex !== undefined ? items.find((i) => i.id === item.id && i.actionIndices) : undefined;
    if (same) same.actionIndices!.push(item.actionIndex!);
    else items.push(item.actionIndex !== undefined ? { ...item, actionIndices: [item.actionIndex] } : item);
  }
  for (const item of items) {
    try {
      // In una transazione: `suggestClosure` blocca una proposta prima di
      // rileggerla, e il lock vale solo dentro una transazione.
      const res = await deps.db.transaction((tx) =>
        suggestClosure(tx, {
          target: { kind: item.kind, id: item.id, projectId: repo.projectId, ...(item.actionIndices ? { actionIndices: item.actionIndices } : {}) },
          source: { kind: "release", releaseId: release.id, code: release.code },
        }),
      );
      if (!res.ok) deps.log(`[stubwise-worker] notte: card di chiusura non scritta (rilascio ${release.id}, ${item.kind} ${item.id}): ${res.reason}`);
    } catch (err) {
      deps.log(`[stubwise-worker] notte: card di chiusura fallita (rilascio ${release.id}, ${item.kind} ${item.id}): ${errText(err)}`);
    }
  }
}

/** Chiude l'elemento `release` registrando le note scritte. */
async function completeWith(db: Db, id: string, payload: Record<string, unknown>, noteIds: string[]): Promise<void> {
  await db
    .update(nightlyItems)
    .set({ status: "done", claimedAt: null, payload: { ...payload, noteIds }, updatedAt: sql`now()` })
    .where(eq(nightlyItems.id, id));
}
