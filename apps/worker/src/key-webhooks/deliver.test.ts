import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { apiKeys, apiKeyWebhookDeliveries, apiKeyWebhooks, encrypt, notifications, users, type Db } from "@stubwise/db";
import { seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { PublicHttpsDeps, PublicRequest } from "@stubwise/notifications";
import { dataEventEnvelopeSchema } from "@stubwise/shared";
import { deliverDueOnce, MAX_ATTEMPTS } from "./deliver.js";

// La consegna dei webhook delle chiavi (fetta 3 di «API pubbliche», Task 7), con server di resa e destinatario finti.

const KEY = randomBytes(32);
const SECRET = "whsec_segreto-di-prova";
let t: TestDb;
let db: Db;
let projectId: string;
beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
  ({ projectId } = await seedRepository(db));
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

async function* empty() {}
/** Il destinatario finto: `status` per ogni richiesta, `addresses` dal DNS. */
function destination(status = 200, addresses = ["93.184.216.34"]) {
  const seen: PublicRequest[] = [];
  const deps: PublicHttpsDeps = {
    resolve: async () => addresses,
    request: async (req) => {
      seen.push(req);
      return { status, headers: {}, body: empty() };
    },
  };
  return { deps, seen };
}
/** Il server della resa, finto. */
const renderer = (status = 200, body: unknown = { resa: true }) =>
  vi.fn(async (...args: [string | URL | Request]) => (void args, new Response(status === 200 ? JSON.stringify(body) : null, { status, headers: { "content-type": "application/json" } })));

async function setup(opts: { allProjects?: boolean; createdBy?: string; projectRolePreset?: string } = {}) {
  const hook = await seedKeyWebhook(db, {
    events: ["task.created", "task.updated", "task.deleted", "comment.deleted"],
    allProjects: opts.allProjects ?? true,
    ...(opts.projectRolePreset ? { projectRolePreset: opts.projectRolePreset } : {}),
  });
  await db.update(apiKeyWebhooks).set({ secretEncrypted: encrypt(SECRET, KEY), ...(opts.createdBy ? { createdByUserId: opts.createdBy } : {}) }).where(eq(apiKeyWebhooks.id, hook.webhookId));
  return hook;
}
async function delivery(webhookId: string, values: Partial<typeof apiKeyWebhookDeliveries.$inferInsert> = {}) {
  const [row] = await db
    .insert(apiKeyWebhookDeliveries)
    .values({ webhookId, eventId: randomUUID(), eventType: "task.updated", projectId, objectId: randomUUID(), eventPayload: { id: randomUUID(), code: "TST-1", changes: ["statusId"] }, occurredAt: new Date(), ...values })
    .returning();
  return row!;
}
const read = async (id: string) => (await db.select().from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.id, id)))[0]!;
const hookRow = async (id: string) => (await db.select().from(apiKeyWebhooks).where(eq(apiKeyWebhooks.id, id)))[0]!;
const run = (dest: PublicHttpsDeps, fetchImpl = renderer()) => deliverDueOnce({ db, encryptionKey: KEY, serverUrl: "http://server:3000", fetchImpl: fetchImpl as unknown as typeof fetch, httpsDeps: dest });
/** Una consegna sola dovuta alla volta: le altre dei test precedenti sono chiuse o non dovute. */
const onlyDue = async (id: string) => {
  await db.update(apiKeyWebhookDeliveries).set({ nextAttemptAt: new Date(Date.now() + 86_400_000) }).where(eq(apiKeyWebhookDeliveries.status, "pending"));
  await db.update(apiKeyWebhookDeliveries).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(apiKeyWebhookDeliveries.id, id));
};

describe("deliverDueOnce", () => {
  it("2xx: `sent`, firma verificabile sul corpo grezzo, header dell'evento e della consegna; `data` è la resa, `id` l'evento, `changes` presenti", async () => {
    const hook = await setup();
    const d = await delivery(hook.webhookId);
    await onlyDue(d.id);
    const dest = destination(200);
    const fetchImpl = renderer(200, { code: "TST-1", title: "Resa" });
    await run(dest.deps, fetchImpl);
    expect((await read(d.id)).status).toBe("sent");
    const req = dest.seen[0]!;
    expect(req.headers["x-stubwise-event"]).toBe("task.updated");
    expect(req.headers["x-stubwise-delivery"]).toBe(d.id);
    const [, ts, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(req.headers["x-stubwise-signature"]!)!;
    expect(createHmac("sha256", SECRET).update(`${ts}.${req.body}`).digest("hex")).toBe(v1);
    const envelope = dataEventEnvelopeSchema.parse(JSON.parse(req.body!));
    expect(envelope).toMatchObject({ id: d.eventId, type: "task.updated", projectId, changes: ["statusId"], data: { code: "TST-1", title: "Resa" } });
    expect(String(fetchImpl.mock.calls[0]![0])).toBe("http://server:3000/api/tasks/by-code/TST-1");
    expect((await hookRow(hook.webhookId)).lastSuccessAt).not.toBeNull();
  });

  it("progetto tolto dal perimetro dopo l'evento: `skipped/not_visible`, nessuna POST", async () => {
    const hook = await setup();
    await db.update(apiKeys).set({ allProjects: false }).where(eq(apiKeys.id, hook.keyId));
    const d = await delivery(hook.webhookId);
    await onlyDue(d.id);
    const dest = destination();
    await run(dest.deps);
    expect(await read(d.id)).toMatchObject({ status: "skipped", skipReason: "not_visible" });
    expect(dest.seen).toEqual([]);
  });

  it("chiave revocata: `skipped/key_inactive`", async () => {
    const hook = await setup();
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, hook.keyId));
    const d = await delivery(hook.webhookId);
    await onlyDue(d.id);
    const dest = destination();
    await run(dest.deps);
    expect(await read(d.id)).toMatchObject({ status: "skipped", skipReason: "key_inactive" });
    expect(dest.seen).toEqual([]);
  });

  it("un URL che ora risolve su 10.0.0.5: errore `blocked_address`, nessuna connessione, contatore su, ancora in attesa", async () => {
    const hook = await setup();
    const d = await delivery(hook.webhookId);
    await onlyDue(d.id);
    const dest = destination(200, ["10.0.0.5"]);
    await run(dest.deps);
    expect(await read(d.id)).toMatchObject({ status: "pending", lastError: "blocked_address", attempts: 1 });
    expect(dest.seen).toEqual([]);
    expect((await hookRow(hook.webhookId)).consecutiveFailures).toBe(1);
  });

  it("il server di resa risponde 503: nessun contatore, la consegna resta in attesa e il tentativo non conta", async () => {
    const hook = await setup();
    const d = await delivery(hook.webhookId);
    await onlyDue(d.id);
    const dest = destination();
    await run(dest.deps, renderer(503));
    expect(await read(d.id)).toMatchObject({ status: "pending", attempts: 0 });
    expect(dest.seen).toEqual([]);
    expect((await hookRow(hook.webhookId)).consecutiveFailures).toBe(0);
  });

  it("una resa che non risponde da più di 24 ore dalla consegna: `failed` con `render_unavailable`, senza contatore né POST", async () => {
    const hook = await setup();
    const d = await delivery(hook.webhookId, { createdAt: new Date(Date.now() - 25 * 3_600_000) });
    await onlyDue(d.id);
    const dest = destination();
    await run(dest.deps, renderer(503));
    expect(await read(d.id)).toMatchObject({ status: "failed", nextAttemptAt: null, lastError: "render_unavailable" });
    expect(dest.seen).toEqual([]);
    expect((await hookRow(hook.webhookId)).consecutiveFailures).toBe(0);
    // Una consegna giovane, con la stessa resa muta, resta in attesa.
    const young = await delivery(hook.webhookId, { createdAt: new Date(Date.now() - 23 * 3_600_000) });
    await onlyDue(young.id);
    await run(dest.deps, renderer(503));
    expect(await read(young.id)).toMatchObject({ status: "pending" });
  });

  it("500 del destinatario: riprova a 1′, poi a 5′", async () => {
    const hook = await setup();
    const d = await delivery(hook.webhookId);
    await onlyDue(d.id);
    await run(destination(500).deps);
    const first = await read(d.id);
    expect(first).toMatchObject({ status: "pending", lastStatusCode: 500, lastError: "http_500", attempts: 1 });
    expect(first.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(50_000);
    expect(first.nextAttemptAt!.getTime() - Date.now()).toBeLessThan(70_000);
    await onlyDue(d.id);
    await run(destination(500).deps);
    const second = await read(d.id);
    expect(second.attempts).toBe(2);
    expect(second.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(290_000);
    expect(second.nextAttemptAt!.getTime() - Date.now()).toBeLessThan(310_000);
  });

  it("l'ultimo tentativo fallito: `failed`; un 410: `failed` subito", async () => {
    const hook = await setup();
    const d = await delivery(hook.webhookId, { attempts: MAX_ATTEMPTS - 1 });
    await onlyDue(d.id);
    await run(destination(500).deps);
    expect(await read(d.id)).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
    const gone = await delivery(hook.webhookId);
    await onlyDue(gone.id);
    await run(destination(410).deps);
    expect(await read(gone.id)).toMatchObject({ status: "failed", lastStatusCode: 410 });
  });

  it("10 fallimenti di fila e nessun successo da 24 ore: webhook spento, una card all'autore, le altre in attesa `skipped`", async () => {
    const [author] = await db.insert(users).values({ email: `autore-${randomUUID().slice(0, 6)}@acme.test`, passwordHash: "x", role: "member" }).returning();
    const hook = await setup({ createdBy: author!.id });
    await db.update(apiKeyWebhooks).set({ consecutiveFailures: 9, firstFailureAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(apiKeyWebhooks.id, hook.webhookId));
    const d = await delivery(hook.webhookId);
    const other = await delivery(hook.webhookId, { nextAttemptAt: new Date(Date.now() + 3_600_000) });
    await onlyDue(d.id);
    await db.update(apiKeyWebhookDeliveries).set({ nextAttemptAt: new Date(Date.now() + 3_600_000) }).where(eq(apiKeyWebhookDeliveries.id, other.id));
    await run(destination(500).deps);
    expect(await hookRow(hook.webhookId)).toMatchObject({ enabled: false, disabledReason: "failures" });
    expect(await read(other.id)).toMatchObject({ status: "skipped", skipReason: "webhook_disabled" });
    const cards = await db.select({ userId: notifications.userId }).from(notifications).where(eq(notifications.kind, "api_key.webhook_disabled"));
    expect(cards.map((c) => c.userId)).toEqual([author!.id]);
  });

  it("`task.deleted`: `data` è la fotografia, senza resa", async () => {
    const hook = await setup();
    const id = randomUUID();
    const d = await delivery(hook.webhookId, { eventType: "task.deleted", eventPayload: { id, code: "TST-9", title: "Via" } });
    await onlyDue(d.id);
    const dest = destination();
    const fetchImpl = renderer();
    await run(dest.deps, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(JSON.parse(dest.seen[0]!.body!)).toMatchObject({ type: "task.deleted", data: { id, code: "TST-9", title: "Via" } });
    expect((await read(d.id)).status).toBe("sent");
  });

  // Review della fetta 3 (1, MEDIO): una cancellazione dice id, codice e titolo di una task; la si legge
  // con tickets.view_all O da richiedente (visibleTasksCondition del server), e così la si consegna.
  describe("task.deleted e comment.deleted: solo a chi la task la vede", () => {
    const deletion = async (type: "task.deleted" | "comment.deleted", requestedByUserId: string | null, hookId: string) => {
      const id = randomUUID();
      const eventPayload =
        type === "task.deleted"
          ? { id, code: "TST-7", title: "Riservata", requestedByUserId }
          : { id, taskId: randomUUID(), requestedByUserId };
      const d = await delivery(hookId, { eventType: type, eventPayload });
      await onlyDue(d.id);
      const dest = destination();
      await run(dest.deps);
      return { d, dest };
    };

    it.each(["task.deleted", "comment.deleted"] as const)("%s, chiave senza tickets.view_all e non richiedente: skipped/not_visible, nessuna POST", async (type) => {
      const hook = await setup({ projectRolePreset: "contributor" });
      const { d, dest } = await deletion(type, randomUUID(), hook.webhookId);
      expect(dest.seen).toHaveLength(0);
      expect(await read(d.id)).toMatchObject({ status: "skipped", skipReason: "not_visible" });
    });

    it.each(["task.deleted", "comment.deleted"] as const)("%s, chiave senza tickets.view_all ma richiedente: consegnata, senza il richiedente nei dati", async (type) => {
      const hook = await setup({ projectRolePreset: "contributor" });
      const { d, dest } = await deletion(type, hook.serviceUserId, hook.webhookId);
      expect(dest.seen).toHaveLength(1);
      expect(JSON.parse(dest.seen[0]!.body!).data).not.toHaveProperty("requestedByUserId");
      expect((await read(d.id)).status).toBe("sent");
    });

    it("con tickets.view_all (Viewer) arriva anche senza essere richiedente, e il richiedente non esce", async () => {
      const hook = await setup();
      const { dest } = await deletion("task.deleted", randomUUID(), hook.webhookId);
      expect(dest.seen).toHaveLength(1);
      expect(JSON.parse(dest.seen[0]!.body!).data).not.toHaveProperty("requestedByUserId");
    });
  });
});
