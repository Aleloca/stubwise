import { alertTypeOf } from "../../domain/alerts/catalog";
import { personMasker } from "../access/hidden";
import { fold } from "../../domain/textSearch";
import { releaseMandatory } from "../alerts/publish";
import { currentChannels } from "../alerts/reads";
import { gate, state } from "../store";
import { environmentServerFor } from "../../domain/releases/environmentServer";
import { sameCommit } from "../../domain/releases/releaseStatus";
import type { EnvironmentServer, ProjectEnvironment, Repository } from "../types";
import {
  holds,
  isReady,
  openFixTask,
  openPrViews,
  queueItem,
  noteViewOf,
  plainExcerpt,
  releaseHref,
  releaseNoteHref,
  releaseView,
  sees,
  statusOf,
  type OpenPrView,
  type QueueItem,
  type ReleaseHistoryNoteView,
  type ReleaseHistoryPage,
  type ReleaseHistoryQuery,
  type ReleaseView,
} from "./visibility";

// Le letture di Rilasci, PR e ambienti. Le liste di un progetto che chi
// guarda non vede sono vuote, il dettaglio di un rilascio invisibile è
// `null`, come uno che non esiste (R-G5). Gli stati si derivano a lettura.

/** Il numero di un codice `<PRJ>-V<n>`. */
const codeNumber = (code: string): number => Number(code.slice(code.search(/\d+$/)));

/** Dal più recente; a parità d'ora (orologio fermo) il numero più alto: V10 prima di V9. */
const byRecency = (a: { mergedAt: string; code: string }, b: { mergedAt: string; code: string }) =>
  b.mergedAt.localeCompare(a.mergedAt) || codeNumber(b.code) - codeNumber(a.code);

/** Le PR aperte del progetto: di Stubwise e dei colleghi, stessa forma. */
export async function listOpenPrs(projectId: string): Promise<OpenPrView[]> {
  const me = await gate("releases.listOpenPrs");
  return openPrViews(me, projectId);
}

/** «Pronte per il rilascio»: il primo gruppo della stessa lista, con chi può mergiare. */
export async function listReleaseQueue(projectId: string): Promise<QueueItem[]> {
  const me = await gate("releases.listReleaseQueue");
  return openPrViews(me, projectId)
    .filter(isReady)
    .map((v) => queueItem(me, v));
}

/** I rilasci del progetto, dal più recente, col loro stato. */
export async function listReleases(projectId: string): Promise<ReleaseView[]> {
  const me = await gate("releases.listReleases");
  if (!sees(me, projectId)) return [];
  const mask = personMasker(me);
  return state.releases
    .filter((r) => r.projectId === projectId)
    .sort(byRecency)
    .map((r) => releaseView(me, r, mask));
}

/** Il dettaglio di un rilascio (`AUD-V3`): stato, run, task di riparazione. */
export async function getRelease(code: string): Promise<ReleaseView | null> {
  const me = await gate("releases.getRelease");
  const r = state.releases.find((x) => x.code === code);
  if (!r || !sees(me, r.projectId)) return null;
  return releaseView(me, r);
}

export interface EnvironmentList {
  /** `environments.manage`: aggiungere, modificare, togliere. */
  canManage: boolean;
  environments: EnvironmentView[];
  /** Le repository del progetto, per dire su quale server gira ognuna (R-L2). */
  repositories: { id: string; name: string }[];
  /**
   * I server dei suoi ambienti che nessun altro progetto usa: togliendone
   * l'ultima riga il server resta orfano, e lo ricollega solo chi ha
   * `monitor.manage` (R-L7). La UI lo dice prima di salvare.
   */
  onlyHere: string[];
}

/** Gli ambienti del progetto: pura anagrafica (anti-obiettivo 1). */
export async function listEnvironments(projectId: string): Promise<EnvironmentList> {
  const me = await gate("releases.listEnvironments");
  if (!sees(me, projectId))
    return { canManage: false, environments: [], repositories: [], onlyHere: [] };
  const here = new Set<string>();
  const elsewhere = new Set<string>();
  for (const e of state.environments)
    for (const s of e.servers) (e.projectId === projectId ? here : elsewhere).add(s.serverCode);
  return {
    canManage: holds(me, "environments.manage", projectId),
    environments: state.environments
      .filter((e) => e.projectId === projectId)
      .map((e) => ({
        ...structuredClone(e),
        servers: e.servers.map((s) => ({ ...structuredClone(s), releaseCode: releaseOn(e, s) })),
      })),
    repositories: state.repositories
      .filter((r) => r.projectId === projectId)
      .map((r) => ({ id: r.id, name: r.name })),
    onlyHere: [...here]
      .filter((c) => !elsewhere.has(c))
      .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))),
  };
}

/**
 * Un ambiente come lo legge la pagina: ogni riga dice anche quale rilascio
 * corrisponde al commit che riporta (`releaseCode`, «= AUD-V3»).
 */
export type EnvironmentView = Omit<ProjectEnvironment, "servers"> & {
  servers: (EnvironmentServer & { releaseCode: string | null })[];
};

/**
 * Il rilascio che gira su una riga: della stessa repository (R-L2), e per la
 * riga di tutto il progetto solo di una repository che in quell'ambiente
 * non ha una riga propria (`environmentServerFor`).
 */
function releaseOn(env: ProjectEnvironment, s: EnvironmentServer): string | null {
  if (!s.reportedSha) return null;
  const release = state.releases.find(
    (r) =>
      r.projectId === env.projectId &&
      environmentServerFor(env, r.repositoryId) === s &&
      sameCommit(r.mergeSha, s.reportedSha),
  );
  return release?.code ?? null;
}

export interface MyReleases {
  /** Le PR pronte nei progetti dove chi guarda ha `release.merge`. */
  ready: QueueItem[];
  /**
   * I rilasci falliti che lo riguardano (obbligatorio per il merge, o iscritto
   * adesso), finché non c'è una task di riparazione CHIUSA: uno in
   * riparazione resta (lo shape: «finché la task non si chiude»). È una
   * domanda diversa da `waitsOnViewer` (il punto «ti aspetta»), che con una
   * riparazione aperta tace: qualcuno ci sta già lavorando.
   */
  failed: ReleaseView[];
}

/** Il blocco «Rilasci» della Home. */
export async function listMyReleases(): Promise<MyReleases> {
  const me = await gate("releases.listMyReleases");
  const ready: QueueItem[] = [];
  const failed: ReleaseView[] = [];
  const failedType = alertTypeOf("release.failed");
  for (const p of state.projects) {
    if (!sees(me, p.id)) continue;
    if (holds(me, "release.merge", p.id)) {
      for (const v of openPrViews(me, p.id)) if (isReady(v)) ready.push(queueItem(me, v));
    }
    for (const r of state.releases) {
      if (r.projectId !== p.id || statusOf(r).kind !== "failed") continue;
      if (r.fixTaskId && !openFixTask(r)) continue;
      const mine = releaseMandatory(r).some((m) => m.personId === me);
      const subscribed = failedType ? currentChannels(me, p.id, failedType).app : false;
      if (mine || subscribed) failed.push(releaseView(me, r));
    }
  }
  failed.sort(byRecency);
  return { ready, failed };
}

export interface RepositorySettings {
  /** `repos.manage`: modo delle PR dei colleghi, pipeline e ramo di rilascio. */
  canManage: boolean;
  repositories: Required<
    Pick<
      Repository,
      | "id"
      | "name"
      | "fullName"
      | "colleaguePrs"
      | "releaseBranch"
      | "releasePipeline"
      | "ciProvider"
    >
  >[];
}

/** Settings → repository del progetto (`null`: progetto che non si vede, o inesistente). */
export async function getRepositorySettings(projectId: string): Promise<RepositorySettings | null> {
  const me = await gate("releases.getRepositorySettings");
  if (!sees(me, projectId)) return null;
  return {
    canManage: holds(me, "repos.manage", projectId),
    repositories: state.repositories
      .filter((r) => r.projectId === projectId)
      .map((r) => ({
        id: r.id,
        name: r.name,
        fullName: r.fullName ?? r.name,
        colleaguePrs: r.colleaguePrs ?? "analyze_and_fix",
        releaseBranch: r.releaseBranch ?? "main",
        releasePipeline: structuredClone(r.releasePipeline ?? { mode: "auto" as const }),
        ciProvider: r.ciProvider ?? null,
      })),
  };
}

export interface ReleaseSearchResult {
  kind: "release";
  id: string;
  code: string;
  label: string;
  route: string;
  status: ReleaseView["status"]["kind"];
}

/** ⌘K (rilasci unici): una nota dello storico il cui testo combacia; apre la vista Storico. */
export interface ReleaseNoteSearchResult {
  kind: "release_note";
  id: string;
  label: string;
  route: string;
  writtenAt: string;
}

/** Ogni parola della ricerca è nel testo (le stesse regole, piegate, della ricerca del prototipo). */
const matchesAll = (needle: string, ...texts: string[]): boolean => {
  const hay = fold(texts.join(" "));
  return needle.split(/\s+/).every((w) => hay.includes(w));
};

/**
 * ⌘K: i rilasci per codice o titolo (o per il testo della loro nota), e le
 * note dello storico per il testo, solo nei progetti che chi cerca vede.
 */
export async function searchReleases(
  q: string,
): Promise<(ReleaseSearchResult | ReleaseNoteSearchResult)[]> {
  const me = await gate("releases.searchReleases");
  const needle = fold(q.trim());
  if (!needle) return [];
  const found: (ReleaseSearchResult | ReleaseNoteSearchResult)[] = state.releases
    .filter((r) => sees(me, r.projectId))
    .filter(
      (r) =>
        fold(r.code).includes(needle) ||
        fold(r.title).includes(needle) ||
        (r.note ? matchesAll(needle, r.note.title, r.note.body) : false),
    )
    .map((r) => ({
      kind: "release" as const,
      id: r.id,
      code: r.code,
      label: r.title,
      route: releaseHref(state.projectsById.get(r.projectId)!.code, r.code),
      status: statusOf(r).kind,
    }));
  const notes = state.releaseHistory
    .filter((n) => sees(me, n.projectId) && matchesAll(needle, n.title, n.body))
    .sort((a, b) => b.writtenAt.localeCompare(a.writtenAt))
    .map((n) => ({
      kind: "release_note" as const,
      id: n.id,
      label: n.title,
      route: releaseNoteHref(state.projectsById.get(n.projectId)!.code, n.id),
      writtenAt: n.writtenAt,
    }));
  return [...found, ...notes];
}

/** Quante righe dà una pagina dello storico (come il server). */
export const HISTORY_PAGE = 50;

/**
 * Lo STORICO delle note di un progetto (rilasci unici), dalla più recente:
 * filtro per repository, ricerca nel testo, «Significant only», a pagine
 * (`before` = la data dell'ultima riga vista). Un progetto che chi guarda
 * non vede ha lo storico vuoto (R-G5).
 */
export async function listReleaseHistory(
  projectId: string,
  query: ReleaseHistoryQuery = {},
): Promise<ReleaseHistoryPage> {
  const me = await gate("releases.listReleaseHistory");
  if (!sees(me, projectId)) return { items: [], next: null };
  const needle = fold(query.q?.trim() ?? "");
  const rows = state.releaseHistory
    .filter(
      (n) =>
        n.projectId === projectId &&
        (!query.repositoryId || n.repositoryId === query.repositoryId) &&
        (!query.significant || n.significant) &&
        (!query.before || n.writtenAt < query.before) &&
        (!needle || matchesAll(needle, n.title, n.body)),
    )
    .sort((a, b) => b.writtenAt.localeCompare(a.writtenAt) || b.id.localeCompare(a.id));
  const page = rows.slice(0, HISTORY_PAGE);
  return {
    items: page.map((n) => ({
      id: n.id,
      repositoryId: n.repositoryId,
      repositoryName: state.repositories.find((r) => r.id === n.repositoryId)?.name ?? "",
      title: n.title,
      significant: n.significant,
      writtenAt: n.writtenAt,
      excerpt: plainExcerpt(n.body),
    })),
    next: rows.length > HISTORY_PAGE ? page.at(-1)!.writtenAt : null,
  };
}

/** Una nota dello storico, intera (`null`: di un progetto che non si vede, o inesistente). */
export async function getReleaseHistoryNote(id: string): Promise<ReleaseHistoryNoteView | null> {
  const me = await gate("releases.getReleaseHistoryNote");
  const n = state.releaseHistory.find((x) => x.id === id);
  if (!n || !sees(me, n.projectId)) return null;
  return {
    ...noteViewOf(me, n.repositoryId, n.projectId, n),
    projectId: n.projectId,
    projectCode: state.projectsById.get(n.projectId)!.code,
    repositoryId: n.repositoryId,
    repositoryName: state.repositories.find((r) => r.id === n.repositoryId)?.name ?? "",
    fromSha: n.fromSha,
    toSha: n.toSha,
    releaseCode: null,
  };
}
