import { randomBytes, randomUUID } from "node:crypto";
import { automations, closures, projectCodeAliases, projects, releases } from "@stubwise/db";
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

  it("l'unicità sta nel DB: né un alias uguale a un codice attuale, né un codice uguale a un alias", async () => {
    const a = await leadProject();
    const b = await leadProject();
    await expect(testDb.db.insert(projectCodeAliases).values({ code: a.code, projectId: b.projectId })).rejects.toThrow();
    const alias = freshCode();
    await testDb.db.insert(projectCodeAliases).values({ code: alias, projectId: a.projectId });
    await expect(testDb.db.update(projects).set({ code: alias }).where(eq(projects.id, b.projectId))).rejects.toThrow();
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
  });
});
