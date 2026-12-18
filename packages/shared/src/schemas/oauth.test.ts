import { describe, expect, it } from "vitest";
import { changeEntrySchema } from "../change-log.js";
import { milestoneActivityEntryViewSchema } from "./milestone.js";
import { isAllowedRedirectUri, oauthAppViewSchema, oauthAuthorizeParamsSchema, oauthGrantViewSchema } from "./oauth.js";
import { projectDecisionSchema } from "./project.js";
import { taskActivityEntryViewSchema } from "./task-view.js";

// «Accedi con Stubwise» (sviluppo prodotti, fetta 6).

describe("gli URL di ritorno (D5)", () => {
  it("https sì; http solo verso il proprio computer; niente frammento né credenziali", () => {
    expect(isAllowedRedirectUri("https://app.example.com/callback?x=1")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:5173/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://[::1]:8080/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://app.example.com/cb")).toBe(false);
    expect(isAllowedRedirectUri("https://app.example.com/cb#frammento")).toBe(false);
    expect(isAllowedRedirectUri("https://app.example.com/cb#")).toBe(false);
    expect(isAllowedRedirectUri("https://utente:segreto@app.example.com/cb")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
    expect(isAllowedRedirectUri("non un url")).toBe(false);
  });
});

describe("la richiesta d'autorizzazione", () => {
  const ok = {
    client_id: "stw_oci_x",
    redirect_uri: "https://app.example.com/cb",
    response_type: "code",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
    state: "s",
  };
  it("vuole `code`, S256 e un challenge di 43–128 caratteri base64url", () => {
    expect(oauthAuthorizeParamsSchema.safeParse(ok).success).toBe(true);
    expect(oauthAuthorizeParamsSchema.safeParse({ ...ok, response_type: "token" }).success).toBe(false);
    expect(oauthAuthorizeParamsSchema.safeParse({ ...ok, code_challenge_method: "plain" }).success).toBe(false);
    expect(oauthAuthorizeParamsSchema.safeParse({ ...ok, code_challenge: "a".repeat(42) }).success).toBe(false);
    expect(oauthAuthorizeParamsSchema.safeParse({ ...ok, code_challenge: `${"a".repeat(42)}=` }).success).toBe(false);
    expect(oauthAuthorizeParamsSchema.safeParse({ ...ok, state: undefined }).success).toBe(false);
  });
});

describe("solo cambi additivi: i campi nuovi hanno un default (un server più vecchio non li manda)", () => {
  it("`viaApp` manca → null, nei quattro schemi che lo portano", () => {
    for (const schema of [taskActivityEntryViewSchema, projectDecisionSchema, milestoneActivityEntryViewSchema, changeEntrySchema]) {
      expect(schema.shape.viaApp.parse(undefined)).toBeNull();
    }
  });

  it("un'app senza `disabledAt`, `createdBy` e `connectedCount` si legge; un consenso senza `lastUsedAt` anche", () => {
    const app = oauthAppViewSchema.parse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "App",
      clientId: "stw_oci_x",
      redirectUris: ["https://app.example.com/cb"],
      projects: [],
      rateLimitPerMinute: 600,
      createdAt: "2026-12-17T10:00:00.000Z",
    });
    expect(app).toMatchObject({ disabledAt: null, createdBy: null, connectedCount: 0 });
    const grant = oauthGrantViewSchema.parse({ app: { id: "00000000-0000-4000-8000-000000000001", name: "App" }, projects: [], createdAt: "2026-12-17T10:00:00.000Z" });
    expect(grant.lastUsedAt).toBeNull();
  });
});
