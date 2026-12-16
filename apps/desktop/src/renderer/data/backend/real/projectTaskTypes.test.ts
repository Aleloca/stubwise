import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAppClientForTests } from "./client";
import { installFakeServer, PROJECT_ID } from "./fakeServer";
import { liveProjectTaskTypes } from "./projectTaskTypes";

// I tipi di task del progetto contro il server (Sviluppo prodotti, fetta 1a, Task 7 del piano):
// le rotte del contratto e i rifiuti nella forma della pagina (`ProjectResult`).

const TYPE_ID = "77777777-7777-4777-8777-777777777777";
const OTHER_ID = "88888888-8888-4888-8888-888888888888";
const base = `/api/projects/${PROJECT_ID}/task-types`;
// Un tipo di un server di prima: SENZA `taskCount`, apposta.
const serverType = (over: Record<string, unknown> = {}) => ({
  id: TYPE_ID,
  projectId: PROJECT_ID,
  name: "Fase · Budget",
  position: 1,
  archivedAt: null,
  createdAt: "2026-12-14T09:00:00.000Z",
  ...over,
});

beforeEach(() => {
  setAppClientForTests(null);
  vi.stubEnv("VITE_STUBWISE_BUILD", "app");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("tipi di task nella build app", () => {
  it("l'elenco: i vivi, o con gli archiviati; un conteggio assente è 0", async () => {
    const { seen } = installFakeServer({
      [`GET ${base}`]: (req) =>
        req.path.includes("archived=include")
          ? { body: { items: [serverType({ taskCount: 3 }), serverType({ id: OTHER_ID, name: "Vecchia", position: 2, archivedAt: "2026-12-02T09:00:00.000Z" })] } }
          : { body: { items: [serverType()] } },
    });
    expect(await liveProjectTaskTypes.listProjectTaskTypes(PROJECT_ID)).toEqual({ ok: true, items: [expect.objectContaining({ name: "Fase · Budget", taskCount: 0 })] });
    const all = await liveProjectTaskTypes.listProjectTaskTypes(PROJECT_ID, { includeArchived: true });
    expect(all.ok && all.items.map((t) => [t.name, t.taskCount])).toEqual([
      ["Fase · Budget", 3],
      ["Vecchia", 0],
    ]);
    expect(seen.map((r) => r.path)).toEqual([base, `${base}?archived=include`]);
  });

  it("crea, rinomina, archivia, riordina: le rotte e i corpi", async () => {
    const { seen } = installFakeServer({
      [`POST ${base}`]: { status: 201, body: serverType() },
      [`PATCH ${base}/${TYPE_ID}`]: { body: serverType({ name: "Budget" }) },
      [`POST ${base}/${TYPE_ID}/archive`]: { body: serverType({ archivedAt: "2026-12-14T10:00:00.000Z" }) },
      [`PUT ${base}/order`]: { body: { items: [serverType()] } },
    });
    expect(await liveProjectTaskTypes.createProjectTaskType(PROJECT_ID, { name: "Fase · Budget" })).toMatchObject({ ok: true, taskType: { id: TYPE_ID } });
    expect(await liveProjectTaskTypes.updateProjectTaskType(PROJECT_ID, TYPE_ID, { name: "Budget" })).toMatchObject({ ok: true, taskType: { name: "Budget" } });
    expect(await liveProjectTaskTypes.archiveProjectTaskType(PROJECT_ID, TYPE_ID)).toMatchObject({ ok: true, taskType: { archivedAt: "2026-12-14T10:00:00.000Z" } });
    expect(await liveProjectTaskTypes.reorderProjectTaskTypes(PROJECT_ID, [TYPE_ID])).toMatchObject({ ok: true, items: [{ id: TYPE_ID }] });
    expect(seen.map((r) => [r.method, r.path, r.body])).toEqual([
      ["POST", base, { name: "Fase · Budget" }],
      ["PATCH", `${base}/${TYPE_ID}`, { name: "Budget" }],
      ["POST", `${base}/${TYPE_ID}/archive`, undefined],
      ["PUT", `${base}/order`, { ids: [TYPE_ID] }],
    ]);
  });

  it("i rifiuti del server: 409/400 col codice come motivo, 403 forbidden, 404 not_found", async () => {
    installFakeServer({
      [`POST ${base}`]: { status: 409, body: { code: "name_taken", message: "x" } },
      [`PUT ${base}/order`]: { status: 400, body: { code: "invalid_order", message: "x" } },
      [`POST ${base}/${TYPE_ID}/archive`]: { status: 403, body: { code: "forbidden", message: "x" } },
      [`PATCH ${base}/${TYPE_ID}`]: { status: 404, body: { code: "not_found", message: "x" } },
    });
    expect(await liveProjectTaskTypes.createProjectTaskType(PROJECT_ID, { name: "X" })).toEqual({ ok: false, error: "invalid", reason: "name_taken" });
    expect(await liveProjectTaskTypes.reorderProjectTaskTypes(PROJECT_ID, [])).toEqual({ ok: false, error: "invalid", reason: "invalid_order" });
    expect(await liveProjectTaskTypes.archiveProjectTaskType(PROJECT_ID, TYPE_ID)).toEqual({ ok: false, error: "forbidden" });
    expect(await liveProjectTaskTypes.updateProjectTaskType(PROJECT_ID, TYPE_ID, { name: "X" })).toEqual({ ok: false, error: "not_found" });
  });
});
