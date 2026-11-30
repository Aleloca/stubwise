import { ApiError } from "@stubwise/api-client";
import { describe, expect, it } from "vitest";
import type { ReleaseDetail, ReleaseRow } from "@stubwise/shared";
import { createRealExplain, createRealReleases, type ReleasesApi } from "./releases";

// Area 8, F1: i rilasci sulle rotte vere, con le firme del prototipo
// (`data/releases/reads.ts`, `writes.ts`). Lo stato e i permessi li calcola il
// server; i campi che un server di prima non manda hanno il default PRUDENTE
// (nessun bottone, nessun punto, una task esistente conta come aperta).

const row = (over: Partial<ReleaseRow> = {}): ReleaseRow => ({
  id: "r1",
  code: "AUD-V3",
  projectId: "p1",
  repositoryId: "repo1",
  repositoryName: "audin/audin-app",
  prNumber: 246,
  prUrl: "https://github.com/audin/audin-app/pull/246",
  title: "Checkout",
  mergeSha: "4be1f0c27a9d",
  mergedAt: "2026-11-13T09:00:00.000Z",
  mergedById: "ada",
  mergedGitName: null,
  viaStubwise: true,
  status: { kind: "failed", since: "2026-11-13T09:05:00.000Z" },
  fixTask: null,
  ...over,
});
const detail = (over: Partial<ReleaseDetail> = {}): ReleaseDetail => ({
  ...row(),
  runs: [
    {
      id: "run1",
      name: "Deploy to production",
      status: "failed",
      url: null,
      failedStep: "Run migrations",
      startedAt: null,
      endedAt: "2026-11-13T09:05:00.000Z",
    },
  ],
  releaseNotes: "- AUD-12: Checkout",
  seenInProductionAt: null,
  permissions: { fix: true },
  ...over,
});

function fakeApi(over: Partial<ReleasesApi> = {}) {
  const calls: string[] = [];
  const api: ReleasesApi = {
    list: async (projectId) => (calls.push(`GET ${projectId}/releases`), { items: [row()] }),
    get: async (code) => (calls.push(`GET releases/${code}`), detail()),
    fix: async (code, body) => (
      calls.push(`POST releases/${code}/fix ${JSON.stringify(body)}`),
      { taskId: "t9", taskCode: "AUD-77", existing: false, noteAdded: false }
    ),
    search: async () => [],
    ...over,
  };
  return { api, calls };
}
const codeOf = async () => "AUD";

describe("i rilasci della build app (area 8, F1)", () => {
  it("l'elenco: le righe nella forma del prototipo, col codice del progetto e lo stato del server", async () => {
    const { api } = fakeApi();
    const [r] = await createRealReleases(api, codeOf).listReleases("p1");
    expect(r).toMatchObject({
      code: "AUD-V3",
      projectCode: "AUD",
      pr: { repo: "audin/audin-app", number: 246 },
      status: { kind: "failed" },
      mergedGitName: "",
      runs: [],
    });
  });

  it("i campi che il server non manda ancora: niente bottone, niente punto, task esistente aperta", async () => {
    const { api } = fakeApi({
      list: async () => ({ items: [row({ fixTask: { id: "t1", code: "AUD-70" } })] }),
    });
    const [r] = await createRealReleases(api, codeOf).listReleases("p1");
    expect(r).toMatchObject({
      canFix: false,
      waitsOnViewer: false,
      fixTask: { id: "t1", code: "AUD-70", open: true },
      productionServer: null,
    });
  });

  it("il nome intero del repository, il server di produzione col suo nome, «startFix» dal server", async () => {
    const { api } = fakeApi({
      get: async () =>
        ({
          ...detail(),
          repositoryName: "audin-app",
          repositoryFullName: "audin/audin-app",
          permissions: { fix: true, startFix: true },
          productionServer: { serverId: "s1", serverName: "web-01", reportedSha: "abc1234" },
        }) as never,
    });
    const r = await createRealReleases(api, codeOf).getRelease("AUD-V3");
    expect(r).toMatchObject({
      pr: { repo: "audin/audin-app", number: 246 },
      canStartFix: true,
      productionServer: { serverCode: "web-01", reportedSha: "abc1234" },
    });
  });

  it("il dettaglio: run senza log (P-1), il passo fallito nell'anteprima, i permessi del server", async () => {
    const { api } = fakeApi();
    const r = await createRealReleases(api, codeOf).getRelease("AUD-V3");
    expect(r).toMatchObject({
      canFix: true,
      canStartFix: false,
      fixBlock: null,
      releaseNotes: "- AUD-12: Checkout",
      fixPreview: { step: "Run migrations", relatedTaskCode: null, logLines: false },
      runs: [{ name: "Deploy to production", log: null, logHidden: false, url: "" }],
    });
  });

  it("un rilascio che non c'è o non si vede (404) è null; un progetto invisibile non ha rilasci", async () => {
    const notFound = async () => {
      throw new ApiError(404, "not_found", "not_found");
    };
    const { api } = fakeApi({ get: notFound, list: notFound });
    const releases = createRealReleases(api, codeOf);
    expect(await releases.getRelease("AUD-V99")).toBeNull();
    expect(await releases.listReleases("p1")).toEqual([]);
  });

  it("«Fai sistemare a Claude»: la nota va al server, l'esito nelle parole della pagina", async () => {
    const { api, calls } = fakeApi();
    const res = await createRealReleases(api, codeOf).fixRelease("AUD-V3", "Guarda la 0042");
    // `start`: Claude parte se il server lo permette (`runs.start`, budget); lo dice `started`.
    expect(calls).toContain('POST releases/AUD-V3/fix {"note":"Guarda la 0042","start":true}');
    expect(res).toMatchObject({
      id: "t9",
      code: "AUD-77",
      existing: false,
      noteAdded: false,
      started: false,
    });
  });

  it("gli errori del fix nelle parole del prototipo (403 forbidden, 409 col codice)", async () => {
    const releases = (status: number, code: string) =>
      createRealReleases(
        fakeApi({
          fix: async () => {
            throw new ApiError(status, code, code);
          },
        }).api,
        codeOf,
      );
    await expect(releases(403, "forbidden").fixRelease("AUD-V3")).rejects.toThrow("forbidden");
    await expect(releases(409, "not_failed").fixRelease("AUD-V3")).rejects.toThrow(
      "invalid: not_failed",
    );
  });
});

describe("«Spiega» un rilascio (area 8, F1, releases-explain)", () => {
  it("una conversazione nuova col contesto del rilascio; la mia aperta sullo stesso rilascio si riusa", async () => {
    const created: unknown[] = [];
    const explain = createRealExplain({
      mine: async () => [
        { id: "c-old", context: { kind: "release", id: "AUD-V2" } },
        { id: "c-other", context: { kind: "task", id: "AUD-12" } },
      ],
      create: async (context) => (created.push(context), { id: "c-new" }),
    });
    expect(await explain.explainRelease("AUD-V3")).toMatchObject({ id: "c-new", reused: false });
    expect(created).toEqual([{ kind: "release", id: "AUD-V3" }]);
    expect(await explain.explainRelease("AUD-V2")).toMatchObject({ id: "c-old", reused: true });
    expect(created).toHaveLength(1);
  });
});

// ⌘K (rimandi, lotto 5, voce 1; 72, 6ea466fa2): il server dà `projectCode`,
// il link del prototipo lo fa il client.
describe("la ricerca dei rilasci", () => {
  it("i risultati del server col link del dettaglio", async () => {
    const seen: string[] = [];
    const { api } = fakeApi({
      search: async (q) => (
        seen.push(q),
        [
          {
            kind: "release",
            id: "r7",
            code: "AUD-V7",
            label: "Checkout",
            projectId: "p1",
            projectCode: "AUD",
            status: "in_production",
          },
        ]
      ),
    });
    const r = createRealReleases(api, async () => "AUD");
    expect(await r.searchReleases("  v7 ")).toEqual([
      {
        kind: "release",
        id: "r7",
        code: "AUD-V7",
        label: "Checkout",
        route: "#/p/AUD/releases/AUD-V7",
        status: "in_production",
      },
    ]);
    expect(seen).toEqual(["v7"]);
    expect(await r.searchReleases(" ")).toEqual([]);
    expect(seen).toEqual(["v7"]);
  });
});

describe("rilasci unici nella build app", () => {
  const note = {
    id: "n1",
    title: "Checkout in one step",
    body: "## Changed\n- One step",
    significant: true,
    links: [{ slug: "checkout", title: "Checkout" }],
    writtenAt: "2026-11-14T02:00:00.000Z",
  };

  it("un server di prima (senza i campi nuovi): un rilascio da PR, chiuso, senza nota", async () => {
    const { api } = fakeApi();
    const r = (await createRealReleases(api, codeOf).getRelease("AUD-V3"))!;
    expect(r).toMatchObject({ origin: "pr", rewritten: false, open: false, hasNote: false, note: null });
    const [listed] = await createRealReleases(api, codeOf).listReleases("p1");
    expect(listed).toMatchObject({ origin: "pr", hasNote: false, note: null, noteSignificant: null });
  });

  it("elenco unico: `noteSignificant` dalla riga del server (null = nessuna nota ancora)", async () => {
    const { api } = fakeApi({
      list: async () => ({
        items: [
          row({ id: "a", hasNote: true, noteSignificant: false }),
          row({ id: "b", hasNote: true, noteSignificant: true }),
          row({ id: "c", hasNote: false, noteSignificant: null }),
        ],
      }),
    });
    const listed = await createRealReleases(api, codeOf).listReleases("p1");
    expect(listed.map((r) => r.noteSignificant)).toEqual([false, true, null]);
  });

  it("un push: `origin`, `rewritten`, `open` e il link al confronto passano; la nota con le pagine e lo spazio Docs", async () => {
    const spaces: string[] = [];
    const { api } = fakeApi({
      get: async () =>
        detail({
          origin: "push",
          prNumber: null,
          prUrl: "https://github.com/audin/audin-app/compare/a...b",
          fromSha: "a",
          rewritten: true,
          open: false,
          hasNote: true,
          note,
        }),
    });
    const r = (await createRealReleases(api, codeOf, async (repo) => (spaces.push(repo), "audin-app")).getRelease("AUD-V3"))!;
    expect(r).toMatchObject({
      origin: "push",
      prUrl: "https://github.com/audin/audin-app/compare/a...b",
      fromSha: "a",
      rewritten: true,
      hasNote: true,
      pr: { number: 0 },
      note: {
        id: "n1",
        title: "Checkout in one step",
        body: "## Changed\n- One step",
        significant: true,
        pages: [{ slug: "checkout", title: "Checkout", code: null }],
        docsSpace: "audin-app",
      },
    });
    expect(spaces).toEqual(["repo1"]);
  });

  it("chi non legge i Docs: le pagine toccate restano testo (nessuno spazio)", async () => {
    const { api } = fakeApi({ get: async () => detail({ note }) });
    const r = (await createRealReleases(api, codeOf, async () => null).getRelease("AUD-V3"))!;
    expect(r.note).toMatchObject({ docsSpace: null, pages: [{ slug: "checkout" }] });
  });

  it("lo storico: i filtri vanno alla rotta, il cursore torna; 404 e server di prima: vuoto", async () => {
    const seen: unknown[] = [];
    const { api } = fakeApi({
      history: async (projectId, opts) => (
        seen.push([projectId, opts]),
        {
          items: [
            { id: "h1", repositoryId: "repo1", repositoryName: "audin-app", title: "2.4.0", significant: false, writtenAt: "2026-11-01T03:00:00.000Z", excerpt: "Export" },
          ],
          next: "2026-11-01T03:00:00.000Z",
        }
      ),
    });
    const r = createRealReleases(api, codeOf);
    expect(
      await r.listReleaseHistory("p1", { q: " export ", repositoryId: "repo1", significant: true, before: "2026-11-20T00:00:00.000Z" }),
    ).toEqual({
      items: [{ id: "h1", repositoryId: "repo1", repositoryName: "audin-app", title: "2.4.0", significant: false, writtenAt: "2026-11-01T03:00:00.000Z", excerpt: "Export" }],
      next: "2026-11-01T03:00:00.000Z",
    });
    await r.listReleaseHistory("p1", { q: " ", significant: false });
    expect(seen).toEqual([
      ["p1", { q: "export", repositoryId: "repo1", significant: true, before: "2026-11-20T00:00:00.000Z" }],
      ["p1", {}],
    ]);
    const hidden = createRealReleases(
      fakeApi({ history: async () => { throw new ApiError(404, "not_found", "not_found"); } }).api,
      codeOf,
    );
    expect(await hidden.listReleaseHistory("p1")).toEqual({ items: [], next: null });
    expect(await createRealReleases(fakeApi().api, codeOf).listReleaseHistory("p1")).toEqual({ items: [], next: null });
  });

  it("una nota dello storico: il codice del progetto e lo spazio Docs; 404 = null", async () => {
    const { api } = fakeApi({
      historyNote: async () => ({
        ...note,
        projectId: "p1",
        repositoryId: "repo1",
        repositoryName: "audin-app",
        fromSha: null,
        toSha: "b",
        releaseCode: null,
      }),
    });
    expect(await createRealReleases(api, codeOf, async () => "audin-app").getReleaseHistoryNote("n1")).toMatchObject({
      id: "n1",
      projectCode: "AUD",
      repositoryName: "audin-app",
      toSha: "b",
      releaseCode: null,
      docsSpace: "audin-app",
      pages: [{ slug: "checkout", title: "Checkout" }],
    });
    const missing = createRealReleases(
      fakeApi({ historyNote: async () => { throw new ApiError(404, "not_found", "not_found"); } }).api,
      codeOf,
    );
    expect(await missing.getReleaseHistoryNote("n1")).toBeNull();
  });

  it("⌘K: una nota dello storico si apre nell'elenco unico (`?note=`); un tipo sconosciuto non dà righe", async () => {
    const { api } = fakeApi({
      search: async () =>
        [
          { kind: "release_note", id: "n 1", label: "2.4.0", projectId: "p1", projectCode: "AUD", writtenAt: "2026-11-01T03:00:00.000Z" },
          { kind: "future_kind", id: "x" },
        ] as never,
    });
    expect(await createRealReleases(api, codeOf).searchReleases("export")).toEqual([
      { kind: "release_note", id: "n 1", label: "2.4.0", route: "#/p/AUD/releases?note=n%201", writtenAt: "2026-11-01T03:00:00.000Z" },
    ]);
  });
});
