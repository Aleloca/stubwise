import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { liveCustomFieldValues } from "./customFieldValues";
import { installFakeServer, serverTask, TICKET_ID } from "./fakeServer";
import { toTask } from "./tasks";

// I valori dei campi sulle task contro il server (Sviluppo prodotti, fetta 1c): le rotte, i
// rifiuti nella forma del prototipo, e una vista di un server di prima (senza
// `customFields`) che li legge vuoti.

const F = "88888888-8888-4888-8888-888888888888";
const NOW = "2026-12-14T09:00:00.000Z";
const base = `/api/tasks/${TICKET_ID}/fields`;
const withValues = () => serverTask({ customFields: [{ fieldId: F, key: "budget", value: 12, draft: { byId: null, at: NOW } }] });

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("valori dei campi nella build app", () => {
  it("la lettura passa dalla vista per codice; un server di prima li dà vuoti; una task mai letta è not_found", async () => {
    expect(await liveCustomFieldValues.listTaskFieldValues(TICKET_ID)).toMatchObject({ ok: false, error: "not_found" });
    const task = serverTask();
    toTask(task as never);
    installFakeServer({ [`GET /api/tasks/by-code/${task.code}`]: { body: task } });
    expect(await liveCustomFieldValues.listTaskFieldValues(TICKET_ID)).toEqual({ ok: true, values: [] });
  });

  it("scrivere, confermare, scartare: le rotte e i corpi; la risposta porta i valori", async () => {
    const { seen } = installFakeServer({
      [`PATCH ${base}`]: { body: withValues() },
      [`POST ${base}/confirm`]: { body: withValues() },
      [`POST ${base}/discard`]: { body: withValues() },
      [`GET ${base}/drafts`]: { body: { drafts: [{ fieldId: F, key: "budget", value: 99, meta: { estimate: true }, at: NOW }] } },
    });
    const res = await liveCustomFieldValues.setTaskFieldValues(TICKET_ID, [{ key: "budget", value: 12 }]);
    expect(res.ok && res.values.map((v) => [v.key, v.value, v.draft?.at])).toEqual([["budget", 12, NOW]]);
    await liveCustomFieldValues.confirmTaskFieldDrafts(TICKET_ID, ["budget"]);
    await liveCustomFieldValues.discardTaskFieldDrafts(TICKET_ID);
    const drafts = await liveCustomFieldValues.listTaskFieldDrafts(TICKET_ID);
    expect(drafts.ok && drafts.drafts[0]!.meta).toEqual({ sources: [], estimate: true, note: null, provider: null });
    expect(seen.map((s) => [s.method, s.path])).toEqual([
      ["PATCH", base],
      ["POST", `${base}/confirm`],
      ["POST", `${base}/discard`],
      ["GET", `${base}/drafts`],
    ]);
  });

  it("i rifiuti: 400 col codice come motivo, 403 forbidden", async () => {
    installFakeServer({
      [`PATCH ${base}`]: { status: 400, body: { code: "unknown_option", message: "x: channel" } },
      [`POST ${base}/confirm`]: { status: 403, body: { code: "forbidden", message: "x" } },
    });
    expect(await liveCustomFieldValues.setTaskFieldValues(TICKET_ID, [{ key: "channel", value: "x" }])).toEqual({ ok: false, error: "invalid", reason: "unknown_option" });
    expect(await liveCustomFieldValues.confirmTaskFieldDrafts(TICKET_ID)).toEqual({ ok: false, error: "forbidden" });
  });

  it("Sviluppo prodotti, fetta 1d, traguardi: i valori dal traguardo (un server di prima li dà vuoti), le rotte dei campi e la storia", async () => {
    const M = "99999999-9999-4999-8999-999999999999";
    const mb = `/api/milestones/${M}`;
    const milestone = (customFields?: unknown[]) => ({
      id: M,
      projectId: F,
      name: "Spring",
      description: null,
      dueDate: null,
      status: "open",
      closedAt: null,
      createdAt: NOW,
      counts: { total: 0, completed: 0, byStatus: {} },
      ...(customFields ? { customFields } : {}),
    });
    const { seen } = installFakeServer({
      [`GET ${mb}`]: { body: milestone() },
      [`PATCH ${mb}/fields`]: { body: milestone([{ fieldId: F, key: "owner", value: "Anna" }]) },
      [`POST ${mb}/fields/confirm`]: { body: milestone() },
      [`POST ${mb}/fields/discard`]: { body: milestone() },
      [`GET ${mb}/fields/drafts`]: { body: { drafts: [] } },
      [`GET ${mb}/activity`]: { body: { entries: [{ id: "e", milestoneId: M, kind: "field_change", authorId: null, at: NOW, field: "customField", from: null, to: "Anna" }] } },
    });
    expect(await liveCustomFieldValues.listMilestoneFieldValues(M)).toEqual({ ok: true, values: [] });
    const set = await liveCustomFieldValues.setMilestoneFieldValues(M, [{ key: "owner", value: "Anna" }]);
    expect(set.ok && set.values.map((v) => [v.key, v.value])).toEqual([["owner", "Anna"]]);
    await liveCustomFieldValues.confirmMilestoneFieldDrafts(M, ["owner"]);
    await liveCustomFieldValues.discardMilestoneFieldDrafts(M);
    expect(await liveCustomFieldValues.listMilestoneFieldDrafts(M)).toEqual({ ok: true, drafts: [] });
    const act = await liveCustomFieldValues.listMilestoneActivity(M);
    expect(act.ok && act.entries.map((e) => [e.to, e.viaClaudeCode])).toEqual([["Anna", false]]);
    expect(seen.map((s) => [s.method, s.path])).toEqual([
      ["GET", mb],
      ["PATCH", `${mb}/fields`],
      ["POST", `${mb}/fields/confirm`],
      ["POST", `${mb}/fields/discard`],
      ["GET", `${mb}/fields/drafts`],
      ["GET", `${mb}/activity`],
    ]);
  });
});
