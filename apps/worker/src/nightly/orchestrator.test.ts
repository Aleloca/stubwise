import {
  activityReports,
  aiProviders,
  commitSummaries,
  docGenerations,
  docPages,
  encrypt,
  gitAccounts,
  nightlyItems,
  projects,
  releaseNotesWritten,
  releases,
  repositories,
  type Db,
} from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { REFRESH_NO_CHANGE_MARKER, releaseBlockMarkers } from "@stubwise/docs-engine";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentRunOptions, AgentRunResult } from "../agent/runner.js";
import type { CommitWithFiles, MirrorManager, MirrorProject } from "../git/mirrors.js";
import type { ResolvedProvider } from "../providers/chain.js";
import type { EmptyReason, ProviderSelection, SelectDeps, SelectInput } from "../providers/select.js";
import { nightOf, romeMinutes } from "./clock.js";
import { fakeNightlyDeps, seedCurrentGeneration, seedGenerationPage, sha } from "./nightly-fake.js";
import {
  hasPendingNightWork,
  initialSchedulerState,
  NIGHTLY_RESUME_MS,
  runNight,
  schedulerAction,
  startNightlyScheduler,
} from "./orchestrator.js";
import type { NightlyDeps, NightResult } from "./types.js";

const KEY = Buffer.alloc(32, 7);
const NOW = new Date("2026-10-16T00:30:00Z"); // 02:30 a Roma (CEST)
const NIGHT = "2026-10-16";
const YESTERDAY_UTC = "2026-10-15";
const PROVIDER = { id: "p1", kind: "account" } as unknown as ResolvedProvider;

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
}, 120_000);

afterEach(async () => {
  await db.delete(nightlyItems);
  await db.delete(activityReports);
  await db.update(repositories).set({ currentDocGenerationId: null });
  await db.delete(docPages);
  await db.delete(docGenerations);
  await db.delete(commitSummaries);
  await db.delete(repositories);
  await db.delete(projects);
  await db.delete(aiProviders);
});

afterAll(async () => {
  await testDb.stop();
});

interface SeededRepo {
  projectId: string;
  repositoryId: string;
  url: string;
}

/** Un progetto con un repository, credenziali cifrate davvero (o rotte), interruttori a scelta. */
async function seedNightRepo(
  name: string,
  o: { dailyReport?: boolean; docs?: boolean; brokenCredentials?: boolean; exclusive?: boolean } = {},
): Promise<SeededRepo> {
  const { projectId, repositoryId } = await seedRepository(db);
  const url = `https://example.test/${name}.git`;
  const [repo] = await db
    .update(repositories)
    .set({ repoUrl: url, name })
    .where(eq(repositories.id, repositoryId))
    .returning({ gitAccountId: repositories.gitAccountId });
  if (!o.brokenCredentials) {
    await db
      .update(gitAccounts)
      .set({ encryptedCredentials: encrypt(JSON.stringify({ token: "t" }), KEY) })
      .where(eq(gitAccounts.id, repo!.gitAccountId!));
  }
  await db
    .update(projects)
    .set({
      name: `Progetto ${name}`,
      dailyReportEnabled: o.dailyReport ?? false,
      docAutoUpdate: o.docs ?? false,
      // «Solo questo» vale solo con un id: il test che lo usa imposta anche l'id.
      aiProviderExclusive: o.exclusive ?? false,
    })
    .where(eq(projects.id, projectId));
  return { projectId, repositoryId, url };
}

function commit(c: string, subject: string): CommitWithFiles {
  return {
    sha: sha(c),
    authorName: "Dev",
    authorEmail: "dev@x.it",
    date: "2026-10-15T10:00:00Z",
    subject,
    isMerge: false,
    additions: 1,
    deletions: 0,
    files: [{ path: "src/app.ts", additions: 1, deletions: 0 }],
  };
}

const SUMMARY_OK = (s: string) => `===SUMMARY===\nriassunto di ${s}\n===END SUMMARY===\n===AREAS===\nsrc\n===END AREAS===`;

function ok(output: string): AgentRunResult {
  return { output, exitCode: 0, usage: { totalCostUsd: 0.01 } } as AgentRunResult;
}

/** Il subject del commit dal prompt del riassunto. */
function subjectOf(prompt: string): string {
  return /Commit subject: (.*)/.exec(prompt)?.[1] ?? "?";
}

interface Harness {
  deps: NightlyDeps;
  run: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
  log: ReturnType<typeof vi.fn>;
  ensureMirror: ReturnType<typeof vi.fn>;
}

/**
 * Deps del giro con mirror finti (commit per URL) e una scelta dell'account
 * programmabile per chiamata (`select(input, n)`: n = numero della chiamata).
 */
function harness(o: {
  commitsByUrl: Record<string, CommitWithFiles[]>;
  run?: (opts: AgentRunOptions) => Promise<AgentRunResult>;
  select?: (input: SelectInput, n: number) => ProviderSelection;
  unreachableUrls?: string[];
  mirrors?: Partial<MirrorManager>;
}): Harness {
  const run = vi.fn(o.run ?? (async (opts: AgentRunOptions) => ok(SUMMARY_OK(subjectOf(opts.prompt)))));
  const publish = vi.fn(async () => undefined);
  const log = vi.fn();
  const ensureMirror = vi.fn(async (p: MirrorProject) => {
    if (o.unreachableUrls?.includes(p.repoUrl)) throw new Error("fetch: authentication failed");
    return "/mirror";
  });
  let calls = 0;
  const select: SelectDeps = {
    db,
    encryptionKey: KEY,
    backgroundWeeklyThreshold: 90,
    selectProvidersFn: async (_d, input) => {
      calls++;
      return o.select ? o.select(input, calls) : { candidates: [PROVIDER], legacyAuth: false, emptyReason: null };
    },
    markProviderLimitedFn: async () => undefined,
  };
  const deps = fakeNightlyDeps(db, {
    runner: { run },
    mirrors: {
      ensureMirror,
      listRecentCommits: vi.fn(async (p: MirrorProject) => o.commitsByUrl[p.repoUrl] ?? []),
      getCommitDiff: vi.fn(async () => ({ diff: "+x", truncated: false })),
      ...o.mirrors,
    } as never,
    select,
    publish: publish as never,
    log,
    now: () => NOW,
  });
  return { deps, run, publish, log, ensureMirror };
}

const empty = (reason: EmptyReason): ProviderSelection => ({ candidates: [], legacyAuth: false, emptyReason: reason });
const usable: ProviderSelection = { candidates: [PROVIDER], legacyAuth: false, emptyReason: null };

async function itemsOf(repositoryId: string, phase?: string) {
  const rows = await db.select().from(nightlyItems).where(eq(nightlyItems.repositoryId, repositoryId));
  return phase ? rows.filter((r) => r.phase === phase) : rows;
}

describe("runNight: riassunti a turno", () => {
  it("due repository: un elemento per repository per giro (alternanza), tutto fatto", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const b = await seedNightRepo("beta", { dailyReport: true });
    const h = harness({
      commitsByUrl: {
        [a.url]: [commit("1", "a1"), commit("2", "a2"), commit("3", "a3"), commit("4", "a4")],
        [b.url]: [commit("5", "b1"), commit("6", "b2")],
      },
    });
    const res = await runNight(h.deps, NOW);
    const order = h.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt));
    expect(order).toEqual(["a1", "b1", "a2", "b2", "a3", "a4"]);
    expect(res).toMatchObject({ night: NIGHT, repositories: 2, stoppedForQuota: false, itemsPending: 0, skipped: [] });
    // I 6 riassunti (i daily_report si consumano a parte, in testa alla notte).
    expect(res.itemsDone).toBe(6);
    expect(await db.select().from(commitSummaries)).toHaveLength(6);
    // Il serializer ha fatto UN fetch per repository.
    expect(h.ensureMirror).toHaveBeenCalledTimes(2);
  });

  it("area 9, F4 (review I1): un progetto con la coda in pausa resta FUORI dal giro (niente mirror, niente Claude, niente pagine pianificate a metà); l'altro va; i suoi elementi non fanno ripartire il giro", async () => {
    const paused = await seedNightRepo("pausato", { dailyReport: true });
    const b = await seedNightRepo("attivo", { dailyReport: true });
    await db.update(projects).set({ queuePausedAt: new Date() }).where(eq(projects.id, paused.projectId));
    try {
      const h = harness({ commitsByUrl: { [paused.url]: [commit("1", "p1")], [b.url]: [commit("5", "b1")] } });
      const res = await runNight(h.deps, NOW);
      const order = h.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt));
      expect(order).toEqual(["b1"]);
      expect(res).toMatchObject({ repositories: 1 });
      expect(h.ensureMirror).toHaveBeenCalledTimes(1);
      expect((await db.select().from(nightlyItems).where(eq(nightlyItems.projectId, paused.projectId))).filter((i) => i.phase.startsWith("page"))).toEqual([]);
      await db.insert(nightlyItems).values({ repositoryId: paused.repositoryId, projectId: paused.projectId, phase: "summary", key: sha("9"), night: NIGHT });
      expect(await hasPendingNightWork({ db }, NIGHT)).toBe(false);
    } finally {
      await db.update(projects).set({ queuePausedAt: null }).where(eq(projects.id, paused.projectId));
    }
  });

  it("area 9, F6: un progetto ARCHIVIATO resta fuori dal giro come uno in pausa; un repository STACCATO non c'è proprio", async () => {
    const archived = await seedNightRepo("archiviato", { dailyReport: true });
    const detached = await seedNightRepo("staccato", { dailyReport: true });
    const b = await seedNightRepo("aperto", { dailyReport: true });
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, archived.projectId));
    await db.update(repositories).set({ projectId: null }).where(eq(repositories.id, detached.repositoryId));
    try {
      const h = harness({ commitsByUrl: { [archived.url]: [commit("1", "a1")], [detached.url]: [commit("2", "d1")], [b.url]: [commit("5", "b1")] } });
      const res = await runNight(h.deps, NOW);
      const order = h.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt));
      expect(order).toEqual(["b1"]);
      expect(res).toMatchObject({ repositories: 1 });
      expect(h.ensureMirror).toHaveBeenCalledTimes(1);
    } finally {
      await db.update(projects).set({ archivedAt: null }).where(eq(projects.id, archived.projectId));
      await db.update(repositories).set({ projectId: detached.projectId }).where(eq(repositories.id, detached.repositoryId));
    }
  });

  it("quota finita al 2° elemento → giro fermo; la ripresa continua senza rifare nulla; un riavvio non rifà niente", async () => {
    const a = await seedNightRepo("alpha");
    const b = await seedNightRepo("beta");
    await db.update(projects).set({ dailyReportEnabled: true });
    let quotaBack = false;
    const h = harness({
      commitsByUrl: {
        [a.url]: [commit("1", "a1"), commit("2", "a2")],
        [b.url]: [commit("5", "b1"), commit("6", "b2")],
      },
      select: (_i, n) => (n === 2 && !quotaBack ? empty("all_limited") : usable),
    });

    const first = await runNight(h.deps, NOW);
    expect(first.stoppedForQuota).toBe(true);
    expect(h.run).toHaveBeenCalledTimes(1);
    const pendingAfterStop = await db.select().from(nightlyItems).where(eq(nightlyItems.status, "pending"));
    expect(pendingAfterStop.filter((i) => i.phase === "summary")).toHaveLength(3);
    // Nessun fallimento contato, nessuna lease rimasta.
    expect(pendingAfterStop.every((i) => i.failedNights === 0 && i.claimedAt === null)).toBe(true);

    quotaBack = true;
    const resumed = await runNight(h.deps, new Date(NOW.getTime() + NIGHTLY_RESUME_MS), { night: NIGHT });
    expect(resumed.stoppedForQuota).toBe(false);
    expect(resumed.itemsPending).toBe(0);
    const subjects = h.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt));
    expect(subjects.sort()).toEqual(["a1", "a2", "b1", "b2"]);

    // Riavvio simulato: un orchestratore nuovo, stessa coda → nessun run.
    const restarted = await runNight({ ...h.deps }, new Date(NOW.getTime() + 2 * NIGHTLY_RESUME_MS));
    expect(restarted.itemsDone).toBe(0);
    expect(h.run).toHaveBeenCalledTimes(4);
  });

  it("legacy_limited (auth del container al limite) è uno stop per quota, mai un fallimento", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      select: () => ({ candidates: [], legacyAuth: true, emptyReason: null }),
      run: async () => ({ output: "Claude AI usage limit reached|1792195200", exitCode: 1 }) as AgentRunResult,
    });
    const res = await runNight(h.deps, NOW);
    expect(res.stoppedForQuota).toBe(true);
    const [item] = await itemsOf(a.repositoryId, "summary");
    expect(item).toMatchObject({ status: "pending", failedNights: 0 });
  });

  it("progetto «solo questo» al limite → saltato DA SOLO (provider_quota), l'altro completato", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true, exclusive: true });
    const b = await seedNightRepo("beta", { dailyReport: true });
    // «Solo questo» vale solo con un id valorizzato: un provider vero.
    const [prov] = await db
      .insert(aiProviders)
      .values({ kind: "account", label: "solo", secretEncrypted: "x", position: 0 })
      .returning({ id: aiProviders.id });
    await db.update(projects).set({ aiProviderId: prov!.id }).where(eq(projects.id, a.projectId));
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1"), commit("2", "a2")], [b.url]: [commit("5", "b1"), commit("6", "b2")] },
      select: (input) => (input.projectId === a.projectId ? empty("all_limited") : usable),
    });
    const res = await runNight(h.deps, NOW);
    expect(res.stoppedForQuota).toBe(false);
    expect(res.skipped).toEqual([{ repositoryId: a.repositoryId, reason: "provider_quota" }]);
    expect(h.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt))).toEqual(["b1", "b2"]);
    expect((await itemsOf(a.repositoryId, "summary")).every((i) => i.status === "pending" && i.failedNights === 0)).toBe(true);
  });

  it("exclusive_unavailable su un progetto → quel progetto saltato (provider_config), l'altro completato", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const b = await seedNightRepo("beta", { dailyReport: true });
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")], [b.url]: [commit("5", "b1"), commit("6", "b2")] },
      select: (input) => (input.projectId === a.projectId ? empty("exclusive_unavailable") : usable),
    });
    const res = await runNight(h.deps, NOW);
    expect(res.stoppedForQuota).toBe(false);
    expect(res.skipped).toEqual([{ repositoryId: a.repositoryId, reason: "provider_config" }]);
    expect(h.run).toHaveBeenCalledTimes(2);
  });

  it("credenziali rotte o mirror irraggiungibile → repository saltato (unreachable), gli altri completati", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true, brokenCredentials: true });
    const b = await seedNightRepo("beta", { dailyReport: true });
    const c = await seedNightRepo("gamma", { dailyReport: true });
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")], [b.url]: [commit("5", "b1")], [c.url]: [commit("7", "c1")] },
      unreachableUrls: [c.url],
    });
    const res = await runNight(h.deps, NOW);
    expect(res.skipped).toEqual(
      expect.arrayContaining([
        { repositoryId: a.repositoryId, reason: "unreachable" },
        { repositoryId: c.repositoryId, reason: "unreachable" },
      ]),
    );
    expect(h.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt))).toEqual(["b1"]);
    // Il daily report del progetto irraggiungibile si accoda comunque (non serve git).
    expect(await db.select().from(activityReports)).toHaveLength(3);
  });

  it("un solo runNight alla volta", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: async (opts) => {
        await gate;
        return ok(SUMMARY_OK(subjectOf(opts.prompt)));
      },
    });
    const first = runNight(h.deps, NOW);
    await vi.waitFor(() => expect(h.run).toHaveBeenCalledTimes(1));
    const second = await runNight(h.deps, NOW);
    expect(second.busy).toBe(true);
    release();
    expect((await first).itemsDone).toBe(1);
    expect(h.run).toHaveBeenCalledTimes(1);
  });

  it("escalation: un riassunto che fallisce tre notti diverse → una card item_failing (alla terza)", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: async () => ok("niente marcatori " + "x".repeat(800)),
    });
    await runNight(h.deps, NOW, { night: "2026-10-14" });
    // Stessa notte, di nuovo: l'elemento fallito non si riprova.
    await runNight(h.deps, NOW, { night: "2026-10-14" });
    expect(h.run).toHaveBeenCalledTimes(1);
    await runNight(h.deps, NOW, { night: "2026-10-15" });
    expect(h.publish).not.toHaveBeenCalled();
    await runNight(h.deps, NOW, { night: "2026-10-16" });
    expect(h.publish).toHaveBeenCalledTimes(1);
    const [, event, opts] = h.publish.mock.calls[0] as unknown as [unknown, Record<string, unknown>, unknown];
    expect(event).toMatchObject({
      kind: "docs.nightly_attention",
      reason: "item_failing",
      repositoryId: a.repositoryId,
      phase: "summary",
      key: sha("1"),
      night: "2026-10-16",
    });
    expect((event.lastError as string).length).toBeLessThanOrEqual(501);
    expect(opts).toEqual({ projectId: a.projectId });
    const [item] = await itemsOf(a.repositoryId, "summary");
    expect(item!.status).toBe("escalated");
  });
});

describe("runNight: daily report", () => {
  it("un elemento daily_report → UNA riga activity_reports queued per il giorno UTC chiuso, una sola anche rieseguendo", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const h = harness({ commitsByUrl: {} });
    await runNight(h.deps, NOW);
    await runNight(h.deps, new Date(NOW.getTime() + 60_000));
    const reports = await db.select().from(activityReports);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ projectId: a.projectId, date: YESTERDAY_UTC, status: "queued" });
    const items = await itemsOf(a.repositoryId, "daily_report");
    expect(items).toEqual([expect.objectContaining({ key: YESTERDAY_UTC, status: "done" })]);
  });

  it("i report si accodano DOPO la pianificazione dei riassunti: durante il giro nessuno è queued, e a report queued ogni sha ha già il suo elemento summary", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const b = await seedNightRepo("beta", { dailyReport: true });
    const seen: { reports: number; summariesOfA: number }[] = [];
    const base = harness({ commitsByUrl: { [a.url]: [commit("1", "a1")], [b.url]: [commit("5", "b1")] } });
    // Il tick del poller "a metà pianificazione": al fetch di beta alpha è già pianificato.
    const original = base.ensureMirror.getMockImplementation()!;
    base.ensureMirror.mockImplementation(async (p: MirrorProject) => {
      seen.push({
        reports: (await db.select().from(activityReports)).length,
        summariesOfA: (await itemsOf(a.repositoryId, "summary")).length,
      });
      return original(p);
    });
    await runNight(base.deps, NOW);
    // Nessun report queued mentre si pianifica (né prima di alpha né prima di beta).
    expect(seen).toEqual([
      { reports: 0, summariesOfA: 0 },
      { reports: 0, summariesOfA: 1 },
    ]);
    expect(await db.select().from(activityReports)).toHaveLength(2);
    // Ogni sha riassunto UNA volta sola.
    const subjects = base.run.mock.calls.map(([opts]) => subjectOf((opts as AgentRunOptions).prompt)).sort();
    expect(subjects).toEqual(["a1", "b1"]);
  });

  it("un report già presente (manuale o generato) non si tocca; progetto senza report acceso → nessuna riga", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    await seedNightRepo("beta", { docs: true });
    await db.insert(activityReports).values({ projectId: a.projectId, date: YESTERDAY_UTC, status: "done", summary: "fatto" });
    const h = harness({ commitsByUrl: {} });
    await runNight(h.deps, NOW);
    const reports = await db.select().from(activityReports);
    expect(reports).toEqual([expect.objectContaining({ projectId: a.projectId, status: "done", summary: "fatto" })]);
    // L'elemento si chiude comunque: la riga c'era già (ON CONFLICT DO NOTHING).
    expect(await itemsOf(a.repositoryId, "daily_report")).toEqual([expect.objectContaining({ status: "done" })]);
  });
});

describe("runNight: daily report saltati", () => {
  it("worker giù per una notte → il giro dopo accoda UNA volta il report del giorno saltato", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const h = harness({ commitsByUrl: {} });
    await runNight(h.deps, NOW); // notte del 16: report del 15
    const twoDaysLater = new Date(NOW.getTime() + 2 * 24 * 60 * 60_000); // notte del 18
    await runNight(h.deps, twoDaysLater);
    await runNight(h.deps, new Date(twoDaysLater.getTime() + 60_000));
    const dates = (await db.select().from(activityReports)).map((r) => r.date).sort();
    expect(dates).toEqual(["2026-10-15", "2026-10-16", "2026-10-17"]);
    expect((await itemsOf(a.repositoryId, "daily_report")).map((i) => i.key).sort()).toEqual([
      "2026-10-15",
      "2026-10-16",
      "2026-10-17",
    ]);
  });

  it("un report di un giorno passato già presente (o cancellato a mano) non si rigenera; primo giro senza recupero", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const h = harness({ commitsByUrl: {} });
    // Primo giro in assoluto: solo ieri, nessun giorno passato inventato.
    await runNight(h.deps, NOW);
    expect((await db.select().from(activityReports)).map((r) => r.date)).toEqual([YESTERDAY_UTC]);
    // Il report di ieri cancellato a mano: il suo elemento c'è, non torna.
    await db.delete(activityReports);
    // Un report del 16 già scritto (manuale) prima del giro saltato.
    await db.insert(activityReports).values({ projectId: a.projectId, date: "2026-10-16", status: "done", summary: "manuale" });
    await runNight(h.deps, new Date(NOW.getTime() + 2 * 24 * 60 * 60_000));
    const rows = await db.select().from(activityReports);
    expect(rows.map((r) => [r.date, r.status]).sort()).toEqual([
      ["2026-10-16", "done"],
      ["2026-10-17", "queued"],
    ]);
    expect(rows.find((r) => r.date === "2026-10-16")!.summary).toBe("manuale");
  });
});

/**
 * Rilasci unici: un rilascio CHIUSO del repository (la nota del giro è per
 * rilascio). `mergedAt` nella finestra dei riassunti.
 */
async function seedClosedRelease(a: SeededRepo, mergeSha: string): Promise<string> {
  const [row] = await db
    .insert(releases)
    .values({
      code: `${a.repositoryId.slice(0, 4)}-V1`,
      seq: 1,
      projectId: a.projectId,
      repositoryId: a.repositoryId,
      prNumber: 1,
      prUrl: "https://example.test/pr/1",
      title: "Rilascio",
      mergeSha,
      mergedAt: new Date(NOW.getTime() - 60 * 60_000),
      viaStubwise: false,
      fromSha: sha("0"),
    })
    .returning({ code: releases.code });
  return row!.code;
}

/** La risposta del run delle note: un blocco per ogni codice che il prompt chiede. */
function notesFor(prompt: string, inner: string): string {
  const codes = [...prompt.matchAll(/^===RELEASE (\S+)===$/gm)].map((m) => m[1]!).filter((c) => c !== "NOTES");
  return [...new Set(codes)].map((c) => [releaseBlockMarkers(c).start, inner, releaseBlockMarkers(c).end].join("\n")).join("\n");
}

describe("runNight: Docs", () => {
  const BOOKMARK = sha("0");
  const HEAD = sha("f");
  const RELEASE = [
    "===RELEASE NOTES===",
    "SIGNIFICANT: true",
    "TITLE: App nuova",
    "===AFFECTED SLUGS===",
    "- app",
    "===END AFFECTED SLUGS===",
    "===RELEASE BODY===",
    "## Changed\n- App.",
    "===END RELEASE BODY===",
    "===END RELEASE NOTES===",
  ].join("\n");

  function docsRunner() {
    return async (opts: AgentRunOptions) => {
      if (opts.prompt.includes("Commit subject:")) return ok(SUMMARY_OK(subjectOf(opts.prompt)));
      if (opts.prompt.includes("===RELEASE NOTES===")) return ok(notesFor(opts.prompt, RELEASE));
      return ok(REFRESH_NO_CHANGE_MARKER);
    };
  }

  it("riassunti → nota → pagine → segnalibro avanzato; il worktree si apre e si chiude", async () => {
    const a = await seedNightRepo("alpha", { docs: true });
    const gen = await seedCurrentGeneration(db, a.repositoryId, BOOKMARK);
    await seedGenerationPage(db, a.repositoryId, gen, { slug: "app", sourcePath: "src" });
    await seedClosedRelease(a, HEAD);
    const remove = vi.fn(async () => undefined);
    const openWorktreeAtSha = vi.fn(async () => ({ dir: "/srv/none/wt", remove }));
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: docsRunner(),
      mirrors: {
        listCommitsBetween: vi.fn(async () => ({ commits: [sha("1")], fallback: false })),
        listDefaultBranchCommitsSince: vi.fn(async () => ({ commits: [sha("1")], headSha: HEAD, fallback: false })),
        listAncestorsSince: vi.fn(async () => []),
        openWorktreeAtSha,
      } as never,
    });
    const res = await runNight(h.deps, NOW);
    expect(res).toMatchObject({ stoppedForQuota: false, itemsPending: 0, skipped: [] });
    const phases = (await itemsOf(a.repositoryId)).map((i) => [i.phase, i.status]);
    expect(phases).toEqual(
      expect.arrayContaining([
        ["summary", "done"],
        ["release", "done"],
        ["page_update", "done"],
      ]),
    );
    expect(openWorktreeAtSha).toHaveBeenCalledWith(expect.anything(), HEAD, { skipFetch: true });
    expect(remove).toHaveBeenCalledTimes(1);
    const [g] = await db.select().from(docGenerations).where(eq(docGenerations.id, gen));
    expect(g!.commitSha).toBe(HEAD);
  });

  it("revisione del lotto 1: col modulo Docs spento il report sì, i Docs no; `doc_auto_update` resta acceso e gli elementi dei Docs non fanno ripartire il giro", async () => {
    const a = await seedNightRepo("alpha", { docs: true, dailyReport: true });
    const gen = await seedCurrentGeneration(db, a.repositoryId, BOOKMARK);
    await seedGenerationPage(db, a.repositoryId, gen, { slug: "app", sourcePath: "src" });
    await db.update(projects).set({ modules: ["releases"] }).where(eq(projects.id, a.projectId));
    const listDefault = vi.fn(async () => ({ commits: [sha("1")], headSha: HEAD, fallback: false }));
    const openWorktreeAtSha = vi.fn(async () => ({ dir: "/srv/none/wt", remove: vi.fn(async () => undefined) }));
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: docsRunner(),
      mirrors: { listDefaultBranchCommitsSince: listDefault, listAncestorsSince: vi.fn(async () => []), openWorktreeAtSha } as never,
    });
    await runNight(h.deps, NOW);
    expect(await itemsOf(a.repositoryId, "summary")).toEqual([expect.objectContaining({ status: "done" })]);
    expect(await itemsOf(a.repositoryId, "release")).toEqual([]);
    expect(await itemsOf(a.repositoryId, "page_update")).toEqual([]);
    expect(listDefault).not.toHaveBeenCalled();
    expect(openWorktreeAtSha).not.toHaveBeenCalled();
    const [p] = await db.select({ docAutoUpdate: projects.docAutoUpdate }).from(projects).where(eq(projects.id, a.projectId));
    expect(p!.docAutoUpdate).toBe(true);
    // Un elemento dei Docs rimasto in coda (scritto prima dello spegnimento) non fa ripartire il giro.
    await db.insert(nightlyItems).values({ projectId: a.projectId, repositoryId: a.repositoryId, phase: "page_update", key: "app", payload: {}, night: NIGHT } as never);
    expect(await hasPendingNightWork({ db }, NIGHT)).toBe(false);
    await db.update(projects).set({ modules: ["docs", "releases"] }).where(eq(projects.id, a.projectId));
    expect(await hasPendingNightWork({ db }, NIGHT)).toBe(true);
  });

  it("generazione completa in corso → riassunti sì, Docs no (generation_running)", async () => {
    const a = await seedNightRepo("alpha", { docs: true });
    await seedCurrentGeneration(db, a.repositoryId, BOOKMARK);
    await db.insert(docGenerations).values({ repositoryId: a.repositoryId, status: "running" });
    const listDefault = vi.fn();
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: docsRunner(),
      mirrors: { listDefaultBranchCommitsSince: listDefault } as never,
    });
    const res = await runNight(h.deps, NOW);
    expect(res.skipped).toEqual([{ repositoryId: a.repositoryId, reason: "generation_running" }]);
    expect(await itemsOf(a.repositoryId, "summary")).toEqual([expect.objectContaining({ status: "done" })]);
    expect(await itemsOf(a.repositoryId, "release")).toEqual([]);
    expect(listDefault).not.toHaveBeenCalled();
    // Il worktree della generazione è su un branch stubwise/*: nessun fetch --prune.
    expect(h.ensureMirror).not.toHaveBeenCalled();
  });

  it("quota a metà delle pagine: i fatti restano done, il segnalibro NON avanza, la ripresa finisce", async () => {
    const a = await seedNightRepo("alpha", { docs: true });
    const gen = await seedCurrentGeneration(db, a.repositoryId, BOOKMARK);
    await seedGenerationPage(db, a.repositoryId, gen, { slug: "app", sourcePath: "src/app" });
    await seedGenerationPage(db, a.repositoryId, gen, { slug: "lib", sourcePath: "src/lib" });
    const c1 = { ...commit("1", "a1"), files: [{ path: "src/app/x.ts", additions: 1, deletions: 0 }] };
    const c2 = { ...commit("2", "a2"), files: [{ path: "src/lib/y.ts", additions: 1, deletions: 0 }] };
    await seedClosedRelease(a, HEAD);
    let pageRuns = 0;
    let quotaOut = true;
    const h = harness({
      commitsByUrl: { [a.url]: [c1, c2] },
      run: docsRunner(),
      // Le selezioni: 2 riassunti + nota + 1ª pagina ok, poi quota (finché quotaOut).
      select: () => {
        pageRuns++;
        return pageRuns === 5 && quotaOut ? empty("all_over_threshold") : usable;
      },
      mirrors: {
        listCommitsBetween: vi.fn(async () => ({ commits: [sha("2"), sha("1")], fallback: false })),
        listDefaultBranchCommitsSince: vi.fn(async () => ({ commits: [sha("2"), sha("1")], headSha: HEAD, fallback: false })),
        listAncestorsSince: vi.fn(async () => []),
        openWorktreeAtSha: vi.fn(async () => ({ dir: "/srv/none/wt", remove: async () => undefined })),
      } as never,
    });
    const first = await runNight(h.deps, NOW);
    expect(first.stoppedForQuota).toBe(true);
    const pages = await itemsOf(a.repositoryId, "page_update");
    expect(pages.map((p) => p.status).sort()).toEqual(["done", "pending"]);
    const [g1] = await db.select().from(docGenerations).where(eq(docGenerations.id, gen));
    expect(g1!.commitSha).toBe(BOOKMARK);

    quotaOut = false;
    const runsBefore = h.run.mock.calls.length;
    const resumed = await runNight(h.deps, new Date(NOW.getTime() + NIGHTLY_RESUME_MS), { night: NIGHT });
    expect(resumed.itemsPending).toBe(0);
    // Solo la pagina rimasta: nessun riassunto né nota rifatti.
    expect(h.run.mock.calls.length - runsBefore).toBe(1);
    const [g2] = await db.select().from(docGenerations).where(eq(docGenerations.id, gen));
    expect(g2!.commitSha).toBe(HEAD);
  });
});

describe("runNight: note dei rilasci (rilasci unici)", () => {
  it("report e Docs notturni SPENTI, Rilasci acceso: la nota semplice dagli oggetti del mirror, nessun run, nemmeno i riassunti", async () => {
    const a = await seedNightRepo("alpha", { docs: false, dailyReport: false });
    await seedClosedRelease(a, sha("f"));
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: async () => {
        throw new Error("nessun run: la nota semplice è a zero token");
      },
      mirrors: { listCommitsBetween: vi.fn(async () => ({ commits: [sha("1")], subjects: ["a1"], fallback: false })) } as never,
    });
    const res = await runNight(h.deps, NOW);
    expect(res.itemsPending).toBe(0);
    expect(await itemsOf(a.repositoryId, "summary")).toEqual([]);
    expect(await itemsOf(a.repositoryId, "release")).toEqual([expect.objectContaining({ status: "done" })]);
    const notes = await db.select().from(releaseNotesWritten).where(eq(releaseNotesWritten.repositoryId, a.repositoryId));
    expect(notes).toEqual([expect.objectContaining({ title: "a1", significant: true })]);
    expect(h.run).not.toHaveBeenCalled();
  });

  it("revisione: solo Rilasci acceso → i riassunti rimasti in coda non si fanno, e un elemento delle note in attesa fa ripartire il giro", async () => {
    const a = await seedNightRepo("alpha", { docs: false, dailyReport: false });
    await db.insert(nightlyItems).values({ projectId: a.projectId, repositoryId: a.repositoryId, phase: "summary", key: sha("3"), payload: {}, night: NIGHT } as never);
    const h = harness({ commitsByUrl: { [a.url]: [commit("3", "c3")] }, mirrors: { listCommitsBetween: vi.fn() } as never });
    await runNight(h.deps, NOW);
    expect(h.run).not.toHaveBeenCalled();
    expect(await itemsOf(a.repositoryId, "summary")).toEqual([expect.objectContaining({ status: "pending" })]);
    await db.delete(nightlyItems);
    await db.insert(nightlyItems).values({ projectId: a.projectId, repositoryId: a.repositoryId, phase: "release", key: "notes:X-V1", payload: {}, night: NIGHT } as never);
    expect(await hasPendingNightWork({ db }, NIGHT)).toBe(true);
  });

  it("con la sezione Rilasci spenta e niente report né Docs, il repository resta fuori dal giro", async () => {
    const a = await seedNightRepo("alpha", { docs: false, dailyReport: false });
    await db.update(projects).set({ modules: ["docs"] }).where(eq(projects.id, a.projectId));
    await seedClosedRelease(a, sha("f"));
    const h = harness({ commitsByUrl: { [a.url]: [commit("1", "a1")] }, mirrors: { listCommitsBetween: vi.fn() } as never });
    const res = await runNight(h.deps, NOW);
    expect(res.repositories).toBe(0);
    expect(await itemsOf(a.repositoryId, "release")).toEqual([]);
  });
});

describe("runNight: commit sparito", () => {
  it("uno sha mancante non più leggibile (force-push + gc) → escluso dalla nota, Docs non fermi", async () => {
    const a = await seedNightRepo("alpha", { docs: true });
    const gen = await seedCurrentGeneration(db, a.repositoryId, sha("0"));
    await seedGenerationPage(db, a.repositoryId, gen, { slug: "app", sourcePath: "src" });
    const gone = sha("9");
    await seedClosedRelease(a, sha("f"));
    const h = harness({
      commitsByUrl: { [a.url]: [commit("1", "a1")] },
      run: async (opts) => {
        if (opts.prompt.includes("Commit subject:")) return ok(SUMMARY_OK(subjectOf(opts.prompt)));
        if (opts.prompt.includes("===RELEASE NOTES===")) {
          return ok(
            notesFor(
              opts.prompt,
              "===RELEASE NOTES===\nSIGNIFICANT: false\nTITLE: T\n===AFFECTED SLUGS===\n===END AFFECTED SLUGS===\n===RELEASE BODY===\nx\n===END RELEASE BODY===\n===END RELEASE NOTES===",
            ),
          );
        }
        return ok(REFRESH_NO_CHANGE_MARKER);
      },
      mirrors: {
        listCommitsBetween: vi.fn(async () => ({ commits: [sha("1"), gone], fallback: false })),
        listDefaultBranchCommitsSince: vi.fn(async () => ({ commits: [sha("1"), gone], headSha: sha("f"), fallback: false })),
        listAncestorsSince: vi.fn(async () => []),
        getCommitWithFiles: vi.fn(async () => {
          throw new Error("fatal: bad object");
        }),
        openWorktreeAtSha: vi.fn(async () => ({ dir: "/srv/none/wt", remove: async () => undefined })),
      } as never,
    });
    const res = await runNight(h.deps, NOW);
    expect(res.itemsPending).toBe(0);
    expect(await itemsOf(a.repositoryId, "summary")).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: gone, status: "escalated", lastError: "commit_unreadable" })]),
    );
    expect(await itemsOf(a.repositoryId, "release")).toEqual([expect.objectContaining({ status: "done" })]);
    const [g] = await db.select().from(docGenerations).where(eq(docGenerations.id, gen));
    expect(g!.commitSha).toBe(sha("f"));
  });
});

describe("scheduler", () => {
  it("parte all'orario di Roma, estate e inverno; una volta per notte", () => {
    // 00:30 UTC = 02:30 CEST.
    expect(schedulerAction({ lastStartedNight: null, resume: null }, NOW, "02:00")).toEqual({
      kind: "start",
      night: NIGHT,
    });
    expect(schedulerAction({ lastStartedNight: NIGHT, resume: null }, NOW, "02:00")).toBeNull();
    // 23:30 UTC del 15 = 01:30 del 16 a Roma: non ancora.
    expect(schedulerAction({ lastStartedNight: "2026-10-15", resume: null }, new Date("2026-10-15T23:30:00Z"), "02:00")).toBeNull();
    // Inverno: 01:00 UTC = 02:00 CET.
    expect(schedulerAction({ lastStartedNight: null, resume: null }, new Date("2026-12-01T01:00:00Z"), "2:00")).toEqual({
      kind: "start",
      night: "2026-12-01",
    });
    expect(schedulerAction({ lastStartedNight: null, resume: null }, new Date("2026-12-01T00:59:00Z"), "02:00")).toBeNull();
  });

  it("ripresa: alla sua ora, con la notte dell'avvio", () => {
    const state = { lastStartedNight: NIGHT, resume: { night: NIGHT, at: NOW.getTime() + NIGHTLY_RESUME_MS } };
    expect(schedulerAction(state, new Date(NOW.getTime() + 60_000), "02:00")).toBeNull();
    expect(schedulerAction(state, new Date(NOW.getTime() + NIGHTLY_RESUME_MS), "02:00")).toEqual({
      kind: "resume",
      night: NIGHT,
    });
  });

  it("all'avvio del processo: la notte di oggi conta avviata solo se la coda lo dice; lavoro reclamabile → ripresa", () => {
    // Dopo l'orario, notte già scritta in coda: niente giro intero.
    expect(initialSchedulerState(NOW, "02:00", { todayStarted: true, pendingWork: false })).toEqual({
      lastStartedNight: NIGHT,
      resume: null,
    });
    expect(initialSchedulerState(NOW, "02:00", { todayStarted: true, pendingWork: true })).toEqual({
      lastStartedNight: NIGHT,
      resume: { night: NIGHT, at: NOW.getTime() },
    });
    // Dopo l'orario ma la notte non è mai partita (worker giù alle 02:00): parte subito.
    const missed = initialSchedulerState(NOW, "02:00", { todayStarted: false, pendingWork: false });
    expect(missed.lastStartedNight).toBeNull();
    expect(schedulerAction(missed, NOW, "02:00")).toEqual({ kind: "start", night: NIGHT });
    const beforeStart = new Date("2026-10-15T23:30:00Z"); // 01:30 del 16 a Roma
    expect(initialSchedulerState(beforeStart, "02:00", { todayStarted: false, pendingWork: true })).toEqual({
      lastStartedNight: null,
      resume: { night: "2026-10-15", at: beforeStart.getTime() },
    });
  });

  it("riavvio alle 02:30 senza elementi della notte di oggi → la notte parte; con la notte già scritta no", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const h = harness({ commitsByUrl: {} });
    const runNightFn = vi.fn(async (d: NightlyDeps, now: Date, o?: { night?: string }) => runNight(d, now, o));
    const c1 = new AbortController();
    startNightlyScheduler({ ...h.deps, signal: c1.signal, tickMs: 5, runNightFn });
    await vi.waitFor(() => expect(runNightFn).toHaveBeenCalledTimes(1));
    c1.abort();
    await vi.waitFor(async () =>
      expect(await itemsOf(a.repositoryId, "daily_report")).toEqual([expect.objectContaining({ night: NIGHT })]),
    );
    // Secondo riavvio la stessa mattina: la notte è in coda, niente da fare.
    const again = vi.fn(runNight);
    const c2 = new AbortController();
    startNightlyScheduler({ ...h.deps, signal: c2.signal, tickMs: 5, runNightFn: again });
    await new Promise((r) => setTimeout(r, 40));
    c2.abort();
    expect(again).not.toHaveBeenCalled();
  });

  it("riavvio di giorno con soli elementi NON reclamabili (falliti stanotte, progetto spento) → nessun giro", async () => {
    const a = await seedNightRepo("alpha", { dailyReport: true });
    const off = await seedNightRepo("beta");
    const day = new Date("2026-10-16T10:00:00Z");
    await db.insert(nightlyItems).values([
      // La notte di oggi è partita.
      { repositoryId: a.repositoryId, projectId: a.projectId, phase: "daily_report", key: YESTERDAY_UTC, status: "done", night: NIGHT },
      { repositoryId: a.repositoryId, projectId: a.projectId, phase: "summary", key: sha("1"), night: NIGHT, failedNights: 1, lastFailedNight: NIGHT },
      { repositoryId: off.repositoryId, projectId: off.projectId, phase: "summary", key: sha("2"), night: NIGHT },
    ]);
    expect(await hasPendingNightWork({ db }, NIGHT)).toBe(false);
    const h = harness({ commitsByUrl: {} });
    const runNightFn = vi.fn(runNight);
    const c = new AbortController();
    startNightlyScheduler({ ...h.deps, now: () => day, signal: c.signal, tickMs: 5, runNightFn });
    await new Promise((r) => setTimeout(r, 40));
    c.abort();
    expect(runNightFn).not.toHaveBeenCalled();
    // Un elemento reclamabile invece sì.
    await db.insert(nightlyItems).values({ repositoryId: a.repositoryId, projectId: a.projectId, phase: "summary", key: sha("3"), night: NIGHT });
    expect(await hasPendingNightWork({ db }, NIGHT)).toBe(true);
  });

  it("orologio di Roma", () => {
    expect(nightOf(new Date("2026-10-15T22:30:00Z"))).toBe("2026-10-16");
    expect(romeMinutes(new Date("2026-10-15T22:30:00Z"))).toBe(30);
  });

  it("startNightlyScheduler: notte all'orario, poi ripresa ogni 15′ finché serve", async () => {
    // Avvio del processo PRIMA dell'orario (01:30 a Roma): nessuna notte già avviata.
    let clock = new Date("2026-10-15T23:30:00Z").getTime();
    const results: NightResult[] = [
      { night: NIGHT, repositories: 1, itemsDone: 1, itemsPending: 3, stoppedForQuota: true, skipped: [] },
      { night: NIGHT, repositories: 1, itemsDone: 3, itemsPending: 0, stoppedForQuota: false, skipped: [] },
    ];
    const runNightFn = vi.fn<(d: NightlyDeps, now: Date, o?: { night?: string }) => Promise<NightResult>>(async () => results.shift()!);
    const controller = new AbortController();
    const h = harness({ commitsByUrl: {} });
    startNightlyScheduler({
      ...h.deps,
      now: () => new Date(clock),
      signal: controller.signal,
      tickMs: 5,
      runNightFn,
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(runNightFn).not.toHaveBeenCalled();
    clock = NOW.getTime();
    await vi.waitFor(() => expect(runNightFn).toHaveBeenCalledTimes(1));
    expect(runNightFn.mock.calls[0]![2]).toEqual({ night: NIGHT });
    await new Promise((r) => setTimeout(r, 30));
    expect(runNightFn).toHaveBeenCalledTimes(1);
    clock += NIGHTLY_RESUME_MS;
    await vi.waitFor(() => expect(runNightFn).toHaveBeenCalledTimes(2));
    expect(runNightFn.mock.calls[1]![2]).toEqual({ night: NIGHT });
    clock += NIGHTLY_RESUME_MS;
    await new Promise((r) => setTimeout(r, 30));
    expect(runNightFn).toHaveBeenCalledTimes(2);
    controller.abort();
  });
});
