import { randomUUID } from "node:crypto";
import {
  agentRuns,
  emailMessages,
  googleAccounts,
  googleWorkspaces,
  instanceSettings,
  users,
  type Db,
} from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentRunResult, UsageTag } from "../agent/runner.js";
import type { ResolvedProvider } from "../providers/chain.js";
import { fakeSelect } from "../providers/select-fake.js";
import {
  countClassifyRunsSince,
  fmtUsd,
  loadAccountEmail,
  loadMonthlyBudgetUsd,
  runMailAgent,
  threadClassifiedRecently,
} from "./classify.js";

/**
 * GLI AIUTI CONDIVISI dei run della posta (`classify.ts`). La classificazione
 * di prima (v1) è uscita il 29 nov 2026 e con lei i suoi test; restano qui
 * quelli delle funzioni che la classificazione nuova (`classify-v2.ts`) e gli
 * altri run Google usano ancora: la scelta dell'account di un run
 * ({@link runMailAgent}) e le letture dei tetti di costo.
 */

vi.setConfig({ testTimeout: 60_000 });

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
}, 120_000);

afterEach(async () => {
  await db.delete(agentRuns);
  await db.delete(emailMessages);
  await db.delete(googleAccounts);
  await db.delete(googleWorkspaces);
  await db.delete(users);
  // Il tetto di budget mensile vive sul singleton seedato dalle migrazioni:
  // chi lo tocca lo rimette a `null` (nessun tetto), il default.
  await db.update(instanceSettings).set({ monthlyBudgetUsd: null }).where(eq(instanceSettings.id, 1));
});

afterAll(async () => {
  await testDb.stop();
});

async function seedAccount(): Promise<typeof googleAccounts.$inferSelect> {
  const [user] = await db
    .insert(users)
    .values({ email: `u-${randomUUID()}@acme.com`, passwordHash: "x", role: "member" })
    .returning({ id: users.id });
  const [workspace] = await db
    .insert(googleWorkspaces)
    .values({ name: "Acme", domains: ["acme.com"], clientId: "client-id", clientSecretEncrypted: "blob" })
    .returning({ id: googleWorkspaces.id });
  const [account] = await db
    .insert(googleAccounts)
    .values({
      userId: user!.id,
      workspaceId: workspace!.id,
      email: `casella-${randomUUID()}@acme.com`,
      googleSub: `sub-${randomUUID()}`,
      refreshTokenEncrypted: "blob",
    })
    .returning();
  return account!;
}

async function seedMessage(
  accountId: string,
  overrides: Partial<typeof emailMessages.$inferInsert> = {},
): Promise<typeof emailMessages.$inferSelect> {
  const [row] = await db
    .insert(emailMessages)
    .values({
      accountId,
      gmailMessageId: `gm-${randomUUID()}`,
      threadId: `th-${randomUUID()}`,
      fromAddress: "cliente@cliente.com",
      toAddresses: ["operatore@acme.com"],
      receivedAt: new Date("2026-09-07T08:00:00.000Z"),
      ...overrides,
    })
    .returning();
  return row!;
}

/** Un run `email_classify` a mano, per simulare classificazioni già avvenute. */
async function seedClassifyRun(messageId: string): Promise<void> {
  await db.insert(agentRuns).values({
    emailMessageId: messageId,
    operation: "mail_classify",
    phase: "email_classify",
    model: "haiku",
  });
}

/** I consumi di un run: senza almeno un modello `recordUsage` non scrive nessuna riga. */
const USAGE: AgentRunResult["usage"] = {
  totalCostUsd: 0.002,
  models: [{ model: "claude-haiku", inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.002 }],
};
const OK: AgentRunResult = { output: "{}", exitCode: 0, usage: USAGE };

describe("countClassifyRunsSince: il tetto giornaliero di una casella", () => {
  it("conta le classificazioni E i giudizi a parte di «Clienti in attesa» (J2) della casella", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);
    await seedClassifyRun(message.id);
    await db.insert(agentRuns).values({ operation: "mail_reply_judgment", emailMessageId: message.id, model: "haiku" });

    expect(await countClassifyRunsSince(db, account.id, 24)).toBe(2);
  });

  it("le righe di consumo NON di classificazione non lo erodono, nemmeno con l'owner della casella", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);
    await seedClassifyRun(message.id);
    for (const operation of ["daily_report", "weekly_brief", "docs_nightly", "backlog_intake"] as const) {
      await db.insert(agentRuns).values({ operation, model: "haiku" });
    }
    // Una riga della STESSA casella (owner `email_message_id`) senza la phase:
    // è la phase, non l'owner, a dire «classificazione».
    await db.insert(agentRuns).values({ operation: "summary", emailMessageId: message.id, model: "haiku" });

    expect(await countClassifyRunsSince(db, account.id, 24)).toBe(1);
  });

  it("non conta le classificazioni di un'ALTRA casella", async () => {
    const mine = await seedAccount();
    const other = await seedAccount();
    await seedClassifyRun((await seedMessage(other.id)).id);

    expect(await countClassifyRunsSince(db, mine.id, 24)).toBe(0);
    expect(await countClassifyRunsSince(db, other.id, 24)).toBe(1);
  });
});

describe("threadClassifiedRecently: il cooldown per thread", () => {
  it("vero solo per il thread che ha appena avuto una classificazione", async () => {
    const account = await seedAccount();
    const classified = await seedMessage(account.id);
    const quiet = await seedMessage(account.id);
    await seedClassifyRun(classified.id);

    expect(await threadClassifiedRecently(db, classified.threadId, 60)).toBe(true);
    expect(await threadClassifiedRecently(db, quiet.threadId, 60)).toBe(false);
  });

  it("un giudizio J2 sul thread non è una classificazione", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);
    await db.insert(agentRuns).values({ operation: "mail_reply_judgment", emailMessageId: message.id, model: "haiku" });

    expect(await threadClassifiedRecently(db, message.threadId, 60)).toBe(false);
  });
});

describe("runMailAgent: la scelta dell'account di un run della posta", () => {
  const FIRST: ResolvedProvider = { id: "acc-1", kind: "account", secret: "tok-1" };
  const SECOND: ResolvedProvider = { id: "acc-2", kind: "account", secret: "tok-2" };
  const LIMIT: AgentRunResult = { output: "You've hit your session limit · resets 6pm (UTC)", exitCode: 1, usage: USAGE };

  it("primo account al limite → usato il secondo", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);
    const replies = [LIMIT, OK];
    const used: (string | undefined)[] = [];

    const run = await runMailAgent({ db, select: fakeSelect(db, [FIRST, SECOND]) }, message.id, null, async (provider) => {
      used.push(provider?.id);
      return replies.shift()!;
    });

    expect(run.kind).toBe("ran");
    expect(used).toEqual(["acc-1", "acc-2"]);
    // È il risultato del SECONDO account a tornare, non il limite del primo.
    expect(run.kind === "ran" ? run.result.exitCode : null).toBe(0);
  });

  it("un run al limite si conta comunque: un run pagato erode tetto e budget anche quando è inservibile", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);

    const run = await runMailAgent({ db, select: fakeSelect(db, "legacy") }, message.id, null, async () => LIMIT);

    expect(run.kind).toBe("failed");
    const rows = await db.select().from(agentRuns);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phase: "email_classify", emailMessageId: message.id, operation: "mail_classify" });
    expect(await countClassifyRunsSince(db, account.id, 24)).toBe(1);
  });

  it("nessun account disponibile → `deferred`, nessun run", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);
    let calls = 0;

    const run = await runMailAgent({ db, select: fakeSelect(db, { emptyReason: "all_limited" }) }, message.id, null, async () => {
      calls += 1;
      return OK;
    });

    expect(run.kind).toBe("deferred");
    expect(calls).toBe(0);
    expect(await db.select().from(agentRuns)).toHaveLength(0);
  });

  it("auth storica al limite → `failed` con il testo del limite, mai «exit N»", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);

    const run = await runMailAgent({ db, select: fakeSelect(db, "legacy") }, message.id, null, async () => LIMIT);

    expect(run.kind).toBe("failed");
    expect(run.kind === "failed" ? run.reason : "").toContain("al limite");
  });

  it("il tag d'uso: la classificazione conta per il tetto, il riassunto di riunione e il calendario no", async () => {
    const account = await seedAccount();
    const message = await seedMessage(account.id);
    const tags: UsageTag[] = [];
    const record = async (_provider: ResolvedProvider | undefined, usage: UsageTag) => {
      tags.push(usage);
      return OK;
    };
    const deps = { db, select: fakeSelect(db, "legacy") };

    await runMailAgent(deps, message.id, null, record);
    await runMailAgent(deps, message.id, null, record, "meeting_summary");
    await runMailAgent(deps, null, null, record, "calendar_classify");

    expect(tags[0]).toMatchObject({ operation: "mail_classify", phase: "email_classify", emailMessageId: message.id, record: false });
    expect(tags[1]).toMatchObject({ operation: "meeting_summary", emailMessageId: message.id, record: false });
    expect(tags[1]).not.toHaveProperty("phase");
    expect(tags[2]).toMatchObject({ operation: "mail_classify", phase: "calendar_classify", record: false });
    expect(tags[2]).not.toHaveProperty("emailMessageId");
    // Solo la classificazione della posta erode il tetto giornaliero.
    expect(await countClassifyRunsSince(db, account.id, 24)).toBe(1);
  });
});

describe("le letture dei tetti di costo", () => {
  it("loadMonthlyBudgetUsd: `null` senza tetto, il numero quando è configurato", async () => {
    expect(await loadMonthlyBudgetUsd(db)).toBeNull();
    await db.update(instanceSettings).set({ monthlyBudgetUsd: "10" }).where(eq(instanceSettings.id, 1));
    expect(await loadMonthlyBudgetUsd(db)).toBe(10);
  });

  it("loadAccountEmail: l'indirizzo della casella, l'id se la riga non c'è più", async () => {
    const account = await seedAccount();
    expect(await loadAccountEmail(db, account.id)).toBe(account.email);
    const gone = randomUUID();
    expect(await loadAccountEmail(db, gone)).toBe(gone);
  });

  it("fmtUsd: quattro decimali, come il log del budget dei fix", () => {
    expect(fmtUsd(12)).toBe("12.0000");
    expect(fmtUsd(0.5)).toBe("0.5000");
  });
});
