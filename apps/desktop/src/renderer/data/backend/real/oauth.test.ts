import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { installFakeServer, PROJECT_ID } from "./fakeServer";
import { liveOAuthApps, liveOAuthMe } from "./oauth";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6) nella build app: le app
// dell'amministrazione, le app collegate, la pagina del consenso, e i rifiuti
// del server nelle parole del prototipo.

const APP_ID = "abababab-1111-4111-8111-111111111111";
const serverApp = { id: APP_ID, name: "App di esempio", clientId: "stw_oci_x", redirectUris: ["https://app.example.com/cb"], projects: [{ id: PROJECT_ID, code: "AUD", name: "Audin" }], rateLimitPerMinute: 600, createdAt: "2026-12-17T09:00:00.000Z" };
const params = { client_id: "stw_oci_x", redirect_uri: "https://app.example.com/cb", response_type: "code" as const, code_challenge: "a".repeat(43), code_challenge_method: "S256" as const, state: "s" };

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("app OAuth nella build app", () => {
  it("l'elenco (i campi con default arrivano), la creazione col segreto, la riconferma che manca", async () => {
    installFakeServer({
      "GET /api/oauth-apps": { body: { items: [serverApp] } },
      "POST /api/oauth-apps": { status: 403, body: { code: "reauth_required", message: "x" } },
    });
    expect(await liveOAuthApps.listOAuthApps()).toEqual([expect.objectContaining({ id: APP_ID, disabledAt: null, connectedCount: 0, createdBy: null })]);
    expect(await liveOAuthApps.createOAuthApp({ name: "X", redirectUris: [], projectIds: [PROJECT_ID] })).toEqual({ ok: false, error: "reauth_required" });
  });

  it("rifiuti di regola: 409 `name_taken` e 400 `invalid_redirect_uri` diventano `invalid` col motivo", async () => {
    installFakeServer({
      [`PATCH /api/oauth-apps/${APP_ID}`]: { status: 409, body: { code: "name_taken", message: "x" } },
      "POST /api/oauth-apps": { status: 400, body: { code: "invalid_redirect_uri", message: "x" } },
    });
    expect(await liveOAuthApps.updateOAuthApp(APP_ID, { name: "Doppia" })).toEqual({ ok: false, error: "invalid", reason: "name_taken" });
    expect(await liveOAuthApps.createOAuthApp({ name: "X", redirectUris: ["http://x"], projectIds: [PROJECT_ID] })).toEqual({ ok: false, error: "invalid", reason: "invalid_redirect_uri" });
  });

  it("le app collegate e «Scollega» (404 = già scollegata)", async () => {
    installFakeServer({
      "GET /api/me/oauth-grants": { body: { items: [{ app: { id: APP_ID, name: "App" }, projects: [], createdAt: "2026-12-17T09:00:00.000Z" }] } },
      [`DELETE /api/me/oauth-grants/${APP_ID}`]: { status: 404, body: { code: "not_found", message: "x" } },
    });
    expect((await liveOAuthMe.listOAuthGrants())[0]).toMatchObject({ app: { id: APP_ID }, lastUsedAt: null });
    expect(await liveOAuthMe.revokeOAuthGrant(APP_ID)).toEqual({ ok: false, error: "not_found" });
  });

  it("il consenso: i rifiuti senza rimando e la riconferma; il sì porta l'indirizzo di ritorno", async () => {
    installFakeServer({
      "GET /api/oauth/authorize/info": { status: 400, body: { code: "invalid_redirect_uri", message: "x" } },
      "POST /api/oauth/authorize": { body: { redirectTo: "https://app.example.com/cb?code=c&state=s" } },
    });
    expect(await liveOAuthMe.getOAuthAuthorizeInfo(params)).toEqual({ ok: false, error: "invalid_redirect_uri" });
    expect(await liveOAuthMe.decideOAuthAuthorize({ ...params, decision: "allow" })).toEqual({ ok: true, redirectTo: "https://app.example.com/cb?code=c&state=s" });
  });
});
