import { randomBytes } from "node:crypto";
import { runOutsideOAuthScope, runWithOAuthScope } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { OAUTH_USER_ROUTES } from "./oauth-routes.js";
import { addMember, createOAuthToken, seedUsers, type SeededUsers } from "../test/fixtures.js";
import {
  assertOAuthScope,
  OAuthScopeLostError,
  projectIdsWithPermission,
  projectPermissionsFor,
  projectPermissionsMap,
  visibleProjectIds,
} from "./access.js";

// «Accedi con Stubwise» (fetta 6, task 5): FAIL-CLOSED. Un utente col token di
// un'app il cui scope NON è nel contesto non ricade mai sui permessi pieni
// della persona: le quattro funzioni di visibilità e permessi lanciano, e la
// richiesta finisce in 500 senza dati.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;

const FNS = ["visibleProjectIds", "projectIdsWithPermission", "projectPermissionsFor", "projectPermissionsMap"] as const;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  // Rotte di PROVA, solo in questo test (prima di ogni `inject`): ognuna chiama una funzione FUORI dallo
  // scope della richiesta (il contesto «perso»), oppure dentro.
  for (const fn of FNS) {
    for (const lost of [true, false]) {
      // Una rotta `user` di prova: la classificazione fail-closed la negherebbe (`oauth-routes.ts`).
      OAUTH_USER_ROUTES[`GET /api/test-oauth-lost/${fn}/${lost ? "lost" : "kept"}`] = { allow: true, why: "rotta di prova" };
      app.get(`/api/test-oauth-lost/${fn}/${lost ? "lost" : "kept"}`, {
          // Pubblica (un'azione MCP senza `api.internal`), o il token si fermerebbe prima, con 403.
          config: { access: { kind: "user" }, mcp: { action: `test.oauth_lost_${fn}`, summary: "Prova.", effect: "read" } },
        }, async (request) => {
        const user = request.user!;
        const call = () => {
          switch (fn) {
            case "visibleProjectIds":
              return visibleProjectIds(app.db, user);
            case "projectIdsWithPermission":
              return projectIdsWithPermission(app.db, user, "tickets.edit");
            case "projectPermissionsFor":
              return projectPermissionsFor(app.db, user, b);
            case "projectPermissionsMap":
              return projectPermissionsMap(app.db, user);
          }
        };
        const result = await (lost ? runOutsideOAuthScope(call) : call());
        return { result: result instanceof Set ? [...result] : result };
      });
    }
  }
  // Dopo le rotte: la prima `inject` chiude la registrazione.
  seeded = await seedUsers(app);
  ({ projectId: a } = await seedRepository(t.db));
  ({ projectId: b } = await seedRepository(t.db));
  await addMember(app, a, seeded.memberId, "developer");
  await addMember(app, b, seeded.memberId, "developer");
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

describe("fail-closed: lo scope perso", () => {
  for (const fn of FNS) {
    it(`${fn}: col token e il contesto perso è 500, senza dati; col contesto c'è solo A`, async () => {
      const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
      const lost = await app.inject({ method: "GET", url: `/api/test-oauth-lost/${fn}/lost`, headers: tok.headers });
      expect(lost.statusCode).toBe(500);
      expect(lost.body).not.toContain(b);
      expect(lost.body).not.toContain(a);
      const kept = await app.inject({ method: "GET", url: `/api/test-oauth-lost/${fn}/kept`, headers: tok.headers });
      expect(kept.statusCode).toBe(200);
      expect(kept.body).not.toContain(b);
      // Col contesto, di B non ci sono permessi.
      if (fn === "projectPermissionsFor") expect((kept.json() as { result: unknown }).result).toBeNull();
    });

    it(`${fn}: senza token, fuori da ogni scope, nulla cambia (la persona vede B)`, async () => {
      const res = await app.inject({ method: "GET", url: `/api/test-oauth-lost/${fn}/lost`, headers: { cookie: seeded.memberCookie } });
      expect(res.statusCode).toBe(200);
      // `projectPermissionsFor` chiede di B: i permessi ci sono; le altre elencano B.
      if (fn === "projectPermissionsFor") expect((res.json() as { result: string[] }).result.length).toBeGreaterThan(0);
      else expect(res.body).toContain(b);
    });
  }

  it("`assertOAuthScope`: scope assente, di un'altra persona o di un'altra app → lancia; senza `oauthAppId` non fa niente", () => {
    const user = { id: "u1", oauthAppId: "app1" };
    expect(() => assertOAuthScope(user)).toThrow(OAuthScopeLostError);
    expect(() => runWithOAuthScope({ actorId: "u2", appId: "app1", projectIds: [] }, () => assertOAuthScope(user))).toThrow(OAuthScopeLostError);
    expect(() => runWithOAuthScope({ actorId: "u1", appId: "app2", projectIds: [] }, () => assertOAuthScope(user))).toThrow(OAuthScopeLostError);
    expect(() => runWithOAuthScope({ actorId: "u1", appId: "app1", projectIds: [] }, () => assertOAuthScope(user))).not.toThrow();
    expect(() => assertOAuthScope({ id: "u1" })).not.toThrow();
  });
});
