import { randomUUID } from "node:crypto";
import { prReleaseNotes, releasePushes, releases, repositories, users, type Db } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, startTestDb } from "@stubwise/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordRelease, type RecordReleaseInput } from "./releases.js";

/**
 * Area 8, F1, S3: il rilascio nasce dal merge, da Stubwise o dal webhook, in
 * qualunque ordine, e una PR mergiata è UN rilascio (anche con il commit di
 * merge abbreviato da una strada e intero dall'altra). Solo un merge sul ramo
 * di rilascio è un rilascio. I fatti delle due strade si uniscono.
 */

let t: TestDb;
let db: Db;
beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

async function repo() {
  const { repositoryId } = await seedRepository(db);
  const [r] = await db.select().from(repositories).where(eq(repositories.id, repositoryId));
  return r!;
}
const input = (repositoryId: string, defaultBranch: string, over: Partial<RecordReleaseInput> = {}): RecordReleaseInput => ({
  repositoryId,
  targetBranch: defaultBranch,
  prNumber: 7,
  prUrl: "https://x/pr/7",
  title: "Checkout nuovo",
  mergeSha: "a".repeat(40),
  mergedAt: new Date(),
  mergedBy: null,
  mergedGitName: null,
  viaStubwise: false,
  ...over,
});
const releasesOf = (repositoryId: string) => db.select().from(releases).where(eq(releases.repositoryId, repositoryId));

describe("recordRelease", () => {
  it("il merge da Stubwise crea il rilascio <PRJ>-V1; il webhook dopo (sha abbreviato) non ne crea un secondo e aggiunge il nome git", async () => {
    const r = await repo();
    const [user] = await db.insert(users).values({ email: `m-${randomUUID()}@x.it`, passwordHash: "x", role: "member" }).returning({ id: users.id });
    const userId = user!.id;
    const first = await recordRelease(db, input(r.id, r.defaultBranch, { viaStubwise: true, mergedBy: userId }));
    expect(first).toMatchObject({ recorded: true, created: true });
    const second = await recordRelease(db, input(r.id, r.defaultBranch, { mergeSha: "a".repeat(12), mergedGitName: "marta" }));
    expect(second).toMatchObject({ recorded: true, created: false });
    const rows = await releasesOf(r.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ viaStubwise: true, mergedGitName: "marta", mergedBy: userId, seq: 1 });
    expect(rows[0]!.code).toMatch(/-V1$/);
  });

  it("il webhook prima e il merge da Stubwise dopo: via_stubwise diventa vero, mai il contrario", async () => {
    const r = await repo();
    await recordRelease(db, input(r.id, r.defaultBranch, { mergedGitName: "marta" }));
    await recordRelease(db, input(r.id, r.defaultBranch, { viaStubwise: true }));
    await recordRelease(db, input(r.id, r.defaultBranch, { viaStubwise: false }));
    expect((await releasesOf(r.id))[0]).toMatchObject({ viaStubwise: true, mergedGitName: "marta" });
  });

  it("un merge su un ramo che non è quello di rilascio non è un rilascio; con release_branch impostato vale quello", async () => {
    const r = await repo();
    expect(await recordRelease(db, input(r.id, r.defaultBranch, { targetBranch: "develop" }))).toEqual({ recorded: false, reason: "not_release_branch" });
    await db.update(repositories).set({ releaseBranch: "release" }).where(eq(repositories.id, r.id));
    expect(await recordRelease(db, input(r.id, r.defaultBranch))).toEqual({ recorded: false, reason: "not_release_branch" });
    expect(await recordRelease(db, input(r.id, r.defaultBranch, { targetBranch: "release" }))).toMatchObject({ recorded: true });
  });

  it("i codici crescono per progetto e le note della PR si fermano nel rilascio", async () => {
    const r = await repo();
    await db.insert(prReleaseNotes).values({ repositoryId: r.id, prNumber: 8, body: "- AUD-3 Checkout" });
    await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 7, mergeSha: randomUUID() }));
    await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 8, mergeSha: randomUUID() }));
    const rows = (await releasesOf(r.id)).sort((a, b) => a.seq - b.seq);
    expect(rows.map((x) => x.seq)).toEqual([1, 2]);
    expect(rows[1]!.releaseNotes).toBe("- AUD-3 Checkout");
    expect(rows[0]!.releaseNotes).toBeNull();
  });

  it("due strade INSIEME: un rilascio solo", async () => {
    const r = await repo();
    await Promise.all([
      recordRelease(db, input(r.id, r.defaultBranch, { viaStubwise: true })),
      recordRelease(db, input(r.id, r.defaultBranch, { mergedGitName: "marta" })),
    ]);
    const rows = await releasesOf(r.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ viaStubwise: true, mergedGitName: "marta" });
  });
});

describe("recordRelease e i rilasci da push (rilasci unici)", () => {
  /** Un rilascio da push come lo crea il worker: aperto, col link di confronto. */
  async function pushRelease(r: { id: string; projectId: string | null }, mergeSha: string, seq: number) {
    const [row] = await db
      .insert(releases)
      .values({
        code: `P${seq}-${randomUUID().slice(0, 6)}`,
        seq,
        projectId: r.projectId!,
        repositoryId: r.id,
        prNumber: null,
        prUrl: `https://github.com/acme/shop/commit/${mergeSha}`,
        title: "Pagamenti più veloci",
        mergeSha,
        mergedAt: new Date(),
        mergedGitName: "octo",
        viaStubwise: false,
        origin: "push",
        openUntil: sql`now() + interval '1 hour'`,
        groupStartedAt: new Date(),
      })
      .returning();
    return row!;
  }

  it("il merge arrivato DOPO il push dello stesso commit CONVERTE il rilascio da push: stesso codice, niente duplicati", async () => {
    const r = await repo();
    const pushed = await pushRelease(r, "b".repeat(40), 1);
    const out = await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 12, prUrl: "https://x/pr/12", title: "Checkout nuovo", mergeSha: "b".repeat(40), mergedGitName: "marta" }));
    expect(out).toEqual({ recorded: true, releaseId: pushed.id, code: pushed.code, created: false });
    const rows = await releasesOf(r.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      origin: "pr",
      prNumber: 12,
      prUrl: "https://x/pr/12",
      title: "Checkout nuovo",
      openUntil: null,
      // I fatti si uniscono, non si sostituiscono: il nome di chi ha pushato resta.
      mergedGitName: "octo",
    });
  });

  it("anche con lo sha abbreviato da una delle due strade", async () => {
    const r = await repo();
    const pushed = await pushRelease(r, "c".repeat(40), 1);
    expect(await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 3, mergeSha: "c".repeat(12) }))).toMatchObject({ releaseId: pushed.id, created: false });
    expect(await releasesOf(r.id)).toHaveLength(1);
  });

  it("un rilascio da PR nuovo chiude il rilascio da push aperto dello stesso repository, non quello degli altri", async () => {
    const r = await repo();
    const other = await repo();
    const open = await pushRelease(r, "d".repeat(40), 1);
    const elsewhere = await pushRelease(other, "d".repeat(40), 1);
    await db.update(releases).set({ seq: 9 }).where(eq(releases.id, open.id));
    expect(await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 4, mergeSha: "e".repeat(40) }))).toMatchObject({ created: true });
    const [closed] = await db.select().from(releases).where(eq(releases.id, open.id));
    expect(closed!.openUntil!.getTime()).toBeLessThanOrEqual(Date.now());
    const [still] = await db.select().from(releases).where(eq(releases.id, elsewhere.id));
    expect(still!.openUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it("un rilascio da PR parte dalla testa del rilascio precedente del repository (from_sha); il primo da null", async () => {
    const r = await repo();
    await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 30, mergeSha: "1".repeat(40), mergedAt: new Date("2026-11-01T10:00:00Z") }));
    await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 31, mergeSha: "2".repeat(40), mergedAt: new Date("2026-11-02T10:00:00Z") }));
    const rows = (await releasesOf(r.id)).sort((a, b) => a.seq - b.seq);
    expect(rows.map((x) => x.fromSha)).toEqual([null, "1".repeat(40)]);
  });

  it("revisione: il push del merge DENTRO un gruppo poi avanzato oltre (merge in ritardo) converte quel rilascio, non ne crea un secondo", async () => {
    const r = await repo();
    const pushed = await pushRelease(r, "9".repeat(40), 1);
    // Il gruppo: il push del merge (8…) e poi un push diretto che ha spostato la testa a 9….
    await db.insert(releasePushes).values([
      { repositoryId: r.id, beforeSha: "7".repeat(40), afterSha: "8".repeat(40), state: "released", releaseId: pushed.id },
      { repositoryId: r.id, beforeSha: "8".repeat(40), afterSha: "9".repeat(40), state: "released", releaseId: pushed.id },
    ]);
    const out = await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 40, mergeSha: "8".repeat(40) }));
    expect(out).toMatchObject({ releaseId: pushed.id, created: false });
    expect(await releasesOf(r.id)).toHaveLength(1);
  });

  it("revisione: recordRelease prende lo stesso lock del worker sui push del repository", async () => {
    const r = await repo();
    await pushRelease(r, "6".repeat(40), 1);
    // Il worker tiene il lock (una transazione aperta): il merge aspetta, poi converte.
    let release!: () => void;
    const held = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`release-push:${r.id}`}))`);
      await new Promise<void>((resolve) => (release = resolve));
    });
    await new Promise((res) => setTimeout(res, 50));
    let done = false;
    const merging = recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 41, mergeSha: "6".repeat(40) })).then((x) => ((done = true), x));
    await new Promise((res) => setTimeout(res, 300));
    expect(done).toBe(false);
    release();
    await held;
    expect(await merging).toMatchObject({ created: false });
  });

  it("un rilascio da PR con lo stesso sha di un'ALTRA PR non viene convertito (si guarda solo un rilascio da push)", async () => {
    const r = await repo();
    await recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 20, mergeSha: "f".repeat(40) }));
    await expect(recordRelease(db, input(r.id, r.defaultBranch, { prNumber: 21, mergeSha: "f".repeat(40) }))).rejects.toThrow();
    expect((await releasesOf(r.id)).map((x) => x.prNumber)).toEqual([20]);
  });
});
