import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  apiKeyWebhookDeliveries,
  apiKeyWebhooks,
  decisionRequests,
  driveFolders,
  encrypt,
  milestones,
  projectClients,
  projectDecisions,
  ticketLinks,
  tickets,
  users,
  type Db,
} from "@stubwise/db";
import { seedDecisionRequest, seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import type { PublicHttpsDeps, PublicRequest } from "@stubwise/notifications";
import { dataEventEnvelopeSchema, type DataEventEnvelope } from "@stubwise/shared";
import { deliverDueOnce } from "./deliver.js";
import { fanOutDataEvents } from "./fanout.js";

/**
 * Sviluppo prodotti, fetta 7 (verifica b): la catena dei webhook per i tipi
 * nuovi, dal trigger alla busta. Fatto nel DB → `data_events` → smistamento →
 * resa (la rotta giusta per tipo, chiesta al server; qui un server finto che
 * risponde col percorso) → busta firmata al destinatario. Che la rotta di resa
 * dia lo stesso JSON della GET con la chiave lo prova il server
 * (`auth/webhook-render.test.ts`).
 */
const KEY = randomBytes(32);
const SERVER = "http://server:3000";
let t: TestDb;
let db: Db;
let projectId: string;
let userId: string;
let n = 1;
/** I tipi del webhook, nell'ordine in cui il test li aspetta. */
const TYPES = [
  "task.updated",
  "milestone.created",
  "milestone.updated",
  "milestone.deleted",
  "decision_request.created",
  "decision_request.answered",
  "decision_request.withdrawn",
  "decision.recorded",
  "decision.updated",
  "company.created",
  "company.updated",
  "company.archived",
];

beforeAll(async () => {
  t = await startTestDb();
  db = t.db;
  ({ projectId } = await seedRepository(db));
  userId = (await db.insert(users).values({ email: `p-${randomUUID()}@acme.test`, passwordHash: "x", role: "member" }).returning())[0]!.id;
  const hook = await seedKeyWebhook(db, { events: TYPES });
  await db.update(apiKeyWebhooks).set({ secretEncrypted: encrypt("whsec_prova", KEY) }).where(eq(apiKeyWebhooks.id, hook.webhookId));
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

async function* empty() {}
/** Smista e consegna tutto; restituisce le buste arrivate al destinatario, per tipo (l'ordine non è garantito). */
async function flush(render: (path: string) => Response = (path) => Response.json({ path })) {
  while ((await fanOutDataEvents({ db })) > 0);
  await db.update(apiKeyWebhookDeliveries).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(apiKeyWebhookDeliveries.status, "pending"));
  const seen: PublicRequest[] = [];
  const deps: PublicHttpsDeps = {
    resolve: async () => ["93.184.216.34"],
    request: async (req) => {
      seen.push(req);
      return { status: 200, headers: {}, body: empty() };
    },
  };
  const fetchImpl = vi.fn(async (input: string | URL | Request) => render(new URL(String(input)).pathname));
  while ((await deliverDueOnce({ db, encryptionKey: KEY, serverUrl: SERVER, fetchImpl: fetchImpl as unknown as typeof fetch, httpsDeps: deps })) > 0);
  const order = (type: string) => TYPES.indexOf(type);
  return seen
    .map((r) => dataEventEnvelopeSchema.parse(JSON.parse(r.body!)) as DataEventEnvelope & { data: { path?: string } })
    .sort((x, y) => order(x.type) - order(y.type));
}

const ticket = async () => (await db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!;

describe("la catena dei webhook della fetta 7", () => {
  it("traguardo: creato e cambiato con la resa su `/api/milestones/:id`; eliminato con la fotografia", async () => {
    const [m] = await db.insert(milestones).values({ projectId, name: "Lancio" }).returning();
    let got = await flush();
    expect(got.map((e) => [e.type, e.data.path])).toEqual([["milestone.created", `/api/milestones/${m!.id}`]]);
    await db.update(milestones).set({ name: "Lancio 2" }).where(eq(milestones.id, m!.id));
    got = await flush();
    expect(got).toMatchObject([{ type: "milestone.updated", projectId, changes: ["name"], data: { path: `/api/milestones/${m!.id}` } }]);
    await db.delete(milestones).where(eq(milestones.id, m!.id));
    got = await flush();
    expect(got).toMatchObject([{ type: "milestone.deleted", data: { id: m!.id, projectId, name: "Lancio 2" } }]);
  });

  it("legami: un `task.updated` `[\"links\"]` per task, resa per codice", async () => {
    const [a, b] = [await ticket(), await ticket()];
    await flush();
    await db.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "blocks" });
    const got = await flush();
    expect(got.map((e) => e.type)).toEqual(["task.updated", "task.updated"]);
    expect(got.every((e) => (e.changes ?? []).join() === "links")).toBe(true);
    expect(got.map((e) => e.data.path).every((p) => /^\/api\/tasks\/by-code\/[^/]+-\d+$/.test(p ?? ""))).toBe(true);
  });

  it("richiesta di decisione: aperta e risposta, resa su `/api/decisions/:id`", async () => {
    const tk = await ticket();
    await flush();
    const { id } = await seedDecisionRequest(db, { ticketId: tk.id, askedOfUserId: userId, options: ["Sì", "No"] });
    await db.update(decisionRequests).set({ answeredAt: new Date(), answerOptionIndex: 0, answeredByUserId: userId }).where(eq(decisionRequests.id, id));
    const got = await flush();
    expect(got.map((e) => [e.type, e.data.path])).toEqual([
      ["decision_request.created", `/api/decisions/${id}`],
      ["decision_request.answered", `/api/decisions/${id}`],
    ]);
  });

  it("una richiesta su una task che la chiave non vede (404 della resa): `skipped` `not_visible`, nessuna busta", async () => {
    const tk = await ticket();
    await flush();
    const { id } = await seedDecisionRequest(db, { ticketId: tk.id, askedOfUserId: userId });
    const got = await flush(() => new Response(JSON.stringify({ code: "not_found", message: "Not found" }), { status: 404 }));
    expect(got).toEqual([]);
    const rows = await db.select().from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.objectId, id));
    expect(rows.map((r) => [r.status, r.skipReason])).toEqual([["skipped", "not_visible"]]);
  });

  it("registro: registrata e superata, resa su `/api/projects/:p/decisions/:id`", async () => {
    const [d] = await db.insert(projectDecisions).values({ projectId, source: "manual", sourceKey: `manual:${randomUUID()}`, title: "t", decision: "d" }).returning();
    let got = await flush();
    expect(got.map((e) => [e.type, e.data.path])).toEqual([["decision.recorded", `/api/projects/${projectId}/decisions/${d!.id}`]]);
    await db.update(projectDecisions).set({ title: "t2" }).where(eq(projectDecisions.id, d!.id));
    got = await flush();
    expect(got).toMatchObject([{ type: "decision.updated", changes: ["title"] }]);
  });

  it("azienda: creata, cambiata, archiviata, resa su `/api/projects/:p/clients/:id`; eliminata dopo l'evento è `gone`", async () => {
    const [f] = await db.insert(driveFolders).values({ projectId, name: `F${n++}` }).returning();
    const [c] = await db.insert(projectClients).values({ projectId, name: "Fornitrice", rootFolderId: f!.id }).returning();
    await db.update(projectClients).set({ roles: ["supplier"] as never }).where(eq(projectClients.id, c!.id));
    await db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, c!.id));
    const got = await flush();
    const path = `/api/projects/${projectId}/clients/${c!.id}`;
    expect(got.map((e) => [e.type, e.data.path])).toEqual([
      ["company.created", path],
      ["company.updated", path],
      ["company.archived", path],
    ]);

    const [g] = await db.insert(projectClients).values({ projectId, name: "Sparita", rootFolderId: f!.id }).returning();
    while ((await fanOutDataEvents({ db })) > 0);
    await db.delete(projectClients).where(eq(projectClients.id, g!.id));
    const after = await flush(() => new Response(JSON.stringify({ code: "not_found", message: "Not found" }), { status: 404 }));
    expect(after).toEqual([]);
    const rows = await db.select().from(apiKeyWebhookDeliveries).where(eq(apiKeyWebhookDeliveries.objectId, g!.id));
    expect(rows.map((r) => [r.status, r.skipReason])).toEqual([["skipped", "gone"]]);
  });
});
