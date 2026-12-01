import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { automationEvents, backlogItems, chatChannels, chatMessages, projectStatuses, projects, tickets } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0256 («Già fatta», revisione della PR #172, punto I1): ciò che
 * NASCE già nel suo stato finale non accende automazioni né Chat. Il segnale
 * è lo stato della riga all'INSERT — una task in uno stato «closed», una
 * richiesta `archived` — per ogni scrittore. Le righe nate vive pubblicano
 * come prima.
 */
let t: TestDb;
let projectId: string;
beforeAll(async () => {
  t = await startTestDb();
  const [p] = await t.db.insert(projects).values({ name: "Zitto", slug: `zitto-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  projectId = p!.id;
  // Il «general» pubblica anche gli eventi di task e richieste.
  await t.db
    .update(chatChannels)
    .set({ publishedEvents: ["task_closed", "request_new", "milestone_reached"] })
    .where(eq(chatChannels.projectId, projectId));
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

const statusOf = async (family: "todo" | "closed") =>
  (await t.db.select({ id: projectStatuses.id }).from(projectStatuses).where(and(eq(projectStatuses.projectId, projectId), eq(projectStatuses.family, family))).orderBy(projectStatuses.position))[0]!.id;
const eventsOf = async (objectId: string) => (await t.db.select({ kind: automationEvents.kind }).from(automationEvents).where(eq(automationEvents.objectId, objectId))).map((r) => r.kind);
const chatOf = async (refId: string) => (await t.db.select({ kind: chatMessages.eventKind }).from(chatMessages).where(eq(chatMessages.eventRefId, refId))).map((r) => r.kind);
let n = 100;
const task = async (statusId: string) =>
  (await t.db.insert(tickets).values({ projectId, number: n++, title: "T", type: "task", priority: "medium", source: "manual", statusId }).returning())[0]!.id;
const request = async (status?: "archived") =>
  (await t.db.insert(backlogItems).values({ projectId, title: "R", document: "", source: "manual", ...(status ? { status } : {}) }).returning())[0]!.id;

describe("migrazione 0256", () => {
  it("una task nata in uno stato «closed» non pubblica `task_created`, né altro", async () => {
    const id = await task(await statusOf("closed"));
    expect(await eventsOf(id)).toEqual([]);
    expect(await chatOf(id)).toEqual([]);
    const [row] = await t.db.select({ closedAt: tickets.closedAt }).from(tickets).where(eq(tickets.id, id));
    expect(row!.closedAt).not.toBeNull();
  });

  it("una task nata da fare pubblica `task_created` come prima, e chiusa dopo `task_closed` con la Chat", async () => {
    const id = await task(await statusOf("todo"));
    expect(await eventsOf(id)).toEqual(["task_created"]);
    await t.db.update(tickets).set({ statusId: await statusOf("closed") }).where(eq(tickets.id, id));
    expect((await eventsOf(id)).sort()).toEqual(["task_closed", "task_created"]);
    expect(await chatOf(id)).toEqual(["task_closed"]);
  });

  it("una richiesta nata archiviata non pubblica `request_created` né `request_new`", async () => {
    const id = await request("archived");
    expect(await eventsOf(id)).toEqual([]);
    expect(await chatOf(id)).toEqual([]);
  });

  it("una richiesta nata nuova pubblica `request_created` e `request_new` come prima", async () => {
    const id = await request();
    expect(await eventsOf(id)).toEqual(["request_created"]);
    expect(await chatOf(id)).toEqual(["request_new"]);
  });

  it("i trigger delle richieste hanno il filtro sullo stato", async () => {
    const rows = await t.db.execute<{ tgname: string; def: string }>(
      sql`select tgname, pg_get_triggerdef(oid) as def from pg_trigger where tgname in ('backlog_items_automation_request_created', 'backlog_items_chat_request_new') order by tgname`,
    );
    expect(rows.map((r) => r.tgname)).toEqual(["backlog_items_automation_request_created", "backlog_items_chat_request_new"]);
    for (const r of rows) expect(r.def).toContain("<> 'archived'");
  });

  it("il journal: 0256 dopo 0255, `when` crescente", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0255_closures_backfill_run");
    expect(tags.slice(i, i + 2)).toEqual(["0255_closures_backfill_run", "0256_gia_fatta_nasce_zitto"]);
    const whens = journal.entries.map((e) => e.when);
    expect(whens.every((w, k) => k === 0 || w > whens[k - 1]!)).toBe(true);
  });
});
