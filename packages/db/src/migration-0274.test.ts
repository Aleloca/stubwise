import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  changeLog,
  comments,
  decisionRequests,
  milestoneEvents,
  milestones,
  oauthAppProjects,
  oauthApps,
  oauthCodes,
  oauthGrants,
  oauthTokens,
  projectDecisions,
  ticketEvents,
  users,
  VIA_CLIENT_SETTING,
  VIA_OAUTH_APP_SETTING,
} from "./schema.js";
import { expectSqlState, seedTicket, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0274 («Accedi con Stubwise», sviluppo prodotti, fetta 6): le
 * tabelle delle app OAuth e `via_oauth_app_id` di DEFAULT dalla variabile di
 * transazione `stubwise.via_oauth_app_id` sulle sei tabelle di `via_client`
 * («via <app>»). Il registro resta append-only.
 */
let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

const entry = () => ({ actorEmail: "a@example.com", actorKind: "user" as const, type: "project.renamed", subjectKind: "project", subjectId: randomUUID() });

async function makeApp(name = `App ${randomUUID().slice(0, 6)}`) {
  const [app] = await t.db
    .insert(oauthApps)
    .values({ name, clientId: `stw_oci_${randomUUID()}`, secretHash: randomUUID(), redirectUris: ["https://app.example.com/cb"] })
    .returning();
  return app!;
}

describe("migrazione 0274", () => {
  it("le sei colonne prendono la variabile di transazione; fuori sono null; `via_client` resta indipendente", async () => {
    const { ticketId, projectId } = await seedTicket(t.db, { number: 274 });
    const [u] = await t.db.insert(users).values({ email: `o-${randomUUID().slice(0, 6)}@example.com`, passwordHash: "x", role: "member" }).returning({ id: users.id });
    const [m] = await t.db.insert(milestones).values({ projectId, name: "M" }).returning({ id: milestones.id });
    const appId = randomUUID();
    const rows = (tx: typeof t.db) =>
      Promise.all([
        tx.insert(comments).values({ ticketId, authorType: "user", authorId: u!.id, body: "x" }).returning({ v: comments.viaOAuthAppId, c: comments.viaClient }),
        tx.insert(ticketEvents).values({ ticketId, actorId: u!.id, kind: "title_changed" }).returning({ v: ticketEvents.viaOAuthAppId, c: ticketEvents.viaClient }),
        tx.insert(decisionRequests).values({ ticketId, askedByUserId: u!.id, askedOfUserId: u!.id, question: "?" }).returning({ v: decisionRequests.viaOAuthAppId, c: decisionRequests.viaClient }),
        tx.insert(changeLog).values(entry()).returning({ v: changeLog.viaOAuthAppId, c: changeLog.viaClient }),
        tx.insert(projectDecisions).values({ projectId, source: "manual", sourceKey: `manual:${randomUUID()}`, title: "t", decision: "d" }).returning({ v: projectDecisions.viaOAuthAppId, c: projectDecisions.viaClient }),
        tx.insert(milestoneEvents).values({ milestoneId: m!.id, projectId, actorId: u!.id, kind: "custom_field_changed" }).returning({ v: milestoneEvents.viaOAuthAppId, c: milestoneEvents.viaClient }),
      ]);
    const inside = await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config(${VIA_OAUTH_APP_SETTING}, ${appId}, true)`);
      return rows(tx as unknown as typeof t.db);
    });
    expect(inside.map((r) => r[0]!.v)).toEqual(Array(6).fill(appId));
    expect(inside.map((r) => r[0]!.c)).toEqual(Array(6).fill(null));
    const outside = await rows(t.db);
    expect(outside.map((r) => r[0]!.v)).toEqual(Array(6).fill(null));
    // Le due variabili sono indipendenti: una richiesta dell'MCP non porta un'app.
    const mcp = await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config(${VIA_CLIENT_SETTING}, 'claude_code', true)`);
      return tx.insert(changeLog).values(entry()).returning({ v: changeLog.viaOAuthAppId, c: changeLog.viaClient });
    });
    expect(mcp[0]).toEqual({ v: null, c: "claude_code" });
  });

  it("il registro resta append-only: un UPDATE diretto che scrive `via_oauth_app_id` è rifiutato", async () => {
    const [row] = await t.db.insert(changeLog).values(entry()).returning();
    await expect(t.db.update(changeLog).set({ viaOAuthAppId: randomUUID() }).where(eq(changeLog.id, row!.id))).rejects.toThrow();
  });

  it("app: nome 1–80, da 1 a 5 URL di ritorno, nome unico fra le attive (non fra le disattivate)", async () => {
    const base = { clientId: `stw_oci_${randomUUID()}`, secretHash: randomUUID() };
    await expectSqlState(t.db.insert(oauthApps).values({ ...base, name: "  ", redirectUris: ["https://a.example.com"] }), "23514");
    await expectSqlState(t.db.insert(oauthApps).values({ ...base, name: "A", redirectUris: [] }), "23514");
    await expectSqlState(
      t.db.insert(oauthApps).values({ ...base, name: "A", redirectUris: Array.from({ length: 6 }, (_, i) => `https://a.example.com/${i}`) }),
      "23514",
    );
    const first = await makeApp("Doppia");
    await expectSqlState(makeApp(" doppia "), "23505");
    await t.db.update(oauthApps).set({ disabledAt: new Date() }).where(eq(oauthApps.id, first.id));
    await expect(makeApp("Doppia")).resolves.toBeTruthy();
  });

  it("consenso: uno vivo per persona e app; codici e token legati e coi loro CHECK", async () => {
    const { projectId } = await seedTicket(t.db, { number: 2741 });
    const [u] = await t.db.insert(users).values({ email: `g-${randomUUID().slice(0, 6)}@example.com`, passwordHash: "x", role: "member" }).returning({ id: users.id });
    const app = await makeApp();
    await t.db.insert(oauthAppProjects).values({ appId: app.id, projectId });
    const [grant] = await t.db.insert(oauthGrants).values({ appId: app.id, userId: u!.id, projectIds: [projectId] }).returning();
    await expectSqlState(t.db.insert(oauthGrants).values({ appId: app.id, userId: u!.id, projectIds: [projectId] }), "23505");
    await t.db.update(oauthGrants).set({ revokedAt: new Date() }).where(eq(oauthGrants.id, grant!.id));
    await expect(t.db.insert(oauthGrants).values({ appId: app.id, userId: u!.id, projectIds: [projectId] }).returning()).resolves.toHaveLength(1);

    await t.db.insert(oauthCodes).values({
      appId: app.id,
      userId: u!.id,
      grantId: grant!.id,
      codeHash: randomUUID(),
      codeChallenge: "c".repeat(43),
      redirectUri: "https://app.example.com/cb",
      expiresAt: new Date(Date.now() + 120_000),
    });
    const token = { grantId: grant!.id, familyId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) };
    await expectSqlState(t.db.insert(oauthTokens).values({ ...token, kind: "other" as never, tokenHash: randomUUID() }), "23514");
    await expectSqlState(t.db.insert(oauthTokens).values({ ...token, kind: "access", tokenHash: randomUUID(), usedAt: new Date() }), "23514");
    await expect(t.db.insert(oauthTokens).values({ ...token, kind: "refresh", tokenHash: randomUUID(), usedAt: new Date() }).returning()).resolves.toHaveLength(1);
  });
});
