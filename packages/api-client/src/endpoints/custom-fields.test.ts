import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// I campi personalizzati (Sviluppo prodotti, fetta 1b, 14 dic 2026): le rotte di gruppi e campi.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const G = "7f1c2a1e-0000-4000-8000-0000000000c1";
const F = "7f1c2a1e-0000-4000-8000-0000000000c2";
const NOW = "2026-12-14T10:00:00.000Z";
// Un gruppo di un server di prima: SENZA `fields`, apposta.
const group0 = { id: G, projectId: P, name: "Budget", appliesTo: "milestone", position: 1, createdAt: NOW };
const field0 = { id: F, groupId: G, key: "prezzo", label: "Prezzo", type: "currency", position: 1, createdAt: NOW };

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

describe("endpoints customFields", () => {
  it("l'elenco (con e senza archiviati); un gruppo senza `fields` li legge vuoti", async () => {
    const g = fake({ groups: [group0] });
    expect((await g.c.customFields.list(P)).groups[0]!.fields).toEqual([]);
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields`, method: "GET" });
    await g.c.customFields.list(P, { archived: "include" });
    expect(last(g.fetchImpl).url).toBe(`/api/projects/${P}/fields?archived=include`);
  });

  it("gruppi: crea, rinomina, archivia, riordina", async () => {
    const w = fake(group0);
    await w.c.customFields.createGroup(P, { name: "Budget", appliesTo: "milestone" });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/groups`, method: "POST" });
    await w.c.customFields.updateGroup(P, G, { name: "Costi" });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/groups/${G}`, method: "PATCH", body: JSON.stringify({ name: "Costi" }) });
    await w.c.customFields.archiveGroup(P, G);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/groups/${G}/archive`, method: "POST" });
    const r = fake({ groups: [group0] });
    await r.c.customFields.reorderGroups(P, { appliesTo: "milestone", ids: [G] });
    expect(last(r.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/groups/order`, method: "PUT" });
  });

  it("campi: crea, modifica, archivia, riordina", async () => {
    const w = fake(field0);
    await w.c.customFields.createField(P, { groupId: G, label: "Prezzo", type: "currency" });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields`, method: "POST" });
    await w.c.customFields.updateField(P, F, { required: true });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/${F}`, method: "PATCH", body: JSON.stringify({ required: true }) });
    await w.c.customFields.archiveField(P, F);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/${F}/archive`, method: "POST" });
    const r = fake(group0);
    await r.c.customFields.reorderFields(P, { groupId: G, ids: [F] });
    expect(last(r.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/fields/order`, method: "PUT", body: JSON.stringify({ groupId: G, ids: [F] }) });
  });
});
