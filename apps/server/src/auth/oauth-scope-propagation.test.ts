import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { currentOAuthScope, projectAccessSql } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { OAUTH_USER_ROUTES } from "./oauth-routes.js";
import { addMember, createOAuthToken, seedUsers, type SeededUsers } from "../test/fixtures.js";

// «Accedi con Stubwise» (fetta 6, task 6, condizione 1 di 46): lo scope si apre
// con `run` e arriva IN FONDO alla richiesta — dopo più `await`, in un
// `setImmediate`, in un `Promise.all`, dentro `db.transaction`, mentre una
// risposta in streaming si scrive — e due richieste concorrenti di app diverse
// non se lo scambiano. Più due test sul sorgente: nessun `enterWith`, e il
// worker non apre mai lo scope.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let seeded: SeededUsers;
let a: string;
let b: string;

// Le rotte `user` di prova: la classificazione fail-closed le negherebbe (`oauth-routes.ts`).
for (const name of ["awaits", "stream", "slow"]) OAUTH_USER_ROUTES[`GET /api/test-oauth-propagation/${name}`] = { allow: true, why: "rotta di prova" };
const PUBLIC = (name: string) => ({ access: { kind: "user" as const }, mcp: { action: `test.oauth_propagation_${name}`, summary: "Prova.", effect: "read" as const } });

/** La persona dello scope, vista dal DB adesso: vede B? */
async function seesB(userId: string): Promise<boolean> {
  const [row] = await app.db.select({ v: projectAccessSql(sql`${b}::uuid`, sql`${userId}::uuid`) }).from(sql`(select 1) x`);
  return row!.v;
}
const snapshot = () => currentOAuthScope()?.appId ?? null;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: randomBytes(32).toString("base64") });
  // Rotte di PROVA, prima di ogni `inject`.
  app.get("/api/test-oauth-propagation/awaits", { config: PUBLIC("awaits") }, async (request) => {
    const user = request.user!;
    const seen: (string | null)[] = [snapshot()];
    await new Promise((resolve) => setTimeout(resolve, 5));
    seen.push(snapshot());
    await new Promise((resolve) => setImmediate(resolve));
    seen.push(snapshot());
    const [x, y] = await Promise.all([seesB(user.id), (async () => (await new Promise((r) => setTimeout(r, 1)), snapshot()))()]);
    seen.push(y);
    const inTx = await app.db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      const [row] = await tx.select({ v: projectAccessSql(sql`${b}::uuid`, sql`${user.id}::uuid`) }).from(sql`(select 1) x`);
      return { scope: snapshot(), seesB: row!.v };
    });
    seen.push(inTx.scope);
    return { seen, seesB: [x, inTx.seesB, await seesB(user.id)] };
  });
  app.get("/api/test-oauth-propagation/stream", { config: PUBLIC("stream") }, async (request, reply) => {
    const user = request.user!;
    let step = 0;
    const stream = new Readable({
      read() {
        step += 1;
        if (step > 3) {
          this.push(null);
          return;
        }
        // Ogni pezzo si decide DOPO la risposta partita: lo scope deve esserci ancora.
        void seesB(user.id).then((v) => this.push(`${step}:${snapshot()}:${v}\n`));
      },
    });
    return reply.type("text/plain").send(stream);
  });
  app.get("/api/test-oauth-propagation/slow", { config: PUBLIC("slow") }, async () => {
    const before = snapshot();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { before, after: snapshot() };
  });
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

describe("lo scope OAuth arriva in fondo alla richiesta", () => {
  it("dopo più await, setImmediate, Promise.all e dentro una transazione: lo scope è quello del token, e B non si vede", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const res = await app.inject({ method: "GET", url: "/api/test-oauth-propagation/awaits", headers: tok.headers });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { seen: (string | null)[]; seesB: boolean[] };
    expect(body.seen).toEqual(Array(5).fill(tok.appId));
    expect(body.seesB).toEqual([false, false, false]);
    // Controllo che il test discrimini: col cookie la stessa persona vede B, e senza scope.
    const cookie = await app.inject({ method: "GET", url: "/api/test-oauth-propagation/awaits", headers: { cookie: seeded.memberCookie } });
    expect(cookie.json()).toEqual({ seen: Array(5).fill(null), seesB: [true, true, true] });
  });

  it("in una risposta in streaming, pezzo dopo pezzo", async () => {
    const tok = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const res = await app.inject({ method: "GET", url: "/api/test-oauth-propagation/stream", headers: tok.headers });
    expect(res.statusCode).toBe(200);
    expect(res.body.trim().split("\n")).toEqual([1, 2, 3].map((n) => `${n}:${tok.appId}:false`));
  });

  it("due richieste concorrenti di app diverse non si scambiano lo scope", async () => {
    const one = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [a] });
    const two = await createOAuthToken(app, { userId: seeded.memberId, projectIds: [b] });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => (i % 2 === 0 ? one : two)).map(async (tok) => ({
        expected: tok.appId,
        body: (await app.inject({ method: "GET", url: "/api/test-oauth-propagation/slow", headers: tok.headers })).json() as { before: string; after: string },
      })),
    );
    for (const r of results) expect(r.body).toEqual({ before: r.expected, after: r.expected });
  });
});

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "../../../..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("sul sorgente", () => {
  it("nessun `enterWith` nel server né in `packages/db`: lo scope si apre solo con `run`", () => {
    const offenders = [...sources(join(root, "apps/server/src")), ...sources(join(root, "packages/db/src"))]
      .filter((path) => readFileSync(path, "utf8").includes(".enterWith("))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });

  it("il worker non apre mai lo scope OAuth (proprietà voluta: lavora per persone e automazioni)", () => {
    const offenders = sources(join(root, "apps/worker/src"))
      .filter((path) => /runWithOAuthScope|setOAuthScope|runWithOAuthScopeStore|oauth-scope/.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });
});
