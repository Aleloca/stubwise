import { randomUUID } from "node:crypto";
import {
  agentSessionEvents,
  agentSessions,
  automationRuns,
  automations,
  closures,
  emailMessages,
  emailProposals,
  backlogItems,
  comments,
  driveFolderLinks,
  environmentServers,
  projectEnvironments,
  servers,
  taskFilters,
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
import { seedEmailMessage, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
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
import { OAUTH_USER_ROUTES } from "./oauth-routes.js";
import { productSourceViews } from "../services/product-claude.js";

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
const B = { id: "", code: "BETA", repoId: "", repoSlug: "", ticketId: "", ticketCode: "", milestoneId: "", requestId: "", decisionRequestId: "", decisionId: "", commentId: "", onlyBUserId: "", serverId: "", folderLinkId: "" };
/** Il contenuto PERSONALE (D10) di chi agisce, per persona: posta, sessione senza progetto, filtro salvato. */
const PERSONAL = new Map<string, { sessionId: string; filterId: string }>();
let MEMBER_MAIL: { accountId: string; messageId: string } | null = null;
/** La posta che esce da A (review #226, seconda verifica): una chiusura da mail e un'esecuzione partita da una mail. */
const A_MAIL = { closureId: "", automationCode: "", runId: "" };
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
  // Il rilievo 1 della review: il contenuto personale (D10) di ognuna delle due persone…
  for (const personId of [seeded.memberId, seeded.adminId]) {
    const mail = await seedEmailMessage(t.db, { userId: personId, subject: `Posta ${MARK}` });
    const [session] = await t.db
      .insert(agentSessions)
      .values({ ownerKey: `email:${randomUUID()}`, kind: "email_message", title: `Sessione ${MARK}`, mailboxOwnerUserId: personId, emailMessageId: mail.messageId })
      .returning({ id: agentSessions.id });
    const [filter] = await t.db
      .insert(taskFilters)
      .values({ ownerId: personId, name: `Filtro ${MARK}`, visibility: "private", criteria: { projectIds: [B.id] }, view: "list", groupBy: "none" })
      .returning({ id: taskFilters.id });
    PERSONAL.set(personId, { sessionId: session!.id, filterId: filter!.id });
    if (personId === seeded.memberId) MEMBER_MAIL = mail;
    // …una cartella di Google collegata in B, dalla sua casella.
    await t.db.insert(driveFolderLinks).values({ projectId: B.id, googleFolderId: `g-${randomUUID()}`, name: `Cartella ${MARK}`, linkedBy: personId, accountId: mail.accountId });
  }
  // La seconda verifica della review: la posta può uscire anche da A, che il token vede.
  // Una chiusura nata da una mail della casella del membro, su una task di A…
  await t.db.update(emailMessages).set({ fromName: `Mittente ${MARK}`, textExcerpt: `Testo ${MARK}` }).where(eq(emailMessages.id, MEMBER_MAIL!.messageId));
  A_MAIL.closureId = (await t.db.insert(closures).values({ projectId: A.id, targetKind: "task", targetId: A.ticketId, source: "email", sourceRef: MEMBER_MAIL!.messageId, state: "suggested" }).returning({ id: closures.id }))[0]!.id;
  // …la stessa mail ammessa e proposta per A: fonte possibile di una prima versione e delle pagine di prodotto…
  await t.db.update(emailMessages).set({ admitted: true }).where(eq(emailMessages.id, MEMBER_MAIL!.messageId));
  await t.db.insert(emailProposals).values({ emailMessageId: MEMBER_MAIL!.messageId, projectId: A.id, status: "proposed", classification: { summary: `Riassunto ${MARK}`, proposals: [] } });
  // …e un'esecuzione partita da una mail della stessa casella, col titolo che ne ripete l'oggetto.
  const [auto] = await t.db.insert(automations).values({ code: "ALFA-A1", seq: 1, name: "Automazione alfa", projectId: A.id, ownerId: seeded.memberId, status: "active", activeSince: new Date(), mailboxAccountId: MEMBER_MAIL!.accountId }).returning();
  A_MAIL.automationCode = auto!.code;
  A_MAIL.runId = (await t.db.insert(automationRuns).values({ automationId: auto!.id, n: 1, version: 1, title: `Esecuzione ${MARK}`, origin: "source", event: { email: { oggetto: MARK } }, projectIds: [A.id], status: "running", mailboxAccountId: MEMBER_MAIL!.accountId }).returning({ id: automationRuns.id }))[0]!.id;
  // …e un server condiviso fra A e B (`environment_servers`): visibile da A, ma B non deve uscire.
  const [server] = await t.db.insert(servers).values({ name: "Server condiviso", keyHash: randomUUID() }).returning({ id: servers.id });
  B.serverId = server!.id;
  for (const [p, name] of [[A, "Produzione alfa"], [B, `Ambiente ${MARK}`]] as const) {
    const [env] = await t.db.insert(projectEnvironments).values({ projectId: p.id, name, kind: "production", serverId: server!.id }).returning({ id: projectEnvironments.id });
    await t.db.insert(environmentServers).values({ environmentId: env!.id, repositoryId: p.repoId, serverId: server!.id });
  }
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});

/** Le tracce di B: chi le trova in una risposta, ha visto B. */
const bTraces = () => [MARK, ONLY_B_EMAIL, ...[...PERSONAL.values()].flatMap((x) => [x.sessionId, x.filterId]), B.onlyBUserId, B.id, B.ticketId, B.milestoneId, B.requestId, B.decisionRequestId, B.decisionId, B.commentId, B.repoId, `"${B.code}"`, `${B.code}-`];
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
    case "departmentId":
      return randomUUID();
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
      if (url.startsWith("/api/servers/")) return B.serverId;
      // La sessione SENZA progetto della persona (D10): col token è come se non ci fosse.
      if (url.startsWith("/api/agent-sessions/")) return [...PERSONAL.values()][0]!.sessionId;
      if (url.startsWith("/api/filters/")) return [...PERSONAL.values()][0]!.filterId;
      return randomUUID();
    default:
      return randomUUID();
  }
}
const fill = (url: string, params: Record<string, string>) => url.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name]!));

/** Le rotte che il mappatore non sa riempire, ognuna col motivo. Vuoto: un'aggiunta è una scelta. */
const UNMAPPED = new Map<string, string>([]);

/**
 * Gli input VALIDI delle rotte `user` permesse (review della #226, rilievo 3):
 * un 400 di validazione vorrebbe dire una rotta mai esercitata, e fa fallire
 * il test. La query di ogni GET porta anche `projectId`/`projectIds` di B.
 */
const QUERIES: Record<string, () => Record<string, string>> = {
  "GET /api/automation-origin": () => ({ task: B.ticketCode }),
  "GET /api/servers/:id/metrics": () => ({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date().toISOString() }),
  // Una parola che sta nel titolo di ogni oggetto di B E nell'oggetto della posta della persona.
  "GET /api/search/": () => ({ q: "SEGRETO" }),
  "GET /api/activity/": () => ({ date: new Date().toISOString().slice(0, 10) }),
  "GET /api/access/who-can": () => ({ permission: "tickets.edit", projectId: B.id }),
  "GET /api/access/what-can": () => ({ userId: seeded.adminId, projectId: B.id }),
};
const BODIES: Record<string, () => unknown> = {
  "PATCH /api/tasks/bulk": () => ({ ids: [B.ticketId], patch: { size: "S" } }),
  "POST /api/decisions/:id/answer": () => ({ text: "sì" }),
  "POST /api/decisions/:id/withdraw": () => ({}),
  "PUT /api/repositories/:repositoryId/pulls/:prNumber/release-notes": () => ({ body: "nota" }),
  "POST /api/agent-sessions/:id/messages": () => ({ text: "ciao" }),
  "PUT /api/drive/files/:id/hidden": () => ({ hidden: true }),
  "POST /api/projects/:projectId/drive/folders": () => ({ parentId: randomUUID(), name: "Cartella" }),
  "PATCH /api/drive/folders/:id": () => ({ name: "Cartella" }),
  "PATCH /api/drive/files/:id": () => ({ folderId: randomUUID() }),
  "POST /api/support/conversations/by-code/:code/replies": () => ({ body: "risposta" }),
  "POST /api/support/conversations/by-code/:code/request": () => ({ title: "richiesta" }),
};
/** Le rotte `user` che il token raggiunge (le altre le copre la classificazione, `oauth-routes.test.ts`). */
const allowedUser = (r: Route) => r.config.access?.kind === "user" && OAUTH_USER_ROUTES[`${r.method} ${r.url}`]?.allow === true;
const isValidationError = (status: number, body: string) => status === 400 && body.includes("FST_ERR_VALIDATION");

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
    t.db.select().from(driveFolderLinks).where(eq(driveFolderLinks.projectId, B.id)).orderBy(asc(driveFolderLinks.id)),
    t.db.select().from(taskFilters).orderBy(asc(taskFilters.id)),
    t.db.select().from(agentSessionEvents).orderBy(asc(agentSessionEvents.id)),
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
      const unexercised: string[] = [];
      for (const r of routes.filter((x) => allowedUser(x) && x.method === "GET")) {
        const key = `${r.method} ${r.url}`;
        if (UNMAPPED.has(key)) continue;
        const params = paramsFor(r.url);
        if (!params) {
          unmapped.push(key);
          continue;
        }
        // Anche coi filtri su B in query: un elenco filtrato per B resta senza B.
        const res = await app.inject({ method: "GET", url: fill(r.url, params), query: { projectId: B.id, projectIds: B.id, ...(QUERIES[key]?.() ?? {}) }, headers: { authorization: `Bearer ${token.access}` } });
        if (isValidationError(res.statusCode, res.body)) unexercised.push(`${key}: ${res.body.slice(0, 120)}`);
        const bad = leaks(res.body);
        if (bad.length > 0) found.push(`${key} (${res.statusCode}): ${bad.join(", ")}`);
      }
      // Le rotte `user` NEGATE (D10, D11): mai una risposta riuscita, mai una traccia
      // (il contenuto personale della persona porta il marcatore di B).
      for (const r of routes.filter((x) => x.config.access?.kind === "user" && !allowedUser(x))) {
        const key = `${r.method} ${r.url}`;
        const params = paramsFor(r.url)!;
        const res = await app.inject({ method: r.method as "GET", url: fill(r.url, params), headers: { authorization: `Bearer ${token.access}` }, ...(r.method === "GET" || r.method === "DELETE" ? {} : { payload: {} }) });
        if (res.statusCode < 300) found.push(`${key} (${res.statusCode}): una rotta negata ha risposto`);
        if (leaks(res.body).length > 0) found.push(`${key} (${res.statusCode}): ${leaks(res.body).join(", ")}`);
      }
      expect(unmapped).toEqual([]);
      expect(unexercised).toEqual([]);
      expect(found).toEqual([]);
    });

    it("livello 4 — ogni rotta `user` di scrittura: niente cambia su B", async () => {
      const before = await bState();
      const changed: string[] = [];
      const unexercised: string[] = [];
      for (const r of routes.filter((x) => allowedUser(x) && x.method !== "GET")) {
        const key = `${r.method} ${r.url}`;
        if (UNMAPPED.has(key)) continue;
        const params = paramsFor(r.url)!;
        const payload = BODIES[key]?.() ?? {};
        const res = await app.inject({ method: r.method as "POST", url: fill(r.url, params), headers: { authorization: `Bearer ${token.access}` }, ...(r.method === "DELETE" ? {} : { payload }) });
        if (isValidationError(res.statusCode, res.body)) unexercised.push(`${key}: ${res.body.slice(0, 120)}`);
        if (leaks(res.body).length > 0) changed.push(`${key}: la risposta parla di B`);
        if ((await bState()) !== before) changed.push(`${key} (${res.statusCode}): lo stato di B è cambiato`);
      }
      expect(unexercised).toEqual([]);
      expect(changed).toEqual([]);
    });

    it("la posta non esce nemmeno da A: chiusure, ricerca delle esecuzioni, esecuzioni aperte del progetto", async () => {
      const bad: string[] = [];
      const check = async (label: string, res: { statusCode: number; body: string }) => {
        if (res.body.includes(MARK)) bad.push(`${label} (${res.statusCode})`);
      };
      const auth = { authorization: `Bearer ${token.access}` };
      await check("closures", await app.inject({ method: "GET", url: "/api/closures/", headers: auth }));
      await check("closures applied", await app.inject({ method: "GET", url: "/api/closures/", query: { state: "applied" }, headers: auth }));
      await check("search", await app.inject({ method: "GET", url: "/api/search/", query: { q: "SEGRETO" }, headers: auth }));
      await check("search per oggetto", await app.inject({ method: "GET", url: "/api/search/", query: { q: "Esecuzione" }, headers: auth }));
      await check("automazioni di A", await app.inject({ method: "GET", url: `/api/projects/${A.id}/automations`, headers: auth }));
      await check("automazione di A", await app.inject({ method: "GET", url: `/api/automations/${A_MAIL.automationCode}`, headers: auth }));
      for (const action of ["confirm", "dismiss", "reopen"]) {
        const res = await app.inject({ method: "POST", url: `/api/closures/${A_MAIL.closureId}/${action}`, headers: auth, payload: {} });
        if (res.statusCode < 400) bad.push(`closures ${action} (${res.statusCode})`);
      }
      expect(bad).toEqual([]);
      // Il controllo che discrimina: col cookie il PROPRIETARIO della casella lo legge.
      if (who === "member") {
        const own = await app.inject({ method: "GET", url: `/api/projects/${A.id}/automations`, headers: { cookie: seeded.memberCookie } });
        expect(own.body).toContain(MARK);
      }
    });

    it("la doc di prodotto: la mail della persona non è una fonte col token (prima versione, pagine)", async () => {
      const auth = { authorization: `Bearer ${token.access}` };
      const sources = await app.inject({ method: "GET", url: `/api/projects/${A.id}/product/first-version/sources`, headers: auth });
      expect(sources.statusCode, sources.body).toBe(200);
      expect(sources.body).not.toContain(MARK);
      const start = await app.inject({ method: "POST", url: `/api/projects/${A.id}/product/first-version`, headers: auth, payload: { sources: [{ kind: "email", id: MEMBER_MAIL!.messageId }] } });
      expect(start.statusCode, start.body).toBe(422);
      expect(start.json()).toMatchObject({ code: "invalid_source" });
      // La funzione da cui passano marks, revisioni, card e domande delle pagine.
      const view = await runWithOAuthScope({ actorId: user.id, appId: user.oauthAppId!, projectIds: [A.id] }, async () =>
        (await productSourceViews(t.db, user, [{ kind: "email", id: MEMBER_MAIL!.messageId }])).get(`email:${MEMBER_MAIL!.messageId}`),
      );
      expect(view).toMatchObject({ canOpen: false, title: null, id: null });
      // Il controllo che discrimina: il proprietario della casella, col cookie, la vede e la apre.
      if (who === "member") {
        const own = await app.inject({ method: "GET", url: `/api/projects/${A.id}/product/first-version/sources`, headers: { cookie: seeded.memberCookie } });
        expect(own.body).toContain(MARK);
        const ownView = (await productSourceViews(t.db, { id: seeded.memberId, instancePermissions: new Set() }, [{ kind: "email", id: MEMBER_MAIL!.messageId }])).get(`email:${MEMBER_MAIL!.messageId}`);
        expect(ownView).toMatchObject({ canOpen: true });
      }
    });

    it("cercando una parola del SOLO titolo grezzo, l'esecuzione non compare (col token e col cookie di chi non ha la casella)", async () => {
      for (const headers of [{ authorization: `Bearer ${token.access}` }, { cookie: seeded.adminCookie }]) {
        const res = await app.inject({ method: "GET", url: "/api/search/", query: { q: "Esecuzione" }, headers });
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain(A_MAIL.runId);
        expect(res.body).not.toContain(`${A_MAIL.automationCode} #1`);
      }
      // Il controllo che discrimina: il proprietario della casella, col cookie, la trova.
      const own = await app.inject({ method: "GET", url: "/api/search/", query: { q: "Esecuzione" }, headers: { cookie: seeded.memberCookie } });
      expect(own.body).toContain(A_MAIL.runId);
    });

    it("col cookie, chi non possiede la casella non legge né cerca il titolo dell'esecuzione (c'era già prima della PR)", async () => {
      const cookie = { cookie: seeded.adminCookie };
      const search = await app.inject({ method: "GET", url: "/api/search/", query: { q: "Esecuzione" }, headers: cookie });
      expect(search.body).not.toContain(MARK);
      const list = await app.inject({ method: "GET", url: `/api/projects/${A.id}/automations`, headers: cookie });
      expect(list.statusCode).toBe(200);
      expect(list.body).not.toContain(MARK);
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
