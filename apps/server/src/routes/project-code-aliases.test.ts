import { randomBytes, randomUUID } from "node:crypto";
import {
  automationRunLog,
  automationRuns,
  automations,
  backlogItems,
  closures,
  docGenerations,
  docPages,
  driveFiles,
  projectCodeAliases,
  projects,
  releases,
  repositories,
  tickets,
  widgetConversations,
} from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { seedRepository, seedTicket, startTestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { citeablesByCode } from "../chat/citations.js";
import { addMember, seedUsers, type SeededUsers } from "../test/fixtures.js";

// Cambiare il codice di un progetto (10 dic 2026): il vecchio resta come
// ALIAS (`project_code_aliases`), così i link e i riferimenti già scritti
// aprono ancora il progetto, e nessun altro progetto può riprenderlo.

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";

let testDb: TestDb;
let app: FastifyInstance;
let users: SeededUsers;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({ db: testDb.db, sessionSecret: SESSION_SECRET, encryptionKey: randomBytes(32).toString("base64") });
  users = await seedUsers(app);
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

/**
 * Un codice nuovo a ogni chiamata, unico per costruzione (il DB è nuovo per
 * ogni file): un codice casuale collide ogni tanto e dà un 409 che non c'entra.
 */
let codes = 0;
const freshCode = () => `Q${String(++codes).padStart(3, "0")}`;

/** Un progetto col suo codice, in cui il member è Project Lead (può cambiare il codice). */
async function leadProject(): Promise<{ projectId: string; repositoryId: string; code: string }> {
  const { projectId, repositoryId } = await seedRepository(testDb.db);
  const code = freshCode();
  await testDb.db.update(projects).set({ code }).where(eq(projects.id, projectId));
  await addMember(app, projectId, users.memberId, "project_lead");
  return { projectId, repositoryId, code };
}

const patchCode = (projectId: string, code: string, cookie = users.memberCookie) =>
  app.inject({ method: "PATCH", url: `/api/projects/${projectId}`, headers: { cookie }, payload: { code } });

const aliasesOf = async (projectId: string) =>
  (await testDb.db.select({ code: projectCodeAliases.code }).from(projectCodeAliases).where(eq(projectCodeAliases.projectId, projectId))).map((r) => r.code);

describe("cambiare il codice: il vecchio resta come alias", () => {
  it("il codice cambia, il vecchio diventa alias, e l'elenco dei progetti lo dice in `formerCodes`", async () => {
    const p = await leadProject();
    const next = freshCode();
    const res = await patchCode(p.projectId, next);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { code: string }).code).toBe(next);
    expect(await aliasesOf(p.projectId)).toEqual([p.code]);
    const list = await app.inject({ method: "GET", url: "/api/projects", headers: { cookie: users.memberCookie } });
    const row = (list.json() as { id: string; code: string; formerCodes: string[] }[]).find((r) => r.id === p.projectId);
    expect(row).toMatchObject({ code: next, formerCodes: [p.code] });
  });

  it("un link col codice vecchio apre ancora la task, col nome nuovo", async () => {
    const p = await leadProject();
    await seedTicket(testDb.db, { projectId: p.projectId, repositoryId: p.repositoryId, number: 12 });
    const next = freshCode();
    expect((await patchCode(p.projectId, next)).statusCode).toBe(200);
    const res = await app.inject({ method: "GET", url: `/api/tasks/by-code/${p.code}-12`, headers: { cookie: users.memberCookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ code: `${next}-12` });
  });

  it("un alias di un progetto invisibile risponde 404, come il suo codice attuale", async () => {
    // Un progetto di cui il member non fa parte, con WIL2 → nuovo codice.
    const { projectId, repositoryId } = await seedRepository(testDb.db);
    const old = freshCode();
    await testDb.db.update(projects).set({ code: old }).where(eq(projects.id, projectId));
    await seedTicket(testDb.db, { projectId, repositoryId, number: 3 });
    const res = await patchCode(projectId, freshCode(), users.adminCookie);
    expect(res.statusCode).toBe(200);
    const hidden = await app.inject({ method: "GET", url: `/api/tasks/by-code/${old}-3`, headers: { cookie: users.memberCookie } });
    expect(hidden.statusCode).toBe(404);
    // Lo stesso alias, per chi vede il progetto (l'admin), apre la task: il 404 è la visibilità.
    const seen = await app.inject({ method: "GET", url: `/api/tasks/by-code/${old}-3`, headers: { cookie: users.adminCookie } });
    expect(seen.statusCode).toBe(200);
  });

  it("un alias non è riusabile da un altro progetto: 409 code_taken al cambio e alla creazione", async () => {
    const a = await leadProject();
    const b = await leadProject();
    expect((await patchCode(a.projectId, freshCode())).statusCode).toBe(200);
    const taken = await patchCode(b.projectId, a.code);
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ code: "code_taken" });
    const created = await app.inject({ method: "POST", url: "/api/projects", headers: { cookie: users.adminCookie }, payload: { name: "Ripresa", code: a.code } });
    expect(created.statusCode).toBe(409);
    expect(created.json()).toMatchObject({ code: "code_taken" });
  });

  it("il codice scelto da solo alla creazione salta gli alias", async () => {
    const p = await leadProject();
    // «Xylofono» → base XYL: si mette XYL fra gli alias di p.
    await testDb.db.delete(projectCodeAliases).where(eq(projectCodeAliases.code, "XYL"));
    const [holder] = await testDb.db.select({ id: projects.id }).from(projects).where(eq(projects.code, "XYL"));
    if (holder) await testDb.db.update(projects).set({ code: freshCode() }).where(eq(projects.id, holder.id));
    await testDb.db.insert(projectCodeAliases).values({ code: "XYL", projectId: p.projectId });
    const res = await app.inject({ method: "POST", url: "/api/projects", headers: { cookie: users.adminCookie }, payload: { name: "Xylofono" } });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { code: string }).code).not.toBe("XYL");
    expect((res.json() as { code: string }).code).toMatch(/^XYL\d+$/);
  });

  it("l'unicità sta nel DB: né un alias uguale a un codice attuale, né un codice uguale a un alias (23505, col vincolo)", async () => {
    const a = await leadProject();
    const b = await leadProject();
    const pgError = async (p: Promise<unknown>) => {
      const e = (await p.then(() => null, (x: unknown) => x)) as { cause?: unknown } | null;
      expect(e).not.toBeNull();
      return (e!.cause ?? e) as { code?: string; constraint_name?: string };
    };
    expect(await pgError(testDb.db.insert(projectCodeAliases).values({ code: a.code, projectId: b.projectId }))).toMatchObject({
      code: "23505",
      constraint_name: "project_code_aliases_pkey",
    });
    const alias = freshCode();
    await testDb.db.insert(projectCodeAliases).values({ code: alias, projectId: a.projectId });
    expect(await pgError(testDb.db.update(projects).set({ code: alias }).where(eq(projects.id, b.projectId)))).toMatchObject({
      code: "23505",
      constraint_name: "projects_code_unique",
    });
    expect(await pgError(testDb.db.insert(projectCodeAliases).values({ code: alias, projectId: b.projectId }))).toMatchObject({ code: "23505" });
  });

  it("si torna al proprio codice vecchio: l'alias se ne va, e il codice di mezzo diventa alias", async () => {
    const p = await leadProject();
    const middle = freshCode();
    expect((await patchCode(p.projectId, middle)).statusCode).toBe(200);
    const back = await patchCode(p.projectId, p.code);
    expect(back.statusCode).toBe(200);
    expect((back.json() as { code: string }).code).toBe(p.code);
    expect(await aliasesOf(p.projectId)).toEqual([middle]);
  });

  it("i codici salvati col prefisso passano al codice nuovo: automazioni, rilasci, il motivo di una chiusura", async () => {
    const p = await leadProject();
    const other = await leadProject();
    const { ticketId } = await seedTicket(testDb.db, { projectId: p.projectId, repositoryId: p.repositoryId });
    const [auto] = await testDb.db.insert(automations).values({ code: `${p.code}-A3`, seq: 3, name: "a", projectId: p.projectId }).returning();
    const [untouched] = await testDb.db.insert(automations).values({ code: `${other.code}-A3`, seq: 3, name: "b", projectId: other.projectId }).returning();
    const [rel] = await testDb.db
      .insert(releases)
      .values({ code: `${p.code}-V12`, seq: 12, projectId: p.projectId, repositoryId: p.repositoryId, prUrl: "https://pr.test/1", title: "t", mergeSha: randomUUID(), mergedAt: new Date(), viaStubwise: false })
      .returning();
    const [closure] = await testDb.db
      .insert(closures)
      .values({ projectId: p.projectId, targetKind: "task", targetId: ticketId, source: "release", sourceRef: rel!.id, sourceCode: `${p.code}-V12`, state: "suggested" })
      .returning();
    const next = freshCode();
    expect((await patchCode(p.projectId, next)).statusCode).toBe(200);
    const code = async <T extends { id: string }>(table: typeof automations | typeof releases, row: T) =>
      (await testDb.db.select({ code: table.code }).from(table).where(eq(table.id, row.id)))[0]?.code;
    expect(await code(automations, auto!)).toBe(`${next}-A3`);
    expect(await code(automations, untouched!)).toBe(`${other.code}-A3`);
    expect(await code(releases, rel!)).toBe(`${next}-V12`);
    const [c] = await testDb.db.select({ sourceCode: closures.sourceCode }).from(closures).where(eq(closures.id, closure!.id));
    expect(c?.sourceCode).toBe(`${next}-V12`);
    // Il link al rilascio col codice vecchio lo trova ancora.
    const byOld = await app.inject({ method: "GET", url: `/api/releases/${p.code}-V12`, headers: { cookie: users.memberCookie } });
    expect(byOld.statusCode).toBe(200);
    expect(byOld.json()).toMatchObject({ code: `${next}-V12` });
  });

  it("«WIL2-12» scritto nel testo prima del cambio cita ancora la task", async () => {
    const p = await leadProject();
    const { ticketId } = await seedTicket(testDb.db, { projectId: p.projectId, repositoryId: p.repositoryId, number: 7 });
    expect((await patchCode(p.projectId, freshCode())).statusCode).toBe(200);
    const admin = { id: users.adminId, instancePermissions: new Set(["instance.full_admin"]) as never };
    const found = await citeablesByCode(testDb.db, admin, `vedi ${p.code}-7, per favore`);
    expect(found.get(`${p.code}-7`)).toMatchObject({ kind: "task", id: ticketId });
    // Col codice vecchio e quello nuovo nello stesso testo, tutti e due citano la task.
    const [current] = await testDb.db.select({ code: projects.code }).from(projects).where(eq(projects.id, p.projectId));
    const both = await citeablesByCode(testDb.db, admin, `${p.code}-7 e ${current!.code}-7`);
    expect(both.get(`${p.code}-7`)).toMatchObject({ id: ticketId });
    expect(both.get(`${current!.code}-7`)).toMatchObject({ id: ticketId });
  });

  it("la ricerca delle task per testo trova anche col codice vecchio", async () => {
    const p = await leadProject();
    const { ticketId } = await seedTicket(testDb.db, { projectId: p.projectId, repositoryId: p.repositoryId, number: 31 });
    expect((await patchCode(p.projectId, freshCode())).statusCode).toBe(200);
    const res = await app.inject({ method: "GET", url: `/api/tasks?projectIds=${p.projectId}&text=${p.code.toLowerCase()}-31`, headers: { cookie: users.memberCookie } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: { id: string }[] }).items.map((t) => t.id)).toEqual([ticketId]);
  });

  it("richieste, pagine Docs, file del Drive, conversazioni di Support e automazioni si aprono col codice vecchio", async () => {
    const p = await leadProject();
    const [item] = await testDb.db.insert(backlogItems).values({ projectId: p.projectId, title: "R", document: "d", source: "manual" }).returning({ number: backlogItems.number });
    const [g] = await testDb.db.insert(docGenerations).values({ repositoryId: p.repositoryId, status: "succeeded", commitSha: "abc1234" }).returning({ id: docGenerations.id });
    await testDb.db.update(repositories).set({ currentDocGenerationId: g!.id }).where(eq(repositories.id, p.repositoryId));
    await testDb.db.insert(docPages).values({ repositoryId: p.repositoryId, generationId: g!.id, kind: "technical", slug: "overview", title: "Overview", body: "x" });
    await testDb.db.insert(driveFiles).values({ projectId: p.projectId, number: 1, name: "a.pdf", mime: "application/pdf", type: "pdf", sizeBytes: 1, storageKey: `drive/${p.projectId}/x/a.pdf`, contentStatus: "ready", contentOcr: "none" });
    const [conv] = await testDb.db.insert(widgetConversations).values({ projectId: p.projectId, externalUserId: randomUUID(), externalUserName: "Mario", externalUserEmail: "m@x.it" }).returning({ number: widgetConversations.number });
    await testDb.db.insert(automations).values({ code: `${p.code}-A1`, seq: 1, name: "Onboarding", projectId: p.projectId });
    const next = freshCode();
    expect((await patchCode(p.projectId, next)).statusCode).toBe(200);
    const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie: users.memberCookie } });
    const cases: [string, string][] = [
      [`/api/requests/by-code/${p.code}-R${item!.number}`, `${next}-R${item!.number}`],
      [`/api/docs/codes/${p.code}-D1`, `${next}-D1`],
      [`/api/drive/codes/${p.code}-F1`, `${next}-F1`],
      [`/api/support/conversations/by-code/${p.code}-S${conv!.number}`, `${next}-S${conv!.number}`],
      [`/api/automations/${p.code}-A1`, `${next}-A1`],
    ];
    for (const [url, code] of cases) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(JSON.stringify(res.json()), url).toContain(code);
    }
  });

  it("un rilascio o un'automazione scritti col codice vecchio DOPO il cambio nascono col prefisso nuovo (la race del push)", async () => {
    const p = await leadProject();
    const next = freshCode();
    expect((await patchCode(p.projectId, next)).statusCode).toBe(200);
    // Chi ha letto il codice prima del cambio scrive ancora quello vecchio.
    const [rel] = await testDb.db
      .insert(releases)
      .values({ code: `${p.code}-V13`, seq: 13, projectId: p.projectId, repositoryId: p.repositoryId, prUrl: "https://pr.test/2", title: "t", mergeSha: randomUUID(), mergedAt: new Date(), viaStubwise: false })
      .returning({ code: releases.code });
    const [auto] = await testDb.db.insert(automations).values({ code: `${p.code}-A9`, seq: 9, name: "x", projectId: p.projectId }).returning({ code: automations.code });
    expect(rel!.code).toBe(`${next}-V13`);
    expect(auto!.code).toBe(`${next}-A9`);
    const { ticketId } = await seedTicket(testDb.db, { projectId: p.projectId, repositoryId: p.repositoryId });
    const relId = (await testDb.db.select({ id: releases.id }).from(releases).where(eq(releases.code, `${next}-V13`)))[0]!.id;
    const [c] = await testDb.db
      .insert(closures)
      .values({ projectId: p.projectId, targetKind: "task", targetId: ticketId, source: "release", sourceRef: relId, sourceCode: `${p.code}-V13`, state: "suggested" })
      .returning({ sourceCode: closures.sourceCode });
    expect(c!.sourceCode).toBe(`${next}-V13`);
    // E un UPDATE che riscrive la fonte col codice letto prima (la conferma di un «Sembra fatta»).
    const [again] = await testDb.db.update(closures).set({ sourceCode: `${p.code}-V13` }).where(eq(closures.targetId, ticketId)).returning({ sourceCode: closures.sourceCode });
    expect(again!.sourceCode).toBe(`${next}-V13`);
    // E si apre col codice esatto come con quello vecchio.
    for (const code of [`${next}-V13`, `${p.code}-V13`]) {
      expect((await app.inject({ method: "GET", url: `/api/releases/${code}`, headers: { cookie: users.memberCookie } })).statusCode).toBe(200);
    }
    // Un codice salvato col prefisso vecchio (nessuno lo scrive più, ma il trigger è solo all'insert)
    // si apre col codice esatto: prima l'esatto, poi il riscritto.
    await testDb.db.update(releases).set({ code: `${p.code}-V20` }).where(eq(releases.id, relId));
    const exact = await app.inject({ method: "GET", url: `/api/releases/${p.code}-V20`, headers: { cookie: users.memberCookie } });
    expect(exact.statusCode).toBe(200);
  });

  it("l'origine di una task creata da un'automazione resta dopo il cambio (il registro ha il codice di allora)", async () => {
    const p = await leadProject();
    const [a] = await testDb.db.insert(automations).values({ code: `${p.code}-A2`, seq: 2, name: "Onboarding", projectId: p.projectId }).returning();
    const [run] = await testDb.db.insert(automationRuns).values({ automationId: a!.id, n: 1, version: 1, title: "R", origin: "manual", status: "done" }).returning();
    await testDb.db.insert(tickets).values({ projectId: p.projectId, number: 41, title: "Creata", type: "task", priority: "medium", source: "automation", automationRunId: run!.id });
    await testDb.db.insert(automationRunLog).values({ runId: run!.id, seq: 1, stepId: "s", path: "0", kind: "createTask", outcome: "ok", effects: [{ kind: "task", code: `${p.code}-41` }] });
    const next = freshCode();
    expect((await patchCode(p.projectId, next)).statusCode).toBe(200);
    for (const task of [`${next}-41`, `${p.code}-41`]) {
      const res = await app.inject({ method: "GET", url: `/api/automation-origin?task=${task}`, headers: { cookie: users.memberCookie } });
      expect(res.statusCode, task).toBe(200);
      expect(res.json(), task).toMatchObject({ visible: true, code: `${next}-A2`, n: 1, entry: "0" });
    }
  });

  it("un codice che è prefisso di un altro: il cambio e gli alias non toccano l'altro progetto", async () => {
    const a = await leadProject();
    const b = await leadProject();
    // a = «QX», b = «QX1»: «QX-…» e «QX1-…» non si confondono.
    await testDb.db.update(projects).set({ code: "QX" }).where(eq(projects.id, a.projectId));
    await testDb.db.update(projects).set({ code: "QX1" }).where(eq(projects.id, b.projectId));
    await seedTicket(testDb.db, { projectId: b.projectId, repositoryId: b.repositoryId, number: 5 });
    const [other] = await testDb.db.insert(automations).values({ code: "QX1-A1", seq: 1, name: "b", projectId: b.projectId }).returning();
    await testDb.db.insert(automations).values({ code: "QX-A1", seq: 1, name: "a", projectId: a.projectId });
    expect((await patchCode(a.projectId, "QY")).statusCode).toBe(200);
    expect((await testDb.db.select({ code: automations.code }).from(automations).where(eq(automations.id, other!.id)))[0]!.code).toBe("QX1-A1");
    const task = await app.inject({ method: "GET", url: "/api/tasks/by-code/QX1-5", headers: { cookie: users.memberCookie } });
    expect(task.json()).toMatchObject({ code: "QX1-5" });
    // Il codice vecchio di a apre l'automazione di a, non quella di b.
    const byOld = await app.inject({ method: "GET", url: "/api/automations/QX-A1", headers: { cookie: users.memberCookie } });
    expect(byOld.json()).toMatchObject({ automation: { code: "QY-A1" } });
    expect((await app.inject({ method: "GET", url: "/api/automations/QX1-A1", headers: { cookie: users.memberCookie } })).json()).toMatchObject({ automation: { code: "QX1-A1" } });
  });

  it("il lock vero: un rilascio inserito col prefisso vecchio in una transazione aperta fa aspettare la PATCH, e al commit prende il prefisso nuovo", async () => {
    const p = await leadProject();
    const other = await testDb.client.reserve();
    try {
      await other`begin`;
      await other`insert into releases (code, seq, project_id, repository_id, pr_url, title, merge_sha, merged_at, via_stubwise)
        values (${`${p.code}-V30`}, 30, ${p.projectId}, ${p.repositoryId}, 'https://pr.test/30', 't', ${randomUUID()}, now(), false)`;
      const next = freshCode();
      let finished = false;
      const patching = patchCode(p.projectId, next).then((r) => {
        finished = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 500));
      // La PATCH aspetta: l'insert tiene la riga del progetto (la FK, in KEY
      // SHARE, che il cambio della colonna unica `code` deve aspettare) e il
      // lock condiviso dei codici del trigger.
      expect(finished).toBe(false);
      await other`commit`;
      expect((await patching).statusCode).toBe(200);
      const [row] = await testDb.db.select({ code: releases.code }).from(releases).where(eq(releases.projectId, p.projectId));
      expect(row!.code).toBe(`${next}-V30`);
    } finally {
      other.release();
    }
  });

  it("una PATCH che rimanda lo stesso codice non prende il lock: un rilascio in una transazione aperta non la ferma", async () => {
    const p = await leadProject();
    const other = await testDb.client.reserve();
    try {
      await other`begin`;
      await other`insert into releases (code, seq, project_id, repository_id, pr_url, title, merge_sha, merged_at, via_stubwise)
        values (${`${p.code}-V31`}, 31, ${p.projectId}, ${p.repositoryId}, 'https://pr.test/31', 't', ${randomUUID()}, now(), false)`;
      const same = await Promise.race([patchCode(p.projectId, p.code).then((r) => r.statusCode), new Promise((r) => setTimeout(() => r("waiting"), 2000))]);
      expect(same).toBe(200);
      await other`commit`;
    } finally {
      other.release();
    }
  });
});
