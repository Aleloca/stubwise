import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { docs, forgetDocsCaches } from "./docs";
import { resolveCitations } from "./claudeChat";
import { installFakeServer, me, ME_ID, PROJECT_ID, serverProject } from "./fakeServer";
import { getSessionPerson } from "./session";

// I Docs nella build app (area 5, fetta 1): gli spazi, l'albero, la pagina, la
// ricerca, il brief e la pagina iniziale del progetto, letti dalle rotte del
// server nella forma del prototipo. Chi legge e chi scrive lo dice il server
// (i permessi di progetto di chi guarda); un campo che il server non dà resta
// vuoto (le differenze stanno nella parità).

const REPO = "7f1c2a1e-0000-4000-8000-0000000000a1";
const P1 = "7f1c2a1e-0000-4000-8000-0000000000b1";
const P2 = "7f1c2a1e-0000-4000-8000-0000000000b2";
const P3 = "7f1c2a1e-0000-4000-8000-0000000000b3";
const REL = "7f1c2a1e-0000-4000-8000-0000000000b9";

const space = { repositoryId: REPO, slug: "audin-app", name: "audin-app", pageCount: 3, lastGenerationAt: null, lastCommitSha: null };
const node = (over: Record<string, unknown>) => ({
  id: P1,
  slug: "guide",
  title: "Guide",
  kind: "functional",
  parentId: null,
  position: 0,
  sourcePath: null,
  isManual: false,
  createdAt: "2026-11-01T10:00:00.000Z",
  viewCount: 0,
  significant: null,
  code: "AUD-D1",
  ...over,
});
const tree = [
  node({}),
  node({ id: P2, slug: "dialer", title: "Dialer", parentId: P1, code: "AUD-D2", viewCount: 7 }),
  node({ id: P3, slug: "notes", title: "Team notes", kind: "manual", isManual: true, code: "AUD-D3" }),
  node({ id: REL, slug: "release-2026-11-10", title: "Nov 10", kind: "releases", significant: true, code: null }),
];
const page = (over: Record<string, unknown> = {}) => ({
  id: P2,
  slug: "dialer",
  title: "Dialer",
  kind: "functional",
  parentId: P1,
  position: 0,
  sourcePath: "src/dialer",
  body: "# Dialer\n\nCalls the leads in order.\n",
  isManual: false,
  commitSha: "abc123",
  commitUrl: null,
  links: [{ type: "related", slug: "notes", title: "Team notes" }],
  updatedAt: "2026-11-09T10:00:00.000Z",
  createdAt: "2026-11-01T10:00:00.000Z",
  viewCount: 7,
  significant: null,
  staleSince: [{ sha: "def456", subject: "Rework dialer", summary: "", committedAt: "2026-11-10T09:00:00.000Z" }],
  code: "AUD-D2",
  ...over,
});
const highlights = {
  countsByKind: { technical: 0, functional: 2, product: 0, manual: 1, releases: 1 },
  topViewed: [{ slug: "dialer", title: "Dialer", kind: "functional", viewCount: 7, code: "AUD-D2" }],
  recentlyUpdated: [{ slug: "notes", title: "Team notes", kind: "manual", viewCount: 0, code: "AUD-D3" }],
  latestReleases: [],
};

beforeEach(() => {
  setAppClientForTests(null);
  forgetDocsCaches();
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

function install(routes: Record<string, unknown> = {}, permissions = ["docs.view", "docs.edit"]) {
  return installFakeServer({
    "GET /api/auth/me": { body: me({ projectPermissions: { [PROJECT_ID]: permissions } }) },
    "GET /api/projects": { body: [serverProject({ memberIds: [ME_ID] })] },
    [`GET /api/projects/${PROJECT_ID}/docs/spaces`]: { body: [space] },
    "GET /api/docs/spaces": { body: [{ ...space, projectId: PROJECT_ID }] },
    [`GET /api/repositories/${REPO}/docs/tree`]: { body: tree },
    [`GET /api/repositories/${REPO}/docs/highlights`]: { body: highlights },
    [`GET /api/repositories/${REPO}/docs/status`]: { body: { generation: null, latestJob: null, pinnedProvider: null } },
    [`GET /api/repositories/${REPO}/docs/brief`]: { status: 404, body: { code: "not_found", message: "x" } },
    [`GET /api/repositories/${REPO}/docs/pages/dialer`]: { body: page() },
    [`POST /api/repositories/${REPO}/docs/pages/dialer/view`]: { status: 204 },
    ...routes,
  } as Parameters<typeof installFakeServer>[0]);
}

describe("gli spazi e l'albero", () => {
  it("lo spazio di un repository: pagine, manuali, più lette e recenti, i permessi di chi guarda", async () => {
    install();
    await getSessionPerson();
    const [view] = await docs.listDocSpaces(PROJECT_ID);
    expect(view).toMatchObject({
      repositoryId: REPO,
      projectId: PROJECT_ID,
      name: "audin-app",
      pageCount: 3,
      manualOnly: false,
      permissions: { edit: true, generate: false, manageRepository: false },
      chatAvailable: true,
      generation: { status: "never" },
      brief: null,
    });
    expect(view!.mostRead.map((p) => p.code)).toEqual(["AUD-D2"]);
    expect(view!.recent.map((p) => p.code)).toEqual(["AUD-D3"]);
    // Rilasci unici: le note di rilascio non stanno più negli spazi dei Docs.
    expect(view).not.toHaveProperty("releases");
  });

  it("l'albero: le quattro categorie; una pagina figlia sta sotto il titolo della madre", async () => {
    install();
    await getSessionPerson();
    const categories = await docs.listDocTree(REPO);
    expect(categories.map((c) => [c.kind, c.count])).toEqual([
      ["technical", 0],
      ["functional", 2],
      ["product", 0],
      ["manual", 1],
    ]);
    const functional = categories.find((c) => c.kind === "functional")!;
    const folder = functional.nodes.find((n) => n.page === null)!;
    expect(folder.name).toBe("Guide");
    expect(folder.children.map((c) => c.page?.code)).toEqual(["AUD-D2"]);
  });

  it("un progetto senza Docs per chi guarda: nessuno spazio", async () => {
    install({ [`GET /api/projects/${PROJECT_ID}/docs/spaces`]: { status: 404, body: { code: "not_found", message: "x" } } });
    await getSessionPerson();
    expect(await docs.listDocSpaces(PROJECT_ID)).toEqual([]);
  });
});

describe("la pagina", () => {
  it("il corpo, il codice, i commit dopo l'aggiornamento, i collegamenti risolti sull'albero", async () => {
    install();
    await getSessionPerson();
    const view = (await docs.getDocPage(REPO, "dialer"))!;
    expect(view).toMatchObject({
      id: P2,
      code: "AUD-D2",
      projectId: PROJECT_ID,
      repositoryId: REPO,
      kind: "functional",
      path: "Guide",
      documentsPath: "src/dialer",
      generatedAtCommit: "abc123",
      views: 7,
      repositoryName: "audin-app",
      staleCommits: [{ sha: "def456", message: "Rework dialer", at: "2026-11-10T09:00:00.000Z" }],
      permissions: { edit: false, delete: false },
    });
    expect(view.excerpt).toBe("Calls the leads in order.");
    expect(view.resolvedLinks).toMatchObject([{ type: "related", page: { code: "AUD-D3", slug: "notes" } }]);
  });

  it("una manuale si modifica ed elimina con docs.edit; una pagina che non c'è è null", async () => {
    install({
      [`GET /api/repositories/${REPO}/docs/pages/notes`]: {
        body: page({ id: P3, slug: "notes", title: "Team notes", kind: "manual", isManual: true, parentId: null, links: null, staleSince: null, code: "AUD-D3" }),
      },
    });
    await getSessionPerson();
    expect((await docs.getDocPage(REPO, "notes"))!.permissions).toEqual({ edit: true, delete: true });
    expect(await docs.getDocPage(REPO, "missing")).toBeNull();
  });

  it("aprirla registra una visita (fire-and-forget)", async () => {
    const { seen } = install();
    await getSessionPerson();
    await docs.getDocPage(REPO, "dialer");
    await docs.recordDocView(P2);
    expect(seen.some((r) => r.method === "POST" && r.path === `/api/repositories/${REPO}/docs/pages/dialer/view`)).toBe(true);
  });
});

describe("la ricerca e il brief", () => {
  it("la ricerca del progetto: la pagina, il repository, il codice e il passaggio", async () => {
    install({
      [`GET /api/projects/${PROJECT_ID}/docs/search`]: {
        body: [
          {
            slug: "dialer",
            title: "Dialer",
            kind: "functional",
            snippet: "Calls the leads in order.",
            score: 0.9,
            source: "hybrid",
            repositoryId: REPO,
            repositorySlug: "audin-app",
            repositoryName: "audin-app",
            code: "AUD-D2",
          },
        ],
      },
    });
    await getSessionPerson();
    const hits = await docs.searchDocs("dialer", { repositoryId: REPO });
    expect(hits).toMatchObject([
      { page: { code: "AUD-D2", slug: "dialer", repositoryId: REPO }, repositoryName: "audin-app", projectCode: "AUD", passage: "Calls the leads in order." },
    ]);
  });

  it("il brief nella forma del prototipo; un campo che il server non dà resta vuoto", async () => {
    install({
      [`GET /api/repositories/${REPO}/docs/brief`]: {
        body: {
          brief: {
            identity: "A dialer for sales teams.",
            actors: [{ name: "Agent", description: "Calls leads", internal: false }],
            surfaces: [{ name: "Web app", type: "web", rootPath: "apps/web", audience: "Agents", internal: false }],
            glossary: [{ term: "Lead", definition: "A contact to call" }],
            invariants: ["A lead is called once a day"],
            confidentialFacts: [{ fact: "Uses provider X", reason: "contract", source: "src/x.ts", avoid: "naming X" }],
            journeys: [{ actor: "Agent", title: "Call a lead", summary: "Open, call, log" }],
            existingSources: ["README.md"],
          },
          generation: { createdAt: "2026-11-01T10:00:00.000Z", commitSha: null },
          productExclusions: [{ title: "Billing", fact: "internal only" }],
        },
      },
    });
    await getSessionPerson();
    expect(await docs.getRepoBrief(REPO)).toEqual({
      identity: "A dialer for sales teams.",
      actors: [{ name: "Agent", description: "Calls leads" }],
      surfaces: [{ name: "Web app", audience: "Agents" }],
      glossary: [{ term: "Lead", definition: "A contact to call" }],
      invariants: ["A lead is called once a day"],
      journeys: [{ name: "Call a lead", steps: ["Open, call, log"] }],
      sources: [{ label: "README.md", path: "README.md" }],
      confidentialFacts: [{ fact: "Uses provider X", reason: "contract", where: "src/x.ts", mustNotAppearAs: "naming X" }],
      excludedPages: [{ title: "Billing", reason: "internal only" }],
    });
  });
});

describe("la pagina iniziale del progetto", () => {
  it("gli spazi, «inizia da qui», le decisioni recenti col totale vero, nessuno spazio Prodotto", async () => {
    install({
      [`GET /api/projects/${PROJECT_ID}/decisions`]: {
        body: [
          {
            id: "7f1c2a1e-0000-4000-8000-0000000000c1",
            projectId: PROJECT_ID,
            source: "manual",
            ticketId: null,
            ticketNumber: null,
            title: "Use the new dialer",
            context: null,
            decision: "Yes",
            consequences: null,
            decidedBy: null,
            decidedAt: "2026-11-10T10:00:00.000Z",
            supersededById: null,
            createdAt: "2026-11-10T10:00:00.000Z",
          },
        ],
      },
    });
    await getSessionPerson();
    const home = (await docs.getProjectDocsHome(PROJECT_ID))!;
    expect(home).toMatchObject({
      projectId: PROJECT_ID,
      startHere: { repositoryId: REPO, name: "audin-app", hasBrief: false },
      chatAvailable: true,
      product: null,
      decisions: { total: 1, recent: [{ title: "Use the new dialer" }] },
    });
    expect(home.spaces).toHaveLength(1);
    // Rilasci unici: niente «What's new» delle note nella home dei Docs.
    expect(home).not.toHaveProperty("whatsNew");
  });
});

describe("le pagine manuali e la generazione", () => {
  const manual = (over: Record<string, unknown> = {}) =>
    page({ id: P3, slug: "notes", title: "Team notes", kind: "manual", isManual: true, parentId: null, links: null, staleSince: null, sourcePath: null, commitSha: null, code: "AUD-D3", ...over });

  it("crea, modifica ed elimina una manuale con le rotte di oggi; il codice resta", async () => {
    const { seen } = install({
      [`POST /api/repositories/${REPO}/docs/manual`]: { status: 201, body: manual() },
      [`PATCH /api/repositories/${REPO}/docs/manual/${P3}`]: { body: manual({ title: "Team notes v2", body: "New" }) },
      [`DELETE /api/repositories/${REPO}/docs/manual/${P3}`]: { status: 204 },
    });
    await getSessionPerson();
    await docs.listDocTree(REPO);
    const created = await docs.createManualPage(REPO, { title: "Team notes", slug: "notes", body: "# Notes" });
    expect(created).toMatchObject({ id: P3, code: "AUD-D3", kind: "manual", slug: "notes", repositoryId: REPO, projectId: PROJECT_ID });
    const updated = await docs.updateManualPage(P3, { title: "Team notes v2", slug: "notes", body: "New" });
    expect(updated).toMatchObject({ code: "AUD-D3", title: "Team notes v2" });
    await docs.deleteManualPage(P3);
    expect(seen.filter((r) => r.method !== "GET").map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", `/api/repositories/${REPO}/docs/manual`, { title: "Team notes", slug: "notes", body: "# Notes" }],
      ["PATCH", `/api/repositories/${REPO}/docs/manual/${P3}`, { title: "Team notes v2", body: "New" }],
      ["DELETE", `/api/repositories/${REPO}/docs/manual/${P3}`, undefined],
    ]);
  });

  it("i rifiuti negli errori del form: slug già usato; lo slug di una pagina non cambia", async () => {
    install({
      [`POST /api/repositories/${REPO}/docs/manual`]: { status: 409, body: { code: "doc_page_slug_conflict", message: "x" } },
      [`GET /api/repositories/${REPO}/docs/pages/notes`]: { body: manual() },
    });
    await getSessionPerson();
    await expect(docs.createManualPage(REPO, { title: "Notes", slug: "notes", body: "" })).rejects.toThrow("slug_conflict");
    await docs.getDocPage(REPO, "notes");
    await expect(docs.updateManualPage(P3, { title: "Notes", slug: "renamed", body: "" })).rejects.toThrow("slug_fixed");
  });

  it("avvia e riprende la generazione: lo stato riletto dal server; i rifiuti del prototipo", async () => {
    const job = { id: "7f1c2a1e-0000-4000-8000-0000000000f1", status: "queued", trigger: "manual", error: null, createdAt: "2026-11-11T10:00:00.000Z", startedAt: null, finishedAt: null };
    let generated = false;
    const { seen } = install({
      [`POST /api/repositories/${REPO}/docs/generate`]: () => {
        generated = true;
        return { status: 202, body: job };
      },
      [`GET /api/repositories/${REPO}/docs/status`]: () => ({ body: { generation: null, latestJob: generated ? job : null, pinnedProvider: null } }),
      [`POST /api/repositories/${REPO}/docs/resume`]: { status: 409, body: { code: "generation_not_paused", message: "x" } },
    });
    await getSessionPerson();
    expect(await docs.startGeneration(REPO)).toMatchObject({ status: "queued" });
    expect(seen.some((r) => r.method === "POST" && r.path.endsWith("/docs/generate"))).toBe(true);
    await expect(docs.resumeGeneration(REPO)).rejects.toThrow("generation not paused");
    expect(docs.generationHistory(REPO)).toEqual([]);
  });
});

// Lotto 7, §2 (decisione del maintainer, 24 nov 2026): la risposta cresce
// mentre arriva. Lo stream SSE del server (`delta`, poi `done` con le fonti, o
// `error`), letto con `parseDocsChatFrame` di shared; sul desktop dal main.
describe("la chat dei Docs in streaming", () => {
  const SESSION = "7f1c2a1e-0000-4000-8000-0000000000e9";
  const source = { slug: "dialer", title: "Dialer", kind: "functional", repositoryId: REPO, repositorySlug: "audin-app", repositoryName: "audin-app", code: "AUD-D2" };
  const sse = (...events: unknown[]) => ({
    contentType: "text/event-stream",
    body: events.map((e) => (typeof e === "string" ? e : `data: ${JSON.stringify(e)}\n\n`)).join(""),
  });
  const deltas = [
    { type: "delta", text: "The dialer " },
    ": ping\n\n",
    { type: "delta", text: "calls leads in order (AUD-D2)." },
  ];

  it("la domanda del progetto: il testo che cresce, poi le pagine citate col codice e il link", async () => {
    const { seen } = install({
      [`POST /api/projects/${PROJECT_ID}/docs/chat`]: sse(...deltas, { type: "done", sessionId: SESSION, citations: [source], productSources: [] }),
    });
    await getSessionPerson();
    const texts: string[] = [];
    const out = await docs.askDocs({ projectId: PROJECT_ID, question: "How does the dialer work?" }, (t) => texts.push(t));
    // Lo streaming è il default del server: niente `?stream=false`.
    expect(seen.find((r) => r.method === "POST")).toMatchObject({
      path: `/api/projects/${PROJECT_ID}/docs/chat`,
      body: { message: "How does the dialer work?" },
    });
    expect(texts).toEqual(["The dialer ", "The dialer calls leads in order (AUD-D2)."]);
    expect(out.text).toBe("The dialer calls leads in order (AUD-D2).");
    expect(out.sources).toEqual([{ pageId: out.refs[0]!.id, repositoryName: "audin-app" }]);
    expect(await resolveCitations(out.refs)).toMatchObject([
      { kind: "doc", visible: true, code: "AUD-D2", name: "Dialer", route: "#/p/AUD/docs/audin-app/dialer" },
    ]);
  });

  it("le pagine di prodotto citate (`productSources`, F3): una citazione `doc` col codice -D che apre la pagina di prodotto", async () => {
    const PAGE = "aaaaaaaa-0000-4000-8000-000000000001";
    install({
      [`POST /api/projects/${PROJECT_ID}/docs/chat`]: sse(...deltas, {
        type: "done",
        sessionId: SESSION,
        citations: [source],
        productSources: [{ pageId: PAGE, code: "AUD-D5", title: "Sign-in" }],
      }),
    });
    await getSessionPerson();
    const out = await docs.askDocs({ projectId: PROJECT_ID, question: "How do customers sign in?" });
    expect(out.refs).toHaveLength(2);
    // Prima le pagine di prodotto, poi quelle dei repository, come il prototipo (review di R11-3, 9).
    expect(out.sources[0]).toEqual({ pageId: out.refs[0]!.id, repositoryName: "", space: "product" });
    expect(out.sources[1]).toEqual({ pageId: out.refs[1]!.id, repositoryName: "audin-app" });
    expect(await resolveCitations([out.refs[0]!])).toMatchObject([
      { kind: "doc", visible: true, code: "AUD-D5", name: "Sign-in", route: "#/p/AUD/docs/product/AUD-D5" },
    ]);
  });

  it("la domanda di un repository va alla sua chat; senza provider è «chat_unavailable»", async () => {
    const { seen } = install({
      [`POST /api/repositories/${REPO}/docs/chat`]: { status: 503, body: { code: "chat_unavailable", message: "x" } },
    });
    await getSessionPerson();
    await expect(docs.askDocs({ projectId: PROJECT_ID, repositoryId: REPO, question: "Hi" })).rejects.toThrow("chat_unavailable");
    expect(seen.some((r) => r.path === `/api/repositories/${REPO}/docs/chat`)).toBe(true);
  });

  it("un errore a metà, o uno stream che finisce senza `done`: la risposta non c'è", async () => {
    install({ [`POST /api/projects/${PROJECT_ID}/docs/chat`]: sse(deltas[0], { type: "error", message: "x" }) });
    await getSessionPerson();
    await expect(docs.askDocs({ projectId: PROJECT_ID, question: "Hi" })).rejects.toThrow("failed");
    install({ [`POST /api/projects/${PROJECT_ID}/docs/chat`]: sse(deltas[0]) });
    await getSessionPerson();
    await expect(docs.askDocs({ projectId: PROJECT_ID, question: "Hi" })).rejects.toThrow("failed");
  });

  it("sul desktop passa dal main (`openStream`), col corpo e i frame `docsChat`", async () => {
    install({});
    await getSessionPerson();
    const opened: { path: string; body: unknown }[] = [];
    vi.stubGlobal("stubwise", {
      openStream: (path: string, onMessage: (m: unknown) => void, options?: { body?: unknown }) => {
        opened.push({ path, body: options?.body });
        queueMicrotask(() => {
          onMessage({ type: "open" });
          onMessage({ type: "docsChat", events: [{ type: "delta", text: "Ciao " }] });
          onMessage({ type: "docsChat", events: [{ type: "delta", text: "Bob" }] });
          onMessage({ type: "docsChat", events: [{ type: "done", sessionId: SESSION, sources: [], productSources: [] }] });
          onMessage({ type: "end", reason: "closed", fatal: false });
        });
        return () => undefined;
      },
    });
    try {
      const texts: string[] = [];
      const out = await docs.askDocs({ projectId: PROJECT_ID, question: "Hi" }, (t) => texts.push(t));
      expect(opened).toEqual([{ path: `/api/projects/${PROJECT_ID}/docs/chat`, body: { message: "Hi" } }]);
      expect(texts).toEqual(["Ciao ", "Ciao Bob"]);
      expect(out.text).toBe("Ciao Bob");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("il grafo del codice", () => {
  const graph = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    status: "done",
    commitSha: "abc",
    nodeCount: 120,
    edgeCount: 300,
    communityCount: 2,
    labeled: true,
    generatedAt: "2026-11-10T10:00:00.000Z",
    setupPrUrl: "https://git.example/acme/app/pull/9",
    error: null,
    jobPending: false,
    setupPrJobPending: false,
    setupPrError: null,
    ...over,
  });
  const report = [
    "# Graph Report - app (2026-11-10)",
    "## Communities (2 total, 0 thin omitted)",
    "",
    '### Community 0 - "dialer.ts"',
    "Cohesion: 0.10",
    "Nodes (12): Dialer, callNext(), Lead (+9 more)",
    "",
    '### Community 1 - "api.ts"',
    "Cohesion: 0.20",
    "Nodes (30): request(), ApiError (+28 more)",
  ].join("\n");

  it("lo stato nello spazio: pronto coi conteggi, la PR di setup, le comunità dalla più grande", async () => {
    install({
      [`GET /api/repositories/${REPO}/graph`]: { body: graph() },
      [`GET /api/repositories/${REPO}/graph/report`]: { body: report, contentType: "text/markdown; charset=utf-8" },
    });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    const view = (await docs.getDocSpace(REPO))!;
    expect(view.graph).toMatchObject({
      status: "ready",
      nodes: 120,
      edges: 300,
      communities: 2,
      updatedAt: "2026-11-10T10:00:00.000Z",
      // Lotto 4, pulizia 5 (72, a30daedc1): lo stato della PR lo dice il server; un server di prima: sconosciuto.
      setupPr: { url: "https://git.example/acme/app/pull/9", state: null },
    });
    expect(view.graph.report?.map((c) => [c.name, c.size, c.nodes])).toEqual([
      ["api.ts", 30, ["request()", "ApiError"]],
      ["dialer.ts", 12, ["Dialer", "callNext()", "Lead"]],
    ]);
  });

  it("lo stato della PR di setup dal server: aperta, mergiata, chiusa senza merge, sconosciuta", async () => {
    for (const state of ["open", "merged", "closed_unmerged", null] as const) {
      install({
        [`GET /api/repositories/${REPO}/graph`]: { body: graph({ setupPrState: state }) },
        [`GET /api/repositories/${REPO}/graph/report`]: { body: report, contentType: "text/markdown; charset=utf-8" },
      });
      await getSessionPerson();
      await docs.listDocSpaces(PROJECT_ID);
      expect((await docs.getDocSpace(REPO))!.graph.setupPr).toEqual({ url: "https://git.example/acme/app/pull/9", state });
    }
  });

  it("spento, mai fatto, in coda, fallito (troppo grande)", async () => {
    for (const [g, status, reason] of [
      [graph({ enabled: false }), "disabled", undefined],
      [graph({ status: "none", nodeCount: null }), "never", undefined],
      [graph({ jobPending: true }), "queued", undefined],
      [graph({ status: "failed", error: "repository too large for graphify" }), "failed", "repository_too_large"],
      [graph({ status: "failed", error: "boom" }), "failed", "graphify_error"],
    ] as const) {
      install({ [`GET /api/repositories/${REPO}/graph`]: { body: g } });
      await getSessionPerson();
      const [view] = await docs.listDocSpaces(PROJECT_ID);
      expect(view!.graph.status, status).toBe(status);
      expect(view!.graph.reason).toBe(reason);
    }
  });

  it("le azioni: genera, rigenera, ricostruisci da zero, la PR di setup; lo stato riletto", async () => {
    const { seen } = install({
      [`GET /api/repositories/${REPO}/graph`]: { body: graph({ jobPending: true }) },
      [`POST /api/repositories/${REPO}/graph/generate`]: { status: 202, body: { queued: true } },
      [`POST /api/repositories/${REPO}/graph/setup-pr`]: { status: 202, body: { queued: true } },
    });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    expect(await docs.graphAction(REPO, "generate")).toMatchObject({ status: "queued" });
    await docs.graphAction(REPO, "regenerate");
    await docs.graphAction(REPO, "rebuild");
    await docs.graphAction(REPO, "setup_pr");
    expect(seen.filter((r) => r.method === "POST").map((r) => [r.path.split("/").pop(), r.body])).toEqual([
      ["generate", {}],
      ["generate", {}],
      ["generate", { force: true }],
      ["setup-pr", undefined],
    ]);
  });
  // Registro, A5 r.209: «Genera» su un grafo spento lo accende dal desktop
  // (PATCH del repository, `repos.manage` deciso dal server), poi lo genera.
  it("«Genera» su un grafo spento (412 graph_disabled): lo accende per slug, poi genera", async () => {
    let enabled = false;
    const { seen } = install({
      [`GET /api/repositories/${REPO}/graph`]: () => ({ body: enabled ? graph({ jobPending: true }) : graph({ enabled: false }) }),
      [`POST /api/repositories/${REPO}/graph/generate`]: () =>
        enabled
          ? { status: 202, body: { queued: true } }
          : { status: 412, body: { code: "graph_disabled", message: "x" } },
      "PATCH /api/repositories/audin-app": () => {
        enabled = true;
        return {
          body: {
            id: REPO,
            projectId: PROJECT_ID,
            name: "audin-app",
            slug: "audin-app",
            provider: "github",
            repoUrl: "https://github.com/acme/audin-app",
            defaultBranch: "main",
            testCommand: null,
            installCommand: null,
            webhookConfiguredAt: null,
            graphEnabled: true,
            createdAt: "2026-08-01T10:00:00.000Z",
          },
        };
      },
    });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    expect(await docs.graphAction(REPO, "generate")).toMatchObject({ status: "queued" });
    expect(seen.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /api/repositories/${REPO}/graph/generate`,
      "PATCH /api/repositories/audin-app",
      `POST /api/repositories/${REPO}/graph/generate`,
    ]);
    expect(seen.find((r) => r.method === "PATCH")!.body).toEqual({ graphEnabled: true });
  });

  it("accenderlo senza repos.manage (403): forbidden, e non si genera", async () => {
    const { seen } = install({
      [`POST /api/repositories/${REPO}/graph/generate`]: { status: 412, body: { code: "graph_disabled", message: "x" } },
      "PATCH /api/repositories/audin-app": { status: 403, body: { code: "forbidden", message: "x" } },
    });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    const error = await docs.graphAction(REPO, "generate").then(() => null, (e: Error) => e);
    expect(error?.message).toBe("forbidden");
    expect(seen.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("rigenerare un grafo spento non lo accende: solo «Genera» lo fa", async () => {
    const { seen } = install({
      [`POST /api/repositories/${REPO}/graph/generate`]: { status: 412, body: { code: "graph_disabled", message: "x" } },
    });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    await docs.graphAction(REPO, "regenerate").catch(() => undefined);
    expect(seen.some((r) => r.method === "PATCH")).toBe(false);
  });
});

describe("lo stato della generazione col motivo (server dopo 1deba629)", () => {
  const gen = { id: "7f1c2a1e-0000-4000-8000-0000000000f2", status: "paused", commitSha: "abc", model: null, cost: "1.25", stats: null, startedAt: "2026-11-11T09:00:00.000Z", finishedAt: null, createdAt: "2026-11-11T09:00:00.000Z" };
  it("una pausa sul limite: il codice, quando riprende e l'avanzamento", async () => {
    install({
      [`GET /api/repositories/${REPO}/docs/status`]: {
        body: { generation: gen, latestJob: null, pinnedProvider: { id: REPO, label: "Claude (team)", kind: "anthropic" }, reasonCode: "usage_limit", resumesAt: "2026-11-11T14:00:00.000Z", progress: { done: 4, total: 10 } },
      },
    });
    await getSessionPerson();
    const [view] = await docs.listDocSpaces(PROJECT_ID);
    expect(view!.generation).toEqual({
      status: "paused",
      lastAt: "2026-11-11T09:00:00.000Z",
      commit: "abc",
      costUsd: 1.25,
      provider: "Claude (team)",
      reason: "usage_limit",
      resumesAt: "2026-11-11T14:00:00.000Z",
      progress: { done: 4, total: 10 },
    });
  });
  it("«other» (o un codice che il renderer non conosce): nessun motivo, la frase generica", async () => {
    install({
      [`GET /api/repositories/${REPO}/docs/status`]: { body: { generation: { ...gen, status: "failed" }, latestJob: null, pinnedProvider: null, reasonCode: "other" } },
    });
    await getSessionPerson();
    const [view] = await docs.listDocSpaces(PROJECT_ID);
    expect(view!.generation).toMatchObject({ status: "failed", reason: null });
    expect(view!.generation).not.toHaveProperty("resumesAt");
  });
});

describe("review della fetta 1 dell'area 5", () => {
  it("un lettore dei Docs senza repos.view (Contributor): il grafo 403 è «niente grafo», lo spazio e la Home si aprono", async () => {
    install(
      { [`GET /api/repositories/${REPO}/graph`]: { status: 403, body: { code: "forbidden", message: "x" } } },
      ["docs.view"],
    );
    await getSessionPerson();
    const [view] = await docs.listDocSpaces(PROJECT_ID);
    expect(view).toMatchObject({ repositoryId: REPO, graph: { status: "disabled" } });
    expect(await docs.getProjectDocsHome(PROJECT_ID)).toMatchObject({ projectId: PROJECT_ID });
  });
  it("rilasci unici: aprire uno spazio non legge più le note di rilascio (nessuna pagina `releases`)", async () => {
    const { seen } = install({
      [`GET /api/repositories/${REPO}/docs/pages/release-2026-11-10`]: {
        body: page({ id: REL, slug: "release-2026-11-10", title: "Nov 10", kind: "releases", body: "## Fixed\n- Calls", links: null, staleSince: null }),
      },
    });
    await getSessionPerson();
    const [first] = await docs.listDocSpaces(PROJECT_ID);
    expect(first).not.toHaveProperty("releases");
    expect(seen.filter((r) => r.path.endsWith("/docs/pages/release-2026-11-10"))).toHaveLength(0);
  });
  it("un progetto che risponde 403 non rompe la ricerca degli altri; il repository si trova con /api/docs/spaces", async () => {
    const OTHER = "7f1c2a1e-0000-4000-8000-0000000000d9";
    const { seen } = install({
      "GET /api/projects": { body: [serverProject({ memberIds: [ME_ID] }), serverProject({ id: OTHER, code: "OTH", slug: "other", name: "Other" })] },
      "GET /api/docs/spaces": { body: [{ ...space, projectId: PROJECT_ID }] },
      [`GET /api/projects/${OTHER}/docs/spaces`]: { status: 403, body: { code: "forbidden", message: "x" } },
      [`GET /api/projects/${OTHER}/docs/search`]: { status: 403, body: { code: "forbidden", message: "x" } },
      [`GET /api/projects/${PROJECT_ID}/docs/search`]: {
        body: [{ slug: "dialer", title: "Dialer", kind: "functional", snippet: "x", score: 1, source: "hybrid", repositoryId: REPO, repositorySlug: "audin-app", repositoryName: "audin-app", code: "AUD-D2" }],
      },
    });
    await getSessionPerson();
    expect((await docs.searchDocs("dialer")).map((h) => h.page.code)).toEqual(["AUD-D2"]);
    expect((await docs.getDocPage(REPO, "dialer"))?.projectId).toBe(PROJECT_ID);
    // Il progetto del repository da una sola lettura, non scorrendo gli spazi dei progetti.
    expect(seen.some((r) => r.path === `/api/projects/${OTHER}/docs/spaces`)).toBe(false);
  });
  it("il cambio di persona dimentica ciò che i Docs ricordavano dell'altra", async () => {
    install();
    await getSessionPerson();
    await docs.getDocPage(REPO, "dialer");
    // Entra un'altra persona, che non vede questo progetto.
    const OTHER_ID = "99999999-9999-4999-8999-999999999999";
    const { seen } = installFakeServer({
      "GET /api/auth/me": { body: me({ user: { ...me().user, id: OTHER_ID }, projectPermissions: {} }) },
      "GET /api/projects": { body: [] },
      "GET /api/docs/spaces": { body: [] },
      [`POST /api/repositories/${REPO}/docs/pages/dialer/view`]: { status: 204 },
    } as Parameters<typeof installFakeServer>[0]);
    await getSessionPerson();
    await docs.recordDocView(P2);
    expect(seen.some((r) => r.method === "POST")).toBe(false);
    expect(await docs.listDocTree(REPO)).toEqual([]);
  });
  it("il polling rilegge solo lo stato (generazione e grafo); albero, highlights e brief solo quando lo stato cambia", async () => {
    let status: unknown = { generation: null, latestJob: { id: P1, status: "running", trigger: "manual", error: null, createdAt: "2026-11-11T10:00:00.000Z", startedAt: null, finishedAt: null }, pinnedProvider: null };
    const { seen } = install({ [`GET /api/repositories/${REPO}/docs/status`]: () => ({ body: status }) });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    await docs.listDocSpaces(PROJECT_ID);
    const count = (suffix: string) => seen.filter((r) => r.path.endsWith(suffix)).length;
    expect(count("/docs/status")).toBe(2);
    expect(count("/graph")).toBe(2);
    expect(count("/docs/tree")).toBe(1);
    expect(count("/docs/highlights")).toBe(1);
    expect(count("/docs/brief")).toBe(1);
    // La generazione finisce: lo spazio si rilegge per intero.
    status = { generation: { id: P2, status: "succeeded", commitSha: "abc", model: null, cost: null, stats: null, startedAt: null, finishedAt: "2026-11-11T10:05:00.000Z", createdAt: "2026-11-11T10:00:00.000Z" }, latestJob: null, pinnedProvider: null };
    await docs.listDocSpaces(PROJECT_ID);
    expect(count("/docs/tree")).toBe(2);
  });
  it("il grafo già in costruzione (409 graph_job_pending) non è una generazione in corso", async () => {
    install({ [`POST /api/repositories/${REPO}/graph/generate`]: { status: 409, body: { code: "graph_job_pending", message: "x" } } });
    await getSessionPerson();
    await docs.listDocSpaces(PROJECT_ID);
    const error = await docs.graphAction(REPO, "generate").then(() => null, (e: Error) => e);
    expect(error?.message).toBe("invalid: graph state");
  });
});

