import { randomUUID } from "node:crypto";
import { emailMessages, emailProposalRecipients, emailProposals, googleAccounts, googleWorkspaces, notifications, projects, users, type Db } from "@stubwise/db";
import { deleteAllProjects, startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseCloseChooseArgs, runCloseChooseWithoutWork } from "./close-choose-without-work.js";

/**
 * La pulizia delle «Quale progetto?» SENZA lavoro già aperte (0263, Task 15):
 * solo con gli id espliciti, solo una «Quale progetto?» aperta senza azioni,
 * con l'esito `no_work` ritrovabile anche dalla mail.
 */

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
}, 120_000);
afterEach(async () => {
  await db.delete(emailProposalRecipients);
  await db.delete(notifications);
  await db.delete(emailProposals);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
  await deleteAllProjects(db);
});
afterAll(async () => {
  await testDb.stop();
});

async function scenario(classification: Record<string, unknown>) {
  const [u] = await db.insert(users).values({ email: `ada-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" } as typeof users.$inferInsert).returning();
  const [project] = await db.insert(projects).values({ name: "Brevia", slug: `brevia-${randomUUID().slice(0, 8)}`, ingestionKey: randomUUID() }).returning({ id: projects.id });
  const [ws] = await db.insert(googleWorkspaces).values({ name: "A", domains: ["acme.com"], clientId: "c", clientSecretEncrypted: "s" }).returning();
  const [account] = await db.insert(googleAccounts).values({ userId: u!.id, workspaceId: ws!.id, email: `box-${randomUUID()}@acme.com`, googleSub: randomUUID(), refreshTokenEncrypted: "r" }).returning();
  const [message] = await db
    .insert(emailMessages)
    .values({ accountId: account!.id, gmailMessageId: `g-${randomUUID()}`, threadId: `t-${randomUUID()}`, fromAddress: "it@example.com", toAddresses: [], receivedAt: new Date(), status: "classified", classificationState: "done" })
    .returning();
  const [p] = await db
    .insert(emailProposals)
    .values({ emailMessageId: message!.id, projectId: project!.id, audience: "mail_recipients", status: "proposed", classification })
    .returning({ id: emailProposals.id });
  const [card] = await db.insert(notifications).values({ userId: u!.id, kind: "google.proposal", event: { kind: "google.proposal", proposalId: p!.id }, status: "open" }).returning({ id: notifications.id });
  await db.insert(emailProposalRecipients).values({ proposalId: p!.id, userId: u!.id, notificationId: card!.id });
  return { proposalId: p!.id, messageId: message!.id, cardId: card!.id, projectId: project!.id };
}

const choose = (projectId: string) => ({ version: 2, summary: "Avviso sull'account Google", actions: [], choose: { projectIds: [projectId, randomUUID()] } });
const proposalRow = async (id: string) => (await db.select().from(emailProposals).where(eq(emailProposals.id, id)))[0]!;
const messageRow = async (id: string) => (await db.select().from(emailMessages).where(eq(emailMessages.id, id)))[0]!;
const cardStatus = async (id: string) => (await db.select({ status: notifications.status }).from(notifications).where(eq(notifications.id, id)))[0]!.status;

describe("close-choose-without-work", () => {
  it("argomenti: --proposal obbligatorio e uuid, ripetibile, --dry", () => {
    expect(() => parseCloseChooseArgs([])).toThrow();
    expect(() => parseCloseChooseArgs(["--proposal", "c02a7701"])).toThrow();
    const a = randomUUID();
    const b = randomUUID();
    expect(parseCloseChooseArgs(["--proposal", a, `--proposal=${b}`, "--dry"])).toEqual({ proposalIds: [a, b], dry: true });
  });

  it("chiude una «Quale progetto?» aperta senza azioni: `ignored` con `no_work`, card chiusa, la mail porta lo stesso esito; la seconda volta `not_open`", async () => {
    const s = await scenario({});
    await db.update(emailProposals).set({ classification: choose(s.projectId) }).where(eq(emailProposals.id, s.proposalId));
    const lines: string[] = [];

    expect(await runCloseChooseWithoutWork(db, { proposalIds: [s.proposalId], dry: false }, (l) => lines.push(l))).toBe(0);

    expect(await proposalRow(s.proposalId)).toMatchObject({ status: "ignored", outcome: { type: "no_work", by: "cleanup" } });
    expect(await cardStatus(s.cardId)).not.toBe("open");
    expect(await messageRow(s.messageId)).toMatchObject({ status: "ignored", outcome: { type: "no_work", by: "cleanup" } });
    expect(lines[0]).toContain("chiusa come senza lavoro; card chiuse: 1");
    expect(await runCloseChooseWithoutWork(db, { proposalIds: [s.proposalId], dry: false }, (l) => lines.push(l))).toBe(1);
    expect(lines[1]).toContain("NON chiusa (not_open)");
  });

  it("--dry non scrive niente", async () => {
    const s = await scenario({});
    await db.update(emailProposals).set({ classification: choose(s.projectId) }).where(eq(emailProposals.id, s.proposalId));
    const lines: string[] = [];
    expect(await runCloseChooseWithoutWork(db, { proposalIds: [s.proposalId], dry: true }, (l) => lines.push(l))).toBe(0);
    expect(lines[0]).toContain("(dry) chiuderebbe");
    expect((await proposalRow(s.proposalId)).status).toBe("proposed");
    expect(await cardStatus(s.cardId)).toBe("open");
  });

  it("non tocca una proposta normale né una «Quale progetto?» con azioni", async () => {
    const normal = await scenario({ version: 2, summary: "x", actions: [{ type: "create_task", args: { title: "Fare" } }] });
    const withActions = await scenario({});
    await db.update(emailProposals).set({ classification: { ...choose(withActions.projectId), actions: [{ type: "create_task", args: { title: "Fare" } }] } }).where(eq(emailProposals.id, withActions.proposalId));
    const lines: string[] = [];
    expect(await runCloseChooseWithoutWork(db, { proposalIds: [normal.proposalId, withActions.proposalId, randomUUID()], dry: false }, (l) => lines.push(l))).toBe(3);
    expect(lines[0]).toContain("not_choose");
    expect(lines[1]).toContain("has_actions");
    expect(lines[2]).toContain("not_found");
    expect((await proposalRow(normal.proposalId)).status).toBe("proposed");
    expect((await proposalRow(withActions.proposalId)).status).toBe("proposed");
  });
});
