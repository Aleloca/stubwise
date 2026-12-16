import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { customFieldGroups, customFields, issueChatToolToken, milestones } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * Sviluppo prodotti, fetta 1d (review della #218, B3, decisione di 46): l'«Annulla» di un
 * traguardo creato da Claude è `deleteMilestone`, che porterebbe via in
 * cascata i valori dei campi e la storia scritti DOPO dalle persone. Se il
 * traguardo ha valori confermati o voci di storia, l'inverso si rifiuta come
 * gli altri «toccato dopo» (`changed_after`), e il traguardo resta.
 */
let t: TestDb;
let app: ReturnType<typeof buildApp>;
let projectId: string;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let n = 0;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example" });
  await seedUsers(app);
  ({ projectId } = await seedRepository(t.db));
  lead = await createUserWithSession(app, "lead-mu@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "owner", label: "Owner", type: "text", position: 1 });
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

async function createdByClaude(): Promise<{ groupId: string; milestoneId: string }> {
  const sid = ((await app.inject({ method: "POST", url: "/api/claude/conversations", headers: { cookie: lead.headers.cookie }, payload: {} })).json() as { id: string }).id;
  const tok = await issueChatToolToken(t.db, { sessionId: sid, userId: lead.id, ttlMs: 60_000 });
  const name = `Prodotto ${++n}`;
  const proposed = await app.inject({
    method: "POST",
    url: `/api/claude/conversations/${sid}/proposals`,
    headers: { authorization: `Bearer ${tok}` },
    payload: { toolUseId: `tu-mu-${n}`, actions: [{ fn: "createMilestone", args: { projectId, name } }] },
  });
  expect(proposed.statusCode, proposed.body).toBe(200);
  const proposalId = (proposed.json() as { proposalId: string }).proposalId;
  const done = await app.inject({ method: "POST", url: `/api/claude/proposals/${proposalId}/confirm`, headers: { cookie: lead.headers.cookie }, payload: {} });
  expect(done.statusCode, done.body).toBe(200);
  const [m] = await t.db.select({ id: milestones.id }).from(milestones).where(eq(milestones.name, name));
  return { groupId: (done.json() as { groupId: string }).groupId, milestoneId: m!.id };
}

/** «Annulla», confermato se lo chiede: lo stato HTTP finale. */
async function undo(groupId: string): Promise<number> {
  const res = await app.inject({ method: "POST", url: `/api/claude/groups/${groupId}/undo`, headers: { cookie: lead.headers.cookie } });
  const body = res.json() as { kind?: string; proposal?: { id: string } };
  if (body.kind !== "needs_confirmation") return res.statusCode;
  return (await app.inject({ method: "POST", url: `/api/claude/proposals/${body.proposal!.id}/confirm`, headers: { cookie: lead.headers.cookie }, payload: {} })).statusCode;
}
const exists = async (id: string) => (await t.db.select().from(milestones).where(eq(milestones.id, id))).length === 1;

describe("Annulla di un traguardo creato da Claude (B3)", () => {
  it("senza valori né storia si annulla: il traguardo se ne va", async () => {
    const { groupId, milestoneId } = await createdByClaude();
    expect(await undo(groupId)).toBe(200);
    expect(await exists(milestoneId)).toBe(false);
  });

  it("con un valore scritto dopo da una persona: changed_after, e il traguardo coi suoi valori resta", async () => {
    const { groupId, milestoneId } = await createdByClaude();
    const write = await app.inject({ method: "PATCH", url: `/api/milestones/${milestoneId}/fields`, headers: { cookie: lead.headers.cookie }, payload: { values: [{ key: "owner", value: "Anna" }] } });
    expect(write.statusCode, write.body).toBe(200);
    // Lo stato del gruppo lo dice prima ancora di provarci.
    const res = await app.inject({ method: "POST", url: `/api/claude/groups/${groupId}/undo`, headers: { cookie: lead.headers.cookie } });
    const body = res.json() as { kind?: string; proposal?: { id: string }; code?: string };
    const status =
      body.kind === "needs_confirmation"
        ? (await app.inject({ method: "POST", url: `/api/claude/proposals/${body.proposal!.id}/confirm`, headers: { cookie: lead.headers.cookie }, payload: {} })).statusCode
        : res.statusCode;
    expect(status).toBe(409);
    expect(await exists(milestoneId)).toBe(true);
  });

  it("anche un valore poi tolto (resta la storia): changed_after", async () => {
    const { groupId, milestoneId } = await createdByClaude();
    for (const value of ["Anna", null]) {
      await app.inject({ method: "PATCH", url: `/api/milestones/${milestoneId}/fields`, headers: { cookie: lead.headers.cookie }, payload: { values: [{ key: "owner", value }] } });
    }
    expect(await undo(groupId)).toBe(409);
    expect(await exists(milestoneId)).toBe(true);
  });
});
