import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { apiKeyProjects, apiKeys, apiKeyWebhookDeliveries, dataEvents, tickets, type Db } from "@stubwise/db";
import { seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { fanOutDataEvents } from "./fanout.js";

// Lo smistamento degli eventi sui dati verso i webhook delle chiavi (fetta 3 di «API pubbliche», Task 7).

let t: TestDb;
let db: Db;
let n = 1;
beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const ticket = async (projectId: string) =>
  (await db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!;
const deliveriesOf = (webhookId: string) =>
  db.select({ eventType: apiKeyWebhookDeliveries.eventType, projectId: apiKeyWebhookDeliveries.projectId, payload: apiKeyWebhookDeliveries.eventPayload }).from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.webhookId, webhookId));
const drain = async () => {
  while ((await fanOutDataEvents({ db })) > 0);
};

describe("fanOutDataEvents", () => {
  it("un evento di un progetto fuori dal perimetro: nessuna consegna; uno dentro sì", async () => {
    const { projectId: inside } = await seedRepository(db);
    const { projectId: outside } = await seedRepository(db);
    const hook = await seedKeyWebhook(db, { events: ["task.created"], allProjects: false });
    await db.insert(apiKeyProjects).values({ apiKeyId: hook.keyId, projectId: inside });
    await ticket(outside);
    await ticket(inside);
    await drain();
    expect((await deliveriesOf(hook.webhookId)).map((d) => d.projectId)).toEqual([inside]);
  });

  it("una chiave «tutti»: consegna anche per un progetto creato dopo la chiave", async () => {
    const hook = await seedKeyWebhook(db, { events: ["task.created"], allProjects: true });
    const { projectId: later } = await seedRepository(db);
    await ticket(later);
    await drain();
    expect((await deliveriesOf(hook.webhookId)).map((d) => d.projectId)).toContain(later);
  });

  it("due `task.updated` della stessa task prima dell'invio: una consegna, coi `changes` uniti", async () => {
    const { projectId } = await seedRepository(db);
    const hook = await seedKeyWebhook(db, { events: ["task.updated"], allProjects: true });
    const tk = await ticket(projectId);
    await db.update(tickets).set({ title: "Uno" }).where(eq(tickets.id, tk.id));
    await drain();
    await db.update(tickets).set({ priority: "high" }).where(eq(tickets.id, tk.id));
    await drain();
    const got = (await deliveriesOf(hook.webhookId)).filter((d) => (d.payload as { id: string }).id === tk.id);
    expect(got).toHaveLength(1);
    expect([...((got[0]!.payload as { changes: string[] }).changes)].sort()).toEqual(["priority", "title"]);
  });

  it("un rinvio manuale in attesa non assorbe un `task.updated` nuovo: nuova consegna, e il rinvio resta com'era", async () => {
    const { projectId } = await seedRepository(db);
    const hook = await seedKeyWebhook(db, { events: ["task.updated"], allProjects: true });
    const tk = await ticket(projectId);
    await db.update(tickets).set({ title: "Uno" }).where(eq(tickets.id, tk.id));
    await drain();
    // La consegna è andata; qualcuno la rinvia a mano (una riga nuova con `resend_of`, mai tentata).
    const [original] = await db.select().from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.webhookId, hook.webhookId));
    await db.update(apiKeyWebhookDeliveries).set({ status: "sent", attempts: 1 }).where(eq(apiKeyWebhookDeliveries.id, original!.id));
    const { id: _id, createdAt: _c, ...rest } = original!;
    void _id;
    void _c;
    const [resend] = await db.insert(apiKeyWebhookDeliveries).values({ ...rest, status: "pending", attempts: 0, resendOf: original!.id }).returning();
    await db.update(tickets).set({ priority: "high" }).where(eq(tickets.id, tk.id));
    await drain();
    const rows = await db.select().from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.webhookId, hook.webhookId));
    const pending = rows.filter((r) => r.status === "pending");
    expect(pending).toHaveLength(2);
    const fresh = pending.find((r) => r.resendOf === null)!;
    expect((fresh.eventPayload as { changes: string[] }).changes).toEqual(["priority"]);
    const kept = rows.find((r) => r.id === resend!.id)!;
    expect((kept.eventPayload as { changes: string[] }).changes).toEqual(["title"]);
  });

  it("secondo giro: niente doppioni, e gli eventi sono smistati", async () => {
    const { projectId } = await seedRepository(db);
    const hook = await seedKeyWebhook(db, { events: ["task.created"], allProjects: true });
    await ticket(projectId);
    await drain();
    const before = (await deliveriesOf(hook.webhookId)).length;
    await db.update(dataEvents).set({ dispatchedAt: null }).where(eq(dataEvents.projectId, projectId));
    await drain();
    expect((await deliveriesOf(hook.webhookId)).length).toBe(before);
    expect(await db.select().from(dataEvents).where(and(eq(dataEvents.projectId, projectId)))).not.toEqual([]);
  });

  it("una chiave revocata non riceve consegne", async () => {
    const { projectId } = await seedRepository(db);
    const hook = await seedKeyWebhook(db, { events: ["task.created"], allProjects: true });
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, hook.keyId));
    await ticket(projectId);
    await drain();
    expect(await deliveriesOf(hook.webhookId)).toEqual([]);
  });
});
