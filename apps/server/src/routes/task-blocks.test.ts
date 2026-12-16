import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import { projects, projectStatuses, ticketLinks, tickets, revalidateTarget } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { taskViewSchema } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { visibleBlockerCode } from "../services/task-blocks.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// Sviluppo prodotti, fetta 2 (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-2-inizio-blocco-plan.md`):
// il BLOCCO VERO dalle porte delle persone (PATCH task singola e di massa, PATCH
// ticket, run-ai) col 409 `blocked_by_open`; il blocco ereditato dal padre; la
// vista (`blockedBy`, la «ferma» ereditata); i legami (un padre, niente cicli);
// le chiusure (`blocked`); la data di inizio.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let reader: U;
let projectId: string;
let code: string;
let todo: string;
let active: string;
let closed: string;
let n = 30_000;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  await seedUsers(app);
  lead = await createUserWithSession(app, "lead-blk@example.com");
  reader = await createUserWithSession(app, "reader-blk@example.com");
  ({ projectId } = await seedRepository(t.db));
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, reader.id, "contributor");
  code = (await t.db.select({ code: projects.code }).from(projects).where(eq(projects.id, projectId)))[0]!.code;
  const statuses = await t.db.select().from(projectStatuses).where(eq(projectStatuses.projectId, projectId)).orderBy(asc(projectStatuses.position));
  todo = statuses.find((s) => s.family === "todo")!.id;
  active = statuses.find((s) => s.family === "active")!.id;
  closed = statuses.find((s) => s.family === "closed")!.id;
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH" | "PUT";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
async function task(): Promise<{ id: string; code: string }> {
  const [row] = await t.db
    .insert(tickets)
    .values({ projectId, number: n++, title: "Fase", type: "task", priority: "medium", source: "manual", requestedByUserId: lead.id })
    .returning();
  return { id: row!.id, code: `${code}-${row!.number}` };
}
const link = (source: string, target: string, kind: "blocks" | "parent") => t.db.insert(ticketLinks).values({ sourceTicketId: source, targetTicketId: target, kind });
const statusOf = async (id: string) => (await t.db.select({ s: tickets.statusId }).from(tickets).where(eq(tickets.id, id)))[0]!.s;
const err = (res: { statusCode: number; body: string; json: () => unknown }, status: number) => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json() as { code: string; message: string };
};

describe("il 409 dalle porte delle persone", () => {
  it("PATCH /api/tasks: in active e in closed no, col codice del bloccante; verso todo sì; chiuso il bloccante, sì", async () => {
    const [a, b] = [await task(), await task()];
    await link(a.id, b.id, "blocks");
    const res = err(await as(lead, "PATCH", `/api/tasks/${b.id}`, { statusId: active }), 409);
    expect(res).toEqual({ code: "blocked_by_open", message: `Blocked by ${a.code}, which is still open` });
    err(await as(lead, "PATCH", `/api/tasks/${b.id}`, { statusId: closed }), 409);
    expect(await statusOf(b.id)).toBe(todo);
    expect((await as(lead, "PATCH", `/api/tasks/${a.id}`, { statusId: closed })).statusCode).toBe(200);
    expect((await as(lead, "PATCH", `/api/tasks/${b.id}`, { statusId: active })).statusCode).toBe(200);
  });

  it("il blocco si eredita dal padre (D2), e la vista lo dice", async () => {
    const [a, phase, sub] = [await task(), await task(), await task()];
    await link(a.id, phase.id, "blocks");
    await link(phase.id, sub.id, "parent");
    err(await as(lead, "PATCH", `/api/tasks/${sub.id}`, { statusId: active }), 409);
    const view = taskViewSchema.parse((await as(lead, "GET", `/api/tasks/by-code/${sub.code}`)).json());
    expect(view.blockedBy).toEqual({ taskId: a.id, viaParentId: phase.id });
    const direct = taskViewSchema.parse((await as(lead, "GET", `/api/tasks/by-code/${phase.code}`)).json());
    expect(direct.blockedBy).toEqual({ taskId: a.id, viaParentId: null });
  });

  it("la «ferma» conta anche il blocco ereditato", async () => {
    const [a, phase, sub] = [await task(), await task(), await task()];
    await link(a.id, phase.id, "blocks");
    await link(phase.id, sub.id, "parent");
    const res = await as(lead, "GET", `/api/tasks/stalled?projectId=${projectId}`);
    expect(res.statusCode, res.body).toBe(200);
    const rows = res.json() as { task: { id: string }; stall: { reason: { kind: string; taskId?: string } } }[];
    expect(rows.find((r) => r.task.id === sub.id)?.stall.reason).toEqual({ kind: "blocked_by", taskId: a.id });
  });

  it("PATCH /api/tasks/bulk: tutto o niente", async () => {
    const [a, b, free] = [await task(), await task(), await task()];
    await link(a.id, b.id, "blocks");
    err(await as(lead, "PATCH", "/api/tasks/bulk", { ids: [free.id, b.id], patch: { statusId: active } }), 409);
    expect(await statusOf(free.id)).toBe(todo);
  });

  it("review della #220, B2: in massa, bloccante e bloccata insieme — «Done» passa sempre (prima il bloccante), nei due ordini di creazione", async () => {
    for (const order of ["blocker-first", "blocked-first"] as const) {
      const [x, y] = [await task(), await task()];
      const [a, b] = order === "blocker-first" ? [x, y] : [y, x];
      await link(a.id, b.id, "blocks");
      const res = await as(lead, "PATCH", "/api/tasks/bulk", { ids: [b.id, a.id], patch: { statusId: closed } });
      expect(res.statusCode, `${order}: ${res.body}`).toBe(200);
      expect([await statusOf(a.id), await statusOf(b.id)]).toEqual([closed, closed]);
    }
  });

  it("B2: «In progress» su bloccante e bloccata resta 409 (il bloccante non si chiude), e non cambia niente", async () => {
    const [a, b] = [await task(), await task()];
    await link(a.id, b.id, "blocks");
    expect(err(await as(lead, "PATCH", "/api/tasks/bulk", { ids: [a.id, b.id], patch: { statusId: active } }), 409).code).toBe("blocked_by_open");
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual([todo, todo]);
  });

  it("B2: il padre prima della figlia (una figlia eredita il blocco del padre, che si chiude nella stessa massa)", async () => {
    const [blocker, parent, child] = [await task(), await task(), await task()];
    await link(blocker.id, parent.id, "blocks");
    await link(parent.id, child.id, "parent");
    const res = await as(lead, "PATCH", "/api/tasks/bulk", { ids: [child.id, parent.id, blocker.id], patch: { statusId: closed } });
    expect(res.statusCode, res.body).toBe(200);
  });

  it("review della #220 (verifica, 1): B blocca il padre P fuori dalla selezione; B e la figlia C insieme in massa passano, con gli id nei due ordini", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 30 && seen.size < 2; i++) {
      const [blocker, parent, child] = [await task(), await task(), await task()];
      const order = blocker.id < child.id ? "blocker-lower-id" : "blocker-higher-id";
      if (seen.has(order)) continue;
      seen.add(order);
      await link(blocker.id, parent.id, "blocks");
      await link(parent.id, child.id, "parent");
      const res = await as(lead, "PATCH", "/api/tasks/bulk", { ids: [child.id, blocker.id], patch: { statusId: closed } });
      expect(res.statusCode, `${order}: ${res.body}`).toBe(200);
      expect([await statusOf(blocker.id), await statusOf(child.id)]).toEqual([closed, closed]);
    }
    expect(seen.size).toBe(2);
  });

  it("PATCH /api/tickets (un ruolo) e run-ai: 409", async () => {
    const [a, b] = [await task(), await task()];
    await link(a.id, b.id, "blocks");
    expect(err(await as(lead, "PATCH", `/api/tickets/${b.id}`, { status: "in_progress" }), 409).code).toBe("blocked_by_open");
    expect(err(await as(lead, "POST", `/api/tickets/${b.id}/run-ai`, {}), 409).code).toBe("blocked_by_open");
  });

  it("D8: il bloccante si nomina solo a chi lo vede", async () => {
    const [a] = [await task()];
    // Il lead ha `tickets.view_all`; un Contributor vede solo ciò che ha chiesto lui.
    expect(await visibleBlockerCode(t.db, { id: lead.id, instancePermissions: new Set() }, a.id)).toBe(a.code);
    expect(await visibleBlockerCode(t.db, { id: reader.id, instancePermissions: new Set() }, a.id)).toBeNull();
  });

  it("le chiusure: una task bloccata non si chiude (`blocked`)", async () => {
    const [a, b] = [await task(), await task()];
    await link(a.id, b.id, "blocks");
    expect(await revalidateTarget(t.db, { kind: "task", id: b.id, projectId })).toEqual({ ok: false, reason: "blocked" });
  });
});

describe("review della #220, B4: la rimappatura alla cancellazione di uno stato", () => {
  it("verso un'altra famiglia decide il trigger (409); nella stessa famiglia passa", async () => {
    const { projectId: pid } = await seedRepository(t.db);
    await addMember(app, pid, lead.id, "project_lead");
    const [extra] = await t.db.insert(projectStatuses).values({ projectId: pid, name: "Da smistare", family: "todo", position: 99, legacyStatus: "open" }).returning();
    const kept = await t.db.select().from(projectStatuses).where(eq(projectStatuses.projectId, pid)).orderBy(asc(projectStatuses.position));
    const body = (to: string) => ({
      statuses: kept.filter((s) => s.id !== extra!.id).map((s) => ({ id: s.id, name: s.name, family: s.family })),
      reassign: { [extra!.id]: to },
    });
    const mk = async () =>
      (await t.db.insert(tickets).values({ projectId: pid, number: n++, title: "T", type: "task", priority: "medium", source: "manual", statusId: extra!.id }).returning())[0]!.id;
    const [a, b] = [await mk(), await mk()];
    await link(a, b, "blocks");
    const activeHere = kept.find((s) => s.family === "active")!.id;
    const todoHere = kept.find((s) => s.family === "todo" && s.id !== extra!.id)!.id;
    expect(err(await as(lead, "PUT" as Method, `/api/projects/${pid}/statuses`, body(activeHere)), 409).code).toBe("blocked_by_open");
    expect(await statusOf(b)).toBe(extra!.id);
    const ok = await as(lead, "PUT" as Method, `/api/projects/${pid}/statuses`, body(todoHere));
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await statusOf(b)).toBe(todoHere);
  });
});

describe("i legami (D6)", () => {
  const add = (id: string, targetTicketId: string, kind: "blocks" | "parent") => as(lead, "POST", `/api/tickets/${id}/links`, { targetTicketId, kind });

  it("review della #220, B1: si guarda solo il legame nuovo — una catena di 40 task, ognuna bloccata dalle due precedenti, risponde subito", async () => {
    const chain: { id: string }[] = [];
    for (let i = 0; i < 40; i++) chain.push(await task());
    const rows = chain.flatMap((c, i) => [
      ...(i >= 1 ? [{ sourceTicketId: chain[i - 1]!.id, targetTicketId: c.id, kind: "blocks" as const }] : []),
      ...(i >= 2 ? [{ sourceTicketId: chain[i - 2]!.id, targetTicketId: c.id, kind: "blocks" as const }] : []),
    ]);
    await t.db.insert(ticketLinks).values(rows);
    const tail = await task();
    const started = Date.now();
    expect((await add(chain[39]!.id, tail.id, "blocks")).statusCode).toBe(201);
    expect(Date.now() - started).toBeLessThan(3000);
    // E il ciclo vero lungo la catena si vede ancora.
    expect(err(await add(chain[39]!.id, chain[0]!.id, "blocks"), 400).code).toBe("link_cycle");
  }, 30_000);

  it("B1: un ciclo PREESISTENTE altrove (scritto fuori dalla rotta) non blocca un legame estraneo", async () => {
    const [a, b, c, d] = [await task(), await task(), await task(), await task()];
    await t.db.insert(ticketLinks).values([
      { sourceTicketId: a.id, targetTicketId: b.id, kind: "blocks" },
      { sourceTicketId: b.id, targetTicketId: a.id, kind: "blocks" },
    ]);
    expect((await add(c.id, d.id, "blocks")).statusCode).toBe(201);
  });

  it("un solo padre: il secondo è 409 `second_parent`", async () => {
    const [p1, p2, child] = [await task(), await task(), await task()];
    expect((await add(p1.id, child.id, "parent")).statusCode).toBe(201);
    expect(err(await add(p2.id, child.id, "parent"), 409).code).toBe("second_parent");
  });

  it("niente cicli: A blocca B e B blocca A; una figlia che blocca il padre; un padre discendente", async () => {
    const [a, b] = [await task(), await task()];
    expect((await add(a.id, b.id, "blocks")).statusCode).toBe(201);
    expect(err(await add(b.id, a.id, "blocks"), 400).code).toBe("link_cycle");
    const [parent, child] = [await task(), await task()];
    expect((await add(parent.id, child.id, "parent")).statusCode).toBe(201);
    expect(err(await add(child.id, parent.id, "blocks"), 400).code).toBe("link_cycle");
    const [x, y] = [await task(), await task()];
    expect((await add(x.id, y.id, "parent")).statusCode).toBe(201);
    expect(err(await add(y.id, x.id, "parent"), 400).code).toBe("link_cycle");
    // Annullato tutto: il legame del ciclo non c'è.
    expect(await t.db.select().from(ticketLinks).where(eq(ticketLinks.sourceTicketId, b.id))).toEqual([]);
  });
});

describe("la data di inizio (D9)", () => {
  it("si scrive e si legge; mai dopo la scadenza, anche cambiando solo la scadenza", async () => {
    const tk = await task();
    const ok = await as(lead, "PATCH", `/api/tasks/${tk.id}`, { startDate: "2027-01-10", dueDate: "2027-01-20" });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(taskViewSchema.parse(ok.json()).startDate).toBe("2027-01-10");
    expect(err(await as(lead, "PATCH", `/api/tasks/${tk.id}`, { startDate: "2027-01-21" }), 400).code).toBe("start_after_due");
    expect(err(await as(lead, "PATCH", `/api/tasks/${tk.id}`, { dueDate: "2027-01-05" }), 400).code).toBe("start_after_due");
    expect((await as(lead, "PATCH", `/api/tasks/${tk.id}`, { startDate: null })).statusCode).toBe(200);
  });
});

// Verifica della #220, 3: le CORSE dopo il controllo preventivo. Un trigger di prova scrive la
// riga «concorrente» fra il controllo del servizio (passato) e la scrittura: decide il vincolo
// del DB, e la rotta deve tradurlo nel codice giusto, non in un 500.
describe("verifica della #220, 3: le corse sui vincoli del DB", () => {
  it("B8: la scadenza anticipata da un'altra scrittura dopo il controllo → 400 start_after_due (dal CHECK)", async () => {
    const tk = await task();
    await t.db.update(tickets).set({ dueDate: "2027-02-20" }).where(eq(tickets.id, tk.id));
    await t.db.execute(sql.raw(`
      CREATE FUNCTION test_race_due() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = '${tk.id}' AND NEW.start_date IS DISTINCT FROM OLD.start_date THEN NEW.due_date := '2027-02-01'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_race_due BEFORE UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION test_race_due();`));
    try {
      expect(err(await as(lead, "PATCH", `/api/tasks/${tk.id}`, { startDate: "2027-02-10" }), 400).code).toBe("start_after_due");
    } finally {
      await t.db.execute(sql.raw(`DROP TRIGGER test_race_due ON tickets; DROP FUNCTION test_race_due();`));
    }
    expect((await t.db.select({ s: tickets.startDate }).from(tickets).where(eq(tickets.id, tk.id)))[0]!.s).toBeNull();
  });

  it("B9: un altro padre scritto dopo il controllo → 409 second_parent (dall'indice unico)", async () => {
    const [parent, other, child] = [await task(), await task(), await task()];
    await t.db.execute(sql.raw(`
      CREATE FUNCTION test_race_parent() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF pg_trigger_depth() = 1 AND NEW.kind = 'parent' AND NEW.target_ticket_id = '${child.id}' THEN
          INSERT INTO ticket_links (source_ticket_id, target_ticket_id, kind) VALUES ('${other.id}', '${child.id}', 'parent');
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_race_parent BEFORE INSERT ON ticket_links FOR EACH ROW EXECUTE FUNCTION test_race_parent();`));
    try {
      const res = await as(lead, "POST", `/api/tickets/${parent.id}/links`, { targetTicketId: child.id, kind: "parent" });
      expect(err(res, 409).code).toBe("second_parent");
    } finally {
      await t.db.execute(sql.raw(`DROP TRIGGER test_race_parent ON ticket_links; DROP FUNCTION test_race_parent();`));
    }
  });
});
