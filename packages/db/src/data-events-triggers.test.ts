import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STORED_DATA_EVENT_TYPES } from "@stubwise/shared";
import { comments, dataEvents, docGenerations, docPages, projectStatuses, projects, releaseNotesWritten, repositories, tickets, users } from "./schema.js";
import { seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * I trigger di `data_events` (0260), con un webhook acceso su tutti i tipi:
 * nasce un evento solo quando cambia qualcosa di PUBBLICO.
 */
let t: TestDb;
let n = 1;
let projectId: string;
let repositoryId: string;
beforeAll(async () => {
  t = await startTestDb();
  await seedKeyWebhook(t.db, { events: [...STORED_DATA_EVENT_TYPES] });
}, 400_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  ({ projectId, repositoryId } = await seedRepository(t.db));
});

const ticket = async (values: Partial<typeof tickets.$inferInsert> = {}) =>
  (await t.db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual", ...values }).returning())[0]!;
const events = (filter = projectId) =>
  t.db
    .select({ type: dataEvents.type, objectId: dataEvents.objectId, payload: dataEvents.payload })
    .from(dataEvents)
    .where(eq(dataEvents.projectId, filter))
    .orderBy(asc(dataEvents.occurredAt));
const types = async () => (await events()).map((e) => e.type);
const clear = () => t.db.delete(dataEvents).where(eq(dataEvents.projectId, projectId));
const statusOf = async (family: string) =>
  (await t.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, family as "todo"))).orderBy(asc(projectStatuses.position)))[0]!.id;

describe("task", () => {
  it("UPDATE del solo `updated_at` o di `occurrences`: nessun evento", async () => {
    const tk = await ticket();
    await clear();
    await t.db.update(tickets).set({ updatedAt: new Date(), occurrences: 5 }).where(eq(tickets.id, tk.id));
    expect(await types()).toEqual([]);
  });

  it("`status_id` e `assignee_id`: un `task.updated` con `changes` = i due campi", async () => {
    const tk = await ticket();
    const [u] = await t.db.insert(users).values({ email: `p-${randomUUID()}@acme.test`, passwordHash: "x", role: "member" }).returning();
    await clear();
    await t.db.update(tickets).set({ statusId: await statusOf("active"), assigneeId: u!.id }).where(eq(tickets.id, tk.id));
    const [e] = await events();
    expect(e).toMatchObject({ type: "task.updated", objectId: tk.id });
    expect([...((e!.payload as { changes: string[] }).changes)].sort()).toEqual(["assigneeId", "statusId"]);
    expect((e!.payload as { code: string }).code).toMatch(/-\d+$/);
  });

  it("UPDATE di massa di `status_id` con le automazioni spente: un evento per task", async () => {
    const a = await ticket();
    const b = await ticket();
    await clear();
    const active = await statusOf("active");
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.automation_events', 'off', true)`);
      await tx.update(tickets).set({ statusId: active }).where(inArray(tickets.id, [a.id, b.id]));
    });
    expect(await types()).toEqual(["task.updated", "task.updated"]);
  });

  it("con `stubwise.data_events = 'off'`: nessun evento", async () => {
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('stubwise.data_events', 'off', true)`);
      await tx.insert(tickets).values({ projectId, number: n++, title: "Zitta", type: "task", priority: "medium", source: "manual" });
    });
    expect(await types()).toEqual([]);
  });

  it("una task nata chiusa: `task.created`", async () => {
    await ticket({ statusId: await statusOf("closed") });
    expect(await types()).toEqual(["task.created"]);
  });

  it("cancellare il progetto: `task.deleted` per le sue task, senza errori di FK, col titolo congelato", async () => {
    const tk = await ticket({ title: "Da cancellare" });
    await clear();
    await t.db.delete(repositories).where(eq(repositories.projectId, projectId));
    await t.db.delete(projects).where(eq(projects.id, projectId));
    const deleted = (await events()).filter((e) => e.type === "task.deleted");
    expect(deleted).toHaveLength(1);
    // Review della fetta 3 (1): il richiedente nella fotografia, per consegnarla solo a chi la task la vede.
    expect(deleted[0]!.payload).toMatchObject({ id: tk.id, title: "Da cancellare", requestedByUserId: tk.requestedByUserId ?? null });
    expect(deleted[0]!.payload).toHaveProperty("requestedByUserId");
  });
});

describe("commenti", () => {
  it("un commento cancellato (corpo vuoto, `deleted_at`): solo `comment.deleted`; una modifica: `comment.updated`", async () => {
    const tk = await ticket();
    const [c] = await t.db.insert(comments).values({ ticketId: tk.id, body: "ciao", authorType: "user" }).returning();
    await t.db.update(comments).set({ body: "ciao!", editedAt: new Date() }).where(eq(comments.id, c!.id));
    await t.db.update(comments).set({ body: "", deletedAt: new Date() }).where(eq(comments.id, c!.id));
    expect((await types()).filter((x) => x.startsWith("comment."))).toEqual(["comment.created", "comment.updated", "comment.deleted"]);
    // Review della fetta 3 (1): il richiedente della task del commento nella fotografia.
    const deleted = (await events()).find((e) => e.type === "comment.deleted")!;
    expect(deleted.payload).toMatchObject({ id: c!.id, taskId: tk.id, requestedByUserId: tk.requestedByUserId ?? null });
    expect(deleted.payload).toHaveProperty("requestedByUserId");
  });
});

describe("pagine Docs", () => {
  const page = async (generationId: string | null, slug: string, title = slug, body = "testo") =>
    (await t.db.insert(docPages).values({ repositoryId, generationId, slug, title, body, position: 0, kind: "technical" }).returning())[0]!;
  const generation = async () => (await t.db.insert(docGenerations).values({ repositoryId }).returning())[0]!.id;

  it("`view_count` di una pagina: niente", async () => {
    const p = await page(null, "manuale");
    await clear();
    await t.db.update(docPages).set({ viewCount: 10 }).where(eq(docPages.id, p.id));
    expect(await types()).toEqual([]);
  });

  it("una pagina di una generazione NON corrente: niente", async () => {
    const g = await generation();
    await page(g, "bozza");
    expect(await types()).toEqual([]);
  });

  it("nuova generazione con una pagina cambiata, una nuova, una sparita e una uguale: un updated, un created, un deleted, niente per l'uguale", async () => {
    const g1 = await generation();
    await page(g1, "uguale", "Uguale", "stesso");
    await page(g1, "cambiata", "Cambiata", "prima");
    await page(g1, "sparita", "Sparita", "addio");
    await t.db.update(repositories).set({ currentDocGenerationId: g1 }).where(eq(repositories.id, repositoryId));
    const g2 = await generation();
    await page(g2, "uguale", "Uguale", "stesso");
    await page(g2, "cambiata", "Cambiata", "dopo");
    await page(g2, "nuova", "Nuova", "ciao");
    await clear();
    await t.db.update(repositories).set({ currentDocGenerationId: g2 }).where(eq(repositories.id, repositoryId));
    const got = (await events()).map((e) => `${e.type}:${(e.payload as { slug: string }).slug}`).sort();
    expect(got).toEqual(["doc_page.created:nuova", "doc_page.deleted:sparita", "doc_page.updated:cambiata"]);
  });

  it("una pagina manuale: created, updated sul testo, deleted", async () => {
    const p = await page(null, "guida", "Guida", "uno");
    await t.db.update(docPages).set({ body: "due" }).where(eq(docPages.id, p.id));
    await t.db.delete(docPages).where(eq(docPages.id, p.id));
    expect(await types()).toEqual(["doc_page.created", "doc_page.updated", "doc_page.deleted"]);
  });
});

describe("note di rilascio", () => {
  it("una nota dello storico (`release_id` null): niente", async () => {
    await t.db.insert(releaseNotesWritten).values({ projectId, repositoryId, title: "Storico", body: "x", fromSha: "a", toSha: "b", source: "nightly_history" });
    expect(await types()).toEqual([]);
  });
});
