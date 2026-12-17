import { randomUUID } from "node:crypto";
import {
  backlogItems,
  comments,
  personalAccessTokens,
  decisionRequests,
  milestones,
  projectDecisions,
  projects,
  repositories,
  runWithOAuthScope,
  tickets,
  users,
} from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { asc, eq, inArray } from "drizzle-orm";
import type { FastifyRequest, RouteOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { isPublicRoute } from "../api/public-surface.js";
import { createRouteCollector } from "../mcp/catalog.js";
import { generatePat, hashServerKey } from "../routes/shared.js";
import { addMember, createOAuthToken, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { evaluateProjectAccess, projectHasModule, moduleOfPermission, type RouteAccess } from "./access.js";
import { resetApiKeyRateLimits } from "./api-key-rate-limit.js";
import { findOAuthUser, type SessionUser } from "./session.js";

/**
 * «Accedi con Stubwise» (fetta 6, task 8, condizione 3 di 46): il REGISTRO delle
 * rotte pubbliche. Col token di un'app ammessa solo sul progetto A, nessuna
 * rotta pubblica vede né tocca il progetto B — elenchi e conteggi compresi —
 * per un membro di A e B e per un FULL ADMIN.
 *
 * Quattro livelli, perché ogni tipo d'accesso decide in un posto diverso:
 *
 * 1. `project` (la decisione è `evaluateProjectAccess`, cioè gli helper con lo
 *    scope): per OGNI rotta, la sua configurazione (permesso, modulo, guardia
 *    della risorsa) con un oggetto che il resolver porta a B → `not_found`.
 *    Si chiama il controllo, non la rotta: in Fastify la validazione del corpo
 *    gira PRIMA del `preHandler`, e un 400 non proverebbe niente.
 * 2. `instance`: il token non ha permessi d'istanza, per costruzione.
 * 3. `user` in lettura: la chiamata HTTP vera, coi parametri presi dagli oggetti
 *    di B; nessuna risposta contiene un id, un codice o il marcatore di B.
 *    Controllo che il test discrimina: col PAT la stessa persona VEDE B.
 * 4. `user` in scrittura: la chiamata HTTP vera sugli oggetti di B (coi corpi
 *    validi dove serve) e lo stato di B in colonna INVARIATO.
 *
 * Una rotta pubblica nuova entra da sola nei livelli 1–4: se il mappatore dei
 * parametri non la sa riempire, la si aggiunge a {@link UNMAPPED} col motivo,
 * o il test fallisce.
 */

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
const collector = createRouteCollector();

const MARK = "SEGRETO-BETA";
const A = { id: "", code: "ALFA", repoId: "", ticketId: "" };
const B = { id: "", code: "BETA", repoId: "", repoSlug: "", ticketId: "", ticketCode: "", milestoneId: "", requestId: "", decisionRequestId: "", decisionId: "", commentId: "", onlyBUserId: "" };
/** Una persona che sta SOLO in B: col token non si conosce (la persona la incontra solo lì). */
const ONLY_B_EMAIL = "solo-beta-segreto@example.com";

interface Route {
  method: string;
  url: string;
  config: RouteOptions["config"] & { access?: RouteAccess };
}
let routes: Route[] = [];

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: Buffer.alloc(32, 7).toString("base64"), onRoute: collector.hook });
  seeded = await seedUsers(app);
  routes = collector
    .routes()
    .flatMap((r) => (Array.isArray(r.method) ? r.method : [r.method]).filter((m) => m !== "HEAD").map((method) => ({ method, url: r.url, config: r.config as Route["config"] })))
    .filter((r) => isPublicRoute(r.config));

  for (const [p, code] of [[A, "ALFA"], [B, "BETA"]] as const) {
    const seededRepo = await seedRepository(t.db);
    await t.db.update(projects).set({ code, name: code === "BETA" ? `Progetto ${MARK}` : "Progetto alfa" }).where(eq(projects.id, seededRepo.projectId));
    p.id = seededRepo.projectId;
    p.repoId = seededRepo.repositoryId;
    await addMember(app, p.id, seeded.memberId, "project_lead");
  }
  B.repoSlug = (await t.db.select({ slug: repositories.slug }).from(repositories).where(eq(repositories.id, B.repoId)))[0]!.slug;
  const [ta] = await t.db.insert(tickets).values({ projectId: A.id, number: 1, title: "Visibile alfa", type: "task", priority: "medium", source: "manual" }).returning();
  A.ticketId = ta!.id;
  const [tb] = await t.db.insert(tickets).values({ projectId: B.id, number: 1, title: `Task ${MARK}`, type: "task", priority: "medium", source: "manual", assigneeId: seeded.memberId }).returning();
  B.ticketId = tb!.id;
  B.ticketCode = `${B.code}-1`;
  B.milestoneId = (await t.db.insert(milestones).values({ projectId: B.id, name: `Traguardo ${MARK}` }).returning())[0]!.id;
  B.requestId = (await t.db.insert(backlogItems).values({ projectId: B.id, title: `Richiesta ${MARK}`, source: "manual", status: "new" }).returning())[0]!.id;
  B.decisionRequestId = (await t.db.insert(decisionRequests).values({ ticketId: B.ticketId, askedOfUserId: seeded.memberId, askedByUserId: seeded.adminId, question: `Domanda ${MARK}?`, options: [] }).returning())[0]!.id;
  B.decisionId = (await t.db.insert(projectDecisions).values({ projectId: B.id, source: "manual", sourceKey: `manual:${randomUUID()}`, title: `Decisione ${MARK}`, decision: MARK }).returning())[0]!.id;
  const [onlyB] = await t.db.insert(users).values({ email: ONLY_B_EMAIL, passwordHash: "x", role: "member", displayName: `Persona ${MARK}` }).returning();
  B.onlyBUserId = onlyB!.id;
  await addMember(app, B.id, onlyB!.id, "developer");
  B.commentId = (await t.db.insert(comments).values({ ticketId: B.ticketId, authorType: "user", authorId: seeded.adminId, body: `Commento ${MARK}` }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

/** Le tracce di B: chi le trova in una risposta, ha visto B. */
const bTraces = () => [MARK, ONLY_B_EMAIL, B.onlyBUserId, B.id, B.ticketId, B.milestoneId, B.requestId, B.decisionRequestId, B.decisionId, B.commentId, B.repoId, `"${B.code}"`, `${B.code}-`];
const leaks = (body: string) => bTraces().filter((trace) => body.includes(trace));

/** I parametri di una rotta, presi dagli oggetti di B (un uuid casuale dove B non ha l'oggetto). */
function paramsFor(url: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const name of [...url.matchAll(/:(\w+)/g)].map((m) => m[1]!)) {
    const value = paramValue(url, name);
    if (value === null) return null;
    out[name] = value;
  }
  return out;
}
function paramValue(url: string, name: string): string | null {
  switch (name) {
    case "projectId":
      return B.id;
    case "ticketId":
      return B.ticketId;
    case "repositoryId":
      return B.repoId;
    case "slug":
      return B.repoSlug;
    case "commentId":
      return B.commentId;
    case "decisionId":
      return B.decisionId;
    case "n":
    case "prNumber":
      return "1";
    case "userId":
      return seeded.adminId;
    case "key":
      return "chiave";
    case "code":
      if (url.startsWith("/api/tasks/") || url.startsWith("/api/tickets/")) return B.ticketCode;
      if (url.startsWith("/api/requests/")) return `${B.code}-R1`;
      return `${B.code}-X1`;
    case "id":
      if (url.startsWith("/api/decisions/")) return B.decisionRequestId;
      if (url.startsWith("/api/milestones/")) return B.milestoneId;
      if (url.startsWith("/api/backlog/") || url.startsWith("/api/requests/")) return B.requestId;
      if (url.startsWith("/api/tickets/") || url.startsWith("/api/tasks/")) return B.ticketId;
      if (url.startsWith("/api/projects/")) return B.id;
      if (url.startsWith("/api/repositories/")) return B.repoId;
      return randomUUID();
    default:
      return randomUUID();
  }
}
const fill = (url: string, params: Record<string, string>) => url.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name]!));

/** Le rotte che il mappatore non sa riempire, ognuna col motivo. Vuoto: un'aggiunta è una scelta. */
const UNMAPPED = new Map<string, string>([]);

/** I corpi validi delle scritture `user` che puntano a B dal corpo (non dai parametri). */
const BODIES: Record<string, () => unknown> = {
  "PATCH /api/tasks/bulk": () => ({ ids: [B.ticketId], patch: { size: "S" } }),
  "POST /api/decisions/:id/answer": () => ({ text: "sì" }),
  "POST /api/decisions/:id/withdraw": () => ({}),
};

/** Lo stato di B in colonna: deve restare identico dopo ogni scrittura col token. */
async function bState(): Promise<string> {
  const rows = await Promise.all([
    t.db.select().from(projects).where(eq(projects.id, B.id)),
    t.db.select().from(tickets).where(eq(tickets.projectId, B.id)).orderBy(asc(tickets.id)),
    t.db.select().from(milestones).where(eq(milestones.projectId, B.id)).orderBy(asc(milestones.id)),
    t.db.select().from(backlogItems).where(eq(backlogItems.projectId, B.id)).orderBy(asc(backlogItems.id)),
    t.db.select().from(decisionRequests).where(eq(decisionRequests.ticketId, B.ticketId)).orderBy(asc(decisionRequests.id)),
    t.db.select().from(projectDecisions).where(eq(projectDecisions.projectId, B.id)).orderBy(asc(projectDecisions.id)),
    t.db.select().from(comments).where(eq(comments.ticketId, B.ticketId)).orderBy(asc(comments.id)),
    t.db.select().from(repositories).where(eq(repositories.projectId, B.id)).orderBy(asc(repositories.id)),
  ]);
  return JSON.stringify(rows);
}

for (const who of ["member", "fullAdmin"] as const) {
  describe(`registro delle rotte pubbliche, token ammesso solo su A — ${who === "member" ? "un membro di A e B" : "un full admin"}`, () => {
    let token: { access: string; appId: string };
    let user: SessionUser;
    const personId = () => (who === "member" ? seeded.memberId : seeded.adminId);

    beforeAll(async () => {
      resetApiKeyRateLimits();
      const tok = await createOAuthToken(app, { userId: personId(), projectIds: [A.id], rateLimitPerMinute: 6000 });
      token = { access: tok.access, appId: tok.appId };
      user = (await findOAuthUser(t.db, `Bearer ${tok.access}`))!;
    });

    it("il registro vede davvero le rotte pubbliche (non passa a vuoto)", () => {
      expect(routes.length).toBeGreaterThan(300);
      expect(routes.filter((r) => r.config.access?.kind === "project").length).toBeGreaterThan(150);
      expect(routes.filter((r) => r.config.access?.kind === "user").length).toBeGreaterThan(100);
    });

    it("livello 1 — ogni rotta `project`: un oggetto di B è `not_found`; uno di A no", async () => {
      const wrong: string[] = [];
      await runWithOAuthScope({ actorId: user.id, appId: user.oauthAppId!, projectIds: [A.id] }, async () => {
        for (const r of routes.filter((x) => x.config.access?.kind === "project")) {
          const access = r.config.access as Extract<RouteAccess, { kind: "project" }>;
          const fake = { method: r.method, routeOptions: { config: r.config, url: r.url }, params: {}, query: {}, body: {} } as unknown as FastifyRequest;
          const onB = await evaluateProjectAccess(fake, t.db, user, { ...access, project: async () => B.id });
          if (onB.ok || onB.error !== "not_found") wrong.push(`${r.method} ${r.url} su B: ${onB.ok ? "ok" : onB.error}`);
          // Il controllo che discrimina: su A, senza guardia della risorsa e col modulo acceso, non è `not_found`.
          const module = moduleOfPermission(access.permission);
          if (access.resource || (module && !(await projectHasModule(t.db, A.id, module)))) continue;
          const onA = await evaluateProjectAccess(fake, t.db, user, { ...access, resource: undefined, project: async () => A.id });
          if (!onA.ok && onA.error === "not_found") wrong.push(`${r.method} ${r.url} su A: not_found`);
        }
      });
      expect(wrong).toEqual([]);
    });

    it("livello 2 — ogni rotta `instance`: il token non ha il permesso, per costruzione", () => {
      expect(user.instancePermissions.size).toBe(0);
      const passes = routes
        .filter((r) => r.config.access?.kind === "instance")
        .filter((r) => user.instancePermissions.has((r.config.access as Extract<RouteAccess, { kind: "instance" }>).permission));
      expect(passes).toEqual([]);
    });

    it("livello 3 — ogni rotta `user` in lettura: nessuna traccia di B, elenchi e conteggi compresi", async () => {
      const found: string[] = [];
      const unmapped: string[] = [];
      for (const r of routes.filter((x) => x.config.access?.kind === "user" && x.method === "GET")) {
        const key = `${r.method} ${r.url}`;
        if (UNMAPPED.has(key)) continue;
        const params = paramsFor(r.url);
        if (!params) {
          unmapped.push(key);
          continue;
        }
        // Anche coi filtri su B in query: un elenco filtrato per B resta senza B.
        const res = await app.inject({ method: "GET", url: fill(r.url, params), query: { projectId: B.id, projectIds: B.id }, headers: { authorization: `Bearer ${token.access}` } });
        const bad = leaks(res.body);
        if (bad.length > 0) found.push(`${key} (${res.statusCode}): ${bad.join(", ")}`);
      }
      expect(unmapped).toEqual([]);
      expect(found).toEqual([]);
    });

    it("livello 4 — ogni rotta `user` di scrittura: niente cambia su B", async () => {
      const before = await bState();
      const changed: string[] = [];
      for (const r of routes.filter((x) => x.config.access?.kind === "user" && x.method !== "GET")) {
        const key = `${r.method} ${r.url}`;
        if (UNMAPPED.has(key)) continue;
        const params = paramsFor(r.url)!;
        const payload = BODIES[key]?.() ?? {};
        const res = await app.inject({ method: r.method as "POST", url: fill(r.url, params), headers: { authorization: `Bearer ${token.access}` }, ...(r.method === "DELETE" ? {} : { payload }) });
        if (leaks(res.body).length > 0) changed.push(`${key}: la risposta parla di B`);
        if ((await bState()) !== before) changed.push(`${key} (${res.statusCode}): lo stato di B è cambiato`);
      }
      expect(changed).toEqual([]);
    });

    it("il controllo che discrimina: col PAT la STESSA persona vede B (le tracce si trovano)", async () => {
      const pat = generatePat();
      await t.db.insert(personalAccessTokens).values({ userId: personId(), name: "controllo", tokenHash: hashServerKey(pat), kind: "manual" });
      for (const url of ["/api/projects/", "/api/tasks/"]) {
        const viaPat = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${pat}` } });
        expect(leaks(viaPat.body).length, url).toBeGreaterThan(0);
        const viaToken = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token.access}` } });
        expect(viaToken.statusCode, url).toBe(200);
        expect(viaToken.body, url).toContain(A.id);
      }
      // La richiesta di decisione fatta alla persona in B: col PAT la risponde, col token no (livello 4).
      const pending = await t.db.select({ answeredAt: decisionRequests.answeredAt }).from(decisionRequests).where(inArray(decisionRequests.id, [B.decisionRequestId]));
      expect(pending[0]!.answeredAt).toBeNull();
    });
  });
}
