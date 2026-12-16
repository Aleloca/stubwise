import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// I clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026):
// le sei rotte della sezione «Clienti», e i filtri per cliente di task e richieste.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const C = "7f1c2a1e-0000-4000-8000-0000000000d1";
const K = "7f1c2a1e-0000-4000-8000-0000000000d2";
const client0 = {
  id: C,
  projectId: P,
  name: "Acme",
  responsibleUserId: null,
  rootFolderId: K,
  archivedAt: null,
  createdAt: "2026-12-04T10:00:00.000Z",
  contacts: [{ id: K, kind: "domain", value: "acme.it" }],
};

function fake(body: unknown, { status = 200 } = {}) {
  const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () =>
    status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
  return { c: createStubwiseClient({ baseUrl: "", getAuthHeader: () => null, fetch: fetchImpl }), fetchImpl };
}
const last = (f: ReturnType<typeof fake>["fetchImpl"]) => {
  const [url, init] = f.mock.calls.at(-1)!;
  return { url: String(url), method: init?.method ?? "GET", body: init?.body };
};

describe("endpoints projectClients", () => {
  it("elenco (con e senza archiviati); un cliente senza contatti li legge null", async () => {
    const g = fake({ items: [{ ...client0, contacts: undefined }] });
    expect((await g.c.projectClients.list(P)).items[0]!.contacts).toBeNull();
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/clients`, method: "GET" });
    await g.c.projectClients.list(P, { archived: "include" });
    expect(last(g.fetchImpl).url).toBe(`/api/projects/${P}/clients?archived=include`);
  });

  it("crea, modifica, archivia, aggiunge e toglie un contatto", async () => {
    const w = fake(client0);
    await w.c.projectClients.create(P, { name: "Acme", contacts: [{ kind: "domain", value: "acme.it" }] });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/clients`, method: "POST", body: JSON.stringify({ name: "Acme", contacts: [{ kind: "domain", value: "acme.it" }] }) });
    await w.c.projectClients.update(P, C, { responsibleUserId: null });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/clients/${C}`, method: "PATCH", body: JSON.stringify({ responsibleUserId: null }) });
    await w.c.projectClients.archive(P, C);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/clients/${C}/archive`, method: "POST" });
    await w.c.projectClients.addContact(P, C, { kind: "email", value: "anna@acme.it" });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/clients/${C}/contacts`, method: "POST", body: JSON.stringify({ kind: "email", value: "anna@acme.it" }) });
    const d = fake(null, { status: 204 });
    await d.c.projectClients.removeContact(P, C, K);
    expect(last(d.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/clients/${C}/contacts/${K}`, method: "DELETE" });
  });

  it("task: `clientIds` nella query (`none` compreso); richieste: `clientId`", async () => {
    const t = fake({ items: [], truncated: false });
    await t.c.tasks.list({ clientIds: ["none"] });
    expect(last(t.fetchImpl).url).toBe("/api/tasks?clientIds=none");
    await t.c.tasks.list({ clientIds: [C, "none"] });
    expect(last(t.fetchImpl).url).toBe(`/api/tasks?clientIds=${C}%2Cnone`);
    // Sviluppo prodotti, fetta 3: il ruolo dell'azienda.
    await t.c.tasks.list({ clientRoles: ["supplier", "partner"] });
    expect(last(t.fetchImpl).url).toBe("/api/tasks?clientRoles=supplier%2Cpartner");
    const r = fake([]);
    await r.c.requests.list(P, { clientId: C });
    expect(last(r.fetchImpl).url).toBe(`/api/requests?projectId=${P}&clientId=${C}`);
  });
});
