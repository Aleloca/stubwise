import { randomUUID } from "node:crypto";
import { aiJobs, comments, instanceSettings, projects, releaseCiRuns, releaseNotesWritten, releases, repositories, tickets, type Db } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, startTestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * Area 8, F1, S5: le rotte dei rilasci. Nascosto = inesistente (404); lo
 * stato DERIVATO dalle run; «Fai sistemare a Claude» una task normale, una
 * sola, solo per un rilascio fallito e con `tickets.create`.
 */

let t: TestDb;
let db: Db;
let app: FastifyInstance;
beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
  app = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: Buffer.alloc(32, 7).toString("base64") });
  await seedUsers(app);
}, 120_000);
afterAll(async () => {
  await app.close();
  await t.stop();
});

const person = () => createUserWithSession(app, `u-${randomUUID().slice(0, 8)}@acme.com`);
const call = (h: { cookie: string }, method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url: `/api${url}`, headers: h, ...(payload ? { payload } : {}) });

async function setup(runStatus: "running" | "success" | "failed" = "failed") {
  const { projectId, repositoryId } = await seedRepository(db);
  const code = `R${randomUUID().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
  await db.update(projects).set({ code }).where(eq(projects.id, projectId));
  await db.update(repositories).set({ ciProvider: "github_actions" }).where(eq(repositories.id, repositoryId));
  const [rel] = await db
    .insert(releases)
    .values({ code: `${code}-V1`, seq: 1, projectId, repositoryId, prNumber: 4, prUrl: "https://x/pr/4", title: "Checkout", mergeSha: "d".repeat(40), mergedAt: new Date(), viaStubwise: true })
    .returning();
  await db.insert(releaseCiRuns).values({ releaseId: rel!.id, providerRunId: "1", name: "test", status: runStatus, failedStep: runStatus === "failed" ? "3 test rossi" : null, startedAt: new Date(), endedAt: runStatus === "running" ? null : new Date() });
  const lead = await person();
  const viewer = await person();
  const outsider = await person();
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, viewer.id, "viewer");
  return { projectId, release: rel!, lead, viewer, outsider };
}

describe("i rilasci", () => {
  it("elenco e dettaglio a chi vede il progetto, con lo stato derivato dalle run; a chi non lo vede 404", async () => {
    const s = await setup("failed");
    const list = await call(s.lead.headers, "GET", `/projects/${s.projectId}/releases`);
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: { code: string; status: { kind: string } }[] }).items).toEqual([expect.objectContaining({ code: s.release.code, status: expect.objectContaining({ kind: "failed" }) })]);
    const detail = (await call(s.lead.headers, "GET", `/releases/${s.release.code}`)).json() as { runs: unknown[]; permissions: { fix: boolean } };
    expect(detail.runs).toEqual([expect.objectContaining({ name: "test", status: "failed", failedStep: "3 test rossi" })]);
    expect(detail.permissions.fix).toBe(true);
    expect((await call(s.outsider.headers, "GET", `/projects/${s.projectId}/releases`)).statusCode).toBe(404);
    expect((await call(s.outsider.headers, "GET", `/releases/${s.release.code}`)).statusCode).toBe(404);
  });

  it("review F1: una CI mai letta perché illeggibile (permessi del token) è «unknown», mai «in corso» o «non in produzione»; letta, torna allo stato delle run", async () => {
    const s = await setup("running");
    await db.delete(releaseCiRuns).where(eq(releaseCiRuns.releaseId, s.release.id));
    const statusNow = async () => ((await call(s.lead.headers, "GET", `/releases/${s.release.code}`)).json() as { status: { kind: string } }).status.kind;
    // Mai provata: entro la soglia dal merge le run possono ancora partire.
    expect(await statusNow()).toBe("running");
    await db.update(releases).set({ ciUnreadableAt: new Date() }).where(eq(releases.id, s.release.id));
    expect(await statusNow()).toBe("unknown");
    // Con una run letta prima, la lettura fallita dopo non la cancella.
    await db.insert(releaseCiRuns).values({ releaseId: s.release.id, providerRunId: "2", name: "test", status: "success", startedAt: new Date(), endedAt: new Date() });
    expect(await statusNow()).toBe("succeeded");
  });

  it("«Fai sistemare a Claude»: una task bug col passo fallito e la nota; un altro clic restituisce la stessa (existing) e la nota diventa un commento; il dettaglio la mostra aperta", async () => {
    const s = await setup("failed");
    const res = await call(s.lead.headers, "POST", `/releases/${s.release.code}/fix`, { note: "Guarda il test del carrello" });
    expect(res.statusCode).toBe(201);
    const first = res.json() as { taskId: string; taskCode: string; existing: boolean; noteAdded: boolean; started: boolean };
    expect(first).toMatchObject({ existing: false, noteAdded: true, started: false });
    const [task] = await db.select().from(tickets).where(eq(tickets.id, first.taskId));
    expect(task).toMatchObject({ type: "bug", projectId: s.projectId });
    expect(task!.body).toContain("3 test rossi");
    expect(task!.body).toContain("Guarda il test del carrello");
    const again = await call(s.lead.headers, "POST", `/releases/${s.release.code}/fix`, { note: "Anche il checkout" });
    expect(again.statusCode).toBe(200);
    // Fetta 2 delle API pubbliche: il corpo INTERO, uguale a prima dello schema di risposta.
    expect(again.json()).toEqual({ taskId: first.taskId, taskCode: first.taskCode, existing: true, noteAdded: true, started: false });
    expect((await db.select().from(comments).where(eq(comments.ticketId, first.taskId))).map((c) => c.body)).toContain("Anche il checkout");
    expect((await db.select().from(tickets).where(eq(tickets.projectId, s.projectId))).length).toBe(1);
    const detail = (await call(s.lead.headers, "GET", `/releases/${s.release.code}`)).json() as { fixTask: { id: string; open: boolean } | null; permissions: { fix: boolean } };
    expect(detail.fixTask).toMatchObject({ id: first.taskId, open: true });
    expect(detail.permissions.fix).toBe(false);
  });

  it("revisione del lotto 2, I6: la task di riparazione elenca solo le run fallite che CONTANO, non una già rilanciata e verde", async () => {
    const s = await setup("failed");
    const t0 = new Date(Date.now() - 120_000);
    await db.insert(releaseCiRuns).values([
      { releaseId: s.release.id, providerRunId: "b1", name: "build", status: "failed", failedStep: "build rosso", startedAt: t0, endedAt: t0, runGroup: "github:suite:5" },
      { releaseId: s.release.id, providerRunId: "b2", name: "build", status: "success", failedStep: null, startedAt: new Date(), endedAt: new Date(), runGroup: "github:suite:5" },
    ]);
    const out = (await call(s.lead.headers, "POST", `/releases/${s.release.code}/fix`, {})).json() as { taskId: string };
    const [task] = await db.select().from(tickets).where(eq(tickets.id, out.taskId));
    expect(task!.body).toContain("3 test rossi");
    expect(task!.body).not.toContain("build rosso");
  });

  it("chiusa la task di riparazione, il rilascio ancora fallito ne fa nascere una nuova", async () => {
    const s = await setup("failed");
    const first = (await call(s.lead.headers, "POST", `/releases/${s.release.code}/fix`, {})).json() as { taskId: string };
    await db.update(tickets).set({ closedAt: new Date() }).where(eq(tickets.id, first.taskId));
    const second = await call(s.lead.headers, "POST", `/releases/${s.release.code}/fix`, {});
    expect(second.statusCode).toBe(201);
    expect((second.json() as { taskId: string }).taskId).not.toBe(first.taskId);
  });

  it("start: con runs.start Claude parte sulla task (un job), e la riga dice permissions.startFix; waitsOnViewer per chi ha fatto il merge", async () => {
    const s = await setup("failed");
    await db.update(releases).set({ mergedBy: s.lead.id }).where(eq(releases.id, s.release.id));
    const [row] = ((await call(s.lead.headers, "GET", `/projects/${s.projectId}/releases`)).json() as { items: { permissions: { fix: boolean; startFix: boolean }; waitsOnViewer: boolean }[] }).items;
    expect(row).toMatchObject({ permissions: { fix: true, startFix: true }, waitsOnViewer: true });
    const out = (await call(s.lead.headers, "POST", `/releases/${s.release.code}/fix`, { start: true })).json() as { taskId: string; started: boolean };
    expect(out.started).toBe(true);
    expect(await db.select().from(aiJobs).where(eq(aiJobs.ticketId, out.taskId))).toHaveLength(1);
    const [after] = ((await call(s.lead.headers, "GET", `/projects/${s.projectId}/releases`)).json() as { items: { waitsOnViewer: boolean }[] }).items;
    expect(after!.waitsOnViewer).toBe(false);
  });

  it("D-7.1 (review del lotto 4, I-1): a budget zero il Project Lead (plans.approve) avvia la riparazione; il Developer no (startFix false, fixBlock, la task nasce ma non parte)", async () => {
    await db.insert(instanceSettings).values({ id: 1, monthlyBudgetUsd: "0" }).onConflictDoUpdate({ target: instanceSettings.id, set: { monthlyBudgetUsd: "0" } });
    try {
      const a = await setup("failed");
      const lead = (await call(a.lead.headers, "GET", `/releases/${a.release.code}`)).json() as { permissions: { startFix: boolean }; fixBlock: unknown };
      expect(lead).toMatchObject({ permissions: { startFix: true }, fixBlock: null });
      const led = (await call(a.lead.headers, "POST", `/releases/${a.release.code}/fix`, { start: true })).json() as { taskId: string; started: boolean };
      expect(led.started).toBe(true);
      expect(await db.select().from(aiJobs).where(eq(aiJobs.ticketId, led.taskId))).toHaveLength(1);
      const b = await setup("failed");
      const dev = await person();
      await addMember(app, b.projectId, dev.id, "developer");
      const forDev = (await call(dev.headers, "GET", `/releases/${b.release.code}`)).json() as { permissions: { startFix: boolean }; fixBlock: unknown };
      expect(forDev).toMatchObject({ permissions: { startFix: false }, fixBlock: { reason: "monthly_budget" } });
      const devOut = (await call(dev.headers, "POST", `/releases/${b.release.code}/fix`, { start: true })).json() as { taskId: string; started: boolean };
      expect(devOut.started).toBe(false);
      expect(await db.select().from(aiJobs).where(eq(aiJobs.ticketId, devOut.taskId))).toEqual([]);
    } finally {
      await db.update(instanceSettings).set({ monthlyBudgetUsd: null }).where(eq(instanceSettings.id, 1));
    }
  });

  it("⌘K (rimandi, lotto 5): per codice o titolo, SOLO nei progetti che chi cerca vede; il `%` dell'utente è letterale; sotto i 2 caratteri niente", async () => {
    const a = await setup("failed");
    const b = await setup("success");
    await db.update(releases).set({ title: "Pagamenti 100% sicuri" }).where(eq(releases.id, b.release.id));
    const search = async (headers: { cookie: string }, q: string) =>
      ((await app.inject({ method: "GET", url: `/api/releases/search?q=${encodeURIComponent(q)}`, headers })).json() as { items: { id: string; code: string; label: string; projectCode: string; status: string }[] }).items;
    // Il lead di A vede solo il rilascio di A, per titolo (senza distinzione di maiuscole) e per codice.
    expect((await search(a.lead.headers, "checkout")).map((r) => r.id)).toEqual([a.release.id]);
    expect(await search(a.lead.headers, a.release.code.toLowerCase())).toEqual([
      { kind: "release", id: a.release.id, code: a.release.code, label: "Checkout", projectId: a.projectId, projectCode: a.release.code.split("-")[0], status: "failed" },
    ]);
    expect(await search(a.lead.headers, b.release.code)).toEqual([]);
    // Chi non vede nessuno dei due: niente.
    expect(await search(a.outsider.headers, "Checkout")).toEqual([]);
    // `%` letterale: «100%» trova il titolo, «0%s» (che come motivo sarebbe «0…s») no.
    expect((await search(b.lead.headers, "100%")).map((r) => r.id)).toEqual([b.release.id]);
    expect(await search(b.lead.headers, "0%s")).toEqual([]);
    expect(await search(b.lead.headers, "P")).toEqual([]);
  });

  it("un rilascio non fallito non si fa sistemare (409); senza tickets.create 403 e nessuna task", async () => {
    const ok = await setup("success");
    expect((await call(ok.lead.headers, "POST", `/releases/${ok.release.code}/fix`, {})).statusCode).toBe(409);
    const s = await setup("failed");
    const before = (await db.select().from(tickets).where(eq(tickets.projectId, s.projectId))).length;
    expect((await call(s.viewer.headers, "POST", `/releases/${s.release.code}/fix`, {})).statusCode).toBe(403);
    expect((await db.select().from(tickets).where(eq(tickets.projectId, s.projectId))).length).toBe(before);
    expect(((await call(s.viewer.headers, "GET", `/releases/${s.release.code}`)).json() as { permissions: { fix: boolean } }).permissions.fix).toBe(false);
  });
});

describe("rilasci unici: la nota, i rilasci da push e lo storico", () => {
  const note = (projectId: string, repositoryId: string, o: { releaseId?: string; title: string; body?: string; significant?: boolean; writtenAt?: Date }) =>
    db
      .insert(releaseNotesWritten)
      .values({
        projectId,
        repositoryId,
        releaseId: o.releaseId ?? null,
        title: o.title,
        body: o.body ?? `Il corpo di ${o.title}`,
        significant: o.significant ?? true,
        source: o.releaseId ? "release" : "nightly_history",
        links: [{ type: "related", slug: "checkout", title: "Checkout" }],
        ...(o.writtenAt ? { writtenAt: o.writtenAt } : {}),
      })
      .returning()
      .then((r) => r[0]!);

  it("il dettaglio porta la nota (null finché non è scritta) e la riga dice da dove nasce il rilascio", async () => {
    const s = await setup("success");
    const before = (await call(s.lead.headers, "GET", `/releases/${s.release.code}`)).json() as { note: unknown; origin: string; open: boolean; hasNote: boolean };
    expect(before).toMatchObject({ note: null, origin: "pr", open: false, hasNote: false, noteSignificant: null });
    await note(s.projectId, s.release.repositoryId, { releaseId: s.release.id, title: "Checkout più veloce", significant: false });
    const [row] = ((await call(s.lead.headers, "GET", `/projects/${s.projectId}/releases`)).json() as { items: { noteSignificant: boolean | null }[] }).items;
    expect(row!.noteSignificant).toBe(false);
    const after = (await call(s.lead.headers, "GET", `/releases/${s.release.code}`)).json() as { note: { title: string; links: unknown[] }; hasNote: boolean };
    expect(after.note).toMatchObject({ title: "Checkout più veloce", significant: false, links: [{ slug: "checkout", title: "Checkout" }] });
    expect(after.hasNote).toBe(true);
  });

  it("un rilascio da push ancora aperto: origin push, open, rewritten", async () => {
    const s = await setup("success");
    await db.update(releases).set({ origin: "push", prNumber: null, openUntil: new Date(Date.now() + 3_600_000), rewritten: true }).where(eq(releases.id, s.release.id));
    const [row] = ((await call(s.lead.headers, "GET", `/projects/${s.projectId}/releases`)).json() as { items: { origin: string; open: boolean; rewritten: boolean; prNumber: number | null }[] }).items;
    expect(row).toMatchObject({ origin: "push", open: true, rewritten: true, prNumber: null });
  });

  it("lo storico: dalla più recente, solo le note senza rilascio, con ricerca, filtri e cursore; 404 a chi non vede il progetto", async () => {
    const s = await setup("success");
    const repo = s.release.repositoryId;
    await note(s.projectId, repo, { title: "Vecchia", body: "Fatture in PDF", writtenAt: new Date("2026-10-01T03:00:00Z"), significant: false });
    const recent = await note(s.projectId, repo, { title: "Recente", body: "## Changed\n- Il **checkout** è più veloce", writtenAt: new Date("2026-11-01T03:00:00Z") });
    await note(s.projectId, repo, { releaseId: s.release.id, title: "Del rilascio" });

    const all = (await call(s.viewer.headers, "GET", `/projects/${s.projectId}/release-history`)).json() as { items: { title: string; excerpt: string }[]; next: string | null };
    expect(all.items.map((i) => i.title)).toEqual(["Recente", "Vecchia"]);
    expect(all.items[0]!.excerpt).toBe("Changed Il checkout è più veloce");
    expect(all.next).toBeNull();
    const found = (await call(s.viewer.headers, "GET", `/projects/${s.projectId}/release-history?q=fatture`)).json() as { items: { title: string }[] };
    expect(found.items.map((i) => i.title)).toEqual(["Vecchia"]);
    const significant = (await call(s.viewer.headers, "GET", `/projects/${s.projectId}/release-history?significant=true`)).json() as { items: { title: string }[] };
    expect(significant.items.map((i) => i.title)).toEqual(["Recente"]);
    const older = (await call(s.viewer.headers, "GET", `/projects/${s.projectId}/release-history?before=${encodeURIComponent("2026-11-01T03:00:00.000Z")}`)).json() as { items: { title: string }[] };
    expect(older.items.map((i) => i.title)).toEqual(["Vecchia"]);
    expect((await call(s.outsider.headers, "GET", `/projects/${s.projectId}/release-history`)).statusCode).toBe(404);

    const one = await call(s.viewer.headers, "GET", `/release-notes/${recent.id}`);
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ id: recent.id, title: "Recente", releaseCode: null, repositoryId: repo });
    expect((await call(s.outsider.headers, "GET", `/release-notes/${recent.id}`)).statusCode).toBe(404);
    expect((await call(s.viewer.headers, "GET", `/release-notes/${randomUUID()}`)).statusCode).toBe(404);
  });
  it("⌘K: un rilascio si trova anche dal testo della sua nota, e le note dello storico escono come release_note; mai di un progetto che non si vede", async () => {
    const s = await setup("success");
    await note(s.projectId, s.release.repositoryId, { releaseId: s.release.id, title: "Nota del rilascio", body: "Fatturazione elettronica nuova" });
    const old = await note(s.projectId, s.release.repositoryId, { title: "Nota vecchia", body: "Fatturazione in PDF" });
    const search = async (headers: { cookie: string }, q: string) =>
      ((await app.inject({ method: "GET", url: `/api/releases/search?q=${encodeURIComponent(q)}`, headers })).json() as { items: { kind: string; id: string }[] }).items;
    const found = await search(s.viewer.headers, "fatturazione");
    expect(found).toEqual([
      expect.objectContaining({ kind: "release", id: s.release.id }),
      expect.objectContaining({ kind: "release_note", id: old.id, label: "Nota vecchia", projectId: s.projectId }),
    ]);
    expect(await search(s.outsider.headers, "fatturazione")).toEqual([]);
  });
  it("revisione: il cursore dello storico non salta le note con la stessa data dell'ultima della pagina", async () => {
    const s = await setup("success");
    const same = new Date("2026-11-10T03:00:00Z");
    for (let i = 0; i < 52; i++) await note(s.projectId, s.release.repositoryId, { title: `N${i}`, writtenAt: same });
    const first = (await call(s.viewer.headers, "GET", `/projects/${s.projectId}/release-history`)).json() as { items: { id: string }[]; next: string };
    expect(first.items).toHaveLength(50);
    const second = (await call(s.viewer.headers, "GET", `/projects/${s.projectId}/release-history?before=${encodeURIComponent(first.next)}`)).json() as { items: { id: string }[]; next: string | null };
    expect(second.items).toHaveLength(2);
    expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(52);
    expect(second.next).toBeNull();
  });
  it("decisione (i): una nota segue il progetto ATTUALE del suo repository, nello storico, per id e in ⌘K", async () => {
    const a = await setup("success");
    const b = await setup("success");
    const moved = await note(a.projectId, a.release.repositoryId, { title: "Spostata", body: "Zanzibar export" });
    await db.update(repositories).set({ projectId: b.projectId }).where(eq(repositories.id, a.release.repositoryId));
    const titles = async (h: { cookie: string }, projectId: string) =>
      ((await call(h, "GET", `/projects/${projectId}/release-history`)).json() as { items: { title: string }[] }).items.map((i) => i.title);
    expect(await titles(b.viewer.headers, b.projectId)).toContain("Spostata");
    expect(await titles(a.viewer.headers, a.projectId)).not.toContain("Spostata");
    expect((await call(a.viewer.headers, "GET", `/release-notes/${moved.id}`)).statusCode).toBe(404);
    expect((await call(b.viewer.headers, "GET", `/release-notes/${moved.id}`)).json()).toMatchObject({ projectId: b.projectId });
    const search = async (h: { cookie: string }) =>
      ((await app.inject({ method: "GET", url: `/api/releases/search?q=zanzibar`, headers: h })).json() as { items: { id: string }[] }).items.map((i) => i.id);
    expect(await search(b.viewer.headers)).toContain(moved.id);
    expect(await search(a.viewer.headers)).not.toContain(moved.id);
  });
});
