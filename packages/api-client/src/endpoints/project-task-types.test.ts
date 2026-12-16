import { describe, expect, it, vi } from "vitest";
import { createStubwiseClient } from "../client.js";

// I tipi di task del progetto (Sviluppo prodotti, fetta 1a, 14 dic 2026): le cinque rotte della
// sezione «Task types», e il filtro per tipo delle task.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const T = "7f1c2a1e-0000-4000-8000-0000000000e1";
// Un tipo di un server di prima: SENZA `taskCount`, apposta.
const type0 = { id: T, projectId: P, name: "Fase · Budget", position: 1, archivedAt: null, createdAt: "2026-12-14T10:00:00.000Z" };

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

describe("endpoints projectTaskTypes", () => {
  it("elenco (con e senza archiviati); un tipo senza `taskCount` lo legge 0", async () => {
    const g = fake({ items: [type0] });
    expect((await g.c.projectTaskTypes.list(P)).items[0]!.taskCount).toBe(0);
    expect(last(g.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/task-types`, method: "GET" });
    await g.c.projectTaskTypes.list(P, { archived: "include" });
    expect(last(g.fetchImpl).url).toBe(`/api/projects/${P}/task-types?archived=include`);
  });

  it("crea, rinomina, archivia, riordina", async () => {
    const w = fake(type0);
    await w.c.projectTaskTypes.create(P, { name: "Fase · Budget" });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/task-types`, method: "POST", body: JSON.stringify({ name: "Fase · Budget" }) });
    await w.c.projectTaskTypes.update(P, T, { name: "Budget" });
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/task-types/${T}`, method: "PATCH", body: JSON.stringify({ name: "Budget" }) });
    await w.c.projectTaskTypes.archive(P, T);
    expect(last(w.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/task-types/${T}/archive`, method: "POST" });
    const r = fake({ items: [type0] });
    await r.c.projectTaskTypes.reorder(P, [T]);
    expect(last(r.fetchImpl)).toMatchObject({ url: `/api/projects/${P}/task-types/order`, method: "PUT", body: JSON.stringify({ ids: [T] }) });
  });

  it("task: `taskTypeIds` nella query (`none` compreso)", async () => {
    const t = fake({ items: [], truncated: false });
    await t.c.tasks.list({ taskTypeIds: [T, "none"] });
    expect(last(t.fetchImpl).url).toBe(`/api/tasks?taskTypeIds=${T}%2Cnone`);
  });
});
