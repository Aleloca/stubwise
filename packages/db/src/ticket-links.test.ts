import { randomUUID } from "node:crypto";
import { eq, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projects, ticketEvents, ticketLinks, tickets } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";
import { insertTicketLink, type LinkEnd, type LinkKind } from "./ticket-links.js";

/**
 * Lo scrittore unico dei legami (Sviluppo prodotti, fetta 4.1, D6): le regole che erano nella
 * rotta (`POST /api/tickets/:id/links`), ora anche per le automazioni.
 */
let t: TestDb;
let projectId: string;
let otherId: string;
let n = 1;
const mkProject = async (name: string) =>
  (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
const task = async (project = projectId): Promise<LinkEnd> => {
  const [row] = await t.db.insert(tickets).values({ projectId: project, number: n++, title: "T", type: "task", priority: "medium", source: "manual" }).returning();
  return { id: row!.id, number: row!.number, projectId: project };
};
const link = (source: LinkEnd, target: LinkEnd, kind: LinkKind) => t.db.transaction((tx) => insertTicketLink(tx, { source, target, kind, actorId: null }));

beforeAll(async () => {
  t = await startTestDb();
  projectId = await mkProject("Legami");
  otherId = await mkProject("Altro");
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

describe("insertTicketLink", () => {
  it("scrive il legame e le due voci della storia", async () => {
    const [a, b] = [await task(), await task()];
    const r = await link(a, b, "blocks");
    expect(r.ok).toBe(true);
    const history = await t.db.select({ ticketId: ticketEvents.ticketId, payload: ticketEvents.payload }).from(ticketEvents).where(or(eq(ticketEvents.ticketId, a.id), eq(ticketEvents.ticketId, b.id)));
    expect(history.map((h) => [h.ticketId, (h.payload as { direction: string }).direction]).sort()).toEqual(
      [
        [a.id, "outgoing"],
        [b.id, "incoming"],
      ].sort(),
    );
  });

  it("rifiuta sé stessa, un altro progetto, un doppione", async () => {
    const [a, b] = [await task(), await task()];
    expect(await link(a, a, "blocks")).toEqual({ ok: false, error: "self_link" });
    expect(await link(a, await task(otherId), "blocks")).toEqual({ ok: false, error: "cross_project_link" });
    await link(a, b, "relates_to");
    expect(await link(a, b, "relates_to")).toEqual({ ok: false, error: "link_exists" });
  });

  it("una figlia ha un padre solo", async () => {
    const [p1, p2, child] = [await task(), await task(), await task()];
    expect((await link(p1, child, "parent")).ok).toBe(true);
    expect(await link(p2, child, "parent")).toEqual({ ok: false, error: "second_parent" });
  });

  it("niente cicli: né nei padri né nel blocco (anche ereditato)", async () => {
    const [a, b, c] = [await task(), await task(), await task()];
    await link(a, b, "parent");
    expect(await link(b, a, "parent")).toEqual({ ok: false, error: "link_cycle" });
    await link(a, c, "blocks");
    // c aspetta a: c che blocca a è un ciclo diretto.
    expect(await link(c, a, "blocks")).toEqual({ ok: false, error: "link_cycle" });
    // Ereditato: a figlia di c erediterebbe i bloccanti di c, cioè sé stessa.
    expect(await link(c, a, "parent")).toEqual({ ok: false, error: "link_cycle" });
    expect(await t.db.select().from(ticketLinks).where(eq(ticketLinks.sourceTicketId, c.id))).toEqual([]);
  });
});
