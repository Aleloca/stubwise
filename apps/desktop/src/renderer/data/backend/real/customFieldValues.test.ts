import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { liveCustomFieldValues } from "./customFieldValues";
import { installFakeServer, serverTask, TICKET_ID } from "./fakeServer";
import { toTask } from "./tasks";

// I valori dei campi sulle task contro il server (Wilco 1c): le rotte, i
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
    expect(drafts.ok && drafts.drafts[0]!.meta).toEqual({ sources: [], estimate: true, note: null });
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
});
