import { readdirSync, readFileSync } from "node:fs";
import { AI_OPERATIONS } from "@stubwise/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentRuns, aiModelSettings } from "./schema.js";
import { expectSqlState, startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0262 («Proposte superate», `docs/plans/2026-12-09-proposte-superate-design.md`,
 * parte A): l'operazione AI `mail_reread`, la rilettura delle risposte di una
 * proposta della posta nata tardi. Solo additiva.
 */
let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

describe("migrazione 0262", () => {
  it("l'operazione `mail_reread` è ammessa nei CHECK di `agent_runs` e `ai_model_settings`", async () => {
    await t.db.insert(agentRuns).values({ operation: "mail_reread", model: "sonnet" } as never);
    await t.db.insert(aiModelSettings).values({ operation: "mail_reread", model: "haiku" } as never);
    await expectSqlState(t.db.insert(agentRuns).values({ operation: "mail_reread_magic", model: "sonnet" } as never), "23514");
  });

  it("il CHECK delle operazioni elenca ESATTAMENTE `AI_OPERATIONS` nell'ULTIMA migrazione che lo riscrive, uguale nelle due tabelle", () => {
    // Dalla 0262 l'hanno riscritto altre (la 0279, `task_analysis`): vale l'ultima.
    const dir = new URL("../drizzle/", import.meta.url);
    const last = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => readFileSync(new URL(f, dir), "utf8").includes('ADD CONSTRAINT "agent_runs_operation_chk"'))
      .at(-1)!;
    const text = readFileSync(new URL(last, dir), "utf8");
    for (const name of ["agent_runs_operation_chk", "ai_model_settings_operation_chk"]) {
      const match = new RegExp(`"${name}" CHECK \\(operation in \\(([^)]*)\\)\\)`).exec(text);
      const listed = match![1]!.split(",").map((s) => s.trim().replace(/'/g, ""));
      expect(listed.sort()).toEqual([...AI_OPERATIONS].sort());
    }
  });

  it("il journal: 0261 e 0262 in fila, `when` crescente", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: { tag: string; when: number }[] };
    const tags = journal.entries.map((e) => e.tag);
    const i = tags.indexOf("0261_api_key_webhook_disabled");
    expect(tags.slice(i, i + 2)).toEqual(["0261_api_key_webhook_disabled", "0262_mail_reread_operation"]);
    expect(journal.entries[i + 1]!.when).toBeGreaterThan(journal.entries[i]!.when);
  });
});
