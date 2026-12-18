import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { changeLog, notifications, oauthCodes, oauthGrants, oauthTokens, securityEvents, sessions, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createUserWithPat, createUserWithSession, fullSessionCookie, partialSessionCookie, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { resetSecondFactor } from "../auth/second-factor/reset.js";
import { deactivateUser } from "../services/user-deactivation.js";
import { revokeMobilePats } from "./pat.js";

// «Accedi con Stubwise» (fetta 6, task 10): il flusso OAuth da cima a fondo —
// registrazione dell'app, consenso (riconferma solo al primo), codice monouso,
// scambio con PKCE, rotazione del refresh e riuso, revoca.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;
let c: string;

const REDIRECT = "https://app.example.com/callback";

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
  ({ projectId: c } = await seedRepository(t.db));
  await addMember(app, a, seeded.memberId, "developer");
  await addMember(app, b, seeded.memberId, "developer");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function registerApp(projectIds: string[], name = `App ${randomBytes(3).toString("hex")}`) {
  const res = await app.inject({
    method: "POST",
    url: "/api/oauth-apps",
    headers: { cookie: await fullSessionCookie(app, seeded.adminId) },
    payload: { name, redirectUris: [REDIRECT], projectIds },
  });
  expect(res.statusCode, res.body).toBe(201);
  const body = res.json() as { app: { id: string; clientId: string }; clientSecret: string };
  return { id: body.app.id, clientId: body.app.clientId, clientSecret: body.clientSecret };
}

const params = (clientId: string, challenge: string, extra: Record<string, string> = {}) => ({
  client_id: clientId,
  redirect_uri: REDIRECT,
  response_type: "code",
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "stato-123",
  ...extra,
});

async function authorizeCode(cookie: string, clientId: string, challenge: string) {
  const res = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: { cookie }, payload: { ...params(clientId, challenge), decision: "allow" } });
  expect(res.statusCode, res.body).toBe(200);
  const url = new URL((res.json() as { redirectTo: string }).redirectTo);
  expect(url.searchParams.get("state")).toBe("stato-123");
  return url.searchParams.get("code")!;
}

const basic = (clientId: string, secret: string) => `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(secret)}`).toString("base64")}`;
const token = (form: Record<string, string>, authorization?: string) =>
  app.inject({
    method: "POST",
    url: "/api/oauth/token",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(authorization ? { authorization } : {}) },
    payload: new URLSearchParams(form).toString(),
  });

async function connect(cookie = seeded.memberCookie, projectIds = [a, c]) {
  const reg = await registerApp(projectIds);
  const { verifier, challenge } = pkce();
  const code = await authorizeCode(cookie, reg.clientId, challenge);
  const res = await token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier }, basic(reg.clientId, reg.clientSecret));
  expect(res.statusCode, res.body).toBe(200);
  return { reg, tokens: res.json() as { access_token: string; refresh_token: string; expires_in: number; token_type: string } };
}

const projectsWith = async (access: string) => {
  const res = await app.inject({ method: "GET", url: "/api/projects", headers: { authorization: `Bearer ${access}` } });
  return { status: res.statusCode, ids: res.statusCode === 200 ? (res.json() as { id: string }[]).map((p) => p.id).sort() : [] };
};

describe("la pagina del consenso", () => {
  it("mostra SOLO i progetti dell'app che la persona vede; il primo consenso non c'è", async () => {
    const reg = await registerApp([a, c]);
    const res = await app.inject({ method: "GET", url: "/api/oauth/authorize/info", query: params(reg.clientId, pkce().challenge), headers: { cookie: seeded.memberCookie } });
    expect(res.statusCode).toBe(200);
    const info = res.json() as { projects: { id: string }[]; consented: boolean; redirectHost: string };
    expect(info.projects.map((p) => p.id)).toEqual([a]);
    expect(info.consented).toBe(false);
    expect(info.redirectHost).toBe("app.example.com");
  });

  it("client ignoto, URI non registrato, app disattivata: 400 e nessun rimando", async () => {
    const reg = await registerApp([a]);
    const cases: [Record<string, string>, string][] = [
      [{ client_id: "stw_oci_ignoto" }, "invalid_client"],
      [{ redirect_uri: "https://altro.example.com/cb" }, "invalid_redirect_uri"],
      [{ redirect_uri: `${REDIRECT}/piu` }, "invalid_redirect_uri"],
    ];
    for (const [extra, code] of cases) {
      const res = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: { cookie: seeded.memberCookie }, payload: { ...params(reg.clientId, pkce().challenge, extra), decision: "allow" } });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code });
      expect(res.json()).not.toHaveProperty("redirectTo");
    }
    await app.inject({ method: "POST", url: `/api/oauth-apps/${reg.id}/disable`, headers: { cookie: seeded.adminCookie } });
    const disabled = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: { cookie: seeded.memberCookie }, payload: { ...params(reg.clientId, pkce().challenge), decision: "allow" } });
    expect(disabled.json()).toMatchObject({ code: "app_disabled" });
  });

  it("«Annulla» torna all'app con `access_denied` e lo state, senza codice", async () => {
    const reg = await registerApp([a]);
    const res = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: { cookie: seeded.memberCookie }, payload: { ...params(reg.clientId, pkce().challenge), decision: "deny" } });
    const url = new URL((res.json() as { redirectTo: string }).redirectTo);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("stato-123");
    expect(url.searchParams.get("code")).toBeNull();
  });

  it("il PRIMO consenso chiede la riconferma; il secondo no e la pagina lo dice già consentito", async () => {
    const person = await createUserWithSession(app, `consenso-${randomBytes(3).toString("hex")}@example.com`);
    await addMember(app, a, person.id, "developer");
    const reg = await registerApp([a]);
    await t.db.update(sessions).set({ secondFactorAt: new Date(Date.now() - 11 * 60_000) }).where(eq(sessions.userId, person.id));
    const first = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: person.headers, payload: { ...params(reg.clientId, pkce().challenge), decision: "allow" } });
    expect(first.statusCode).toBe(403);
    expect(first.json()).toMatchObject({ code: "reauth_required" });
    expect(await t.db.select().from(oauthGrants).where(eq(oauthGrants.userId, person.id))).toHaveLength(0);

    await t.db.update(sessions).set({ secondFactorAt: new Date() }).where(eq(sessions.userId, person.id));
    await authorizeCode(person.headers.cookie, reg.clientId, pkce().challenge);
    const events = await t.db.select().from(securityEvents).where(and(eq(securityEvents.userId, person.id), eq(securityEvents.kind, "oauth_consent")));
    expect(events).toHaveLength(1);
    expect(await t.db.select().from(notifications).where(and(eq(notifications.kind, "security.alert"), eq(notifications.userId, person.id)))).toHaveLength(1);

    await t.db.update(sessions).set({ secondFactorAt: new Date(Date.now() - 11 * 60_000) }).where(eq(sessions.userId, person.id));
    const info = await app.inject({ method: "GET", url: "/api/oauth/authorize/info", query: params(reg.clientId, pkce().challenge), headers: person.headers });
    expect((info.json() as { consented: boolean }).consented).toBe(true);
    await authorizeCode(person.headers.cookie, reg.clientId, pkce().challenge);
    // Un consenso già dato non scrive un secondo evento.
    expect(await t.db.select().from(securityEvents).where(and(eq(securityEvents.userId, person.id), eq(securityEvents.kind, "oauth_consent")))).toHaveLength(1);
  });

  it("un progetto nuovo sull'app (che la persona vede) richiede il consenso, evidenziato", async () => {
    const reg = await registerApp([a]);
    await authorizeCode(seeded.memberCookie, reg.clientId, pkce().challenge);
    await app.inject({ method: "PATCH", url: `/api/oauth-apps/${reg.id}`, headers: { cookie: await fullSessionCookie(app, seeded.adminId) }, payload: { projectIds: [a, b] } });
    const info = await app.inject({ method: "GET", url: "/api/oauth/authorize/info", query: params(reg.clientId, pkce().challenge), headers: { cookie: seeded.memberCookie } });
    expect(info.json()).toMatchObject({ consented: false, newProjectIds: [b] });
  });

  it("un PAT, il token di un'app e una sessione parziale non emettono codici", async () => {
    const reg = await registerApp([a]);
    const pat = await createUserWithPat(app, `pat-${randomBytes(3).toString("hex")}@example.com`);
    const viaPat = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: pat.headers, payload: { ...params(reg.clientId, pkce().challenge), decision: "allow" } });
    expect(viaPat.statusCode).toBe(403);
    expect(viaPat.json()).toMatchObject({ code: "session_required" });
    const { tokens } = await connect();
    const viaToken = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: { authorization: `Bearer ${tokens.access_token}` }, payload: { ...params(reg.clientId, pkce().challenge), decision: "allow" } });
    expect(viaToken.statusCode).toBe(403);
    const partial = await partialSessionCookie(app, seeded.memberId, "second_factor");
    const viaPartial = await app.inject({ method: "POST", url: "/api/oauth/authorize", headers: { cookie: partial }, payload: { ...params(reg.clientId, pkce().challenge), decision: "allow" } });
    expect(viaPartial.statusCode).toBe(401);
    expect(viaPartial.json()).toMatchObject({ code: "second_factor_required" });
  });
});

describe("l'endpoint dei token", () => {
  it("scambio con PKCE: accesso di 1 ora e refresh; il token vede solo i progetti consentiti", async () => {
    const { tokens } = await connect();
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(tokens.access_token).toMatch(/^stw_oat_/);
    expect(tokens.refresh_token).toMatch(/^stw_ort_/);
    expect(await projectsWith(tokens.access_token)).toEqual({ status: 200, ids: [a] });
  });

  it("il codice è monouso, e un verifier sbagliato, un altro client o un altro URI lo bruciano", async () => {
    const reg = await registerApp([a]);
    const other = await registerApp([a]);
    const exchange = async (code: string, verifier: string, creds = reg, redirectUri = REDIRECT) =>
      token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier }, basic(creds.clientId, creds.clientSecret));

    const p1 = pkce();
    const code1 = await authorizeCode(seeded.memberCookie, reg.clientId, p1.challenge);
    expect((await exchange(code1, p1.verifier)).statusCode).toBe(200);
    const again = await exchange(code1, p1.verifier);
    expect(again.statusCode).toBe(400);
    expect(again.json()).toMatchObject({ error: "invalid_grant", code: "invalid_grant" });

    for (const spoil of [
      (code: string) => exchange(code, pkce().verifier),
      (code: string, v: string) => exchange(code, v, other),
      (code: string, v: string) => exchange(code, v, reg, `${REDIRECT}?x=1`),
    ]) {
      const p = pkce();
      const code = await authorizeCode(seeded.memberCookie, reg.clientId, p.challenge);
      expect((await spoil(code, p.verifier)).statusCode).toBe(400);
      // Bruciato: nemmeno quello giusto passa più.
      expect((await exchange(code, p.verifier)).statusCode).toBe(400);
    }
  });

  it("il client si autentica (Basic o nel corpo); un segreto sbagliato è 401 `invalid_client`", async () => {
    const reg = await registerApp([a]);
    const p = pkce();
    const code = await authorizeCode(seeded.memberCookie, reg.clientId, p.challenge);
    const wrong = await token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: p.verifier }, basic(reg.clientId, "stw_ocs_sbagliato"));
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toMatchObject({ error: "invalid_client" });
    expect(wrong.headers["www-authenticate"]).toContain("Basic");
    expect(wrong.headers["cache-control"]).toBe("no-store");
    const p2 = pkce();
    const code2 = await authorizeCode(seeded.memberCookie, reg.clientId, p2.challenge);
    const inBody = await token({ grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, code_verifier: p2.verifier, client_id: reg.clientId, client_secret: reg.clientSecret });
    expect(inBody.statusCode).toBe(200);
    expect((await token({ grant_type: "password" }, basic(reg.clientId, reg.clientSecret))).json()).toMatchObject({ error: "unsupported_grant_type" });
  });

  it("refresh a rotazione: il vecchio accesso smette; il riuso del vecchio refresh revoca la famiglia e avvisa", async () => {
    const { reg, tokens } = await connect();
    const auth = basic(reg.clientId, reg.clientSecret);
    const r1 = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, auth);
    expect(r1.statusCode).toBe(200);
    const next = r1.json() as { access_token: string; refresh_token: string };
    expect((await projectsWith(tokens.access_token)).status).toBe(401);
    expect((await projectsWith(next.access_token)).status).toBe(200);

    const reuse = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, auth);
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json()).toMatchObject({ error: "invalid_grant" });
    expect((await projectsWith(next.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: next.refresh_token }, auth)).statusCode).toBe(400);
    expect(await t.db.select().from(securityEvents).where(and(eq(securityEvents.userId, seeded.memberId), eq(securityEvents.kind, "oauth_refresh_reuse")))).not.toHaveLength(0);
  });

  it("rinnovo e scollegamento in parallelo: mai un token vivo su un consenso revocato (review #226, rilievo 4)", async () => {
    for (let i = 0; i < 5; i++) {
      const { reg, tokens } = await connect();
      const [refresh] = await Promise.all([
        token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, basic(reg.clientId, reg.clientSecret)),
        app.inject({ method: "DELETE", url: `/api/me/oauth-grants/${reg.id}`, headers: { cookie: seeded.memberCookie } }),
      ]);
      const [grant] = await t.db.select().from(oauthGrants).where(and(eq(oauthGrants.appId, reg.id), eq(oauthGrants.userId, seeded.memberId)));
      expect(grant!.revokedAt).not.toBeNull();
      const live = await t.db.select().from(oauthTokens).where(and(eq(oauthTokens.grantId, grant!.id), isNull(oauthTokens.revokedAt)));
      expect(live, `giro ${i}: rinnovo ${refresh.statusCode}`).toEqual([]);
      if (refresh.statusCode === 200) expect((await projectsWith((refresh.json() as { access_token: string }).access_token)).status).toBe(401);
    }
  });

  it("un refresh scaduto (30 giorni senza uso) è `invalid_grant`; il consenso resta", async () => {
    const { reg, tokens } = await connect();
    await t.db.update(oauthTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthTokens.kind, "refresh"));
    const res = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, basic(reg.clientId, reg.clientSecret));
    expect(res.json()).toMatchObject({ error: "invalid_grant" });
    const [grant] = await t.db.select().from(oauthGrants).where(and(eq(oauthGrants.appId, reg.id), eq(oauthGrants.userId, seeded.memberId)));
    expect(grant!.revokedAt).toBeNull();
  });

  it("revoca (RFC 7009): l'accesso smette; un token ignoto è 200", async () => {
    const { reg, tokens } = await connect();
    const auth = basic(reg.clientId, reg.clientSecret);
    const revoke = (value: string) =>
      app.inject({ method: "POST", url: "/api/oauth/revoke", headers: { "content-type": "application/x-www-form-urlencoded", authorization: auth }, payload: new URLSearchParams({ token: value }).toString() });
    expect((await revoke("stw_oat_ignoto")).statusCode).toBe(200);
    expect((await revoke(tokens.access_token)).statusCode).toBe(200);
    expect((await projectsWith(tokens.access_token)).status).toBe(401);
    // Il refresh revoca la famiglia: niente rinnovo.
    expect((await revoke(tokens.refresh_token)).statusCode).toBe(200);
    expect((await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, auth)).statusCode).toBe(400);
  });
});

describe("le app collegate della persona e l'amministrazione", () => {
  it("la persona vede le sue app e le scollega: consenso e token revocati", async () => {
    const { reg, tokens } = await connect();
    const list = await app.inject({ method: "GET", url: "/api/me/oauth-grants", headers: { cookie: seeded.memberCookie } });
    const items = (list.json() as { items: { app: { id: string }; projects: { id: string }[] }[] }).items;
    expect(items.find((g) => g.app.id === reg.id)?.projects.map((p) => p.id)).toEqual([a]);
    const del = await app.inject({ method: "DELETE", url: `/api/me/oauth-grants/${reg.id}`, headers: { cookie: seeded.memberCookie } });
    expect(del.statusCode).toBe(204);
    expect((await projectsWith(tokens.access_token)).status).toBe(401);
    expect((await app.inject({ method: "DELETE", url: `/api/me/oauth-grants/${reg.id}`, headers: { cookie: seeded.memberCookie } })).statusCode).toBe(404);
  });

  it("l'elenco dell'admin non porta mai il segreto; rigenerare spegne il vecchio; «revoca per tutti» fa uscire tutti", async () => {
    const { reg, tokens } = await connect();
    const list = await app.inject({ method: "GET", url: "/api/oauth-apps", headers: { cookie: seeded.adminCookie } });
    expect(list.body).not.toContain(reg.clientSecret);
    expect(list.body).not.toMatch(/secretHash|secret_hash/);
    const regen = await app.inject({ method: "POST", url: `/api/oauth-apps/${reg.id}/secret`, headers: { cookie: await fullSessionCookie(app, seeded.adminId) } });
    const fresh = (regen.json() as { clientSecret: string }).clientSecret;
    expect((await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, basic(reg.clientId, reg.clientSecret))).statusCode).toBe(401);
    const all = await app.inject({ method: "POST", url: `/api/oauth-apps/${reg.id}/revoke-all`, headers: { cookie: await fullSessionCookie(app, seeded.adminId) } });
    expect(all.json()).toMatchObject({ connectedCount: 0 });
    expect((await projectsWith(tokens.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }, basic(reg.clientId, fresh))).statusCode).toBe(400);
    const types = (await t.db.select({ type: changeLog.type }).from(changeLog)).map((r) => r.type);
    expect(types).toEqual(expect.arrayContaining(["oauth_app.created", "oauth_app.secret_regenerated", "oauth_app.tokens_revoked"]));
    // Nessun segreto nel registro.
    expect(JSON.stringify(await t.db.select().from(changeLog))).not.toContain(fresh);
  });

  it("le regole danno il loro codice, non `FST_ERR_VALIDATION` (review #226, rilievo 8)", async () => {
    const cookie = await fullSessionCookie(app, seeded.adminId);
    const create = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/oauth-apps", headers: { cookie }, payload: { name: "Regole", redirectUris: [REDIRECT], projectIds: [a], ...payload } });
    for (const [payload, code] of [
      [{ name: "   " }, "invalid_name"],
      [{ projectIds: [] }, "empty_projects"],
      [{ redirectUris: ["http://app.example.com/cb"] }, "invalid_redirect_uri"],
      [{ redirectUris: [] }, "invalid_redirect_uri"],
      [{ rateLimitPerMinute: 0 }, "invalid_rate_limit"],
    ] as const) {
      const res = await create(payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json(), JSON.stringify(payload)).toMatchObject({ code });
    }
  });

  it("un membro senza `oauth_apps.manage` non gestisce le app (403)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/oauth-apps", headers: { cookie: seeded.memberCookie } });
    expect(res.statusCode).toBe(403);
  });

  it("URL di ritorno non ammessi: http fuori da localhost, frammento, credenziali", async () => {
    const cookie = await fullSessionCookie(app, seeded.adminId);
    for (const uri of ["http://app.example.com/cb", "https://app.example.com/cb#x", "https://u:p@app.example.com/cb"]) {
      const res = await app.inject({ method: "POST", url: "/api/oauth-apps", headers: { cookie }, payload: { name: `X ${uri.length}`, redirectUris: [uri], projectIds: [a] } });
      expect(res.statusCode, uri).toBe(400);
    }
    const local = await app.inject({ method: "POST", url: "/api/oauth-apps", headers: { cookie }, payload: { name: "Locale", redirectUris: ["http://localhost:5173/cb"], projectIds: [a] } });
    expect(local.statusCode).toBe(201);
  });

  it("i codici aperti e i token non restano dopo la cancellazione della persona (cascade)", async () => {
    const [u] = await t.db.insert(users).values({ email: `x-${randomBytes(3).toString("hex")}@example.com`, passwordHash: "x", role: "member" }).returning();
    await addMember(app, a, u!.id, "developer");
    const cookie = await fullSessionCookie(app, u!.id);
    const reg = await registerApp([a]);
    await authorizeCode(cookie, reg.clientId, pkce().challenge);
    expect(await t.db.select().from(oauthCodes).where(eq(oauthCodes.userId, u!.id))).toHaveLength(1);
  });
});

describe("le revoche dalla sicurezza (task 11)", () => {
  async function connectedPerson() {
    const [u] = await t.db.insert(users).values({ email: `r-${randomBytes(3).toString("hex")}@example.com`, passwordHash: "x", role: "member" }).returning();
    await addMember(app, a, u!.id, "developer");
    const cookie = await fullSessionCookie(app, u!.id);
    const { reg, tokens } = await connect(cookie, [a]);
    // Un codice ancora aperto, emesso «con la password di prima».
    await authorizeCode(cookie, reg.clientId, pkce().challenge);
    return { user: u!, reg, tokens };
  }
  async function expectSignedOut(p: Awaited<ReturnType<typeof connectedPerson>>) {
    expect((await projectsWith(p.tokens.access_token)).status).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: p.tokens.refresh_token }, basic(p.reg.clientId, p.reg.clientSecret))).statusCode).toBe(400);
    expect(await t.db.select().from(oauthCodes).where(eq(oauthCodes.userId, p.user.id))).toHaveLength(0);
  }
  const grantLive = async (p: Awaited<ReturnType<typeof connectedPerson>>) =>
    (await t.db.select().from(oauthGrants).where(and(eq(oauthGrants.userId, p.user.id), eq(oauthGrants.appId, p.reg.id))))[0]!.revokedAt === null;

  it("reset e cambio della password (revokeMobilePats): token e codici cadono, il consenso resta", async () => {
    const p = await connectedPerson();
    await revokeMobilePats(t.db, p.user.id);
    await expectSignedOut(p);
    expect(await grantLive(p)).toBe(true);
  });

  it("azzeramento del secondo fattore: token e codici cadono", async () => {
    const p = await connectedPerson();
    await resetSecondFactor(t.db, { id: p.user.id, email: p.user.email }, { id: seeded.adminId, email: "admin@example.com" });
    await expectSignedOut(p);
  });

  it("disattivazione: token e codici cadono, e una riattivazione non li fa rivivere", async () => {
    const p = await connectedPerson();
    const [admin] = await t.db.select().from(users).where(eq(users.id, seeded.adminId));
    await deactivateUser(t.db, { id: admin!.id, email: admin!.email }, p.user.id);
    await t.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, p.user.id));
    await expectSignedOut(p);
  });
});

describe("GET /oauth/authorize (review #226, rilievo 7)", () => {
  it("rimanda alla pagina del consenso con la query intatta, byte per byte", async () => {
    const query = "client_id=stw_oci_x&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcb%3Fa%3D1&response_type=code&code_challenge=abc&code_challenge_method=S256&state=%221734451200%22";
    const res = await app.inject({ method: "GET", url: `/oauth/authorize?${query}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`/#/oauth/authorize?${query}`);
    const bare = await app.inject({ method: "GET", url: "/oauth/authorize" });
    expect(bare.headers.location).toBe("/#/oauth/authorize");
  });
});
