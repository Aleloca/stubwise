import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiKeyWebhookDeliveries, apiKeyWebhooks, apiKeys, backlogItems, dataEvents, tickets } from "./schema.js";
import { expectSqlState, seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0260 (webhook delle chiavi API, fetta 3 di «API pubbliche»):
 * l'outbox `data_events`, le tabelle dei webhook e delle consegne,
 * `data_publish_event` che scrive solo se un webhook acceso vuole il tipo.
 */
let t: TestDb;
let n = 1;
beforeAll(async () => {
  t = await startTestDb();
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const ticket = (projectId: string) =>
  t.db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning();
const eventsOf = (projectId: string) => t.db.select({ type: dataEvents.type }).from(dataEvents).where(eq(dataEvents.projectId, projectId));

describe("migrazione 0260", () => {
  it("nessun webhook acceso: nessuna riga in data_events", async () => {
    const { projectId } = await seedRepository(t.db);
    await ticket(projectId);
    expect(await eventsOf(projectId)).toEqual([]);
  });

  it("un webhook acceso su `task.created`: un INSERT di task scrive UN evento, una richiesta nessuno", async () => {
    const hook = await seedKeyWebhook(t.db, { events: ["task.created"] });
    const { projectId } = await seedRepository(t.db);
    await ticket(projectId);
    await t.db.insert(backlogItems).values({ projectId, title: "R", document: "", source: "manual" });
    expect(await eventsOf(projectId)).toEqual([{ type: "task.created" }]);
    await t.db.delete(apiKeys).where(eq(apiKeys.id, hook.keyId));
  });

  it("un webhook spento non fa scrivere niente", async () => {
    const hook = await seedKeyWebhook(t.db, { events: ["task.created"], enabled: false });
    const { projectId } = await seedRepository(t.db);
    await ticket(projectId);
    expect(await eventsOf(projectId)).toEqual([]);
    await t.db.delete(apiKeys).where(eq(apiKeys.id, hook.keyId));
  });

  it("i CHECK: URL non https, nessun evento, motivo di spegnimento ignoto, tipo di evento ignoto, stato di consegna ignoto", async () => {
    const hook = await seedKeyWebhook(t.db, { events: ["task.created"] });
    await expectSqlState(t.db.update(apiKeyWebhooks).set({ url: "http://x" }).where(eq(apiKeyWebhooks.id, hook.webhookId)), "23514");
    await expectSqlState(t.db.update(apiKeyWebhooks).set({ events: [] }).where(eq(apiKeyWebhooks.id, hook.webhookId)), "23514");
    await expectSqlState(t.db.update(apiKeyWebhooks).set({ disabledReason: "boh" as "manual" }).where(eq(apiKeyWebhooks.id, hook.webhookId)), "23514");
    await expectSqlState(t.db.insert(dataEvents).values({ type: "task.exploded", projectId: randomUUID() }), "23514");
    const base = { webhookId: hook.webhookId, eventId: randomUUID(), eventType: "task.created", projectId: randomUUID(), occurredAt: new Date() };
    await expectSqlState(t.db.insert(apiKeyWebhookDeliveries).values({ ...base, status: "boh" as "pending" }), "23514");
    // Una consegna per evento e webhook; un rinvio (`resend_of`) è un'altra riga.
    const [first] = await t.db.insert(apiKeyWebhookDeliveries).values(base).returning();
    await expectSqlState(t.db.insert(apiKeyWebhookDeliveries).values(base), "23505");
    await t.db.insert(apiKeyWebhookDeliveries).values({ ...base, resendOf: first!.id });
    await t.db.delete(apiKeys).where(eq(apiKeys.id, hook.keyId));
  });

  it("cancellare la chiave cancella webhook e consegne", async () => {
    const hook = await seedKeyWebhook(t.db, { events: ["task.created"] });
    await t.db.insert(apiKeyWebhookDeliveries).values({ webhookId: hook.webhookId, eventId: randomUUID(), eventType: "task.created", projectId: randomUUID(), occurredAt: new Date() });
    await t.db.delete(apiKeys).where(eq(apiKeys.id, hook.keyId));
    expect(await t.db.select().from(apiKeyWebhooks).where(eq(apiKeyWebhooks.id, hook.webhookId))).toEqual([]);
    expect(await t.db.select().from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.webhookId, hook.webhookId))).toEqual([]);
  });
});
