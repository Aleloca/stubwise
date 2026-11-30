import type {
  ReleaseDetail,
  ReleaseHistoryNote,
  ReleaseHistoryRow,
  ReleaseNote,
  ReleaseNoteSearchResult as ServerReleaseNoteSearchResult,
  ReleaseRow,
  ReleaseSearchResult as ServerReleaseSearchResult,
  ReleaseStatus,
} from "@stubwise/shared";
import type { Conversation } from "../../model";
import { releaseHref, releaseNoteHref } from "../../hrefs";
import type {
  FixResult,
  ReleaseHistoryNoteView,
  ReleaseHistoryPage,
  ReleaseHistoryQuery,
  ReleaseNoteSearchResult,
  ReleaseNoteView,
  ReleaseSearchResult,
  ReleaseView,
} from "../../releases";
import { inPrototypeWords, orNull } from "./automationRefs";

// I rilasci della build app (area 8, F1) sopra le rotte vere, con le firme
// del prototipo (`data/releases/reads.ts`, `writes.ts`). Lo stato DERIVATO e
// i permessi li calcola il server (il client li legge, non li deduce). I
// campi che un server di prima non manda hanno il default PRUDENTE: nessun
// bottone, nessun punto nella colonna, una task di riparazione esistente
// conta come aperta. Il log delle run non c'è nell'app (P-1 = a): solo il
// link al provider.

/** I campi che le pagine leggono e che il server aggiunge in S5/S7 (facoltativi). */
interface RowExtras {
  repositoryFullName?: string;
  fixTask: { id: string; code: string; title?: string; open?: boolean } | null;
  permissions?: { fix?: boolean; startFix?: boolean };
  waitsOnViewer?: boolean;
}
interface DetailExtras extends RowExtras {
  relatedTaskCode?: string | null;
  fixBlock?: { reason: "monthly_budget" } | null;
  productionServer?: { serverId: string; serverName: string; reportedSha: string | null } | null;
}

/** Le rotte (sul client vero: `client.releases`, S12). */
export interface ReleasesApi {
  list(projectId: string): Promise<{ items: ReleaseRow[] }>;
  get(code: string): Promise<ReleaseDetail>;
  fix(
    code: string,
    body: { note?: string; start?: boolean },
  ): Promise<{
    taskId: string;
    taskCode: string;
    existing?: boolean;
    noteAdded?: boolean;
    started?: boolean;
  }>;
  /** ⌘K (rimandi, lotto 5): `GET /api/releases/search?q=`; dai rilasci unici anche le note dello storico. */
  search(q: string): Promise<(ServerReleaseSearchResult | ServerReleaseNoteSearchResult)[]>;
  /** Rilasci unici: lo storico delle note di un progetto (`GET /api/projects/:id/release-history`). */
  history?(
    projectId: string,
    opts: ReleaseHistoryQuery,
  ): Promise<{ items: ReleaseHistoryRow[]; next: string | null }>;
  /** Una nota dello storico (`GET /api/release-notes/:id`). */
  historyNote?(id: string): Promise<ReleaseHistoryNote>;
}

/**
 * La chiave dello spazio Docs di un repository (il suo slug) per chi guarda,
 * per i link di «Pages touched»; `null` se non ne legge i Docs.
 */
export type DocsSpaceKeyOf = (repositoryId: string) => Promise<string | null>;

/** La nota del server nella forma delle pagine; le pagine toccate sono i `links` (slug e titolo). */
function noteViewOf(note: ReleaseNote, docsSpace: string | null): ReleaseNoteView {
  return {
    id: note.id,
    title: note.title,
    body: note.body,
    significant: note.significant,
    writtenAt: note.writtenAt,
    pages: (note.links ?? []).map((l) => ({ slug: l.slug, title: l.title, code: null })),
    docsSpace,
  };
}

function viewOf(
  r: (ReleaseRow & RowExtras) | (ReleaseDetail & DetailExtras),
  projectCode: string,
  docsSpace: string | null = null,
): ReleaseView {
  const d = "runs" in r ? (r as ReleaseDetail & DetailExtras) : null;
  // Rilasci unici: un server di prima non manda i campi nuovi (un rilascio da PR, senza nota).
  const note = d?.note ? noteViewOf(d.note, docsSpace) : null;
  const runs = (d?.runs ?? []).map((x) => ({
    id: x.id,
    name: x.name,
    status: x.status,
    url: x.url ?? "",
    failedStep: x.failedStep,
    log: null,
    logHidden: false,
    startedAt: x.startedAt ?? r.mergedAt,
    endedAt: x.endedAt,
  }));
  const failed = runs.find((x) => x.status === "failed");
  return {
    id: r.id,
    code: r.code,
    projectId: r.projectId,
    repositoryId: r.repositoryId,
    // `owner/repo` (il nome da solo da un server di prima).
    pr: { repo: r.repositoryFullName ?? r.repositoryName, number: r.prNumber ?? 0 },
    // Della PR o, per un push, del confronto delle modifiche (mai inventato: "" = nessun link).
    prUrl: r.prUrl ?? "",
    origin: r.origin ?? "pr",
    fromSha: r.fromSha ?? null,
    rewritten: r.rewritten ?? false,
    open: r.open ?? false,
    hasNote: r.hasNote ?? note !== null,
    // Un server di prima non lo manda: dalla nota del dettaglio, se c'è (se no «non si sa» = nessuna nota).
    noteSignificant: r.noteSignificant ?? (note ? note.significant : null),
    note,
    title: r.title,
    mergeSha: r.mergeSha,
    mergedAt: r.mergedAt,
    mergedById: r.mergedById,
    mergedGitName: r.mergedGitName ?? "",
    viaStubwise: r.viaStubwise,
    runs,
    seenInProductionAt: d?.seenInProductionAt ?? null,
    fixTaskId: r.fixTask?.id ?? null,
    releaseNotes: d?.releaseNotes ?? null,
    projectCode,
    status: r.status as ReleaseStatus,
    fixTask: r.fixTask
      ? {
          id: r.fixTask.id,
          code: r.fixTask.code,
          title: r.fixTask.title ?? r.fixTask.code,
          open: r.fixTask.open ?? true,
        }
      : null,
    fixPreview: {
      step: failed?.failedStep ?? null,
      relatedTaskCode: d?.relatedTaskCode ?? null,
      logLines: false,
    },
    canFix: r.permissions?.fix ?? false,
    canStartFix: r.permissions?.startFix ?? false,
    fixBlock: d?.fixBlock ?? null,
    waitsOnViewer: r.waitsOnViewer ?? false,
    // Il server vero non ha un codice `SRV-n`: la pagina mostra il nome.
    productionServer: d?.productionServer
      ? { serverCode: d.productionServer.serverName, reportedSha: d.productionServer.reportedSha }
      : null,
  };
}

export function createRealReleases(
  api: ReleasesApi,
  /** Il codice di un progetto (`AUD`) dal suo id, per i link delle pagine. */
  projectCodeOf: (projectId: string) => Promise<string>,
  /** Lo spazio Docs di un repository per i link delle pagine toccate (assente: testo). */
  docsSpaceOf: DocsSpaceKeyOf = async () => null,
) {
  /** Lo spazio Docs per i link della nota, solo se c'è una nota da mostrare. */
  const spaceFor = async (d: ReleaseDetail) =>
    d.note && (d.note.links ?? []).length > 0
      ? await docsSpaceOf(d.repositoryId).catch(() => null)
      : null;

  return {
    async listReleases(projectId: string): Promise<ReleaseView[]> {
      // Un progetto invisibile (404) non ha rilasci, come nel prototipo.
      const page = await orNull(() => api.list(projectId));
      if (!page) return [];
      const code = await projectCodeOf(projectId);
      return page.items.map((r) => viewOf(r, code));
    },

    /** Una riga dell'elenco nella forma del prototipo (la Home «Rilasci»). */
    async fromRow(row: ReleaseRow): Promise<ReleaseView> {
      return viewOf(row, await projectCodeOf(row.projectId));
    },

    async getRelease(code: string): Promise<ReleaseView | null> {
      const d = await orNull(() => api.get(code));
      return d ? viewOf(d, await projectCodeOf(d.projectId), await spaceFor(d)) : null;
    },

    /** «Fai sistemare a Claude»: le pagine leggono codice ed esito (`existing`, `noteAdded`). */
    async fixRelease(code: string, note?: string): Promise<FixResult> {
      const res = await inPrototypeWords(() =>
        // `start`: Claude parte se il server lo permette (`runs.start`, budget).
        api.fix(code, { ...(note?.trim() ? { note: note.trim() } : {}), start: true }),
      );
      return {
        id: res.taskId,
        code: res.taskCode,
        existing: res.existing ?? false,
        noteAdded: res.noteAdded ?? false,
        started: res.started ?? false,
      } as FixResult;
    },

    /** ⌘K: i rilasci e le note dello storico trovati dal server; il link lo fa il client (`projectCode`). */
    async searchReleases(q: string): Promise<(ReleaseSearchResult | ReleaseNoteSearchResult)[]> {
      const needle = q.trim();
      if (!needle) return [];
      return (await api.search(needle)).flatMap(
        (r): (ReleaseSearchResult | ReleaseNoteSearchResult)[] => {
          if (r.kind === "release_note") {
            return [
              {
                kind: "release_note" as const,
                id: r.id,
                label: r.label,
                route: releaseNoteHref(r.projectCode, r.id),
                writtenAt: r.writtenAt,
              },
            ];
          }
          // Un tipo che questo client non conosce (un server più nuovo) non ha una riga.
          if (r.kind !== "release") return [];
          return [
            {
              kind: "release" as const,
              id: r.id,
              code: r.code,
              label: r.label,
              route: releaseHref(r.projectCode, r.code),
              status: r.status,
            },
          ];
        },
      );
    },

    /** Rilasci unici: lo storico delle note; un progetto invisibile (404) o un server di prima non ne ha. */
    async listReleaseHistory(
      projectId: string,
      query: ReleaseHistoryQuery = {},
    ): Promise<ReleaseHistoryPage> {
      if (!api.history) return { items: [], next: null };
      const opts: ReleaseHistoryQuery = {
        ...(query.q?.trim() ? { q: query.q.trim() } : {}),
        ...(query.repositoryId ? { repositoryId: query.repositoryId } : {}),
        ...(query.significant ? { significant: true } : {}),
        ...(query.before ? { before: query.before } : {}),
      };
      const page = await orNull(() => api.history!(projectId, opts));
      if (!page) return { items: [], next: null };
      return {
        items: page.items.map((n) => ({
          id: n.id,
          repositoryId: n.repositoryId,
          repositoryName: n.repositoryName,
          title: n.title,
          significant: n.significant,
          writtenAt: n.writtenAt,
          excerpt: n.excerpt,
        })),
        next: page.next ?? null,
      };
    },

    /** Una nota dello storico (`null`: invisibile o inesistente, 404). */
    async getReleaseHistoryNote(id: string): Promise<ReleaseHistoryNoteView | null> {
      if (!api.historyNote) return null;
      const n = await orNull(() => api.historyNote!(id));
      if (!n) return null;
      const space =
        (n.links ?? []).length > 0 ? await docsSpaceOf(n.repositoryId).catch(() => null) : null;
      return {
        ...noteViewOf(n, space),
        projectId: n.projectId,
        projectCode: await projectCodeOf(n.projectId),
        repositoryId: n.repositoryId,
        repositoryName: n.repositoryName,
        fromSha: n.fromSha ?? null,
        toSha: n.toSha ?? null,
        releaseCode: n.releaseCode ?? null,
      };
    },
  };
}

/** Le conversazioni con Claude che «Spiega» usa (sul client vero: `client.claude.conversations`). */
export interface ExplainApi {
  /** Le mie conversazioni aperte (non archiviate), col loro contesto. */
  mine(): Promise<{ id: string; context: { kind: string; id: string } | null }[]>;
  create(context: { kind: "release"; id: string }): Promise<{ id: string }>;
}

/**
 * «Spiega» (area 8, F1, `releases-explain`): una conversazione libera con
 * Claude col contesto del rilascio (`{kind: "release", id: <codice>}`, che
 * Claude legge col tool `read_release` di 72), o la mia già aperta sullo
 * stesso rilascio, come il prototipo. La domanda la manda la pagina.
 */
export function createRealExplain(api: ExplainApi) {
  return {
    async explainRelease(code: string): Promise<Conversation & { reused: boolean }> {
      const open = (await inPrototypeWords(() => api.mine())).find(
        (c) => c.context?.kind === "release" && c.context.id === code,
      );
      if (open) return { id: open.id, reused: true } as Conversation & { reused: boolean };
      const created = await inPrototypeWords(() => api.create({ kind: "release", id: code }));
      return { id: created.id, reused: false } as Conversation & { reused: boolean };
    },
  };
}
