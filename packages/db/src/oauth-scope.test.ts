import { randomUUID } from "node:crypto";
import { PROJECT_PERMISSIONS } from "@stubwise/shared";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectAccessPermissionsSql, projectAccessRowCounts, projectAccessSql, userIsFullAdmin } from "./member-permissions.js";
import { currentOAuthScope, runOutsideOAuthScope, runWithOAuthScope, runWithOAuthScopeStore, setOAuthScope, type OAuthScope } from "./oauth-scope.js";
import { projectAccess, projectMembers, projects, roles, users } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/**
 * «Accedi con Stubwise» (fetta 6): lo scope di un token d'app restringe ALLA
 * FONTE, nei quattro helper, le righe della SOLA persona che agisce. Un'altra
 * persona nella stessa query resta com'è; il full admin dello scope è membro
 * implicito dei soli progetti dello scope; senza scope nulla cambia.
 */
let t: TestDb;
let A: string;
let B: string;
let member: string;
let other: string;
let admin: string;
let otherAdmin: string;

const roleWhere = async (cond: ReturnType<typeof sql>) => (await t.db.select({ id: roles.id }).from(roles).where(cond).limit(1))[0]!.id;
const mkProject = async (name: string) =>
  (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
const mkUser = async (instanceRoleId: string) =>
  (await t.db.insert(users).values({ email: `s-${randomUUID().slice(0, 8)}@example.com`, passwordHash: "x", role: "member", instanceRoleId }).returning())[0]!.id;

beforeAll(async () => {
  t = await startTestDb();
  const userRole = await roleWhere(sql`${roles.presetKey} = 'user'`);
  const adminRole = await roleWhere(sql`${roles.scope} = 'instance' and ${roles.permissions} @> array['instance.full_admin']::text[]`);
  const dev = await roleWhere(sql`${roles.presetKey} = 'developer'`);
  A = await mkProject("Alfa");
  B = await mkProject("Beta");
  member = await mkUser(userRole);
  other = await mkUser(userRole);
  admin = await mkUser(adminRole);
  otherAdmin = await mkUser(adminRole);
  for (const userId of [member, other]) for (const projectId of [A, B]) await t.db.insert(projectMembers).values({ projectId, userId, roleId: dev });
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

const scopeOf = (actorId: string, projectIds = [A]): OAuthScope => ({ actorId, appId: randomUUID(), projectIds });

async function sees(userId: string, projectId: string): Promise<boolean> {
  const [row] = await t.db.select({ v: projectAccessSql(sql`${projectId}::uuid`, sql`${userId}::uuid`) }).from(sql`(select 1) x`);
  return row!.v;
}
async function permissions(userId: string, projectId: string): Promise<string[] | null> {
  const [row] = await t.db.select({ v: projectAccessPermissionsSql(sql`${projectId}::uuid`, sql`${userId}::uuid`) }).from(sql`(select 1) x`);
  return row!.v;
}
async function counted(userId: string): Promise<string[]> {
  const rows = await t.db
    .select({ projectId: projectAccess.projectId })
    .from(projectAccess)
    .where(and(eq(projectAccess.userId, userId), projectAccessRowCounts));
  return rows.map((r) => r.projectId).sort();
}
async function fullAdmin(userId: string): Promise<boolean> {
  const [row] = await t.db.select({ v: sql<boolean>`${userIsFullAdmin(sql`${userId}::uuid`)}` }).from(sql`(select 1) x`);
  return row!.v;
}

describe("lo scope OAuth nei quattro helper", () => {
  it("senza scope nulla cambia", async () => {
    expect(await sees(member, A)).toBe(true);
    expect(await sees(member, B)).toBe(true);
    expect(await permissions(member, B)).not.toBeNull();
    expect(await counted(member)).toEqual([A, B].sort());
    expect(await fullAdmin(admin)).toBe(true);
    // Il full admin implicito resta a chi chiama: senza scope l'helper non lo conta.
    expect(await sees(admin, A)).toBe(false);
  });

  it("la persona dello scope vede A e non B; un'ALTRA persona, nella stessa query, vede B come prima", async () => {
    await runWithOAuthScope(scopeOf(member), async () => {
      expect(await sees(member, A)).toBe(true);
      expect(await sees(member, B)).toBe(false);
      expect(await permissions(member, A)).not.toBeNull();
      expect(await permissions(member, B)).toBeNull();
      expect(await counted(member)).toEqual([A]);
      expect(await sees(other, B)).toBe(true);
      expect(await permissions(other, B)).not.toBeNull();
      expect(await counted(other)).toEqual([A, B].sort());
    });
  });

  it("il full admin dello scope ha tutti i permessi su A, nessuno su B, e non è più full admin per l'SQL", async () => {
    await runWithOAuthScope(scopeOf(admin), async () => {
      expect(await sees(admin, A)).toBe(true);
      expect(await sees(admin, B)).toBe(false);
      expect(new Set(await permissions(admin, A))).toEqual(new Set(PROJECT_PERMISSIONS));
      expect(await permissions(admin, B)).toBeNull();
      expect(await fullAdmin(admin)).toBe(false);
      // Un ALTRO full admin resta full admin.
      expect(await fullAdmin(otherAdmin)).toBe(true);
    });
  });

  it("uno scope senza progetti non vede niente", async () => {
    await runWithOAuthScope(scopeOf(member, []), async () => {
      expect(await sees(member, A)).toBe(false);
      expect(await counted(member)).toEqual([]);
    });
  });

  it("lo scope si legge quando la query si costruisce: un pezzo scritto fuori vale dentro, e viceversa", async () => {
    const built = t.db.select({ v: projectAccessSql(sql`${B}::uuid`, sql`${member}::uuid`) }).from(sql`(select 1) x`);
    const inside = await runWithOAuthScope(scopeOf(member), async () => (await built)[0]!.v);
    expect(inside).toBe(false);
    expect((await built)[0]!.v).toBe(true);
  });

  it("lo store si riempie solo se aperto; `runOutsideOAuthScope` esce dallo scope", async () => {
    expect(setOAuthScope(scopeOf(member))).toBe(false);
    await runWithOAuthScopeStore(async () => {
      expect(currentOAuthScope()).toBeNull();
      expect(setOAuthScope(scopeOf(member))).toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
      expect(currentOAuthScope()?.actorId).toBe(member);
      expect(await sees(member, B)).toBe(false);
      expect(runOutsideOAuthScope(() => currentOAuthScope())).toBeNull();
    });
  });
});
