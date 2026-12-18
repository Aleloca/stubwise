import { readFileSync } from "node:fs";
import { STORED_DATA_EVENT_TYPES } from "@stubwise/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dataEvents } from "./schema.js";
import { expectSqlState, seedRepository, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0278 (Sviluppo prodotti, fetta 7, piano
 * `docs/plans/2026-12-18-sviluppo-prodotti-7-api-plan.md`): i tipi nuovi di
 * `data_events` e l'ordine nel journal.
 */
let t: TestDb;
let projectId: string;

beforeAll(async () => {
  t = await startTestDb();
  ({ projectId } = await seedRepository(t.db));
}, 400_000);
afterAll(async () => {
  await t?.stop();
});

describe("migrazione 0278", () => {
  it("il CHECK accetta i tipi nuovi e rifiuta un tipo ignoto", async () => {
    for (const type of ["milestone.deleted", "decision_request.answered", "decision.recorded", "company.archived"]) {
      await t.db.insert(dataEvents).values({ type, projectId, payload: {} });
    }
    await expectSqlState(t.db.insert(dataEvents).values({ type: "milestone.exploded", projectId, payload: {} }), "23514");
  });

  it("nel journal la 0278 ha il `when` più grande di tutte (il migratore salta un `when` più piccolo)", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const mine = journal.entries.find((e) => e.tag === "0278_data_events_fetta7");
    expect(mine).toBeDefined();
    expect(journal.entries.filter((e) => e.tag !== mine!.tag && e.when >= mine!.when).map((e) => e.tag)).toEqual([]);
  });

  it("il CHECK della 0278 ha esattamente i tipi del catalogo condiviso (un tipo nuovo va in tutt'e due)", () => {
    const text = readFileSync(new URL("../drizzle/0278_data_events_fetta7.sql", import.meta.url), "utf8");
    const check = /ADD CONSTRAINT "data_events_type_chk" CHECK \("type" IN \(([\s\S]*?)\)\);/.exec(text)![1]!;
    const inSql = [...check.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]).sort();
    expect(inSql).toEqual([...STORED_DATA_EVENT_TYPES].sort());
  });
});
