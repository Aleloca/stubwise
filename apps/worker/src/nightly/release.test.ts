import {
  backlogItems,
  closures,
  commitSummaries,
  docGenerations,
  docPages,
  emailMessages,
  emailProposals,
  nightlyItems,
  notifications,
  projects,
  releaseNotesWritten,
  releases,
  repositories,
  tickets,
} from "@stubwise/db";
import { roleInsert, seedEmailMessage, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { RELEASE_RESOLVES_END_MARKER, RELEASE_RESOLVES_START_MARKER, releaseBlockMarkers } from "@stubwise/docs-engine";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentRunOptions, AgentRunResult } from "../agent/runner.js";
import type { ResolvedProvider } from "../providers/chain.js";
import { fakeSelect } from "../providers/select-fake.js";
import type { SelectDeps } from "../providers/select.js";
import { fakeNightlyDeps, fakeNightlyRepo, seedCommitSummary, seedCurrentGeneration, seedGenerationPage, sha } from "./nightly-fake.js";
import { planPages, type DocsPlan } from "./plan.js";
import { claimNext, enqueueItems, failItem, releaseItem } from "./queue.js";
import { codesInSubjects, enqueueReleaseNotesItem, loadOpenItems, RELEASE_NOTES_PER_ITEM, runReleaseItem } from "./release.js";

// `suggestClosure` vera, salvo un test che la fa fallire apposta.
const closureFault = vi.hoisted(() => ({ fail: false }));
vi.mock("@stubwise/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stubwise/db")>();
  return {
    ...actual,
    suggestClosure: (async (...args: Parameters<typeof actual.suggestClosure>) => {
      if (closureFault.fail) throw new Error("db giù");
      return actual.suggestClosure(...args);
    }) as typeof actual.suggestClosure,
  };
});
import { appendRelatedLinks } from "./release-page.js";

/**
 * Rilasci unici (design §4): la nota di OGNI rilascio chiuso, dai riassunti
 * dei commit. Un run per repository e notte con i Docs notturni accesi, la
 * nota semplice (zero token) quando sono spenti o il rilascio è solo rumore.
 * Niente più pagine `doc_pages` di kind `releases`, niente `docs.release_note`.
 */

let testDb: TestDb;
let repositoryId: string;
let projectId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  ({ repositoryId, projectId } = await seedRepository(testDb.db));
}, 120_000);

afterEach(async () => {
  const db = testDb.db;
  closureFault.fail = false;
  await db.delete(closures);
  await db.delete(emailProposals);
  await db.delete(tickets);
  await db.delete(backlogItems);
  await db.delete(nightlyItems);
  await db.delete(releaseNotesWritten);
  await db.delete(releases);
  await db.update(repositories).set({ currentDocGenerationId: null });
  await db.delete(docPages);
  await db.delete(docGenerations);
  await db.delete(commitSummaries);
});

afterAll(async () => {
  await testDb.stop();
});

const NIGHT1 = "2026-10-15";
const NOW = new Date("2026-10-16T00:30:00Z");
const PROVIDER = { id: "p1", kind: "account" } as unknown as ResolvedProvider;

const noteBlock = (code: string, title: string, slugs: string[] = ["auth", "invented"]) =>
  [
    releaseBlockMarkers(code).start,
    "===RELEASE NOTES===",
    "SIGNIFICANT: true",
    `TITLE: ${title}`,
    "===AFFECTED SLUGS===",
    ...slugs.map((s) => `- ${s}`),
    "===END AFFECTED SLUGS===",
    "===RELEASE BODY===",
    "## Changed\n- Login.",
    "===END RELEASE BODY===",
    "===END RELEASE NOTES===",
    releaseBlockMarkers(code).end,
  ].join("\n");

let seq = 0;
/** Un rilascio chiuso del repository, coi suoi commit nel mirror finto. */
async function seedRelease(o: { origin?: "pr" | "push"; openUntil?: Date | null; mergedAt?: Date; rewritten?: boolean; title?: string } = {}) {
  seq++;
  const [row] = await testDb.db
    .insert(releases)
    .values({
      code: `TST-V${seq}`,
      seq,
      projectId,
      repositoryId,
      prNumber: o.origin === "push" ? null : seq,
      prUrl: "https://example.test/x",
      title: o.title ?? `Rilascio ${seq}`,
      mergeSha: `a${seq.toString(16).padStart(39, "0")}`,
      mergedAt: o.mergedAt ?? new Date("2026-10-15T10:00:00Z"),
      viaStubwise: false,
      origin: o.origin ?? "pr",
      fromSha: sha("0"),
      openUntil: o.openUntil ?? null,
      rewritten: o.rewritten ?? false,
    })
    .returning();
  return row!;
}

function makeDeps(
  o: {
    output?: string | ((prompt: string) => string);
    run?: (opts: AgentRunOptions) => Promise<AgentRunResult>;
    select?: SelectDeps;
    commitsOf?: Record<string, string[]>;
    subjectsOf?: Record<string, string[]>;
  } = {},
) {
  const run = vi.fn(
    o.run ??
      (async (opts: AgentRunOptions) =>
        ({ output: typeof o.output === "function" ? o.output(opts.prompt) : (o.output ?? ""), exitCode: 0, usage: { totalCostUsd: 0.2 } }) as AgentRunResult),
  );
  const listCommitsBetween = vi.fn(async (_p: unknown, _from: string | null, to: string) => ({
    commits: o.commitsOf?.[to] ?? [sha("2"), sha("1")],
    subjects: o.subjectsOf?.[to] ?? [],
    fallback: false,
  }));
  const deps = fakeNightlyDeps(testDb.db, {
    runner: { run },
    mirrors: { listCommitsBetween } as never,
    select: o.select ?? fakeSelect(testDb.db, [PROVIDER]),
    now: () => NOW,
  });
  return { deps, run, listCommitsBetween };
}

const repoFor = (gen: string | null, docsNightly = true) => ({ ...fakeNightlyRepo(repositoryId, projectId, gen), docsNightly });
const releaseItems = () =>
  testDb.db.select().from(nightlyItems).where(and(eq(nightlyItems.repositoryId, repositoryId), eq(nightlyItems.phase, "release"))).orderBy(asc(nightlyItems.createdAt));
const notesOf = () => testDb.db.select().from(releaseNotesWritten).where(eq(releaseNotesWritten.repositoryId, repositoryId));

async function seedTwoCommits(gen: string) {
  await seedGenerationPage(testDb.db, repositoryId, gen, { slug: "auth", title: "Authentication", sourcePath: "src/auth" });
  await seedCommitSummary(testDb.db, repositoryId, sha("1"), { subject: "feat: login nuovo", summary: "Rifà il login con OTP.", files: ["src/auth/login.ts"] });
  await seedCommitSummary(testDb.db, repositoryId, sha("2"), {
    subject: "fix: logout",
    summary: "Il logout ora svuota la sessione.",
    files: ["src/auth/logout.ts", "src/brand-new/x.ts", "pnpm-lock.yaml"],
  });
}

async function enqueueAndClaim(deps: ReturnType<typeof makeDeps>["deps"], repo = repoFor(null), planToSha: string | null = null) {
  await enqueueReleaseNotesItem(deps, repo, NIGHT1, planToSha);
  return (await claimNext(testDb.db, repositoryId, "release"))!;
}

describe("enqueueReleaseNotesItem", () => {
  it("un elemento coi rilasci CHIUSI senza nota, i loro commit dal mirror e la testa più recente", async () => {
    const a = await seedRelease();
    const b = await seedRelease({ origin: "push", rewritten: true });
    await seedRelease({ origin: "push", openUntil: new Date(NOW.getTime() + 60_000) }); // ancora aperto
    const { deps, listCommitsBetween } = makeDeps();
    const key = await enqueueReleaseNotesItem(deps, repoFor(null), NIGHT1, sha("9"));
    expect(key).toBe(`notes:${a.code},${b.code}`);
    const [item] = await releaseItems();
    expect(item!.payload).toEqual({
      releases: [
        { id: a.id, code: a.code, fromSha: sha("0"), toSha: a.mergeSha, commits: [sha("2"), sha("1")], subjects: [], rewritten: false, simple: false },
        { id: b.id, code: b.code, fromSha: sha("0"), toSha: b.mergeSha, commits: [sha("2"), sha("1")], subjects: [], rewritten: true, simple: false },
      ],
      toSha: b.mergeSha,
      planToSha: sha("9"),
    });
    expect(listCommitsBetween).toHaveBeenCalledWith(expect.anything(), sha("0"), a.mergeSha, { skipFetch: true });
  });

  it("decisione (b): un rilascio fuori dalla finestra dei riassunti entra con la nota semplice; (a) uno di un elemento in escalation anche", async () => {
    const old = await seedRelease({ mergedAt: new Date("2026-08-01T10:00:00Z") });
    const stuck = await seedRelease();
    await enqueueItems(testDb.db, [{ repositoryId, projectId, phase: "release", key: "notes:STUCK", payload: { releases: [{ id: stuck.id, code: stuck.code, toSha: stuck.mergeSha, commits: [] }] } }], NIGHT1);
    await testDb.db.update(nightlyItems).set({ status: "escalated" }).where(eq(nightlyItems.key, "notes:STUCK"));
    const { deps } = makeDeps();
    await enqueueReleaseNotesItem(deps, repoFor(null), "2026-10-16", null);
    const item = (await releaseItems()).find((i) => i.status === "pending")!;
    const listed = item.payload.releases as { id: string; simple: boolean }[];
    expect(listed.map((r) => [r.id, r.simple]).sort()).toEqual([[old.id, true], [stuck.id, true]].sort());
  });

  it("un rilascio già in un elemento che aspetta non entra in un secondo; uno con la nota non entra più", async () => {
    const a = await seedRelease();
    const { deps } = makeDeps();
    await enqueueReleaseNotesItem(deps, repoFor(null), NIGHT1, null);
    expect(await enqueueReleaseNotesItem(deps, repoFor(null), "2026-10-16", null)).toBeNull();
    await testDb.db.delete(nightlyItems);
    await testDb.db.insert(releaseNotesWritten).values({ projectId, repositoryId, releaseId: a.id, title: "x", body: "y", source: "release" });
    expect(await enqueueReleaseNotesItem(deps, repoFor(null), NIGHT1, null)).toBeNull();
  });

  it(`al più ${RELEASE_NOTES_PER_ITEM} rilasci per elemento: gli altri la notte dopo`, async () => {
    for (let i = 0; i < RELEASE_NOTES_PER_ITEM + 2; i++) await seedRelease();
    const { deps } = makeDeps();
    await enqueueReleaseNotesItem(deps, repoFor(null), NIGHT1, null);
    const [item] = await releaseItems();
    expect((item!.payload.releases as unknown[]).length).toBe(RELEASE_NOTES_PER_ITEM);
  });

  it("nessun rilascio da annotare → nessun elemento", async () => {
    const { deps, run } = makeDeps();
    expect(await enqueueReleaseNotesItem(deps, repoFor(null), NIGHT1, null)).toBeNull();
    expect(await releaseItems()).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("runReleaseItem", () => {
  it("Docs notturni accesi: UN run per due rilasci, una nota ciascuno, link e aree nuove; il titolo passa al rilascio da push", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const pr = await seedRelease({ title: "Titolo della PR" });
    const pushed = await seedRelease({ origin: "push", title: "Commit (+1 commits)" });
    const { deps, run } = makeDeps({ output: [noteBlock(pr.code, "Login rifatto"), noteBlock(pushed.code, "Logout sicuro", [])].join("\n") });
    const item = await enqueueAndClaim(deps, repoFor(gen), sha("9"));

    const out = await runReleaseItem(deps, repoFor(gen), item);

    expect(run).toHaveBeenCalledTimes(1);
    const opts = run.mock.calls[0]![0];
    expect(opts.model).toBe("sonnet-notes");
    expect(opts.usage).toEqual({ operation: "release_notes", projectId });
    expect(opts.permissionMode).toBe("plan");
    expect(opts.provider).toBe(PROVIDER);
    expect(opts.prompt).toContain(releaseBlockMarkers(pr.code).start);
    expect(opts.prompt).toContain(releaseBlockMarkers(pushed.code).start);
    expect(opts.prompt).toContain("Rifà il login con OTP.");
    expect(opts.prompt).not.toContain("pnpm-lock.yaml");
    expect(opts.prompt).toContain("- src/brand-new/x.ts");

    expect(out.status).toBe("done");
    if (out.status !== "done") return;
    expect(out.notes.map((n) => n.title)).toEqual(["Login rifatto", "Logout sicuro"]);
    const notes = await notesOf();
    const prNote = notes.find((n) => n.releaseId === pr.id)!;
    expect(prNote).toMatchObject({
      source: "release",
      title: "Login rifatto",
      significant: true,
      fromSha: sha("0"),
      toSha: pr.mergeSha,
      commits: [sha("2"), sha("1")],
      body: "## Changed\n- Login.\n## Aree nuove non documentate\n\n- src/brand-new/x.ts\n\n_Valuta una rigenerazione completa per coprirle._",
      links: [{ type: "related", slug: "auth", title: "Authentication" }],
    });
    const titles = await testDb.db.select({ id: releases.id, title: releases.title }).from(releases);
    expect(titles.find((r) => r.id === pr.id)!.title).toBe("Titolo della PR");
    expect(titles.find((r) => r.id === pushed.id)!.title).toBe("Logout sicuro");
    const [closed] = await releaseItems();
    expect(closed).toMatchObject({ status: "done", claimedAt: null });
    expect([...(closed!.payload.noteIds as string[])].sort()).toEqual(notes.map((n) => n.id).sort());
  });

  it("niente pagine `releases` nei Docs e niente `docs.release_note`", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const r = await seedRelease();
    const { deps } = makeDeps({ output: noteBlock(r.code, "Login rifatto") });
    const publish = vi.fn();
    (deps as { publish?: unknown }).publish = publish;
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    expect(await testDb.db.select().from(docPages).where(eq(docPages.kind, "releases"))).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
    const cards = await testDb.db.select().from(notifications).where(sql`${notifications.kind} = 'docs.release_note'`);
    expect(cards).toEqual([]);
  });

  it("Docs notturni SPENTI: la nota semplice, a zero token, dagli oggetti del mirror, senza aspettare riassunti", async () => {
    const r = await seedRelease();
    // Nessun riassunto e un elemento `summary` in attesa: con i Docs spenti non si aspetta.
    await enqueueItems(testDb.db, [{ repositoryId, projectId, phase: "summary", key: sha("2") }], NIGHT1);
    const { deps, run } = makeDeps({ subjectsOf: { [r.mergeSha]: ["fix: logout", "feat: login nuovo"] } });
    const out = await runReleaseItem(deps, repoFor(null, false), await enqueueAndClaim(deps, repoFor(null, false)));
    expect(out).toMatchObject({ status: "done", notes: [] });
    expect(run).not.toHaveBeenCalled();
    const [note] = await notesOf();
    expect(note).toMatchObject({ title: "fix: logout", body: "- fix: logout\n- feat: login nuovo", significant: true, links: null });
  });

  it("Docs notturni SPENTI anche coi riassunti già scritti: nessun run del modello", async () => {
    await seedTwoCommits(await seedCurrentGeneration(testDb.db, repositoryId, sha("0")));
    await seedRelease();
    const { deps, run } = makeDeps({ output: "" });
    expect((await runReleaseItem(deps, repoFor(null, false), await enqueueAndClaim(deps, repoFor(null, false)))).status).toBe("done");
    expect(run).not.toHaveBeenCalled();
    expect((await notesOf())[0]).toMatchObject({ title: "fix: logout", links: null });
  });

  it("decisioni (a)/(b): un rilascio `simple` riceve la nota semplice anche coi Docs accesi, senza run e senza aspettare riassunti", async () => {
    await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    const r = await seedRelease({ mergedAt: new Date("2026-08-01T10:00:00Z") });
    await enqueueItems(testDb.db, [{ repositoryId, projectId, phase: "summary", key: sha("2") }], NIGHT1);
    const { deps, run } = makeDeps({ output: "", subjectsOf: { [r.mergeSha]: ["fix: vecchio", "feat: antico"] } });
    const out = await runReleaseItem(deps, repoFor(null), await enqueueAndClaim(deps, repoFor(null)));
    expect(out).toMatchObject({ status: "done", notes: [] });
    expect(run).not.toHaveBeenCalled();
    expect((await notesOf())[0]).toMatchObject({ title: "fix: vecchio", body: "- fix: vecchio\n- feat: antico" });
  });

  it("un rilascio di solo rumore: «Maintenance only» senza run; uno riscritto lo dice in testa", async () => {
    await seedCommitSummary(testDb.db, repositoryId, sha("1"), { files: ["pnpm-lock.yaml"], noise: true });
    const r = await seedRelease({ rewritten: true });
    const { deps, run } = makeDeps({ commitsOf: { [r.mergeSha]: [sha("1")] } });
    expect((await runReleaseItem(deps, repoFor(null), await enqueueAndClaim(deps))).status).toBe("done");
    expect(run).not.toHaveBeenCalled();
    const [note] = await notesOf();
    expect(note).toMatchObject({ title: "Maintenance only", significant: false });
    expect(note!.body.startsWith("_History rewritten")).toBe(true);
  });

  it("una nota che il modello non restituisce: le altre si scrivono, l'elemento fallisce e si riprova solo per lei", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const a = await seedRelease();
    const b = await seedRelease();
    const { deps } = makeDeps({ output: noteBlock(a.code, "Solo la prima") });
    const item = await enqueueAndClaim(deps, repoFor(gen));
    expect(await runReleaseItem(deps, repoFor(gen), item)).toEqual({ status: "failed", error: `note senza i marcatori del contratto: ${b.code}` });
    expect((await notesOf()).map((n) => n.releaseId)).toEqual([a.id]);
    expect(await failItem(testDb.db, item.id, "x", NIGHT1)).toBe("retry");

    const retry = makeDeps({ output: (prompt) => (prompt.includes(releaseBlockMarkers(a.code).start) ? "" : noteBlock(b.code, "La seconda")) });
    const again = (await claimNext(testDb.db, repositoryId, "release"))!;
    expect((await runReleaseItem(retry.deps, repoFor(gen), again)).status).toBe("done");
    expect(retry.run.mock.calls[0]![0].prompt).not.toContain(releaseBlockMarkers(a.code).start);
    expect((await notesOf()).map((n) => n.title).sort()).toEqual(["La seconda", "Solo la prima"]);
  });

  it("limite dell'auth del container → unavailable all_limited_now; nessun provider → unavailable col motivo, nessun run", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    await seedRelease();
    const limited = makeDeps({ select: fakeSelect(testDb.db, "legacy", { legacyLimit: { until: null } }), run: async () => ({ output: "usage limit reached", exitCode: 1 }) as AgentRunResult });
    const item = await enqueueAndClaim(limited.deps, repoFor(gen));
    expect(await runReleaseItem(limited.deps, repoFor(gen), item)).toEqual({ status: "unavailable", reason: "all_limited_now" });
    const none = makeDeps({ select: fakeSelect(testDb.db, { emptyReason: "all_over_threshold" }) });
    expect(await runReleaseItem(none.deps, repoFor(gen), item)).toEqual({ status: "unavailable", reason: "all_over_threshold" });
    expect(none.run).not.toHaveBeenCalled();
    expect(await notesOf()).toEqual([]);
  });

  it("un riassunto ancora da fare → le note aspettano; in escalation → si scrivono senza quel commit", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const r = await seedRelease();
    const late = sha("3");
    await enqueueItems(testDb.db, [{ repositoryId, projectId, phase: "summary", key: late }], NIGHT1);
    const { deps, run } = makeDeps({ commitsOf: { [r.mergeSha]: [late, sha("2"), sha("1")] }, output: noteBlock(r.code, "Ok") });
    const item = await enqueueAndClaim(deps, repoFor(gen));
    expect(await runReleaseItem(deps, repoFor(gen), item)).toEqual({ status: "waiting", reason: "summaries_pending", missing: [late] });
    expect(run).not.toHaveBeenCalled();
    await releaseItem(testDb.db, item.id);

    await testDb.db.update(nightlyItems).set({ status: "escalated" }).where(eq(nightlyItems.key, late));
    const again = (await claimNext(testDb.db, repositoryId, "release"))!;
    expect((await runReleaseItem(deps, repoFor(gen), again)).status).toBe("done");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("revisione: un rilascio la cui testa è cambiata dopo l'accodamento non riceve una nota sul range vecchio (la notte dopo si riaccoda)", async () => {
    const r = await seedRelease();
    const { deps, run } = makeDeps({ subjectsOf: { [r.mergeSha]: ["a"] } });
    const item = await enqueueAndClaim(deps, repoFor(null, false));
    await testDb.db.update(releases).set({ mergeSha: `b${"0".repeat(39)}` }).where(eq(releases.id, r.id));
    expect(await runReleaseItem(deps, repoFor(null, false), item)).toEqual({ status: "done", notes: [], noteIds: [] });
    expect(run).not.toHaveBeenCalled();
    expect(await notesOf()).toEqual([]);
  });

  it("revisione: un elemento del formato di prima (una nota per intervallo) si chiude senza note, non fallisce ogni notte", async () => {
    await enqueueItems(testDb.db, [{ repositoryId, projectId, phase: "release", key: "a..b", payload: { fromSha: sha("a"), toSha: sha("b"), commits: [sha("1")] } }], NIGHT1);
    const { deps, run } = makeDeps();
    const item = (await claimNext(testDb.db, repositoryId, "release"))!;
    expect(await runReleaseItem(deps, repoFor(null), item)).toEqual({ status: "done", notes: [], noteIds: [] });
    expect(run).not.toHaveBeenCalled();
  });

  it("un rilascio eliminato, o già annotato, non si riscrive: l'elemento si chiude", async () => {
    const r = await seedRelease();
    const { deps, run } = makeDeps();
    const item = await enqueueAndClaim(deps);
    await testDb.db.delete(releases).where(eq(releases.id, r.id));
    expect(await runReleaseItem(deps, repoFor(null), item)).toEqual({ status: "done", notes: [], noteIds: [] });
    expect(run).not.toHaveBeenCalled();
  });

  it("le note del modello orientano le pagine della notte (affectedSlugs)", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    await seedGenerationPage(testDb.db, repositoryId, gen, { slug: "guide" });
    const r = await seedRelease();
    const { deps } = makeDeps({ output: noteBlock(r.code, "Login", ["guide"]) });
    const out = await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)));
    if (out.status !== "done") throw new Error("note non scritte");
    const plan: DocsPlan = { generationId: gen, fromSha: sha("0"), toSha: sha("9"), commits: [], changedFiles: [], mapped: [], newAreas: [], missingSummaries: [] };
    const res = await planPages(deps, repoFor(gen), plan, out.notes, NIGHT1);
    expect(res.candidates).toBe(1);
  });
});

/**
 * Chiusure automatiche (design §2.2): le voci aperte del progetto nello
 * STESSO run della nota, e dopo la nota le card «Sembra fatta» dai codici di
 * `RESOLVES` e da quelli nominati negli oggetti dei commit. Sempre card, mai
 * chiusure; la nota semplice non ne fa; un errore delle card non tocca la nota.
 */
describe("runReleaseItem: le card di chiusura dai rilasci", () => {
  let taskSeq = 100;
  async function projectCode() {
    const [p] = await testDb.db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId));
    return p!.code!;
  }
  async function newTask(role: "open" | "in_progress" | "done" = "in_progress", title = `Task ${taskSeq + 1}`) {
    const [row] = await testDb.db
      .insert(tickets)
      .values({ projectId, number: ++taskSeq, title, type: "task", priority: "medium", source: "manual", ...roleInsert(projectId, role) })
      .returning({ id: tickets.id, number: tickets.number });
    return { ...row!, code: `${await projectCode()}-${row!.number}` };
  }
  async function newRequest(status: "new" | "converted" = "new", title = "Filtro per data") {
    const [row] = await testDb.db.insert(backlogItems).values({ projectId, title, source: "manual", status }).returning({ id: backlogItems.id, number: backlogItems.number });
    return { ...row!, code: `${await projectCode()}-R${row!.number}` };
  }
  const withResolves = (code: string, title: string, resolved: string[]) => {
    const lines = noteBlock(code, title, []).split("\n");
    return [...lines.slice(0, -1), RELEASE_RESOLVES_START_MARKER, ...resolved, RELEASE_RESOLVES_END_MARKER, lines.at(-1)!].join("\n");
  };
  const closureRows = () => testDb.db.select().from(closures).where(eq(closures.projectId, projectId));

  it("RESOLVES con un codice dell'elenco e uno fuori → UNA card `suggested`, fonte `release` col codice del rilascio; la task resta aperta", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const task = await newTask("in_progress", "Export CSV");
    const closed = await newTask("done", "Già fatta");
    const r = await seedRelease();
    const [before] = await testDb.db.select({ statusId: tickets.statusId }).from(tickets).where(eq(tickets.id, task.id));
    const { deps, run } = makeDeps({ output: withResolves(r.code, "Export", [task.code, "ZZZ-9", closed.code]) });

    const out = await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)));

    expect(out.status).toBe("done");
    expect(run).toHaveBeenCalledTimes(1);
    const prompt = run.mock.calls[0]![0].prompt;
    expect(prompt).toContain(`- ${task.code} :: Export CSV`);
    expect(prompt).not.toContain(closed.code);
    expect(prompt).toContain(RELEASE_RESOLVES_START_MARKER);
    const rows = await closureRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetKind: "task", targetId: task.id, state: "suggested", auto: false, source: "release", sourceRef: r.id, sourceCode: r.code });
    const [after] = await testDb.db.select({ statusId: tickets.statusId }).from(tickets).where(eq(tickets.id, task.id));
    expect(after!.statusId).toBe(before!.statusId);
    expect((await notesOf())[0]).toMatchObject({ title: "Export" });
  });

  it("un oggetto di commit che nomina un codice dell'elenco aggiunge una card, anche senza RESOLVES", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    const request = await newRequest();
    const other = await newTask();
    await seedCommitSummary(testDb.db, repositoryId, sha("1"), { subject: `feat: filtro per data (${request.code.toLowerCase()})`, files: ["src/a.ts"] });
    await seedCommitSummary(testDb.db, repositoryId, sha("2"), { subject: `fix: ${other.code}0`, files: ["src/b.ts"] });
    const r = await seedRelease();
    const { deps } = makeDeps({ output: noteBlock(r.code, "Filtro", []) });
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    const rows = await closureRows();
    expect(rows.map((x) => [x.targetKind, x.targetId, x.state, x.sourceCode])).toEqual([["request", request.id, "suggested", r.code]]);
  });

  it("la nota semplice (Docs notturni spenti) non carica voci e non fa card, anche con un codice nell'oggetto", async () => {
    const task = await newTask();
    const r = await seedRelease();
    const { deps, run } = makeDeps({ subjectsOf: { [r.mergeSha]: [`fix: ${task.code}`] } });
    expect((await runReleaseItem(deps, repoFor(null, false), await enqueueAndClaim(deps, repoFor(null, false)))).status).toBe("done");
    expect(run).not.toHaveBeenCalled();
    expect(await closureRows()).toEqual([]);
  });

  it("un errore delle card non fa fallire l'elemento: la nota è scritta e l'elemento chiuso", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const task = await newTask();
    const r = await seedRelease();
    closureFault.fail = true;
    const { deps } = makeDeps({ output: withResolves(r.code, "Export", [task.code]) });
    const log = vi.fn();
    (deps as { log: unknown }).log = log;
    const out = await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)));
    expect(out.status).toBe("done");
    expect(await notesOf()).toHaveLength(1);
    expect((await releaseItems())[0]).toMatchObject({ status: "done" });
    expect(await closureRows()).toEqual([]);
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes("card di chiusura fallita"));
    expect(line).toContain(task.id);
    expect(line).not.toContain("Task");
  });

  it("senza voci aperte il prompt è quello di prima: niente elenco né RESOLVES", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const r = await seedRelease();
    const { deps, run } = makeDeps({ output: noteBlock(r.code, "Login") });
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    expect(run.mock.calls[0]![0].prompt).not.toContain("OPEN TASKS AND REQUESTS");
    expect(run.mock.calls[0]![0].prompt).not.toContain(RELEASE_RESOLVES_START_MARKER);
  });

  it("loadOpenItems: task todo/active e richieste new/refining/ready, le più recenti per prime; niente chiuse né convertite", async () => {
    const old = await newTask("open");
    await testDb.db.update(tickets).set({ createdAt: new Date("2026-01-01T00:00:00Z") }).where(eq(tickets.id, old.id));
    const done = await newTask("done");
    const fresh = await newTask("in_progress");
    const request = await newRequest("new");
    const converted = await newRequest("converted");
    const items = await loadOpenItems(testDb.db, projectId);
    const codes = items.map((i) => i.code);
    expect(codes).toContain(fresh.code);
    expect(codes).toContain(request.code);
    expect(codes.at(-1)).toBe(old.code);
    expect(codes).not.toContain(done.code);
    expect(codes).not.toContain(converted.code);
  });

  /**
   * Proposte superate, parte C: le proposte della posta aperte del progetto
   * entrano nello stesso run con un codice sintetico (`P1`…) e diventano una
   * riga `suggested` con fonte `release` — mai una chiusura.
   */
  async function newProposal(o: { summary?: string; actions?: unknown[]; status?: "proposed" | "classified" | "actioned"; uncertain?: string[]; audience?: "mail_recipients" | "mailbox_owner"; createdAt?: Date } = {}) {
    const { messageId } = await seedEmailMessage(testDb.db);
    if (o.uncertain) await testDb.db.update(emailMessages).set({ uncertainProjectIds: o.uncertain }).where(eq(emailMessages.id, messageId));
    const [row] = await testDb.db
      .insert(emailProposals)
      .values({
        emailMessageId: messageId,
        projectId,
        status: o.status ?? "proposed",
        audience: o.audience ?? "mail_recipients",
        classification: { summary: o.summary ?? "Spostare DB Hotel a Verona", actions: o.actions ?? [] },
        ...(o.createdAt ? { createdAt: o.createdAt } : {}),
      })
      .returning({ id: emailProposals.id });
    return row!.id;
  }

  it("una proposta aperta entra nel prompt come P1 fra i delimitatori; RESOLVES P1 → riga `suggested` con fonte `release`, la proposta resta aperta", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const proposal = await newProposal({ summary: "Login con OTP per il cliente" });
    const r = await seedRelease();
    const { deps, run } = makeDeps({ output: withResolves(r.code, "Login", ["P1"]) });
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    const prompt = run.mock.calls[0]![0].prompt;
    const inside = prompt.slice(prompt.indexOf("<<<OPEN MAIL PROPOSALS"), prompt.indexOf("OPEN MAIL PROPOSALS>>>"));
    expect(inside).toContain("- P1 :: Login con OTP per il cliente");
    expect(prompt).not.toContain(proposal);
    const rows = await closureRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetKind: "email_proposal", targetId: proposal, state: "suggested", auto: false, source: "release", sourceRef: r.id, sourceCode: r.code });
    const [after] = await testDb.db.select({ status: emailProposals.status }).from(emailProposals).where(eq(emailProposals.id, proposal));
    expect(after!.status).toBe("proposed");
  });

  it("una proposta si mostra con le sue AZIONI (proposalClosureTitle): il prompt porta il lavoro, il riassunto della mail come contesto", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    await newProposal({
      summary: "Il cliente chiede quando arriverà l'accesso con il codice",
      actions: [{ type: "create_task", args: { title: "Login con OTP per il cliente", description: "Codice via SMS al primo accesso." } }],
    });
    const r = await seedRelease();
    const { deps, run } = makeDeps({ output: withResolves(r.code, "Login", []) });
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    const prompt = run.mock.calls[0]![0].prompt;
    const inside = prompt.slice(prompt.indexOf("<<<OPEN MAIL PROPOSALS"), prompt.indexOf("OPEN MAIL PROPOSALS>>>"));
    expect(inside).toContain("- P1 :: task: Login con OTP per il cliente (Codice via SMS al primo accesso.) — context: Il cliente chiede quando arriverà l'accesso con il codice");
  });

  it("per azione (0263): una proposta con due azioni è P1.1 e P1.2; RESOLVES P1.2 → riga `suggested` con fonte `release` su quell'azione", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedTwoCommits(gen);
    const proposal = await newProposal({
      summary: "Riunione MEE",
      actions: [
        { type: "create_task", args: { title: "Verificare invio mail automatica" } },
        { type: "create_task", args: { title: "Login con OTP" } },
      ],
    });
    const r = await seedRelease();
    const { deps, run } = makeDeps({ output: withResolves(r.code, "Login", ["P1.2"]) });
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    const prompt = run.mock.calls[0]![0].prompt;
    const inside = prompt.slice(prompt.indexOf("<<<OPEN MAIL PROPOSALS"), prompt.indexOf("OPEN MAIL PROPOSALS>>>"));
    expect(inside).toContain("- P1.1 :: task: Verificare invio mail automatica — context: Riunione MEE");
    expect(inside).toContain("- P1.2 :: task: Login con OTP — context: Riunione MEE");
    const rows = await closureRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetKind: "email_proposal", targetId: proposal, state: "suggested", source: "release", actionIndices: [1] });
  });

  it("un codice di proposta inventato (P9) si scarta; un oggetto di commit che dice «P1» non fa card", async () => {
    const gen = await seedCurrentGeneration(testDb.db, repositoryId, sha("0"));
    await seedCommitSummary(testDb.db, repositoryId, sha("1"), { subject: "fix: P1 del login", files: ["src/a.ts"] });
    await seedCommitSummary(testDb.db, repositoryId, sha("2"), { subject: "feat: altro", files: ["src/b.ts"] });
    await newProposal();
    const r = await seedRelease();
    const { deps } = makeDeps({ output: withResolves(r.code, "Login", ["P9"]) });
    expect((await runReleaseItem(deps, repoFor(gen), await enqueueAndClaim(deps, repoFor(gen)))).status).toBe("done");
    expect(await closureRows()).toEqual([]);
  });

  it("loadOpenItems: le proposte condivise aperte, le più vecchie per prime, con P1…; fuori «Quale progetto?», `mailbox_owner` e le decise", async () => {
    const newer = await newProposal({ summary: "Nuova" });
    const older = await newProposal({ summary: "Vecchia", status: "classified", createdAt: new Date("2026-01-01T00:00:00Z") });
    await newProposal({ summary: "Incerta", uncertain: [projectId, projectId] });
    await newProposal({ summary: "Privata", audience: "mailbox_owner" });
    await newProposal({ summary: "Decisa", status: "actioned" });
    const task = await newTask();
    const items = await loadOpenItems(testDb.db, projectId);
    expect(items.filter((i) => i.kind === "email_proposal").map((i) => [i.code, i.id, i.title])).toEqual([
      ["P1", older, "Vecchia"],
      ["P2", newer, "Nuova"],
    ]);
    expect(items.map((i) => i.code)).toContain(task.code);
  });

  it("Docs notturni spenti: nessuna proposta caricata e nessuna card, come per le task", async () => {
    await newProposal();
    const r = await seedRelease();
    const { deps, run } = makeDeps({ subjectsOf: { [r.mergeSha]: ["fix: P1"] } });
    expect((await runReleaseItem(deps, repoFor(null, false), await enqueueAndClaim(deps, repoFor(null, false)))).status).toBe("done");
    expect(run).not.toHaveBeenCalled();
    expect(await closureRows()).toEqual([]);
  });

  it("codesInSubjects: parola intera, senza maiuscole; MEE-1 non è MEE-12 né XMEE-1", () => {
    const items = [{ code: "MEE-1" }, { code: "MEE-12" }, { code: "MEE-R3" }];
    expect(codesInSubjects(["fix XMEE-1", "feat: MEE-12 export"], items)).toEqual(["MEE-12"]);
    expect(codesInSubjects(["chiude mee-r3."], items)).toEqual(["MEE-R3"]);
    expect(codesInSubjects(["MEE-1: ok"], items)).toEqual(["MEE-1"]);
  });
});

describe("appendRelatedLinks (fine fase 4)", () => {
  it("completa i link della nota con le pagine aggiornate/create, senza doppioni", async () => {
    const r = await seedRelease();
    const [note] = await testDb.db
      .insert(releaseNotesWritten)
      .values({ projectId, repositoryId, releaseId: r.id, title: "N", body: "b", source: "release", links: [{ type: "related", slug: "auth", title: "Authentication" }] })
      .returning();
    expect(await appendRelatedLinks(testDb.db, note!.id, [{ slug: "auth", title: "Authentication" }, { slug: "billing", title: "Billing" }])).toBe(1);
    const [after] = await notesOf();
    expect(after!.links).toEqual([
      { type: "related", slug: "auth", title: "Authentication" },
      { type: "related", slug: "billing", title: "Billing" },
    ]);
    expect(await appendRelatedLinks(testDb.db, note!.id, [{ slug: "billing", title: "Billing" }])).toBe(0);
  });
});
