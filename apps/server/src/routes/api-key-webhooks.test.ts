import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { apiKeyWebhookDeliveries, apiKeyWebhooks, changeLog } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { PublicHttpsDeps } from "@stubwise/notifications";
import { apiKeyWebhookDeliveryListSchema, apiKeyWebhookListSchema, apiKeyWebhookViewSchema, apiKeyWebhookWithSecretSchema } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { addMember, createApiKey, createUserWithPat, createUserWithSession, seedUsers, type SeededUsers } from "../test/fixtures.js";

// I webhook delle chiavi API (fetta 3 di «API pubbliche», Task 6).

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;
/** Il DNS finto: un nome con «interno» risolve su loopback, gli altri su un indirizzo pubblico. */
async function* empty() {}
const publicHttps: PublicHttpsDeps = {
  resolve: async (host) => (host.includes("interno") ? ["127.0.0.1"] : ["93.184.216.34"]),
  request: async () => ({ status: 200, headers: {}, body: empty() }),
};

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64"), publicHttps });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

const admin = () => ({ cookie: seeded.adminCookie });
const send = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, headers: Record<string, string>, payload?: object) =>
  app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const hookBody = (over: Record<string, unknown> = {}) => ({ name: "Dashboard", url: "https://hooks.example.com/in", events: ["task.created", "task.updated"], ...over });
const newKey = (projectIds = [a]) => createApiKey(app, { createdBy: seeded.adminId, projectIds });
const create = async (keyId: string, over: Record<string, unknown> = {}, headers = admin()) => {
  const res = await send("POST", `/api/api-keys/${keyId}/webhooks`, headers, hookBody(over));
  expect(res.statusCode, res.body).toBe(201);
  return apiKeyWebhookWithSecretSchema.parse(res.json());
};

describe("webhook delle chiavi", () => {
  it("chi gestisce la chiave crea un webhook e riceve il segreto UNA volta: GET ed elenco portano solo `secretRotatedAt`", async () => {
    const key = await newKey();
    const hook = await create(key.id);
    expect(hook.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const one = await send("GET", `/api/api-keys/${key.id}/webhooks/${hook.id}`, admin());
    expect(one.body).not.toContain(hook.secret);
    expect(apiKeyWebhookViewSchema.parse(one.json())).toMatchObject({ secretRotatedAt: expect.any(String), enabled: true, consecutiveFailures: 0 });
    const list = await send("GET", `/api/api-keys/${key.id}/webhooks`, admin());
    expect(list.body).not.toContain(hook.secret);
    expect(apiKeyWebhookListSchema.parse(list.json()).items.map((w) => w.id)).toEqual([hook.id]);
  });

  it("chi gestisce uno solo dei progetti di una chiave su due: 404 su ogni rotta", async () => {
    const key = await newKey([a, b]);
    const hook = await create(key.id);
    const lead = await createUserWithSession(app, `solo-a-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, a, lead.id, "project_lead");
    const base = `/api/api-keys/${key.id}/webhooks`;
    for (const [method, url, payload] of [
      ["GET", base, undefined],
      ["POST", base, hookBody()],
      ["GET", `${base}/${hook.id}`, undefined],
      ["PATCH", `${base}/${hook.id}`, { name: "x" }],
      ["POST", `${base}/${hook.id}/secret`, undefined],
      ["DELETE", `${base}/${hook.id}`, undefined],
      ["POST", `${base}/${hook.id}/test`, undefined],
      ["GET", `${base}/${hook.id}/deliveries`, undefined],
    ] as const) {
      const res = await send(method, url, lead.headers, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });

  it("un PAT su `POST /`: 403 `session_required` (la riconferma)", async () => {
    const key = await newKey();
    const pat = await createUserWithPat(app, `pat-${randomUUID().slice(0, 6)}@example.com`);
    const res = await send("POST", `/api/api-keys/${key.id}/webhooks`, pat.headers, hookBody());
    expect([res.statusCode, res.json().code]).toEqual([403, "session_required"]);
  });

  it("`http://`, porta 8443, `localhost`, un nome che risolve su 127.0.0.1: 400", async () => {
    const key = await newKey();
    for (const [url, code] of [
      ["http://hooks.example.com/in", null],
      ["https://hooks.example.com:8443/in", "invalid_url"],
      ["https://localhost/in", "invalid_url"],
      ["https://127.0.0.1/in", "blocked_address"],
      ["https://interno.example.com/in", "blocked_address"],
    ] as const) {
      const res = await send("POST", `/api/api-keys/${key.id}/webhooks`, admin(), hookBody({ url }));
      expect(res.statusCode, url).toBe(400);
      if (code) expect(res.json().code, url).toBe(code);
    }
  });

  it("l'11° webhook di una chiave: 409 `webhook_limit`", async () => {
    const key = await newKey();
    for (let i = 0; i < 10; i++) await create(key.id, { name: `W${i}` });
    const res = await send("POST", `/api/api-keys/${key.id}/webhooks`, admin(), hookBody());
    expect([res.statusCode, res.json().code]).toEqual([409, "webhook_limit"]);
  });

  it("PATCH dei soli `events` senza riconferma passa, dell'URL no", async () => {
    const key = await newKey();
    const hook = await create(key.id);
    const stale = await createUserWithSession(app, `stale-${randomUUID().slice(0, 6)}@example.com`);
    // Un full admin con una sessione senza riconferma recente.
    await t.db.execute(sql`update users set instance_role_id = (select id from roles where preset_key = 'admin') where id = ${stale.id}`);
    await t.db.execute(sql`update sessions set second_factor_at = now() - interval '1 hour' where user_id = ${stale.id}`);
    const events = await send("PATCH", `/api/api-keys/${key.id}/webhooks/${hook.id}`, stale.headers, { events: ["task.created"] });
    expect(events.statusCode, events.body).toBe(200);
    const url = await send("PATCH", `/api/api-keys/${key.id}/webhooks/${hook.id}`, stale.headers, { url: "https://altro.example.com/in" });
    expect([url.statusCode, url.json().code]).toEqual([403, "reauth_required"]);
  });

  it("riaccendere azzera `consecutiveFailures` e il motivo; spegnere a mano è `manual`", async () => {
    const key = await newKey();
    const hook = await create(key.id);
    await t.db.update(apiKeyWebhooks).set({ enabled: false, disabledReason: "failures", consecutiveFailures: 12, firstFailureAt: new Date() }).where(eq(apiKeyWebhooks.id, hook.id));
    const on = apiKeyWebhookViewSchema.parse((await send("PATCH", `/api/api-keys/${key.id}/webhooks/${hook.id}`, admin(), { enabled: true })).json());
    expect(on).toMatchObject({ enabled: true, disabledReason: null, consecutiveFailures: 0 });
    const off = apiKeyWebhookViewSchema.parse((await send("PATCH", `/api/api-keys/${key.id}/webhooks/${hook.id}`, admin(), { enabled: false })).json());
    expect(off).toMatchObject({ enabled: false, disabledReason: "manual" });
  });

  it("il registro non contiene l'URL né `whsec_`; ci sono la voce d'istanza e quella del progetto, con l'host", async () => {
    const key = await newKey();
    const hook = await create(key.id, { url: "https://hooks.example.com/percorso-segreto?token=abc" });
    await send("POST", `/api/api-keys/${key.id}/webhooks/${hook.id}/secret`, admin());
    const rows = await t.db.select({ type: changeLog.type, projectId: changeLog.projectId, data: changeLog.data }).from(changeLog).where(eq(changeLog.subjectId, hook.id));
    const text = JSON.stringify(rows);
    expect(text).not.toContain("percorso-segreto");
    expect(text).not.toContain("token=abc");
    expect(text).not.toContain("whsec_");
    expect(text).toContain("hooks.example.com");
    expect(rows.map((r) => [r.type, r.projectId]).sort()).toEqual(
      [
        ["api_key.webhook_created", null],
        ["project.api_key_webhook_created", a],
        ["api_key.webhook_secret_rotated", null],
        ["project.api_key_webhook_secret_rotated", a],
      ].sort(),
    );
  });

  it("la prova accoda un `webhook.ping`; il rinvio di una consegna `failed` crea una `pending` con `resendOf`; spento: 409", async () => {
    const key = await newKey();
    const hook = await create(key.id);
    const ping = await send("POST", `/api/api-keys/${key.id}/webhooks/${hook.id}/test`, admin());
    expect(ping.statusCode, ping.body).toBe(200);
    expect(ping.json()).toMatchObject({ eventType: "webhook.ping", status: "pending" });
    await t.db.update(apiKeyWebhookDeliveries).set({ status: "failed", attempts: 8 }).where(eq(apiKeyWebhookDeliveries.id, (ping.json() as { id: string }).id));
    const again = await send("POST", `/api/api-keys/${key.id}/webhooks/${hook.id}/deliveries/${(ping.json() as { id: string }).id}/resend`, admin());
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ status: "pending", resendOf: (ping.json() as { id: string }).id, eventId: (ping.json() as { eventId: string }).eventId });
    const history = apiKeyWebhookDeliveryListSchema.parse((await send("GET", `/api/api-keys/${key.id}/webhooks/${hook.id}/deliveries?status=pending`, admin())).json());
    expect(history.items.map((d) => d.id)).toEqual([(again.json() as { id: string }).id]);
    await send("PATCH", `/api/api-keys/${key.id}/webhooks/${hook.id}`, admin(), { enabled: false });
    const off = await send("POST", `/api/api-keys/${key.id}/webhooks/${hook.id}/test`, admin());
    expect([off.statusCode, off.json().code]).toEqual([409, "webhook_disabled"]);
  });

  it("una chiamata con `stw_key_`: rifiutata", async () => {
    const key = await newKey();
    const res = await send("GET", `/api/api-keys/${key.id}/webhooks`, { authorization: `Bearer ${key.token}` });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("api_key_not_allowed");
  });
});
