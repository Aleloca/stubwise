import { generateKeyPairSync } from "node:crypto";
import { encrypt, instanceSettings } from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadServiceAccount, resetServiceAccountTokenCache, serviceAccountAccessToken } from "./google-service-account.js";

/** Sviluppo prodotti, fetta 5, task 3: il service account dell'istanza, letto e col token in cache. */

const KEY = Buffer.alloc(32, 7);
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keyJson = JSON.stringify({ type: "service_account", client_email: "sa@p.iam.gserviceaccount.com", private_key: PEM });

let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  await t.db.delete(instanceSettings);
  resetServiceAccountTokenCache();
});

const configure = (at: Date, json = keyJson) =>
  t.db
    .insert(instanceSettings)
    .values({ id: 1, googleSaKeyEncrypted: encrypt(json, KEY), googleSaEmail: "sa@p.iam.gserviceaccount.com", googleSaConfiguredAt: at })
    .onConflictDoUpdate({ target: instanceSettings.id, set: { googleSaKeyEncrypted: encrypt(json, KEY), googleSaConfiguredAt: at } });

/** Un fetch finto che conta le richieste di token. */
function tokens() {
  let n = 0;
  const impl: FetchImpl = async () => {
    n += 1;
    return new Response(JSON.stringify({ access_token: `at-${n}`, expires_in: 3600, token_type: "Bearer" }), { headers: { "content-type": "application/json" } });
  };
  return { impl, count: () => n };
}

describe("loadServiceAccount", () => {
  it("nessuno configurato → null", async () => {
    expect(await loadServiceAccount(t.db, KEY)).toBeNull();
  });

  it("decifra la chiave", async () => {
    const at = new Date("2026-12-18T09:00:00Z");
    await configure(at);
    expect(await loadServiceAccount(t.db, KEY)).toMatchObject({ email: "sa@p.iam.gserviceaccount.com", configuredAt: at, key: { clientEmail: "sa@p.iam.gserviceaccount.com" } });
  });

  it("una chiave che non si decifra (un'altra ENCRYPTION_KEY) → null, senza lanciare", async () => {
    await configure(new Date());
    expect(await loadServiceAccount(t.db, Buffer.alloc(32, 9))).toBeNull();
  });
});

describe("serviceAccountAccessToken", () => {
  it("senza service account: `service_account_missing`, nessuna chiamata", async () => {
    const f = tokens();
    expect(await serviceAccountAccessToken(t.db, KEY, { fetchImpl: f.impl })).toEqual({ ok: false, error: "service_account_missing" });
    expect(f.count()).toBe(0);
  });

  it("il token resta in cache fino a 5 minuti dalla scadenza", async () => {
    await configure(new Date("2026-12-18T09:00:00Z"));
    const f = tokens();
    let now = Date.parse("2026-12-18T10:00:00Z");
    const opts = { fetchImpl: f.impl, now: () => now };
    expect(await serviceAccountAccessToken(t.db, KEY, opts)).toEqual({ ok: true, accessToken: "at-1", email: "sa@p.iam.gserviceaccount.com" });
    now += 50 * 60_000;
    expect(await serviceAccountAccessToken(t.db, KEY, opts)).toMatchObject({ accessToken: "at-1" });
    now += 6 * 60_000;
    expect(await serviceAccountAccessToken(t.db, KEY, opts)).toMatchObject({ accessToken: "at-2" });
  });

  it("una chiave cambiata (`configured_at` nuovo) invalida la cache", async () => {
    await configure(new Date("2026-12-18T09:00:00Z"));
    const f = tokens();
    await serviceAccountAccessToken(t.db, KEY, { fetchImpl: f.impl });
    await configure(new Date("2026-12-18T11:00:00Z"));
    expect(await serviceAccountAccessToken(t.db, KEY, { fetchImpl: f.impl })).toMatchObject({ accessToken: "at-2" });
  });

  it("un rifiuto di Google è `token_failed`", async () => {
    await configure(new Date());
    const impl: FetchImpl = async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "content-type": "application/json" } });
    expect(await serviceAccountAccessToken(t.db, KEY, { fetchImpl: impl })).toEqual({ ok: false, error: "token_failed" });
  });
});
