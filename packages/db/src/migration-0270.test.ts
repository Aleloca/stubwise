import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataEvents, projectStatuses, ticketLinks, tickets } from "./schema.js";
import { seedKeyWebhook, seedTicket, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0270 (Sviluppo prodotti, fetta 2, 15 dic 2026, piano
 * `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`): la data di inizio
 * (CHECK sulla scadenza, webhook) e il BLOCCO VERO: il trigger AFTER UPDATE
 * `tickets_open_blocker` (C1) col bloccante diretto ed ereditato, la GUC
 * `stubwise.block_check`, il padre unico.
 */
let t: TestDb;
let projectId: string;
let todo: string;
let active: string;
let active2: string;
let closed: string;
let n = 1000;

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedTicket(t.db));
  const statuses = await t.db.select().from(projectStatuses).where(eq(projectStatuses.projectId, projectId)).orderBy(asc(projectStatuses.position));
  todo = statuses.find((s) => s.family === "todo")!.id;
  const actives = statuses.filter((s) => s.family === "active");
  active = actives[0]!.id;
  active2 = actives[1]!.id;
  closed = statuses.find((s) => s.family === "closed")!.id;
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

const task = async () =>
  (await t.db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning())[0]!.id;
const link = (source: string, target: string, kind: "blocks" | "parent") => t.db.insert(ticketLinks).values({ sourceTicketId: source, targetTicketId: target, kind });
const move = (id: string, statusId: string) => t.db.update(tickets).set({ statusId }).where(eq(tickets.id, id));
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code;
  }
};

describe("migrazione 0270: data di inizio", () => {
  it("mai dopo la scadenza (23514); prima, uguale o sola sì", async () => {
    const id = await task();
    expect(await code(t.db.update(tickets).set({ startDate: "2027-01-10", dueDate: "2027-01-09" }).where(eq(tickets.id, id)))).toBe("23514");
    await t.db.update(tickets).set({ startDate: "2027-01-09", dueDate: "2027-01-09" }).where(eq(tickets.id, id));
    await t.db.update(tickets).set({ startDate: "2027-01-01", dueDate: null }).where(eq(tickets.id, id));
  });

  it("il webhook dice `startDate` fra i cambi", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated"] });
    const id = await task();
    await t.db.delete(dataEvents);
    await t.db.update(tickets).set({ startDate: "2027-02-01" }).where(eq(tickets.id, id));
    const [e] = await t.db.select().from(dataEvents);
    expect((e!.payload as { changes: string[] }).changes).toEqual(["startDate"]);
  });
});

describe("migrazione 0270: il blocco vero", () => {
  it("un bloccante aperto ferma l'ingresso in active e in closed (SW409); verso todo e fra due active no", async () => {
    const [a, b] = [await task(), await task()];
    await link(a, b, "blocks");
    expect(await code(move(b, active))).toBe("SW409");
    expect(await code(move(b, closed))).toBe("SW409");
    // Fra due stati della stessa famiglia non è una transizione (portata in active a GUC spenta).
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
      await tx.update(tickets).set({ statusId: active }).where(eq(tickets.id, b));
    });
    await move(b, active2);
    await move(b, todo);
    // Chiudere il bloccante sblocca (ogni chiusura).
    await move(a, closed);
    await move(b, active);
  });

  it("D2: il blocco si eredita dal padre; la funzione dice anche da chi", async () => {
    const [a, parent, child] = [await task(), await task(), await task()];
    await link(a, parent, "blocks");
    await link(parent, child, "parent");
    expect(await code(move(child, active))).toBe("SW409");
    const rows = await t.db.execute<{ blocker_id: string; via_id: string | null }>(sql`select * from stubwise_open_blocker_of(${child})`);
    expect([rows[0]!.blocker_id, rows[0]!.via_id]).toEqual([a, parent]);
  });

  it("C1: lo `status_id` FINALE, anche da uno statement che non lo nomina (un trigger BEFORE lo riscrive)", async () => {
    const [a, b] = [await task(), await task()];
    await link(a, b, "blocks");
    await t.db.execute(sql.raw(`
      CREATE FUNCTION test_rewrite_status() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.title = 'via' THEN NEW.status_id := '${active}'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER zz_test_rewrite_status BEFORE UPDATE OF title ON tickets FOR EACH ROW EXECUTE FUNCTION test_rewrite_status();
    `));
    try {
      expect(await code(t.db.update(tickets).set({ title: "via" }).where(eq(tickets.id, b)))).toBe("SW409");
    } finally {
      await t.db.execute(sql`DROP TRIGGER zz_test_rewrite_status ON tickets; DROP FUNCTION test_rewrite_status();`);
    }
    const [row] = await t.db.select({ statusId: tickets.statusId }).from(tickets).where(and(eq(tickets.id, b)));
    expect(row!.statusId).toBe(todo);
  });

  it("D4: con `stubwise.block_check = 'off'` nella transazione passa; fuori torna la regola", async () => {
    const [a, b] = [await task(), await task()];
    await link(a, b, "blocks");
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.block_check', 'off', true)`);
      await tx.update(tickets).set({ statusId: closed }).where(eq(tickets.id, b));
    });
    await move(b, todo);
    expect(await code(move(b, closed))).toBe("SW409");
  });

  it("D6: un solo padre (23505)", async () => {
    const [p1, p2, child] = [await task(), await task(), await task()];
    await link(p1, child, "parent");
    expect(await code(link(p2, child, "parent"))).toBe("23505");
  });
});
