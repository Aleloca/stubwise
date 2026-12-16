import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../index.js";

// I valori dei campi personalizzati di una task (Sviluppo prodotti, fetta 1c, 14 dic 2026).

const T = "7f1c2a1e-0000-4000-8000-0000000000a1";
const F = "7f1c2a1e-0000-4000-8000-0000000000c2";
const NOW = "2026-12-14T10:00:00.000Z";
// Una vista della task di un server di prima della 1c: SENZA `customFields`, apposta.
const VIEW = {
  id: T,
  ticketId: T,
  number: 1,
  code: "MKX-1",
  projectId: "7f1c2a1e-0000-4000-8000-0000000000b1",
  title: "Budget",
  description: "",
  statusId: "7f1c2a1e-0000-4000-8000-0000000000b2",
  departmentId: "7f1c2a1e-0000-4000-8000-0000000000b3",
  assigneeId: null,
  createdById: null,
  size: null,
  milestoneId: null,
  type: "activity",
  priority: "medium",
  claude: "none",
  createdAt: NOW,
  closedAt: null,
  lastActivityAt: NOW,
};

function fake(body: unknown) {
  const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
    async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
  );
  return { c: createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetchImpl }), fetchImpl };
}
const last = (f: ReturnType<typeof fake>["fetchImpl"]) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: String(url), method: init?.method ?? "GET", body: init?.body };
};

describe("tasks: campi personalizzati", () => {
  it("una vista senza customFields (server di prima) li legge vuoti; la patch va per chiave", async () => {
    const w = fake(VIEW);
    expect((await w.c.tasks.setFields(T, [{ key: "budget", value: 12 }])).customFields).toEqual([]);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/tasks/${T}/fields`, method: "PATCH", body: JSON.stringify({ values: [{ key: "budget", value: 12 }] }) });
  });

  it("bozze: lettura, conferma e scarto (le chiavi, o tutte senza)", async () => {
    const d = fake({ drafts: [{ fieldId: F, key: "budget", value: 99, meta: { estimate: true }, at: NOW }] });
    const drafts = await d.c.tasks.fieldDrafts(T);
    expect(drafts.drafts[0]).toMatchObject({ key: "budget", meta: { sources: [], estimate: true, note: null }, byId: null });
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/tasks/${T}/fields/drafts`, method: "GET" });
    const w = fake(VIEW);
    await w.c.tasks.confirmFieldDrafts(T, ["budget"]);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/tasks/${T}/fields/confirm`, method: "POST", body: JSON.stringify({ keys: ["budget"] }) });
    await w.c.tasks.discardFieldDrafts(T);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/tasks/${T}/fields/discard`, method: "POST", body: "{}" });
    // Un elenco vuoto vuol dire «tutte»: il server rifiuterebbe `keys: []` (review della #217, B6).
    await w.c.tasks.confirmFieldDrafts(T, []);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/tasks/${T}/fields/confirm`, body: "{}" });
  });
});
