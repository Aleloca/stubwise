import { randomUUID } from "node:crypto";
import { comments, oauthApps, personalAccessTokens, ticketEvents, users, type Db } from "@stubwise/db";
import { seedTicket, startTestDb, type TestDb } from "@stubwise/db/testing";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { generatePat, hashServerKey } from "../routes/shared.js";
import { addMember, createOAuthToken, fullSessionCookie } from "../test/fixtures.js";

/**
 * «via <app>» (sviluppo prodotti, fetta 6, task 12, D1): ciò che una persona fa
 * col token di un'app esterna porta l'app accanto a lei, nella colonna
 * `via_oauth_app_id` e nella storia letta (`viaApp`, il nome A LETTURA). Il PAT
 * di Claude Code resta «via Claude Code» e non porta un'app; il cookie niente.
 */

let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let userId: string;
let ticketId: string;
let projectId: string;
let cookie: string;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: Buffer.alloc(32, 9).toString("base64") });
  const [u] = await db.insert(users).values({ email: `via-app-${randomUUID().slice(0, 6)}@example.com`, passwordHash: "x", role: "member" }).returning({ id: users.id });
  userId = u!.id;
  ({ projectId, ticketId } = await seedTicket(db));
  await addMember(app, projectId, userId, "project_lead");
  cookie = await fullSessionCookie(app, userId);
  resetApiKeyRateLimits();
}, 120_000);
afterAll(async () => {
  await app?.close();
  await testDb?.stop();
});

type Entry = { kind: string; body?: string; viaClaudeCode: boolean; viaApp: { id: string; name: string } | null };
const activity = async () => (await app.inject({ method: "GET", url: `/api/tasks/${ticketId}/activity`, headers: { cookie } })).json() as Entry[];

describe("«via <app>»", () => {
  it("commento e cambio di campo col token di un'app: la colonna e la storia letta portano l'app; l'autore resta la persona", async () => {
    const tok = await createOAuthToken(app, { userId, projectIds: [projectId], appName: "App di esempio" });
    const res = await app.inject({ method: "POST", url: `/api/tickets/${ticketId}/comments`, headers: tok.headers, payload: { body: "dall'app" } });
    expect(res.statusCode, res.body).toBe(201);
    const [c] = await db.select().from(comments).where(and(eq(comments.ticketId, ticketId), eq(comments.body, "dall'app")));
    expect(c).toMatchObject({ viaOAuthAppId: tok.appId, viaClient: null, authorId: userId });

    const patch = await app.inject({ method: "PATCH", url: `/api/tasks/${ticketId}`, headers: tok.headers, payload: { title: "Titolo dall'app" } });
    expect(patch.statusCode, patch.body).toBe(200);
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId));
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.viaOAuthAppId === tok.appId && e.actorId === userId)).toBe(true);

    const entries = await activity();
    expect(entries.find((e) => e.body === "dall'app")).toMatchObject({ viaApp: { id: tok.appId, name: "App di esempio" }, viaClaudeCode: false });
    expect(entries.filter((e) => e.kind === "field_change").every((e) => e.viaApp?.id === tok.appId)).toBe(true);

    // Il nome si deriva a lettura: una rinomina vale anche per le righe vecchie.
    await db.update(oauthApps).set({ name: "App rinominata" }).where(eq(oauthApps.id, tok.appId));
    expect((await activity()).find((e) => e.body === "dall'app")?.viaApp?.name).toBe("App rinominata");
  });

  it("subito dopo, una richiesta col cookie non eredita il segno; il PAT di Claude Code è «via Claude Code» senza app", async () => {
    await app.inject({ method: "POST", url: `/api/tickets/${ticketId}/comments`, headers: { cookie }, payload: { body: "dal browser" } });
    const token = generatePat();
    await db.insert(personalAccessTokens).values({ userId, name: "mcp", tokenHash: hashServerKey(token), kind: "manual" });
    await app.inject({ method: "POST", url: `/api/tickets/${ticketId}/comments`, headers: { authorization: `Bearer ${token}`, "x-stubwise-client": "claude-code" }, payload: { body: "da claude code" } });
    const entries = await activity();
    expect(entries.find((e) => e.body === "dal browser")).toMatchObject({ viaApp: null, viaClaudeCode: false });
    expect(entries.find((e) => e.body === "da claude code")).toMatchObject({ viaApp: null, viaClaudeCode: true });
  });
});
