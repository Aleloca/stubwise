import { randomUUID } from "node:crypto";
import {
  alertSubscriptions,
  nightlyItems,
  notifications,
  projectMembers,
  releaseCiRuns,
  releaseNotesWritten,
  releasePushes,
  releases,
  repositories,
  roles,
  users,
} from "@stubwise/db";
import { seedRepository, seedTicket, startTestDb, type TestDb } from "@stubwise/db/testing";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processReleasePushes, RELEASE_GROUP_MAX_MS, RELEASE_GROUP_QUIET_MS, RELEASE_PUSH_GRACE_MS } from "./pushes.js";

/**
 * Rilasci unici (design §2): un push sul ramo di rilascio diventa un rilascio
 * dopo la grazia; il push di un merge di PR si assorbe; i push ravvicinati
 * ESTENDONO il rilascio aperto (pausa 60′, tetto 4 h), mai uno su cui
 * qualcuno ha già agito; un force push chiude e apre un rilascio «riscritto».
 */

let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

const SHA = (c: string) => c.repeat(40);
const MIN = 60_000;
const T0 = new Date("2026-11-29T09:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

async function setup() {
  const { projectId, repositoryId } = await seedRepository(t.db);
  await t.db.update(repositories).set({ repoUrl: "https://github.com/acme/shop.git" }).where(eq(repositories.id, repositoryId));
  const [lead] = await t.db.insert(users).values({ email: `l-${randomUUID()}@x.it`, passwordHash: "x", role: "member" }).returning();
  const [role] = await t.db.select({ id: roles.id }).from(roles).where(eq(roles.presetKey, "project_lead"));
  await t.db.insert(projectMembers).values({ projectId, userId: lead!.id, roleId: role!.id });
  // `release.merged` è spento di default nel catalogo: chi lo vuole si iscrive.
  await t.db.insert(alertSubscriptions).values({ userId: lead!.id, projectId, alertType: "release.merged", app: true, phone: false });
  return { projectId, repositoryId, leadId: lead!.id };
}

let shaSeq = 0;
/** Un push registrato dal webhook, `minutes` dopo T0. */
async function push(repositoryId: string, minutes: number, opts: { before?: string; after?: string; forced?: boolean; subject?: string; count?: number } = {}) {
  shaSeq++;
  const after = opts.after ?? shaSeq.toString(16).padStart(40, "f");
  await t.db.insert(releasePushes).values({
    repositoryId,
    beforeSha: opts.before ?? SHA("0"),
    afterSha: after,
    forced: opts.forced ?? false,
    pusherGitName: "octo",
    headSubject: opts.subject ?? `Commit ${shaSeq}`,
    commitCount: opts.count ?? 1,
    receivedAt: at(minutes),
  });
  return after;
}

const run = (minutes: number) => processReleasePushes({ db: t.db, publicUrl: "https://s.example", now: () => at(minutes) });
const releasesOf = (repositoryId: string) => t.db.select().from(releases).where(eq(releases.repositoryId, repositoryId)).orderBy(asc(releases.seq));
const pushesOf = (repositoryId: string) => t.db.select().from(releasePushes).where(eq(releasePushes.repositoryId, repositoryId)).orderBy(asc(releasePushes.receivedAt));
const mergedCards = (userId: string) =>
  t.db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, "release.merged")));

describe("processReleasePushes", () => {
  it("le costanti sono quelle decise: grazia 2′, pausa 60′, tetto 4 h", () => {
    expect(RELEASE_PUSH_GRACE_MS).toBe(2 * MIN);
    expect(RELEASE_GROUP_QUIET_MS).toBe(60 * MIN);
    expect(RELEASE_GROUP_MAX_MS).toBe(240 * MIN);
  });

  it("un push aspetta la grazia, poi diventa un rilascio da push col link di confronto e l'avviso una volta", async () => {
    const s = await setup();
    const after = await push(s.repositoryId, 0, { before: SHA("a"), subject: "Pagamenti più veloci" });
    await run(1);
    expect(await releasesOf(s.repositoryId)).toEqual([]);
    expect((await pushesOf(s.repositoryId))[0]!.state).toBe("pending");

    await run(3);
    const [rel] = await releasesOf(s.repositoryId);
    expect(rel).toMatchObject({
      origin: "push",
      seq: 1,
      prNumber: null,
      prUrl: `https://github.com/acme/shop/compare/${SHA("a")}...${after}`,
      title: "Pagamenti più veloci",
      mergeSha: after,
      fromSha: SHA("a"),
      mergedGitName: "octo",
      viaStubwise: false,
      rewritten: false,
    });
    expect(rel!.code).toMatch(/-V1$/);
    expect(rel!.openUntil).toEqual(at(60));
    expect(rel!.groupStartedAt).toEqual(at(0));
    expect((await pushesOf(s.repositoryId))[0]).toMatchObject({ state: "released", releaseId: rel!.id });
    expect(await mergedCards(s.leadId)).toHaveLength(1);
  });

  it("il push del merge di una PR si assorbe nel rilascio della PR (anche con lo sha abbreviato)", async () => {
    const s = await setup();
    const after = await push(s.repositoryId, 0);
    await t.db.insert(releases).values({
      code: `PR${randomUUID().slice(0, 5)}-V1`,
      seq: 1,
      projectId: s.projectId,
      repositoryId: s.repositoryId,
      prNumber: 7,
      prUrl: "https://github.com/acme/shop/pull/7",
      title: "Checkout",
      mergeSha: after.slice(0, 12),
      mergedAt: at(0),
      viaStubwise: true,
    });
    await run(3);
    expect((await releasesOf(s.repositoryId)).map((r) => r.origin)).toEqual(["pr"]);
    expect((await pushesOf(s.repositoryId))[0]!.state).toBe("absorbed");
  });

  it("un push entro 60′ ESTENDE il rilascio aperto: testa, titolo, run azzerate, nessun avviso nuovo", async () => {
    const s = await setup();
    await push(s.repositoryId, 0, { before: SHA("a"), subject: "Primo", count: 2 });
    await run(3);
    const [first] = await releasesOf(s.repositoryId);
    await t.db.insert(releaseCiRuns).values({ releaseId: first!.id, providerRunId: "1", name: "build", status: "failed" });
    await t.db.update(releases).set({ runsSettledAt: at(10), failedNotifiedAt: at(10), ciUnreadableAt: at(10) }).where(eq(releases.id, first!.id));

    const head = await push(s.repositoryId, 50, { subject: "Ripara la build" });
    await run(53);
    const rows = await releasesOf(s.repositoryId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: first!.id,
      code: first!.code,
      mergeSha: head,
      fromSha: SHA("a"),
      title: "Ripara la build (+2 commits)",
      runsSettledAt: null,
      failedNotifiedAt: null,
      ciUnreadableAt: null,
    });
    expect(rows[0]!.openUntil).toEqual(at(110));
    expect(await t.db.select().from(releaseCiRuns).where(eq(releaseCiRuns.releaseId, first!.id))).toEqual([]);
    expect(await mergedCards(s.leadId)).toHaveLength(1);
  });

  it("dopo 60′ di pausa nasce un rilascio nuovo, che parte dalla testa del precedente", async () => {
    const s = await setup();
    const head1 = await push(s.repositoryId, 0);
    await run(3);
    await push(s.repositoryId, 61, { before: head1 });
    await run(64);
    const rows = await releasesOf(s.repositoryId);
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(rows[1]!.fromSha).toBe(head1);
  });

  it("il tetto delle 4 ore: una giornata di push continui non resta un rilascio solo", async () => {
    const s = await setup();
    for (const m of [0, 50, 100, 150, 200, 250]) {
      await push(s.repositoryId, m);
      await run(m + 3);
    }
    const rows = await releasesOf(s.repositoryId);
    expect(rows).toHaveLength(2);
    expect(rows[1]!.groupStartedAt).toEqual(at(250));
  });

  it("un force push chiude il rilascio aperto e ne apre uno riscritto", async () => {
    const s = await setup();
    await push(s.repositoryId, 0);
    await run(3);
    await push(s.repositoryId, 10, { forced: true });
    await run(13);
    const rows = await releasesOf(s.repositoryId);
    expect(rows.map((r) => r.rewritten)).toEqual([false, true]);
    expect(rows[0]!.openUntil).toEqual(at(10));
  });

  it("non si estende un rilascio visto in produzione, con una task di correzione o con la nota scritta", async () => {
    for (const acted of ["production", "fix", "note"] as const) {
      const s = await setup();
      await push(s.repositoryId, 0);
      await run(3);
      const [rel] = await releasesOf(s.repositoryId);
      if (acted === "production") await t.db.update(releases).set({ seenInProductionAt: at(5) }).where(eq(releases.id, rel!.id));
      if (acted === "fix") {
        const { ticketId } = await seedTicket(t.db, { projectId: s.projectId, repositoryId: s.repositoryId });
        await t.db.update(releases).set({ fixTicketId: ticketId }).where(eq(releases.id, rel!.id));
      }
      if (acted === "note") {
        await t.db.insert(releaseNotesWritten).values({ projectId: s.projectId, repositoryId: s.repositoryId, releaseId: rel!.id, title: "N", body: "b", source: "release" });
      }
      await push(s.repositoryId, 10);
      await run(13);
      expect((await releasesOf(s.repositoryId)).length, acted).toBe(2);
    }
  });

  it("revisione: un rilascio la cui nota è già in coda (elemento `release` in attesa) non si estende più", async () => {
    const s = await setup();
    await push(s.repositoryId, 0);
    await run(3);
    const [rel] = await releasesOf(s.repositoryId);
    await t.db.insert(nightlyItems).values({
      repositoryId: s.repositoryId,
      projectId: s.projectId,
      phase: "release",
      key: `notes:${rel!.code}`,
      payload: { releases: [{ id: rel!.id, code: rel!.code, fromSha: null, toSha: rel!.mergeSha, commits: [], subjects: [], rewritten: false }], toSha: rel!.mergeSha, planToSha: null },
      night: "2026-11-29",
    });
    await push(s.repositoryId, 10);
    await run(13);
    const rows = await releasesOf(s.repositoryId);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.mergeSha).toBe(rel!.mergeSha);
  });

  it("più push in attesa nello stesso giro si trattano in ordine d'arrivo, per repository", async () => {
    const a = await setup();
    const b = await setup();
    await push(a.repositoryId, 0);
    await push(b.repositoryId, 1);
    const headA = await push(a.repositoryId, 5);
    await run(10);
    const ra = await releasesOf(a.repositoryId);
    expect(ra).toHaveLength(1);
    expect(ra[0]!.mergeSha).toBe(headA);
    expect(await releasesOf(b.repositoryId)).toHaveLength(1);
  });

  it("un repository staccato da ogni progetto non fa rilasci: il push si chiude senza", async () => {
    const s = await setup();
    await t.db.update(repositories).set({ projectId: null }).where(eq(repositories.id, s.repositoryId));
    await push(s.repositoryId, 0);
    await run(3);
    expect(await releasesOf(s.repositoryId)).toEqual([]);
    expect((await pushesOf(s.repositoryId))[0]!.state).toBe("absorbed");
  });
});


describe("un force push mentre cambia il codice del progetto (review della #207)", () => {
  it("non va in deadlock: il push aspetta il cambio, e rilascio e avviso nascono col codice nuovo", async () => {
    const s = await setup();
    await push(s.repositoryId, 0);
    await run(3);
    const [{ code: old }] = (await t.client`select code from projects where id = ${s.projectId}`) as unknown as [{ code: string }];
    const next = `QZ${String(Date.now() % 1000).padStart(3, "0")}`;
    await push(s.repositoryId, 10, { forced: true });
    // Una seconda connessione fa quello che fa la PATCH (`project-patch.ts`):
    // il lock esclusivo PER PRIMO, poi il codice, l'alias e i prefissi dei
    // rilasci — righe che il force push, senza il lock all'inizio, avrebbe
    // già bloccato chiudendo il gruppo aperto.
    const patch = await t.client.reserve();
    try {
      await patch`begin`;
      await patch`select pg_advisory_xact_lock(hashtext('stubwise_project_code'))`;
      const pushing = run(13);
      await new Promise((r) => setTimeout(r, 400));
      await patch`update projects set code = ${next} where id = ${s.projectId}`;
      await patch`insert into project_code_aliases (code, project_id) values (${old}, ${s.projectId})`;
      await patch`update releases set code = ${next} || substr(code, ${old.length + 1}) where project_id = ${s.projectId} and code like ${`${old}-%`}`;
      await patch`commit`;
      expect(await pushing).toBe(1);
    } finally {
      patch.release();
    }
    expect((await releasesOf(s.repositoryId)).map((r) => r.code)).toEqual([`${next}-V1`, `${next}-V2`]);
    // L'avviso del rilascio nuovo ha il codice com'è nato, non quello letto prima del cambio.
    const cards = await mergedCards(s.leadId);
    const latest = cards.map((c) => c.event as { releaseCode?: string; url?: string }).find((e) => e.releaseCode?.endsWith("-V2"));
    expect(latest).toMatchObject({ releaseCode: `${next}-V2` });
    expect(latest!.url).toContain(`/p/${next}/`);
  });
});
