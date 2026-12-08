import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { apiKeys, issueWebhookRenderToken } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { taskViewSchema } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { addMember, createApiKey, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { resetApiKeyRateLimits } from "./api-key-rate-limit.js";

// La resa dei payload dei webhook COME LA CHIAVE (fetta 3 di «API pubbliche», Task 5).

const ENCRYPTION_KEY = randomBytes(32);
let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: ENCRYPTION_KEY.toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
  await addMember(app, a, seeded.memberId, "project_lead");
  await addMember(app, b, seeded.memberId, "project_lead");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

const newTask = async (projectId: string) => {
  const res = await app.inject({ method: "POST", url: "/api/tasks", headers: { cookie: seeded.memberCookie }, payload: { projectId, title: "Da rendere", type: "bug" } });
  expect(res.statusCode, res.body).toBe(201);
  return taskViewSchema.parse(res.json());
};
const get = (url: string, token: string) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });

describe("il token di resa", () => {
  it("la resa di `/api/tasks/by-code/:code` dà lo stesso JSON della stessa GET con la chiave", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    const task = await newTask(a);
    const asKey = await get(`/api/tasks/by-code/${task.code}`, key.token);
    const asRender = await get(`/api/tasks/by-code/${task.code}`, issueWebhookRenderToken(ENCRYPTION_KEY, key.id));
    expect(asKey.statusCode).toBe(200);
    expect(asRender.statusCode).toBe(200);
    expect(asRender.json()).toEqual(asKey.json());
  });

  it("una task fuori dal perimetro: 404", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    const task = await newTask(b);
    expect((await get(`/api/tasks/by-code/${task.code}`, issueWebhookRenderToken(ENCRYPTION_KEY, key.id))).statusCode).toBe(404);
  });

  it("chiave revocata: 401; un token falso o scaduto: 401, senza ricadere sul cookie", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a] });
    const task = await newTask(a);
    await t.db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, key.id));
    expect((await get(`/api/tasks/by-code/${task.code}`, issueWebhookRenderToken(ENCRYPTION_KEY, key.id))).statusCode).toBe(401);
    const forged = issueWebhookRenderToken(randomBytes(32), key.id);
    const res = await app.inject({ method: "GET", url: `/api/tasks/by-code/${task.code}`, headers: { authorization: `Bearer ${forged}`, cookie: seeded.adminCookie } });
    expect(res.statusCode).toBe(401);
  });

  it("fuori dalle rotte di resa: 403 `render_route_not_allowed` (anche una lettura, e una scrittura)", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a], projectRolePreset: "project_lead" });
    const task = await newTask(a);
    const token = issueWebhookRenderToken(ENCRYPTION_KEY, key.id);
    const patch = await app.inject({ method: "PATCH", url: `/api/tasks/${task.id}`, headers: { authorization: `Bearer ${token}` }, payload: { title: "No" } });
    expect([patch.statusCode, patch.json().code]).toEqual([403, "render_route_not_allowed"]);
    const list = await get("/api/projects", token);
    expect([list.statusCode, list.json().code]).toEqual([403, "render_route_not_allowed"]);
  });

  it("cento letture di resa non consumano il tetto della chiave", async () => {
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [a], rateLimitPerMinute: 2 });
    const task = await newTask(a);
    const token = issueWebhookRenderToken(ENCRYPTION_KEY, key.id);
    for (let i = 0; i < 100; i++) expect((await get(`/api/tasks/by-code/${task.code}`, token)).statusCode).toBe(200);
    expect((await get(`/api/tasks/by-code/${task.code}`, key.token)).statusCode).toBe(200);
  });
});
