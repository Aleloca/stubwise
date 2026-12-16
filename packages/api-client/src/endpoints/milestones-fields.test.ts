import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../index.js";

// I valori dei campi personalizzati di un traguardo e la sua storia (Sviluppo prodotti, fetta 1d, 15 dic 2026).

const M = "7f1c2a1e-0000-4000-8000-0000000000d1";
const F = "7f1c2a1e-0000-4000-8000-0000000000c2";
const NOW = "2026-12-15T10:00:00.000Z";
// Un traguardo di un server di prima della 1d: SENZA `customFields`, apposta.
const MILESTONE = {
  id: M,
  projectId: "7f1c2a1e-0000-4000-8000-0000000000b1",
  name: "Prodotto",
  description: null,
  dueDate: null,
  status: "open",
  closedAt: null,
  createdAt: NOW,
  counts: { total: 0, completed: 0, byStatus: {} },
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

describe("milestones: campi personalizzati", () => {
  it("un traguardo senza customFields (server di prima) li legge vuoti; la patch va per chiave", async () => {
    const w = fake(MILESTONE);
    expect((await w.c.milestones.get(M)).customFields).toEqual([]);
    expect((await w.c.milestones.setFields(M, [{ key: "budget", value: 12 }])).customFields).toEqual([]);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/milestones/${M}/fields`, method: "PATCH", body: JSON.stringify({ values: [{ key: "budget", value: 12 }] }) });
  });

  it("bozze: lettura, conferma e scarto (le chiavi, o tutte senza)", async () => {
    const d = fake({ drafts: [{ fieldId: F, key: "budget", value: 99, meta: { estimate: true }, at: NOW }] });
    expect((await d.c.milestones.fieldDrafts(M)).drafts[0]).toMatchObject({ key: "budget", meta: { sources: [], estimate: true, note: null }, byId: null });
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/milestones/${M}/fields/drafts`, method: "GET" });
    const w = fake(MILESTONE);
    await w.c.milestones.confirmFieldDrafts(M, ["budget"]);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/milestones/${M}/fields/confirm`, method: "POST", body: JSON.stringify({ keys: ["budget"] }) });
    await w.c.milestones.confirmFieldDrafts(M, []);
    expect(last(w.fetchImpl)).toMatchObject({ body: "{}" });
    await w.c.milestones.discardFieldDrafts(M);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/milestones/${M}/fields/discard`, method: "POST", body: "{}" });
  });

  it("la storia", async () => {
    const a = fake({ entries: [{ id: "e1", milestoneId: M, kind: "field_change", authorId: null, at: NOW, field: "customField", fieldLabel: "Budget", from: null, to: "12" }] });
    expect((await a.c.milestones.activity(M)).entries[0]).toMatchObject({ fieldLabel: "Budget", to: "12", viaClaudeCode: false });
    expect(last(a.fetchImpl)).toMatchObject({ url: `/api/milestones/${M}/activity`, method: "GET" });
  });
});
