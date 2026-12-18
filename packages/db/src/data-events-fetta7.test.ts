import { randomUUID } from "node:crypto";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  customFieldGroups,
  customFields,
  customFieldValues,
  dataEvents,
  driveFolderLinks,
  driveFolders,
  milestones,
  projectClientContacts,
  projectClients,
  projectDecisions,
  ticketLinks,
  tickets,
  users,
} from "./schema.js";
import { seedDecisionRequest, seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Sviluppo prodotti, fetta 7 (0278): gli eventi dei dati per l'app esterna.
 * Traguardi, legami, richieste di decisione, registro, aziende; un evento per
 * oggetto e transazione.
 */
const FETTA7 = [
  "task.created",
  "task.updated",
  "task.deleted",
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

let t: TestDb;
let n = 1;
let projectId: string;
let userId: string;
beforeAll(async () => {
  t = await startTestDb();
  await seedKeyWebhook(t.db, { events: FETTA7 });
  userId = (await t.db.insert(users).values({ email: `p-${randomUUID()}@acme.test`, passwordHash: "x", role: "member" }).returning())[0]!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  ({ projectId } = await seedRepository(t.db));
});

type Ev = { type: string; objectId: string | null; projectId: string; payload: Record<string, unknown> };
const events = async (pid = projectId): Promise<Ev[]> =>
  (await t.db
    .select({ type: dataEvents.type, objectId: dataEvents.objectId, projectId: dataEvents.projectId, payload: dataEvents.payload })
    .from(dataEvents)
    .where(eq(dataEvents.projectId, pid))
    .orderBy(asc(dataEvents.occurredAt))) as Ev[];
const types = async (pid = projectId) => (await events(pid)).map((e) => e.type);
const changesOf = (e: Ev | undefined) => [...((e?.payload.changes as string[]) ?? [])].sort();
const clear = () => t.db.delete(dataEvents);

const ticket = async (pid = projectId) =>
  (await t.db.insert(tickets).values({ projectId: pid, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!;
const milestone = async () => (await t.db.insert(milestones).values({ projectId, name: `M ${n++}` }).returning())[0]!;
const milestoneField = async () => {
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: `G ${n++}`, appliesTo: "milestone", position: n }).returning();
  return (await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: `k_${n++}`, label: "Campo", type: "text", position: 1 }).returning())[0]!.id;
};
const folder = async () => (await t.db.insert(driveFolders).values({ projectId, name: `F${n++}` }).returning())[0]!.id;
const company = async () =>
  (await t.db.insert(projectClients).values({ projectId, name: `Azienda ${n++}`, rootFolderId: await folder() }).returning())[0]!;
const decision = async () =>
  (await t.db.insert(projectDecisions).values({ projectId, source: "manual", sourceKey: `manual:${randomUUID()}`, title: "t", decision: "d" }).returning())[0]!;

describe("traguardi", () => {
  it("creato, cambiato (i campi pubblici), eliminato con la fotografia", async () => {
    await clear();
    const m = await milestone();
    await t.db.update(milestones).set({ name: "Nuovo", status: "closed", closedAt: new Date() }).where(eq(milestones.id, m.id));
    await t.db.update(milestones).set({ name: "Nuovo" }).where(eq(milestones.id, m.id));
    await t.db.delete(milestones).where(eq(milestones.id, m.id));
    const evs = await events();
    expect(evs.map((e) => e.type)).toEqual(["milestone.created", "milestone.updated", "milestone.deleted"]);
    expect(evs.every((e) => e.objectId === m.id)).toBe(true);
    expect(changesOf(evs[1])).toEqual(["closedAt", "name", "status"]);
    expect(evs[2]!.payload).toEqual({ id: m.id, projectId, name: "Nuovo" });
  });

  it("tre valori dello stesso traguardo in una transazione: UN `milestone.updated` `customFields`", async () => {
    const m = await milestone();
    const fields = [await milestoneField(), await milestoneField(), await milestoneField()];
    await clear();
    await t.db.transaction(async (tx) => {
      for (const fieldId of fields) await tx.insert(customFieldValues).values({ projectId, milestoneId: m.id, fieldId, value: "x", updatedAt: new Date() });
    });
    const evs = await events();
    expect(evs.map((e) => e.type)).toEqual(["milestone.updated"]);
    expect(changesOf(evs[0])).toEqual(["customFields"]);
  });

  it("nome e valore nella stessa transazione: un evento coi `changes` uniti", async () => {
    const m = await milestone();
    const fieldId = await milestoneField();
    await clear();
    await t.db.transaction(async (tx) => {
      await tx.update(milestones).set({ name: "Altro" }).where(eq(milestones.id, m.id));
      await tx.insert(customFieldValues).values({ projectId, milestoneId: m.id, fieldId, value: "x", updatedAt: new Date() });
    });
    const evs = await events();
    expect(evs.map((e) => e.type)).toEqual(["milestone.updated"]);
    expect(changesOf(evs[0])).toEqual(["customFields", "name"]);
  });

  it("creato coi suoi valori nella stessa transazione: solo `milestone.created`", async () => {
    const fieldId = await milestoneField();
    await clear();
    await t.db.transaction(async (tx) => {
      const [m] = await tx.insert(milestones).values({ projectId, name: `M ${n++}` }).returning();
      await tx.insert(customFieldValues).values({ projectId, milestoneId: m!.id, fieldId, value: "x", updatedAt: new Date() });
    });
    expect(await types()).toEqual(["milestone.created"]);
  });

  it("la cartella legata, rinominata, slegata: `driveFolder`", async () => {
    const m = await milestone();
    await clear();
    const [l] = await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `g-${randomUUID()}`, name: "Cartella", milestoneId: m.id }).returning();
    await t.db.update(driveFolderLinks).set({ name: "Rinominata" }).where(eq(driveFolderLinks.id, l!.id));
    await t.db.update(driveFolderLinks).set({ syncedAt: new Date() }).where(eq(driveFolderLinks.id, l!.id));
    await t.db.update(driveFolderLinks).set({ milestoneId: null }).where(eq(driveFolderLinks.id, l!.id));
    const evs = await events();
    expect(evs.map((e) => e.type)).toEqual(["milestone.updated", "milestone.updated", "milestone.updated"]);
    expect(evs.map(changesOf)).toEqual([["driveFolder"], ["driveFolder"], ["driveFolder"]]);
  });

  it("eliminato con valori e cartella: solo `milestone.deleted`", async () => {
    const m = await milestone();
    const fieldId = await milestoneField();
    await t.db.insert(customFieldValues).values({ projectId, milestoneId: m.id, fieldId, value: "x", updatedAt: new Date() });
    await t.db.insert(driveFolderLinks).values({ projectId, googleFolderId: `g-${randomUUID()}`, name: "Cartella", milestoneId: m.id });
    await clear();
    await t.db.delete(milestones).where(eq(milestones.id, m.id));
    expect(await types()).toEqual(["milestone.deleted"]);
  });
});

describe("legami fra task", () => {
  it("500 legami in una transazione su 50 task: 50 eventi `links`, uno per task", async () => {
    const ts = [];
    for (let i = 0; i < 50; i++) ts.push(await ticket());
    const pairs: { sourceTicketId: string; targetTicketId: string; kind: "relates_to" }[] = [];
    for (let i = 0; i < 50 && pairs.length < 500; i++)
      for (let j = i + 1; j < 50 && pairs.length < 500; j++) pairs.push({ sourceTicketId: ts[i]!.id, targetTicketId: ts[j]!.id, kind: "relates_to" });
    expect(pairs).toHaveLength(500);
    await clear();
    await t.db.insert(ticketLinks).values(pairs);
    const evs = await events();
    expect(evs).toHaveLength(50);
    expect(evs.every((e) => e.type === "task.updated" && changesOf(e).join() === "links")).toBe(true);
    expect(new Set(evs.map((e) => e.objectId))).toEqual(new Set(ts.map((x) => x.id)));
    expect((evs[0]!.payload.code as string)).toMatch(/-\d+$/);
  });

  it("legami scritti uno per uno nella stessa transazione: uno per task", async () => {
    const [a, b, c] = [await ticket(), await ticket(), await ticket()];
    await clear();
    await t.db.transaction(async (tx) => {
      await tx.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "relates_to" });
      await tx.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: c.id, kind: "relates_to" });
    });
    expect((await types()).sort()).toEqual(["task.updated", "task.updated", "task.updated"]);
  });

  it("task e legami creati nella stessa transazione: solo i `task.created`", async () => {
    await clear();
    await t.db.transaction(async (tx) => {
      const [a] = await tx.insert(tickets).values({ projectId, number: n++, title: "A", type: "task", priority: "medium", source: "manual" }).returning();
      const [b] = await tx.insert(tickets).values({ projectId, number: n++, title: "B", type: "task", priority: "medium", source: "manual" }).returning();
      await tx.insert(ticketLinks).values({ sourceTicketId: a!.id, targetTicketId: b!.id, kind: "blocks" });
    });
    expect(await types()).toEqual(["task.created", "task.created"]);
  });

  it("un legame tolto e rimesso nella stessa transazione: un evento per task", async () => {
    const [a, b] = [await ticket(), await ticket()];
    const [l] = await t.db.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "blocks" }).returning();
    await clear();
    await t.db.transaction(async (tx) => {
      await tx.delete(ticketLinks).where(eq(ticketLinks.id, l!.id));
      await tx.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "blocks" });
    });
    const evs = await events();
    expect(evs.map((e) => e.objectId).sort()).toEqual([a.id, b.id].sort());
  });

  it("un legame fra due progetti: ogni task ha l'evento nel SUO progetto", async () => {
    const { projectId: other } = await seedRepository(t.db);
    const a = await ticket();
    const b = await ticket(other);
    await clear();
    await t.db.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "relates_to" });
    expect((await events()).map((e) => e.objectId)).toEqual([a.id]);
    expect((await events(other)).map((e) => e.objectId)).toEqual([b.id]);
  });

  it("una task eliminata coi suoi legami: `task.deleted` per lei, `links` per le altre", async () => {
    const [a, b, c] = [await ticket(), await ticket(), await ticket()];
    await t.db.insert(ticketLinks).values([
      { sourceTicketId: a.id, targetTicketId: b.id, kind: "relates_to" },
      { sourceTicketId: c.id, targetTicketId: a.id, kind: "relates_to" },
    ]);
    await clear();
    await t.db.delete(tickets).where(eq(tickets.id, a.id));
    const evs = await events();
    expect(evs.filter((e) => e.objectId === a.id).map((e) => e.type)).toEqual(["task.deleted"]);
    expect(evs.filter((e) => e.type === "task.updated").map((e) => e.objectId).sort()).toEqual([b.id, c.id].sort());
  });
});

describe("richieste di decisione", () => {
  it("aperta, risposta, ritirata; un update qualunque no", async () => {
    const tk = await ticket();
    await clear();
    const { id } = await seedDecisionRequest(t.db, { ticketId: tk.id, askedOfUserId: userId, options: ["Sì", "No"] });
    const { decisionRequests } = await import("./schema.js");
    await t.db.update(decisionRequests).set({ question: "Altra?" }).where(eq(decisionRequests.id, id));
    await t.db.update(decisionRequests).set({ answeredAt: new Date(), answerOptionIndex: 0, answeredByUserId: userId }).where(eq(decisionRequests.id, id));
    const { id: other } = await seedDecisionRequest(t.db, { ticketId: tk.id, askedOfUserId: userId });
    await t.db.update(decisionRequests).set({ withdrawnAt: new Date() }).where(eq(decisionRequests.id, other));
    const evs = await events();
    expect(evs.map((e) => [e.type, e.objectId])).toEqual([
      ["decision_request.created", id],
      ["decision_request.answered", id],
      ["decision_request.created", other],
      ["decision_request.withdrawn", other],
    ]);
    expect(evs[0]!.payload).toEqual({ id });
  });
});

describe("registro decisioni", () => {
  it("registrata; una correzione: la nuova voce e `supersededById` sulla vecchia", async () => {
    await clear();
    const old = await decision();
    await t.db.transaction(async (tx) => {
      const [neu] = await tx.insert(projectDecisions).values({ projectId, source: "manual", sourceKey: `manual:${randomUUID()}`, title: "t2", decision: "d2" }).returning();
      await tx.update(projectDecisions).set({ supersededById: neu!.id }).where(eq(projectDecisions.id, old.id));
    });
    const evs = await events();
    expect(evs.map((e) => e.type)).toEqual(["decision.recorded", "decision.recorded", "decision.updated"]);
    expect(evs[2]).toMatchObject({ objectId: old.id, payload: { id: old.id, projectId } });
    expect(changesOf(evs[2])).toEqual(["supersededById"]);
  });
});

describe("registro decisioni: la coalescenza", () => {
  it("una voce inserita e corretta nella stessa transazione: un solo `decision.recorded`", async () => {
    await clear();
    await t.db.transaction(async (tx) => {
      const [d] = await tx.insert(projectDecisions).values({ projectId, source: "manual", sourceKey: `manual:${randomUUID()}`, title: "t", decision: "d" }).returning();
      await tx.update(projectDecisions).set({ title: "t corretto" }).where(eq(projectDecisions.id, d!.id));
    });
    expect(await types()).toEqual(["decision.recorded"]);
  });
});

describe("aziende", () => {
  it("creata, ruoli cambiati, archiviata da sola, riattivata; i contatti non fanno evento (D-T8)", async () => {
    await clear();
    const c = await company();
    await t.db.update(projectClients).set({ roles: ["client", "supplier"] as never }).where(eq(projectClients.id, c.id));
    await t.db.insert(projectClientContacts).values({ clientId: c.id, kind: "domain", value: `d${n++}.test` } as never);
    await t.db.update(projectClients).set({ archivedAt: new Date(), name: "Rinominata" }).where(eq(projectClients.id, c.id));
    await t.db.update(projectClients).set({ archivedAt: null }).where(eq(projectClients.id, c.id));
    const evs = await events();
    expect(evs.map((e) => e.type)).toEqual(["company.created", "company.updated", "company.archived", "company.updated"]);
    expect(changesOf(evs[1])).toEqual(["roles"]);
    expect(changesOf(evs[3])).toEqual(["archivedAt"]);
    expect(evs[2]!.payload).toEqual({ id: c.id, projectId });
  });
});

describe("gli interruttori", () => {
  it("con `stubwise.data_events = 'off'`: nessun evento, nemmeno coalescente", async () => {
    const [a, b] = [await ticket(), await ticket()];
    await clear();
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.data_events', 'off', true)`);
      const [m] = await tx.insert(milestones).values({ projectId, name: `M ${n++}` }).returning();
      await tx.update(milestones).set({ name: "x" }).where(eq(milestones.id, m!.id));
      await tx.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "relates_to" });
      await tx.insert(projectDecisions).values({ projectId, source: "manual", sourceKey: `manual:${randomUUID()}`, title: "t", decision: "d" });
    });
    expect(await types()).toEqual([]);
  });

  it("senza un webhook acceso che vuole il tipo: nessuna riga", async () => {
    const { apiKeyWebhooks } = await import("./schema.js");
    const saved = await t.db.select({ id: apiKeyWebhooks.id, events: apiKeyWebhooks.events }).from(apiKeyWebhooks);
    await t.db.update(apiKeyWebhooks).set({ events: ["comment.created"] }).where(inArray(apiKeyWebhooks.id, saved.map((s) => s.id)));
    try {
      const [a, b] = [await ticket(), await ticket()];
      await clear();
      const m = await milestone();
      await t.db.update(milestones).set({ name: "x" }).where(eq(milestones.id, m.id));
      await t.db.insert(ticketLinks).values({ sourceTicketId: a.id, targetTicketId: b.id, kind: "relates_to" });
      await company();
      expect(await types()).toEqual([]);
    } finally {
      for (const s of saved) await t.db.update(apiKeyWebhooks).set({ events: s.events }).where(eq(apiKeyWebhooks.id, s.id));
    }
  });
});
