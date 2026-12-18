import { generateKeyPairSync } from "node:crypto";
import { changeLog, decrypt, instanceSettings, users, type Db } from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createSession, SESSION_COOKIE } from "../auth/session.js";
import { fullSessionCookie, seedUsers } from "../test/fixtures.js";

/**
 * Sviluppo prodotti, fetta 5, task 4: il service account Google dell'istanza
 * (D5). La chiave non esce mai; impostarla e toglierla chiede la riconferma;
 * una chiave che Google rifiuta non si salva.
 */

const KEY = Buffer.alloc(32, 21);
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA_EMAIL = "stubwise@prodotti.iam.gserviceaccount.com";
const keyJson = JSON.stringify({ type: "service_account", project_id: "prodotti", client_email: SA_EMAIL, private_key: PEM });

let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let admin: string;
let member: string;
let stale: string;
let googleAccepts = true;
let tokenCalls = 0;

const fakeGoogle: FetchImpl = async () => {
  tokenCalls += 1;
  return googleAccepts
    ? new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }), { headers: { "content-type": "application/json" } })
    : new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "content-type": "application/json" } });
};

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: KEY.toString("base64"), googleFetch: fakeGoogle });
  await seedUsers(app);
  const idOf = async (email: string) => (await db.select({ id: users.id }).from(users).where(eq(users.email, email)))[0]!.id;
  const adminId = await idOf("admin@example.com");
  admin = await fullSessionCookie(app, adminId);
  member = await fullSessionCookie(app, await idOf("member@example.com"));
  const old = await createSession(db, adminId, { stage: "full", secondFactorAt: new Date(Date.now() - 11 * 60_000) });
  stale = `${SESSION_COOKIE}=${encodeURIComponent(app.signCookie(old.id))}`;
}, 120_000);
afterAll(async () => {
  await app.close();
  await testDb.stop();
});
beforeEach(async () => {
  googleAccepts = true;
  tokenCalls = 0;
  await db.update(instanceSettings).set({ googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null, googleSaConfiguredBy: null });
});

const URL_ = "/api/settings/google-service-account";
const call = (cookie: string, method: "GET" | "PUT" | "DELETE", payload?: object) => app.inject({ method, url: URL_, headers: { cookie }, ...(payload ? { payload } : {}) });
const stored = async () => (await db.select().from(instanceSettings).where(eq(instanceSettings.id, 1)))[0];
const lastChange = async () => (await db.select().from(changeLog).orderBy(desc(changeLog.at)).limit(1))[0];

describe("il service account dell'istanza", () => {
  it("senza `integrations.manage`: 403, in lettura e in scrittura", async () => {
    expect((await call(member, "GET")).statusCode).toBe(403);
    expect((await call(member, "PUT", { key: keyJson })).statusCode).toBe(403);
    expect((await call(member, "DELETE")).statusCode).toBe(403);
  });

  it("nessuno configurato: lo dice", async () => {
    expect((await call(admin, "GET")).json()).toEqual({ configured: false, email: null, configuredAt: null, configuredBy: null });
  });

  it("impostarlo: provato con Google, cifrato, nel registro; la lettura non porta MAI la chiave", async () => {
    const res = await call(admin, "PUT", { key: keyJson });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ configured: true, email: SA_EMAIL, configuredBy: { email: "admin@example.com" } });
    expect(tokenCalls).toBe(1);
    const row = await stored();
    expect(row!.googleSaKeyEncrypted).not.toContain("PRIVATE KEY");
    expect(decrypt(row!.googleSaKeyEncrypted!, KEY)).toBe(keyJson);
    const read = await call(admin, "GET");
    expect(read.body).not.toMatch(/PRIVATE|private_key|BEGIN/);
    expect(read.json()).toMatchObject({ configured: true, email: SA_EMAIL });
    expect(await lastChange()).toMatchObject({ type: "google_service_account.configured", subjectId: "instance" });
    expect(JSON.stringify((await lastChange())!.data)).not.toContain("PRIVATE");
  });

  it("una chiave che non è di un service account: 400 `invalid_key`, niente salvato né chiesto a Google", async () => {
    const res = await call(admin, "PUT", { key: JSON.stringify({ type: "authorized_user" }) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_key" });
    expect(tokenCalls).toBe(0);
    expect((await stored())?.googleSaEmail ?? null).toBeNull();
  });

  it("una chiave che Google rifiuta: 400 `token_failed`, niente salvato", async () => {
    googleAccepts = false;
    const res = await call(admin, "PUT", { key: keyJson });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "token_failed" });
    expect(res.body).not.toContain("PRIVATE");
    expect((await stored())?.googleSaEmail ?? null).toBeNull();
  });

  it("toglierlo: tutto azzerato e nel registro con l'email; rifarlo non scrive un'altra voce", async () => {
    await call(admin, "PUT", { key: keyJson });
    expect((await call(admin, "DELETE")).statusCode).toBe(204);
    expect(await stored()).toMatchObject({ googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null });
    const removed = await lastChange();
    expect(removed).toMatchObject({ type: "google_service_account.removed" });
    expect((removed!.data as { object: { label: string } }).object.label).toBe(SA_EMAIL);
    expect((await call(admin, "DELETE")).statusCode).toBe(204);
    expect((await lastChange())!.id).toBe(removed!.id);
  });

  it("impostarlo e toglierlo chiedono la riconferma: scaduta → 403 e niente scritto", async () => {
    const put = await call(stale, "PUT", { key: keyJson });
    expect(put.statusCode).toBe(403);
    expect(put.json()).toMatchObject({ code: "reauth_required" });
    expect((await stored())?.googleSaEmail ?? null).toBeNull();
    await call(admin, "PUT", { key: keyJson });
    expect((await call(stale, "DELETE")).statusCode).toBe(403);
    expect((await stored())!.googleSaEmail).toBe(SA_EMAIL);
  });
});
