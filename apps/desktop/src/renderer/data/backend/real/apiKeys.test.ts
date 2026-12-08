import { personViewSchema } from "@stubwise/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveApiKeys, liveProjectApiKeys } from "./apiKeys";
import { setAppClientForTests } from "./client";
import { installFakeServer, ME_ID, PROJECT_ID } from "./fakeServer";
import { toPerson } from "./people";

// Le chiavi API nella build app (API pubbliche, fetta 1, Task 8): le rotte del
// Task 6 e i rifiuti del server nelle parole della pagina (`InstanceResult`).

const KEY_ID = "abababab-1111-4111-8111-111111111111";
const ROLE_ID = "cdcdcdcd-2222-4222-8222-222222222222";
const SERVICE_ID = "efefefef-3333-4333-8333-333333333333";
const TOKEN = "stw_key_0123456789abcdef0123456789abcdef0123456789abcdef";

const serverKey = (over: Record<string, unknown> = {}) => ({
  id: KEY_ID,
  name: "Dashboard Acme",
  allProjects: false,
  projects: [{ id: PROJECT_ID, code: "AUD", name: "Audin" }],
  hiddenProjectCount: 0,
  projectRole: { id: ROLE_ID, name: "Viewer" },
  instanceRole: null,
  rateLimitPerMinute: 600,
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: "2026-12-07T09:00:00.000Z",
  createdBy: { id: ME_ID, name: "Ada" },
  serviceUserId: SERVICE_ID,
  canManage: true,
  ...over,
});

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("chiavi API nella build app", () => {
  it("gli elenchi: dell'istanza e del progetto, con le revocate solo a richiesta", async () => {
    const { seen } = installFakeServer({
      "GET /api/api-keys": { body: { items: [serverKey()] } },
      [`GET /api/projects/${PROJECT_ID}/api-keys`]: { body: { items: [serverKey({ allProjects: true, projects: [] })] } },
    });
    expect(await liveApiKeys.listApiKeys()).toEqual([expect.objectContaining({ id: KEY_ID, name: "Dashboard Acme", canManage: true })]);
    await liveApiKeys.listApiKeys({ includeRevoked: true });
    expect((await liveProjectApiKeys.listProjectApiKeys(PROJECT_ID, { includeRevoked: true }))[0]!.allProjects).toBe(true);
    expect(seen.map((r) => r.path)).toEqual([
      "/api/api-keys",
      "/api/api-keys?revoked=include",
      `/api/projects/${PROJECT_ID}/api-keys?revoked=include`,
    ]);
  });

  it("una vista senza i campi con default (un server di prima) si legge", async () => {
    const { id, name, allProjects, projectRole, rateLimitPerMinute, createdAt, serviceUserId } = serverKey();
    installFakeServer({
      [`GET /api/api-keys/${KEY_ID}`]: { body: { id, name, allProjects, projectRole, rateLimitPerMinute, createdAt, serviceUserId } },
    });
    expect(await liveApiKeys.getApiKey(KEY_ID)).toMatchObject({
      projects: [],
      hiddenProjectCount: 0,
      instanceRole: null,
      createdBy: null,
      canManage: false,
    });
  });

  it("una revocata col ruolo di progetto eliminato: projectRole null arriva null (la riga dice «Deleted role»)", async () => {
    installFakeServer({
      "GET /api/api-keys": { body: { items: [serverKey({ revokedAt: "2026-12-07T10:00:00.000Z", projectRole: null })] } },
    });
    expect((await liveApiKeys.listApiKeys({ includeRevoked: true }))[0]!.projectRole).toBeNull();
  });

  it("crea, rigenera, modifica, revoca: rotte, corpi e il segreto una volta", async () => {
    const { seen } = installFakeServer({
      "POST /api/api-keys": { status: 201, body: { key: serverKey(), token: TOKEN } },
      [`POST /api/api-keys/${KEY_ID}/regenerate`]: { body: { key: serverKey(), token: `${TOKEN}x` } },
      [`PATCH /api/api-keys/${KEY_ID}`]: { body: serverKey({ name: "Dashboard 2" }) },
      [`POST /api/api-keys/${KEY_ID}/revoke`]: { status: 204 },
    });
    const created = await liveApiKeys.createApiKey({ name: "Dashboard Acme", allProjects: false, projectIds: [PROJECT_ID], projectRoleId: ROLE_ID });
    expect(created).toMatchObject({ ok: true, token: TOKEN, key: { id: KEY_ID } });
    expect(await liveApiKeys.regenerateApiKey(KEY_ID)).toMatchObject({ ok: true, token: `${TOKEN}x` });
    expect(await liveApiKeys.updateApiKey(KEY_ID, { name: "Dashboard 2" })).toMatchObject({ ok: true, key: { name: "Dashboard 2" } });
    expect(await liveApiKeys.revokeApiKey(KEY_ID)).toEqual({ ok: true });
    expect(seen.map((r) => [r.method, r.path, r.body ?? null])).toEqual([
      ["POST", "/api/api-keys", { name: "Dashboard Acme", allProjects: false, projectIds: [PROJECT_ID], projectRoleId: ROLE_ID }],
      ["POST", `/api/api-keys/${KEY_ID}/regenerate`, null],
      ["PATCH", `/api/api-keys/${KEY_ID}`, { name: "Dashboard 2" }],
      ["POST", `/api/api-keys/${KEY_ID}/revoke`, null],
    ]);
  });

  it.each([
    [403, { code: "reauth_required", message: "x" }, { ok: false, error: "reauth_required" }],
    [403, { code: "session_required", message: "x" }, { ok: false, error: "reauth_required" }],
    [403, { code: "escalation", message: "x", permission: "release.merge", missing: ["release.merge"] }, { ok: false, error: "escalation", missing: ["release.merge"] }],
    [403, { code: "forbidden", message: "x" }, { ok: false, error: "forbidden" }],
    [404, { code: "not_found", message: "x" }, { ok: false, error: "not_found" }],
    [400, { code: "empty_perimeter", message: "x" }, { ok: false, error: "invalid", reason: "empty_perimeter" }],
    [400, { code: "full_admin_not_allowed", message: "x" }, { ok: false, error: "invalid", reason: "full_admin_not_allowed" }],
    [400, { code: "invalid_expiry", message: "x" }, { ok: false, error: "invalid", reason: "invalid_expiry" }],
    [400, { code: "invalid_role_scope", message: "x" }, { ok: false, error: "invalid", reason: "invalid_role_scope" }],
    [409, { code: "revoked", message: "x" }, { ok: false, error: "invalid", reason: "revoked" }],
    // Un ruolo che non c'è (404) non è la chiave che non c'è: è il ruolo sbagliato.
    [404, { code: "role_not_found", message: "x" }, { ok: false, error: "invalid", reason: "invalid_role_scope" }],
  ])("il rifiuto %i %o diventa %o", async (status, body, expected) => {
    installFakeServer({ [`PATCH /api/api-keys/${KEY_ID}`]: { status, body } });
    expect(await liveApiKeys.updateApiKey(KEY_ID, { name: "X" })).toEqual(expected);
  });
});

describe("l'utente di servizio fra le persone", () => {
  const row = { id: SERVICE_ID, name: "Dashboard Acme", initials: "DA", departmentIds: [], email: "x@api-key.stubwise.invalid" };
  it("toPerson legge isApiKey; una riga senza (un server di prima) è una persona", () => {
    expect(toPerson(personViewSchema.parse({ ...row, isApiKey: true }))).toMatchObject({ isApiKey: true, isClaude: false });
    expect(toPerson(personViewSchema.parse(row)).isApiKey).toBeFalsy();
  });
});
