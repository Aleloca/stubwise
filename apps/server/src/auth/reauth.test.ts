import { createHmac, generateKeyPairSync, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { eq, sql } from "drizzle-orm";
import { generateSync } from "otplib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { personalAccessTokens, projects, roles, sessions, userPasskeys, users } from "@stubwise/db";
import type { TestDb } from "@stubwise/db/testing";
import { startTestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import {
  addMember,
  createUserWithPat,
  fullSessionCookie,
  presetRoleId,
  seedUsers,
  sessionCookie,
} from "../test/fixtures.js";
import { SoftAuthenticator } from "../test/webauthn.js";
import { REAUTH_WINDOW_MS } from "./access.js";
import { hashPassword } from "./password.js";
import { regenerateBackupCodes } from "./second-factor/backup-codes.js";
import { passkeyRp } from "./second-factor/passkeys.js";
import { listSecurityEvents } from "./second-factor/security-events.js";
import { confirmTotp, startTotpEnrollment, TOTP_PERIOD } from "./second-factor/totp.js";
import { createSession } from "./session.js";

/**
 * Riconferma recente (`config.reauth`, design «Riconferma recente»): per ogni
 * rotta sensibile, scaduta → 403 `reauth_required` senza effetti, fresca →
 * il gate passa, via PAT → 403 `session_required`. Poi le rotte di
 * `/api/me/security` che la soddisfano, e la sessione di prima del rilascio
 * (Review Focus 2).
 */

const SESSION_SECRET = "segreto-di-test-lungo-almeno-32-caratteri!!";
const ENCRYPTION_KEY = randomBytes(32);
const PASSWORD = "password-sicura";
const PUBLIC_URL = "https://stubwise.example.com";
const RP = passkeyRp(PUBLIC_URL);

let testDb: TestDb;
let app: FastifyInstance;
let adminId: string;
let memberId: string;
let projectId: string;
/** Ruolo di progetto creato per i test di modifica/duplicazione. */
let customRoleId: string;
/** Ruolo da eliminare con la sessione fresca. */
let disposableRoleId: string;
let userPresetId: string;
let legacyMemberPresetId: string;
let pat: { authorization: string };
/** Passkey dell'admin, da togliere con la sessione fresca. */
let adminPasskeyId: string;

beforeAll(async () => {
  testDb = await startTestDb();
  app = buildApp({
    db: testDb.db,
    sessionSecret: SESSION_SECRET,
    encryptionKey: ENCRYPTION_KEY.toString("base64"),
    authRateLimit: { max: 1000, timeWindow: "1 minute" },
    publicUrl: PUBLIC_URL,
  });
  ({ adminId, memberId } = await seedUsers(app));
  const [project] = await testDb.db
    .insert(projects)
    .values({ name: "Riconferma", slug: "riconferma", ingestionKey: "riconferma-key" })
    .returning({ id: projects.id });
  projectId = project!.id;
  await addMember(app, projectId, memberId);
  const [custom, disposable] = await testDb.db
    .insert(roles)
    .values([
      { name: "Revisore", scope: "project", permissions: [] },
      { name: "Usa e getta", scope: "project", permissions: [] },
    ])
    .returning({ id: roles.id });
  customRoleId = custom!.id;
  disposableRoleId = disposable!.id;
  userPresetId = await presetRoleId(app, "user");
  legacyMemberPresetId = await presetRoleId(app, "legacy_member");
  pat = (await createUserWithPat(app, "pat-reauth@example.com")).headers;
  const [passkey] = await testDb.db
    .insert(userPasskeys)
    .values({ userId: adminId, credentialId: "admin-cred", publicKey: "pk", name: "Admin" })
    .returning({ id: userPasskeys.id });
  adminPasskeyId = passkey!.id;
}, 120_000);

afterAll(async () => {
  await app.close();
  await testDb.stop();
});

/** Cookie firmato di una sessione completa creata a mano. */
async function cookieFor(sessionId: string): Promise<string> {
  await app.ready();
  return `stubwise_session=${encodeURIComponent(app.signCookie(sessionId))}`;
}

/** Sessione completa con l'ultimo secondo fattore `ageMs` fa (o mai: `null`). */
async function sessionAged(userId: string, ageMs: number | null): Promise<string> {
  const session = await createSession(app.db, userId, {
    stage: "full",
    secondFactorAt: ageMs === null ? null : new Date(Date.now() - ageMs),
  });
  return cookieFor(session.id);
}

/**
 * Impronta delle tabelle che le rotte sensibili toccano: «nessun effetto».
 * Dei token si guarda l'insieme degli id (crearne uno è l'effetto), non
 * `last_used_at`, che l'autenticazione via PAT aggiorna da sé; delle sessioni
 * pure (chiuderle è l'effetto del reset del secondo fattore).
 */
async function fingerprint(): Promise<string> {
  const sources = [
    sql`select t::text as r from users t`,
    sql`select t::text as r from roles t`,
    sql`select t::text as r from project_members t`,
    sql`select t::text as r from git_identities t`,
    sql`select t::text as r from password_reset_tokens t`,
    sql`select t::text as r from invites t`,
    sql`select id::text as r from personal_access_tokens`,
    sql`select t::text as r from user_totp t`,
    sql`select t::text as r from user_passkeys t`,
    sql`select t::text as r from user_backup_codes t`,
    sql`select t::text as r from security_events t`,
    sql`select id::text as r from notifications`,
    sql`select id as r from sessions`,
    sql`select t::text as r from vault_settings t`,
    sql`select t::text as r from vault_person_keys t`,
    sql`select t::text as r from vault_person_key_seals t`,
    sql`select t::text as r from credential_key_copies t`,
    sql`select t::text as r from vault_recovery_challenges t`,
  ];
  const parts: string[] = [];
  for (const source of sources) {
    const [row] = await testDb.db.execute<{ h: string }>(
      sql`select coalesce(md5(string_agg(s.r, ',' order by s.r)), '') as h from (${source}) s`,
    );
    parts.push(row!.h);
  }
  return parts.join("|");
}

interface SensitiveRoute {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  url: () => string;
  payload?: () => Record<string, unknown>;
}

/** OGNI rotta con `reauth: true`, con un corpo valido (la validazione viene prima del gate). */
const ROUTES: [string, SensitiveRoute][] = [
  ["POST /api/pats", { method: "POST", url: () => "/api/pats", payload: () => ({ name: "cli" }) }],
  // API pubbliche: le rotte che consegnano un segreto (chiave API, segreto di un webhook di una chiave).
  [
    "POST /api/api-keys",
    { method: "POST", url: () => "/api/api-keys", payload: () => ({ name: "Chiave", allProjects: true, projectRoleId: "7f1c2a1e-0000-4000-8000-00000000aaaa" }) },
  ],
  ["POST /api/api-keys/:id/regenerate", { method: "POST", url: () => "/api/api-keys/7f1c2a1e-0000-4000-8000-00000000bbbb/regenerate" }],
  [
    "POST /api/api-keys/:keyId/webhooks",
    { method: "POST", url: () => "/api/api-keys/7f1c2a1e-0000-4000-8000-00000000bbbb/webhooks", payload: () => ({ name: "Hook", url: "https://hooks.example.com/in", events: ["task.created"] }) },
  ],
  ["POST /api/api-keys/:keyId/webhooks/:webhookId/secret", { method: "POST", url: () => "/api/api-keys/7f1c2a1e-0000-4000-8000-00000000bbbb/webhooks/7f1c2a1e-0000-4000-8000-00000000cccc/secret" }],
  [
    "POST /api/auth/invites",
    {
      method: "POST",
      url: () => "/api/auth/invites",
      // Un invito porta un ruolo d'istanza e dei progetti: chi lo crea si riconferma.
      payload: () => ({ email: `invitato-${randomBytes(4).toString("hex")}@example.com` }),
    },
  ],
  [
    "POST /api/auth/me/password",
    {
      method: "POST",
      url: () => "/api/auth/me/password",
      // Password attuale sbagliata: fresca → 400 di dominio, senza chiudere
      // le altre sessioni del test.
      payload: () => ({ currentPassword: "non-questa", newPassword: "nuova-password-sicura" }),
    },
  ],
  [
    "PATCH /api/users/:id/instance-role",
    {
      method: "PATCH",
      url: () => `/api/users/${memberId}/instance-role`,
      payload: () => ({ roleId: userPresetId }),
    },
  ],
  [
    "POST /api/users/:id/password-reset",
    { method: "POST", url: () => `/api/users/${memberId}/password-reset` },
  ],
  [
    "POST /api/users/:id/git-identities",
    {
      method: "POST",
      url: () => `/api/users/${memberId}/git-identities`,
      payload: () => ({ email: "member@git.example.com" }),
    },
  ],
  [
    "DELETE /api/users/:id/git-identities/:email",
    {
      method: "DELETE",
      url: () =>
        `/api/users/${memberId}/git-identities/${encodeURIComponent("member@git.example.com")}`,
    },
  ],
  [
    "POST /api/roles",
    {
      method: "POST",
      url: () => "/api/roles",
      payload: () => ({ name: "Nuovo", scope: "project", permissions: [] }),
    },
  ],
  [
    "POST /api/roles/:id/duplicate",
    {
      method: "POST",
      url: () => `/api/roles/${customRoleId}/duplicate`,
      payload: () => ({ name: "Copia" }),
    },
  ],
  [
    "PATCH /api/roles/:id",
    {
      method: "PATCH",
      url: () => `/api/roles/${customRoleId}`,
      payload: () => ({ name: "Revisore 2" }),
    },
  ],
  ["DELETE /api/roles/:id", { method: "DELETE", url: () => `/api/roles/${disposableRoleId}` }],
  [
    "PUT /api/projects/:projectId/members/:userId",
    {
      method: "PUT",
      url: () => `/api/projects/${projectId}/members/${memberId}`,
      payload: () => ({ roleId: legacyMemberPresetId }),
    },
  ],
  [
    "DELETE /api/projects/:projectId/members/:userId",
    { method: "DELETE", url: () => `/api/projects/${projectId}/members/${memberId}` },
  ],
  [
    // Area 6, F2: confermare aggiungendo Contributor al progetto.
    "POST /api/me/mail/proposals/:id/confirm-with-members",
    {
      method: "POST",
      url: () => "/api/me/mail/proposals/7f1c2a1e-0000-4000-8000-0000000000c3/confirm-with-members",
      payload: () => ({ addOutsiders: [memberId] }),
    },
  ],
  [
    "DELETE /api/users/:id/second-factor",
    { method: "DELETE", url: () => `/api/users/${memberId}/second-factor` },
  ],
  [
    "POST /api/me/security/backup-codes",
    { method: "POST", url: () => "/api/me/security/backup-codes" },
  ],
  [
    "POST /api/me/security/passkeys/options",
    { method: "POST", url: () => "/api/me/security/passkeys/options" },
  ],
  [
    "POST /api/me/security/passkeys",
    {
      method: "POST",
      url: () => "/api/me/security/passkeys",
      // Nessuna challenge in sessione: fresca → 400 di dominio, nessuna passkey.
      payload: () => ({
        name: "Portatile",
        response: {
          id: "cred",
          rawId: "cred",
          type: "public-key",
          response: { clientDataJSON: "e30", attestationObject: "oA" },
        },
      }),
    },
  ],
  // Cassaforte: in quest'ordine, perché con la sessione fresca l'attivazione
  // viene prima della chiave (e la passkey dell'admin c'è ancora).
  [
    "POST /api/vault/activate",
    {
      method: "POST",
      url: () => "/api/vault/activate",
      payload: () => ({ recoveryPublicKey: publicJwk() }),
    },
  ],
  [
    "POST /api/vault/keys",
    {
      method: "POST",
      url: () => "/api/vault/keys",
      payload: () => ({
        publicKey: publicJwk(),
        seals: [{ passkeyId: adminPasskeyId, sealedPrivateKey: '{"v":1}' }],
        device: "Test",
      }),
    },
  ],
  [
    "POST /api/vault/keys/:id/seals",
    {
      method: "POST",
      // Nessuna chiave con questo id: fresca → 404 di dominio.
      url: () => `/api/vault/keys/${randomUUID()}/seals`,
      payload: () => ({ passkeyId: adminPasskeyId, sealedPrivateKey: '{"v":1}' }),
    },
  ],
  [
    "POST /api/vault/recovery-key",
    {
      method: "POST",
      url: () => "/api/vault/recovery-key",
      // Nessuna sfida con questo id: fresca → 403 vault_proof_invalid.
      payload: () => ({
        recoveryPublicKey: publicJwk(),
        copies: [],
        actorProof: { challengeId: randomUUID(), proof: "AAAA" },
      }),
    },
  ],
  // Recupero col kit (Task 7): la sfida, poi elenco e conferma con la prova.
  ["POST /api/vault/recovery/challenge", { method: "POST", url: () => "/api/vault/recovery/challenge" }],
  [
    "POST /api/vault/recovery/pending",
    {
      method: "POST",
      url: () => "/api/vault/recovery/pending",
      // Nessuna sfida con questo id: fresca → 403 recovery_proof_invalid.
      payload: () => ({ challengeId: randomUUID(), proof: "AAAA" }),
    },
  ],
  [
    "POST /api/vault/recovery/confirm/:personKeyId",
    {
      method: "POST",
      url: () => `/api/vault/recovery/confirm/${randomUUID()}`,
      payload: () => ({ challengeId: randomUUID(), proof: "AAAA", copies: [] }),
    },
  ],
  [
    "DELETE /api/me/security/passkeys/:id",
    { method: "DELETE", url: () => `/api/me/security/passkeys/${adminPasskeyId}` },
  ],
];

/** Una chiave pubblica P-256 come la esporta `@stubwise/vault-crypto`. */
function publicJwk(): string {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
}

function call(route: SensitiveRoute, headers: Record<string, string>) {
  const payload = route.payload?.();
  return app.inject({
    method: route.method,
    url: route.url(),
    headers,
    ...(payload !== undefined ? { payload } : {}),
  });
}

/**
 * Le rotte `config.reauth: "vault"` (I-3): da una sessione del browser vogliono
 * uno SBLOCCO della cassaforte recente, e senza rispondono il loro codice.
 */
const VAULT_UNLOCK_ROUTES = new Set([
  "POST /api/vault/keys",
  "POST /api/vault/keys/:id/seals",
  "POST /api/vault/recovery-key",
]);
const refusalFor = (name: string) => (VAULT_UNLOCK_ROUTES.has(name) ? "vault_unlock_required" : "reauth_required");

/** Una sessione con lo sblocco della cassaforte fatto `ageMs` fa (e il secondo fattore come `sessionAged`). */
async function sessionUnlocked(userId: string, ageMs: number): Promise<string> {
  const session = await createSession(app.db, userId, { stage: "full", secondFactorAt: new Date(Date.now() - ageMs) });
  await testDb.db.update(sessions).set({ vaultUnlockedAt: new Date(Date.now() - ageMs) }).where(eq(sessions.id, session.id));
  return cookieFor(session.id);
}

describe("rotte sensibili: il gate della riconferma", () => {
  it.each(ROUTES)("%s — scaduta → 403 (reauth_required o vault_unlock_required), e nessun effetto", async (name, route) => {
    const cookie = VAULT_UNLOCK_ROUTES.has(name)
      ? await sessionUnlocked(adminId, REAUTH_WINDOW_MS + 60_000)
      : await sessionAged(adminId, REAUTH_WINDOW_MS + 60_000);
    const before = await fingerprint();
    const res = await call(route, { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: refusalFor(name) });
    expect(await fingerprint()).toBe(before);
  });

  it.each(ROUTES)(
    "%s — mai riconfermata in questa sessione → 403 (reauth_required o vault_unlock_required)",
    async (name, route) => {
      const cookie = await sessionAged(adminId, null);
      const res = await call(route, { cookie });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: refusalFor(name) });
    },
  );

  it.each(ROUTES)("%s — via PAT → 403 session_required", async (_name, route) => {
    const before = await fingerprint();
    const res = await call(route, pat);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "session_required" });
    expect(await fingerprint()).toBe(before);
  });

  it.each(ROUTES)("%s — fresca → passa il gate", async (name, route) => {
    // Le rotte dello sblocco vogliono lo sblocco fresco; le altre la riconferma.
    const cookie = VAULT_UNLOCK_ROUTES.has(name)
      ? await sessionUnlocked(adminId, REAUTH_WINDOW_MS - 60_000)
      : await sessionAged(adminId, REAUTH_WINDOW_MS - 60_000);
    const res = await call(route, { cookie });
    expect(res.statusCode, res.body).toBeLessThan(500);
    const code = res.body ? (res.json() as { code?: string }).code : undefined;
    expect(code).not.toBe("reauth_required");
    expect(code).not.toBe("vault_unlock_required");
    expect(code).not.toBe("session_required");
    expect(code).not.toBe("second_factor_setup_required");
  });
});

// --- /api/me/security ---------------------------------------------------

async function createUser(): Promise<{ id: string; email: string }> {
  const email = `rc-${randomBytes(4).toString("hex")}@example.com`;
  const [row] = await testDb.db
    .insert(users)
    .values({ email, passwordHash: await hashPassword(PASSWORD), role: "member" })
    .returning({ id: users.id });
  return { id: row!.id, email };
}

/** Codice TOTP di `secret` al passo `offset` rispetto a quello corrente. */
function codeAt(secret: string, offset = 0): string {
  const step = Math.floor(Date.now() / 1000 / TOTP_PERIOD) + offset;
  return generateSync({ secret, epoch: step * TOTP_PERIOD });
}

/**
 * Utente con l'app configurata nel passato: il passo corrente resta libero
 * per il prossimo codice (anti-replay).
 */
async function createUserWithTotp() {
  const user = await createUser();
  const { secret } = await startTotpEnrollment(testDb.db, ENCRYPTION_KEY, user);
  const past = Date.now() - 5 * 60_000;
  const ok = await confirmTotp(
    testDb.db,
    ENCRYPTION_KEY,
    user.id,
    generateSync({ secret, epoch: Math.floor(past / 1000) }),
    past,
  );
  if (!ok) throw new Error("conferma TOTP di preparazione fallita");
  await regenerateBackupCodes(testDb.db, ENCRYPTION_KEY, user.id);
  return { ...user, secret };
}

function post(url: string, headers: Record<string, string>, payload?: unknown) {
  return app.inject({
    method: "POST",
    url,
    headers,
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
}

async function secondFactorAtOf(cookie: string): Promise<Date | null> {
  const signed = decodeURIComponent(cookie.slice("stubwise_session=".length));
  const sessionId = app.unsignCookie(signed).value!;
  const [row] = await testDb.db
    .select({ at: sessions.secondFactorAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row!.at;
}

describe("POST /api/me/security/reauth", () => {
  it("codice giusto da una sessione scaduta → 204, e l'azione sensibile passa", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionAged(user.id, REAUTH_WINDOW_MS + 60_000);
    expect((await post("/api/pats", { cookie }, { name: "x" })).json()).toMatchObject({
      code: "reauth_required",
    });

    const res = await post("/api/me/security/reauth", { cookie }, { code: codeAt(user.secret) });
    expect(res.statusCode).toBe(204);
    const at = await secondFactorAtOf(cookie);
    expect(Date.now() - at!.getTime()).toBeLessThan(60_000);
    expect((await post("/api/pats", { cookie }, { name: "x" })).statusCode).toBe(201);
  });

  it("un codice usato al login non vale per la riconferma nello stesso passo (anti-replay)", async () => {
    const user = await createUserWithTotp();
    const login = await post("/api/auth/login", {}, { email: user.email, password: PASSWORD });
    const cookie = sessionCookie(login);
    const code = codeAt(user.secret);
    const verify = await post("/api/auth/second-factor/verify", { cookie }, { code });
    expect(verify.statusCode).toBe(200);

    const res = await post("/api/me/security/reauth", { cookie }, { code });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "invalid_second_factor" });
  });

  it("codici sbagliati: contano nel tetto e il blocco ferma la riconferma, ma la sessione resta valida", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionAged(user.id, REAUTH_WINDOW_MS + 60_000);
    for (let i = 1; i <= 4; i++) {
      const res = await post("/api/me/security/reauth", { cookie }, { code: "000000" });
      expect(res.statusCode, `tentativo ${i}`).toBe(401);
    }
    const fifth = await post("/api/me/security/reauth", { cookie }, { code: "000000" });
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json()).toMatchObject({ code: "second_factor_locked" });

    const right = await post("/api/me/security/reauth", { cookie }, { code: codeAt(user.secret) });
    expect(right.statusCode).toBe(423);
    expect(await secondFactorAtOf(cookie)).not.toBeNull();
    expect(Date.now() - (await secondFactorAtOf(cookie))!.getTime()).toBeGreaterThan(
      REAUTH_WINDOW_MS,
    );
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
  });

  it("via PAT → 403 session_required", async () => {
    const res = await post("/api/me/security/reauth", pat, { code: "123456" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "session_required" });
  });

  it("senza un'app configurata → 403 second_factor_setup_required, nessun tentativo contato", async () => {
    const user = await createUser();
    const cookie = await sessionAged(user.id, null);
    const res = await post("/api/me/security/reauth", { cookie }, { code: "123456" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "second_factor_setup_required" });
    const [row] = await testDb.db
      .select({ failures: users.secondFactorFailures })
      .from(users)
      .where(eq(users.id, user.id));
    expect(row!.failures).toBe(0);
  });
});

describe("riconferma con passkey", () => {
  it("options + verify da una sessione scaduta → 204, e l'azione sensibile passa", async () => {
    const user = await createUserWithTotp();
    const authenticator = new SoftAuthenticator(RP);
    await testDb.db.insert(userPasskeys).values({
      userId: user.id,
      credentialId: authenticator.credentialId,
      publicKey: authenticator.publicKey,
      name: "Portatile",
    });
    const cookie = await sessionAged(user.id, REAUTH_WINDOW_MS + 60_000);

    const options = await post("/api/me/security/reauth/passkey/options", { cookie });
    expect(options.statusCode).toBe(200);
    const res = await post(
      "/api/me/security/reauth/passkey/verify",
      { cookie },
      { response: authenticator.assert(options.json() as { challenge: string }) },
    );
    expect(res.statusCode).toBe(204);
    expect((await post("/api/pats", { cookie }, { name: "x" })).statusCode).toBe(201);
  });

  it("I-3 (cassaforte nel browser): un login fresco SENZA sblocco → 403 vault_unlock_required su keys e seals; il recupero col kit passa con la riconferma normale", async () => {
    const user = await createUserWithTotp();
    // Secondo fattore appena fatto (il login), nessuno sblocco della cassaforte.
    const cookie = await sessionAged(user.id, 0);
    const before = await fingerprint();
    const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
    const keys = await post(
      "/api/vault/keys",
      { cookie },
      {
        publicKey: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }),
        seals: [{ passkeyId: randomUUID(), sealedPrivateKey: JSON.stringify({ v: 1, data: randomBytes(16).toString("base64url") }) }],
        device: "Safari su macOS",
      },
    );
    expect([keys.statusCode, keys.json().code]).toEqual([403, "vault_unlock_required"]);
    const seals = await post(`/api/vault/keys/${randomUUID()}/seals`, { cookie }, { passkeyId: randomUUID(), sealedPrivateKey: "{}" });
    expect([seals.statusCode, seals.json().code]).toEqual([403, "vault_unlock_required"]);
    expect(await fingerprint()).toBe(before);
    // Il recupero col kit (un admin, magari senza chiave né passkey): basta la riconferma normale.
    const admin = await sessionAged(adminId, 0);
    const challenge = await post("/api/vault/recovery/challenge", { cookie: admin }, {});
    expect(challenge.json()?.code).not.toBe("vault_unlock_required");
    expect(challenge.json()?.code).not.toBe("reauth_required");
    // Le altre riconferme, il login fresco le apre come sempre.
    expect((await post("/api/pats", { cookie }, { name: "x" })).statusCode).toBe(201);
  });

  it("m-3: chiudere la cassaforte (`POST /api/vault/lock`) azzera lo sblocco della SOLA sessione che chiude", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionUnlocked(user.id, 0);
    const other = await sessionUnlocked(user.id, 0);
    const seals = (c: string) => post(`/api/vault/keys/${randomUUID()}/seals`, { cookie: c }, { passkeyId: randomUUID(), sealedPrivateKey: "{}" });
    expect((await seals(cookie)).json().code).not.toBe("vault_unlock_required");
    const locked = await post("/api/vault/lock", { cookie }, {});
    expect(locked.statusCode).toBe(204);
    expect([(await seals(cookie)).statusCode, (await seals(cookie)).json().code]).toEqual([403, "vault_unlock_required"]);
    expect((await seals(other)).json().code).not.toBe("vault_unlock_required");
    // Chiudere di nuovo, o senza averla aperta, non è un errore.
    expect((await post("/api/vault/lock", { cookie }, {})).statusCode).toBe(204);
  });

  it("m-2: togliere un Mac (il proprio, o d'altri da un full admin) vuole la riconferma NORMALE, non lo sblocco: è un passo della procedura d'incidente", async () => {
    // Un login fresco, nessuno sblocco: si arriva al 404 di dominio (nessun sigillo con quell'id), non a 403.
    const cookie = await sessionAged(adminId, 0);
    const own = await app.inject({ method: "DELETE", url: `/api/vault/device-seals/${randomUUID()}`, headers: { cookie } });
    expect(own.statusCode).toBe(404);
    const other = await app.inject({
      method: "DELETE",
      url: `/api/vault/users/${randomUUID()}/device-seals/${randomUUID()}`,
      headers: { cookie },
    });
    expect(other.statusCode).toBe(404);
    // Senza un secondo fattore recente, invece, la riconferma normale.
    const stale = await sessionAged(adminId, 11 * 60_000);
    const late = await app.inject({ method: "DELETE", url: `/api/vault/device-seals/${randomUUID()}`, headers: { cookie: stale } });
    expect([late.statusCode, late.json().code]).toEqual([403, "reauth_required"]);
  });

  it("I6 (indurimento): lo sblocco della cassaforte (purpose vault) NON apre le altre riconferme, solo le rotte della cassaforte", async () => {
    const user = await createUserWithTotp();
    const authenticator = new SoftAuthenticator(RP);
    const [passkey] = await testDb.db.insert(userPasskeys).values({ userId: user.id, credentialId: authenticator.credentialId, publicKey: authenticator.publicKey, name: "Portatile" }).returning();
    const cookie = await sessionAged(user.id, REAUTH_WINDOW_MS + 60_000);
    const options = await post("/api/me/security/reauth/passkey/options", { cookie }, { purpose: "vault" });
    expect(options.statusCode).toBe(200);
    const res = await post("/api/me/security/reauth/passkey/verify", { cookie }, { response: authenticator.assert(options.json() as { challenge: string }) });
    expect(res.statusCode).toBe(204);
    // Una riconferma qualunque (creare un PAT) resta chiusa…
    const pats = await post("/api/pats", { cookie }, { name: "x" });
    expect(pats.statusCode).toBe(403);
    expect(pats.json()).toMatchObject({ code: "reauth_required" });
    // …mentre una rotta della cassaforte che la chiede passa il gate (qui risponde altro, non reauth_required).
    const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
    const vault = await post(
      "/api/vault/keys",
      { cookie },
      {
        publicKey: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }),
        seals: [{ passkeyId: passkey!.id, sealedPrivateKey: JSON.stringify({ v: 1, iv: randomBytes(12).toString("base64url"), ct: randomBytes(32).toString("base64url"), tag: "x" }) }],
        device: "Safari su macOS",
      },
    );
    // Il gate della riconferma lascia passare: la risposta è della rotta (la chiave, o
    // vault_not_active se la cassaforte non è attiva), mai un 403 di riconferma.
    expect(vault.statusCode, vault.body).not.toBe(403);
  });

  it("senza passkey → 409 no_passkeys; via PAT → 403 session_required", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionAged(user.id, null);
    const res = await post("/api/me/security/reauth/passkey/options", { cookie });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "no_passkeys" });
    const viaPat = await post("/api/me/security/reauth/passkey/options", pat);
    expect(viaPat.json()).toMatchObject({ code: "session_required" });
  });
});

describe("M5 (indurimento): una scrittura col cookie da un'altra origine", () => {
  it("cookie + cross-site o same-site → 403 cross_origin_request, nessun effetto; same-origin passa; il PAT e le letture non sono toccati", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionAged(user.id, 0);
    const before = (await testDb.db.select().from(personalAccessTokens)).length;
    for (const site of ["cross-site", "same-site"]) {
      const res = await post("/api/pats", { cookie, "sec-fetch-site": site }, { name: "csrf" });
      expect([res.statusCode, res.json().code]).toEqual([403, "cross_origin_request"]);
    }
    const foreignOrigin = await post("/api/pats", { cookie, origin: "https://evil.example.com" }, { name: "csrf" });
    expect([foreignOrigin.statusCode, foreignOrigin.json().code]).toEqual([403, "cross_origin_request"]);
    expect((await testDb.db.select().from(personalAccessTokens)).length).toBe(before);
    expect((await post("/api/pats", { cookie, "sec-fetch-site": "same-origin" }, { name: "ok" })).statusCode).toBe(201);
    // Il PAT non porta cookie: un client che lo usa non è un browser ingannato.
    const viaPat = await post("/api/me/security/reauth", { ...pat, "sec-fetch-site": "cross-site" }, { code: "123456" });
    expect(viaPat.json().code).not.toBe("cross_origin_request");
    const read = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie, "sec-fetch-site": "cross-site" } });
    expect(read.statusCode).toBe(200);
  });
});

describe("sessionTag di GET /api/auth/me (cassaforte nel browser, I-3)", () => {
  it("è opaco, stabile nella sessione, diverso fra due sessioni della stessa persona; un PAT non ne ha", async () => {
    const user = await createUserWithTotp();
    const me = async (headers: Record<string, string>) => (await app.inject({ method: "GET", url: "/api/auth/me", headers })).json() as { sessionTag?: string | null };
    const first = await sessionAged(user.id, 0);
    const second = await sessionAged(user.id, 0);
    const tag = (await me({ cookie: first })).sessionTag;
    expect(tag).toMatch(/^[\w-]{16,}$/);
    expect((await me({ cookie: first })).sessionTag).toBe(tag);
    expect((await me({ cookie: second })).sessionTag).not.toBe(tag);
    // Mai l'id grezzo della sessione.
    const [row] = await testDb.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, user.id)).limit(1);
    expect(tag).not.toContain(row!.id);
    expect((await me(pat)).sessionTag ?? null).toBeNull();
  });

  it("m-5: l'HMAC usa una SOTTOCHIAVE HKDF dedicata, mai la chiave di cifratura stessa", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionAged(user.id, 0);
    const tag = ((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json() as { sessionTag: string }).sessionTag;
    const [row] = await testDb.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, user.id)).limit(1);
    const key = (app as unknown as { encryptionKey: Buffer }).encryptionKey;
    const message = `stubwise:session-tag:v1:${row!.id}`;
    const subkey = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), "stubwise:session-tag:v1", 32));
    expect(tag).toBe(createHmac("sha256", subkey).update(message).digest("base64url").slice(0, 32));
    expect(tag).not.toBe(createHmac("sha256", key).update(message).digest("base64url").slice(0, 32));
  });
});

describe("sessione di prima del rilascio (Review Focus 2)", () => {
  it("POST /api/pats → 403 second_factor_setup_required; configurazione dalla STESSA sessione; poi 201", async () => {
    const user = await createUser();
    const cookie = await sessionAged(user.id, null);

    const blocked = await post("/api/pats", { cookie }, { name: "x" });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ code: "second_factor_setup_required" });

    const setup = await post("/api/me/security/totp/setup", { cookie });
    expect(setup.statusCode).toBe(200);
    const { secret } = setup.json() as { secret: string };

    const confirm = await post(
      "/api/me/security/totp/setup/confirm",
      { cookie },
      { code: codeAt(secret) },
    );
    expect(confirm.statusCode).toBe(200);
    expect((confirm.json() as { backupCodes: string[] }).backupCodes).toHaveLength(10);
    expect((await listSecurityEvents(testDb.db, user.id)).map((e) => e.kind)).toEqual(["enrolled"]);

    expect((await post("/api/pats", { cookie }, { name: "x" })).statusCode).toBe(201);
  });
});

describe("riconfigura app", () => {
  it("con l'app già configurata, /totp/setup chiede la riconferma recente", async () => {
    const user = await createUserWithTotp();
    const cookie = await sessionAged(user.id, REAUTH_WINDOW_MS + 60_000);
    const res = await post("/api/me/security/totp/setup", { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "reauth_required" });
  });

  it("la vecchia app vale fino alla conferma della nuova, poi solo la nuova; codici invariati", async () => {
    const user = await createUserWithTotp();
    const cookie = await fullSessionCookie(app, user.id);

    const setup = await post("/api/me/security/totp/setup", { cookie });
    expect(setup.statusCode).toBe(200);
    const { secret: newSecret } = setup.json() as { secret: string };

    // Configurazione in corso: la vecchia app riconferma ancora.
    const old = await post("/api/me/security/reauth", { cookie }, { code: codeAt(user.secret) });
    expect(old.statusCode).toBe(204);

    const confirm = await post(
      "/api/me/security/totp/setup/confirm",
      { cookie },
      { code: codeAt(newSecret) },
    );
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json()).toEqual({ backupCodes: null });
    expect((await listSecurityEvents(testDb.db, user.id)).map((e) => e.kind)).toContain(
      "totp_reconfigured",
    );

    const stale = await post(
      "/api/me/security/reauth",
      { cookie },
      { code: codeAt(user.secret, 1) },
    );
    expect(stale.statusCode).toBe(401);
    const fresh = await post("/api/me/security/reauth", { cookie }, { code: codeAt(newSecret, 1) });
    expect(fresh.statusCode).toBe(204);
  });

  it("codice sbagliato alla conferma → 401 invalid_second_factor, l'app resta quella di prima", async () => {
    const user = await createUserWithTotp();
    const cookie = await fullSessionCookie(app, user.id);
    await post("/api/me/security/totp/setup", { cookie });
    const res = await post("/api/me/security/totp/setup/confirm", { cookie }, { code: "000000" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: "invalid_second_factor" });
    const ok = await post("/api/me/security/reauth", { cookie }, { code: codeAt(user.secret) });
    expect(ok.statusCode).toBe(204);
  });
});
