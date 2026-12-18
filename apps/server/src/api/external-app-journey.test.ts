import { createHash, randomBytes } from "node:crypto";
import { customFieldGroups, customFields, projectTaskTypes } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { projectBulkSchema, type ProjectBulk } from "@stubwise/shared";
import type { RouteOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { resetApiKeyRateLimits } from "../auth/api-key-rate-limit.js";
import { createRouteCollector } from "../mcp/catalog.js";
import { addMember, createApiKey, createOAuthToken, createUserWithSession, fullSessionCookie, seedUsers, type SeededUsers } from "../test/fixtures.js";
import { isPublicRoute } from "./public-surface.js";

/**
 * Sviluppo prodotti, fetta 7 (verifica a): il giro completo dell'app esterna,
 * una volta con una CHIAVE API e una col TOKEN di un'app OAuth vero (codice da
 * una sessione completa, scambio con PKCE, rinnovo). Ogni chiamata del giro
 * passa da `call`, che ne registra la rotta: alla fine ogni rotta toccata
 * dev'essere pubblica (`isPublicRoute`). Se un passo ha bisogno di una rotta non
 * pubblica, è un buco dell'API: si corregge l'API, non il test.
 *
 * La preparazione (le definizioni del progetto, la registrazione dell'app, il
 * login della persona) è dell'admin e del browser, non dell'app: sta fuori
 * dal registro delle chiamate.
 */
let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
const collector = createRouteCollector();
type Config = RouteOptions["config"];
let configs = new Map<string, Config>();
/** Le rotte toccate dal giro, come `METODO /percorso/:param`. */
const touched = new Set<string>();
let recording = false;
const REDIRECT = "https://app-esterna.example/callback";

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64"), onRoute: collector.hook });
  app.addHook("onResponse", async (request) => {
    if (recording) touched.add(`${request.method} ${request.routeOptions.url ?? request.url}`);
  });
  seeded = await seedUsers(app);
  configs = new Map(
    collector.routes().flatMap((r) => (Array.isArray(r.method) ? r.method : [r.method]).map((m) => [`${m} ${r.url}`, r.config as Config] as const)),
  );
}, 400_000);
afterAll(async () => {
  await app?.close();
  await t?.stop();
});
beforeEach(() => resetApiKeyRateLimits());

type Headers = Record<string, string>;
async function call(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, headers: Headers, payload?: object) {
  recording = true;
  try {
    return await app.inject({ method, url, headers: { ...headers, ...(payload ? { "content-type": "application/json" } : {}) }, ...(payload ? { payload } : {}) });
  } finally {
    recording = false;
  }
}
async function ok<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, headers: Headers, payload?: object): Promise<T> {
  const res = await call(method, url, headers, payload);
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return (res.body ? res.json() : undefined) as T;
}

/** Le definizioni del progetto, scritte dall'admin: tipi di fase, gruppi e campi del traguardo e della fase. */
async function prepareProject() {
  const { projectId } = await seedRepository(t.db);
  const [phase] = await t.db.insert(projectTaskTypes).values({ projectId, name: "Fase", position: 1 }).returning();
  const [mg] = await t.db.insert(customFieldGroups).values({ projectId, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: mg!.id, key: "priorita", label: "Priorità", type: "text", position: 1 });
  const [tg] = await t.db.insert(customFieldGroups).values({ projectId, name: "Budget", appliesTo: "task_type", taskTypeId: phase!.id, position: 2 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: tg!.id, key: "importo", label: "Importo", type: "number", position: 1 });
  return { projectId, phaseTypeId: phase!.id };
}

/** Il login della persona nell'app esterna: registrazione dell'app (admin), consenso e scambio (browser), un rinnovo. */
async function signIn(cookie: string, projectIds: string[]): Promise<Headers> {
  const reg = await app.inject({
    method: "POST",
    url: "/api/oauth-apps",
    headers: { cookie: await fullSessionCookie(app, seeded.adminId) },
    payload: { name: `App esterna ${randomBytes(3).toString("hex")}`, redirectUris: [REDIRECT], projectIds },
  });
  expect(reg.statusCode, reg.body).toBe(201);
  const { app: registered, clientSecret } = reg.json() as { app: { clientId: string }; clientSecret: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorize = await app.inject({
    method: "POST",
    url: "/api/oauth/authorize",
    headers: { cookie },
    payload: { client_id: registered.clientId, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s", decision: "allow" },
  });
  expect(authorize.statusCode, authorize.body).toBe(200);
  const code = new URL((authorize.json() as { redirectTo: string }).redirectTo).searchParams.get("code")!;
  const basic = `Basic ${Buffer.from(`${encodeURIComponent(registered.clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}`;
  const form = (f: Record<string, string>) =>
    app.inject({ method: "POST", url: "/api/oauth/token", headers: { "content-type": "application/x-www-form-urlencoded", authorization: basic }, payload: new URLSearchParams(f).toString() });
  const exchanged = await form({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier });
  expect(exchanged.statusCode, exchanged.body).toBe(200);
  const refreshed = await form({ grant_type: "refresh_token", refresh_token: (exchanged.json() as { refresh_token: string }).refresh_token });
  expect(refreshed.statusCode, refreshed.body).toBe(200);
  return { authorization: `Bearer ${(refreshed.json() as { access_token: string }).access_token}` };
}

/**
 * Il giro dell'app esterna con le credenziali `as` (che scrivono), e `decider`
 * (il token della persona a cui si chiede la decisione).
 */
async function journey(projectId: string, phaseTypeId: string, as: Headers, decider: { id: string; headers: Headers }) {
  // 1. Le definizioni del progetto.
  const statuses = await ok<{ id: string; family: string }[]>("GET", `/api/projects/${projectId}/statuses`, as);
  const closed = statuses.find((s) => s.family === "closed")!.id;
  const types = await ok<{ items: { id: string; name: string }[] }>("GET", `/api/projects/${projectId}/task-types`, as);
  expect(types.items.map((x) => x.id)).toContain(phaseTypeId);
  const fields = await ok<{ groups: { name: string }[] }>("GET", `/api/projects/${projectId}/fields`, as);
  expect(fields.groups.map((g) => g.name)).toEqual(["Prodotto", "Budget"]);

  // 2. L'azienda fornitrice.
  const supplier = await ok<{ id: string; roles: string[] }>("POST", `/api/projects/${projectId}/clients`, as, { name: `Fornitrice ${randomBytes(2).toString("hex")}`, roles: ["supplier"] });
  expect(supplier.roles).toEqual(["supplier"]);

  // 3. Il prodotto: un traguardo coi suoi campi.
  const milestone = await ok<{ id: string }>("POST", "/api/milestones", as, { projectId, name: "Prodotto" });
  await ok("PATCH", `/api/milestones/${milestone.id}/fields`, as, { values: [{ key: "priorita", value: "alta" }] });

  // 4. Le fasi: tipo, traguardo, inizio e scadenza, l'azienda; un'attività figlia.
  const phase = async (title: string, start: string, due: string) => {
    const created = await ok<{ id: string; code: string }>("POST", "/api/tasks", as, { projectId, title, type: "activity", taskTypeId: phaseTypeId, milestoneId: milestone.id });
    await ok("PATCH", `/api/tasks/${created.id}`, as, { startDate: start, dueDate: due, clientId: supplier.id });
    return created;
  };
  const budget = await phase("Budget", "2027-01-04", "2027-01-15");
  const approval = await phase("Approvazione", "2027-01-18", "2027-01-22");
  const graphics = await phase("Grafiche", "2027-01-25", "2027-02-05");
  const sub = await ok<{ id: string }>("POST", "/api/tasks", as, { projectId, title: "Bozza dell'etichetta", type: "activity" });
  // Il padre è la sorgente del legame `parent`, la figlia la destinazione.
  await ok("POST", `/api/tickets/${graphics.id}/links`, as, { targetTicketId: sub.id, kind: "parent" });
  await ok("POST", `/api/tickets/${approval.id}/links`, as, { targetTicketId: graphics.id, kind: "blocks" });

  // 5. Il blocco vero: le grafiche (e la loro attività) non si chiudono finché l'approvazione è aperta.
  for (const id of [graphics.id, sub.id]) {
    const blocked = await call("PATCH", `/api/tasks/${id}`, as, { statusId: closed });
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json()).toMatchObject({ code: "blocked_by_open" });
  }

  // 6. I campi della fase.
  await ok("PATCH", `/api/tasks/${budget.id}/fields`, as, { values: [{ key: "importo", value: 1200 }] });

  // 7. La decisione: chiesta, risposta dalla persona, registrata nel registro.
  const request = await ok<{ id: string }>("POST", `/api/tasks/${approval.id}/decisions`, as, { askedOfId: decider.id, question: "Approvi il budget?", options: ["Approvato", "Non approvato"] });
  await ok("POST", `/api/decisions/${request.id}/answer`, decider.headers, { optionIndex: 0 });
  const answered = await ok<{ answer: unknown }>("GET", `/api/decisions/${request.id}`, as);
  expect(answered.answer).not.toBeNull();
  const recorded = await ok<{ id: string }>("POST", `/api/projects/${projectId}/decisions`, as, { title: "Budget approvato", decision: "Si procede con la fornitrice scelta" });

  // 8. Chiusa l'approvazione, le grafiche si chiudono.
  await ok("PATCH", `/api/tasks/${budget.id}`, as, { statusId: closed });
  await ok("PATCH", `/api/tasks/${approval.id}`, as, { statusId: closed });
  await ok("PATCH", `/api/tasks/${sub.id}`, as, { statusId: closed });
  await ok("PATCH", `/api/tasks/${graphics.id}`, as, { statusId: closed });

  // 9. La lettura in blocco, in due pagine, e il registro col cursore.
  const first = projectBulkSchema.parse(await ok("GET", `/api/projects/${projectId}/bulk?limit=2`, as));
  expect(first.first!.milestones.map((m) => m.id)).toEqual([milestone.id]);
  expect(first.first!.companies.map((c) => c.id)).toContain(supplier.id);
  expect(first.first!.decisionRequests.items.map((d) => d.id)).toContain(request.id);
  const tasks = [...first.tasks];
  let cursor = first.nextCursor;
  while (cursor) {
    const next: ProjectBulk = projectBulkSchema.parse(await ok("GET", `/api/projects/${projectId}/bulk?limit=2&cursor=${cursor}`, as));
    expect(next.first).toBeUndefined();
    tasks.push(...next.tasks);
    cursor = next.nextCursor;
  }
  expect(tasks.map((x) => x.id).sort()).toEqual([budget.id, approval.id, graphics.id, sub.id].sort());
  const g = tasks.find((x) => x.id === graphics.id)!;
  expect(g).toMatchObject({ taskType: { id: phaseTypeId }, startDate: "2027-01-25", dueDate: "2027-02-05", milestoneId: milestone.id, client: { id: supplier.id }, blockedBy: null });
  // `links` sono i legami che PARTONO dalla task: il padre porta la figlia, il bloccante la bloccata.
  expect(g.links).toEqual([{ kind: "parent", taskId: sub.id }]);
  expect(tasks.find((x) => x.id === approval.id)!.links).toEqual([{ kind: "blocks", taskId: graphics.id }]);
  const log = await ok<{ id: string }[]>("GET", `/api/projects/${projectId}/decisions?limit=1`, as);
  expect(log.map((d) => d.id)).toEqual([recorded.id]);
  expect(await ok<unknown[]>("GET", `/api/projects/${projectId}/decisions?limit=1&before=${recorded.id}`, as)).toEqual([]);
}

function expectOnlyPublic() {
  const notPublic = [...touched].filter((key) => !isPublicRoute(configs.get(key) ?? configs.get(`${key}/`)));
  expect(touched.size).toBeGreaterThan(10);
  expect(notPublic).toEqual([]);
}

describe("il giro completo dell'app esterna, solo su rotte pubbliche", () => {
  it("con una chiave API", async () => {
    const { projectId, phaseTypeId } = await prepareProject();
    await addMember(app, projectId, seeded.memberId, "project_lead");
    const key = await createApiKey(app, { createdBy: seeded.adminId, projectIds: [projectId], projectRolePreset: "project_lead" });
    const decider = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [projectId] });
    touched.clear();
    await journey(projectId, phaseTypeId, { authorization: `Bearer ${key.token}` }, { id: seeded.memberId, headers: decider.headers });
    expectOnlyPublic();
  });

  it("col token di un'app OAuth, come la persona; un suo progetto fuori scope non compare mai", async () => {
    const { projectId, phaseTypeId } = await prepareProject();
    const { projectId: outside } = await prepareProject();
    const person = await createUserWithSession(app, `persona-${randomBytes(3).toString("hex")}@example.com`);
    for (const p of [projectId, outside]) {
      await addMember(app, p, person.id, "project_lead");
      await addMember(app, p, seeded.memberId, "project_lead");
    }
    const token = await signIn(await fullSessionCookie(app, person.id), [projectId]);
    const decider = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [projectId] });
    touched.clear();
    await journey(projectId, phaseTypeId, token, { id: seeded.memberId, headers: decider.headers });
    expectOnlyPublic();
    const out = await call("GET", `/api/projects/${outside}/bulk`, token);
    expect(out.statusCode).toBe(404);
    const projects = await ok<{ id: string }[]>("GET", "/api/projects", token);
    expect(projects.map((p) => p.id)).toEqual([projectId]);
  });
});
