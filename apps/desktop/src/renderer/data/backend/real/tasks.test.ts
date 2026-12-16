import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addAttachment } from "./attachments";
import { setAppClientForTests } from "./client";
import { installFakeServer, PROJECT_ID, serverTask, TICKET_ID } from "./fakeServer";
import { addLink, removeLink } from "./taskDetail";
import { forgetTaskCodes, followTask, getTaskByCode, listStalled, listTasks, tasksTruncated, toStallReason, updateTask } from "./tasks";

const OTHER = "55555555-5555-4555-8555-555555555555";
const ME = "11111111-1111-4111-8111-111111111111";
const ATT = "12121212-1212-4121-8121-121212121212";

beforeEach(() => setAppClientForTests(null));
afterEach(() => {
  vi.unstubAllGlobals();
  setAppClientForTests(null);
});

describe("le task dal server", () => {
  it("listTasks passa i criteri come query", async () => {
    const { seen } = installFakeServer({
      "GET /api/tasks": { body: { items: [serverTask()], truncated: false } },
    });
    const tasks = await listTasks({ families: ["todo", "active"], sizes: ["XS", "none"], projectIds: [PROJECT_ID] });
    const query = new URLSearchParams(seen[0]!.path.split("?")[1]);
    expect(query.get("families")).toBe("todo,active");
    expect(query.get("sizes")).toBe("XS,none");
    expect(query.get("projectIds")).toBe(PROJECT_ID);
    // Senza settimana nella vista: null e nessuno slittamento; createdById null (nessun autore umano) arriva com'è.
    expect(tasks[0]).toMatchObject({ code: "AUD-12", plannedWeek: null, slipCount: 0, createdById: null });
  });

  it("tasksTruncated dice se l'ultima lettura di quei criteri era troncata", async () => {
    installFakeServer({
      "GET /api/tasks": (req) => ({
        body: { items: [serverTask()], truncated: !req.path.includes("assigneeIds") },
      }),
    });
    expect(tasksTruncated()).toBe(false);
    await listTasks();
    await listTasks({ assigneeIds: [ME] });
    expect(tasksTruncated()).toBe(true);
    expect(tasksTruncated({ assigneeIds: [ME] })).toBe(false);
    // Al cambio di sessione non resta niente della persona di prima.
    forgetTaskCodes();
    expect(tasksTruncated()).toBe(false);
  });

  it("una task invisibile risponde come una che non c'è: null", async () => {
    installFakeServer({ "GET /api/tasks/by-code/AUD-404": { status: 404, body: { code: "not_found", message: "x" } } });
    expect(await getTaskByCode("aud-404")).toBeNull();
  });

  it("una task aperta dal widget porta il codice della sua conversazione (area 8, F3, S-9); senza il campo, nessuno", async () => {
    installFakeServer({
      "GET /api/tasks/by-code/AUD-6": { body: serverTask({ code: "AUD-6", source: "widget", supportConversationCode: "AUD-S1" }) },
    });
    expect((await getTaskByCode("AUD-6"))?.supportConversationCode).toBe("AUD-S1");
    installFakeServer({ "GET /api/tasks/by-code/AUD-6": { body: serverTask({ code: "AUD-6" }) } });
    expect((await getTaskByCode("AUD-6"))?.supportConversationCode ?? null).toBeNull();
  });

  it("un motivo di ferma sconosciuto non si mostra come uno noto", async () => {
    expect(toStallReason({ kind: "__unknown__" })).toBeNull();
    expect(toStallReason({ kind: "manual", reason: "Waiting on legal" })).toEqual({
      kind: "manual",
      reason: "Waiting on legal",
      note: "",
    });
    installFakeServer({
      "GET /api/tasks/stalled": {
        body: [
          { task: serverTask(), stall: { reason: { kind: "unassigned" }, since: "2026-11-01", days: 8 } },
          { task: serverTask({ id: OTHER, ticketId: OTHER, code: "AUD-13" }), stall: { reason: { kind: "unassigned", taskId: "x" }, since: "2026-11-01", days: 8 } },
        ],
      },
    });
    expect((await listStalled()).map((r) => [r.task.code, r.stall.reason.kind])).toEqual([
      ["AUD-12", "unassigned"],
      ["AUD-13", "unassigned"],
    ]);
  });

  it("updateTask non manda mai follower, ferma, allegati o collegamenti", async () => {
    const { seen } = installFakeServer({ [`PATCH /api/tasks/${TICKET_ID}`]: { body: serverTask({ title: "New" }) } });
    expect((await updateTask(TICKET_ID, { title: "New" })).title).toBe("New");
    expect(seen[0]!.body).toEqual({ title: "New" });
    await expect(updateTask(TICKET_ID, { followerIds: [] })).rejects.toThrow(/followerIds/);
  });
});

describe("il cliente di progetto (4 dic 2026)", () => {
  const CLIENT = "77777777-7777-4777-8777-777777777777";
  it("la vista senza `client` (server di prima) dà null; con, l'id; la patch lo manda", async () => {
    const { seen } = installFakeServer({
      [`PATCH /api/tasks/${TICKET_ID}`]: () =>
        seen.length === 1
          ? { body: serverTask() }
          : { body: serverTask({ client: { id: CLIENT, name: "Acme", archived: false } }) },
    });
    // La fixture del server non ha `client` apposta: è la prova della difesa.
    expect((await updateTask(TICKET_ID, { title: "x" })).clientId).toBeNull();
    expect((await updateTask(TICKET_ID, { clientId: CLIENT })).clientId).toBe(CLIENT);
    expect(seen[1]!.body).toEqual({ clientId: CLIENT });
  });
});

describe("il tipo di task del progetto (Sviluppo prodotti, fetta 1a)", () => {
  const TYPE = "66666666-6666-4666-8666-666666666666";
  it("la vista senza `taskType` (server di prima) dà null; con, l'id; la patch lo manda", async () => {
    const { seen } = installFakeServer({
      [`PATCH /api/tasks/${TICKET_ID}`]: () =>
        seen.length === 1
          ? { body: serverTask() }
          : { body: serverTask({ taskType: { id: TYPE, name: "Fase · Budget", archived: false } }) },
    });
    // La fixture del server non ha `taskType` apposta: è la prova della difesa.
    expect((await updateTask(TICKET_ID, { title: "x" })).taskTypeId).toBeNull();
    expect((await updateTask(TICKET_ID, { taskTypeId: TYPE })).taskTypeId).toBe(TYPE);
    expect(seen[1]!.body).toEqual({ taskTypeId: TYPE });
  });
});

describe("collegamenti e allegati sulle rotte di oggi", () => {
  it("relates diventa relates_to e ritorno", async () => {
    const { seen } = installFakeServer({
      [`POST /api/tickets/${TICKET_ID}/links`]: { status: 201, body: {} },
      [`GET /api/tickets/${TICKET_ID}/links`]: {
        body: [{ linkId: "l-1", relation: "relates_to", otherTicketId: OTHER }],
      },
      [`DELETE /api/tickets/${TICKET_ID}/links/l-1`]: { status: 204 },
      "GET /api/tasks/by-code/AUD-12": { body: serverTask({ links: [{ kind: "relates", taskId: OTHER }] }) },
    });
    await getTaskByCode("AUD-12");
    const after = await addLink(TICKET_ID, { kind: "relates", taskId: OTHER });
    expect(seen[1]!.body).toEqual({ targetTicketId: OTHER, kind: "relates_to" });
    expect(after.links).toEqual([{ kind: "relates", taskId: OTHER }]);
    await removeLink(TICKET_ID, { kind: "relates", taskId: OTHER });
    expect(seen.map((r) => `${r.method} ${r.path}`)).toContain(`DELETE /api/tickets/${TICKET_ID}/links/l-1`);
  });

  it("allegati spenti: l'errore lo dice", async () => {
    // Lotto 6, voce 2: anche l'interruttore d'istanza spento (409 `attachments_off`).
    for (const [status, code] of [
      [400, "storage_not_configured"],
      [409, "attachments_off"],
    ] as const) {
      installFakeServer({
        [`POST /api/tickets/${TICKET_ID}/attachments`]: { status, body: { code, message: "x" } },
      });
      await expect(
        addAttachment(TICKET_ID, { name: "a.txt", sizeBytes: 4, file: new Blob(["ciao"]) }),
        code,
      ).rejects.toThrow("attachments_off");
    }
  });
});

describe("rilettura dopo una scrittura dedicata", () => {
  it("Follow e allegato per chi ha solo tickets.comment: nessun errore, stato aggiornato", async () => {
    let followed = false;
    let attached = false;
    installFakeServer({
      "GET /api/tasks/by-code/AUD-12": () => ({
        body: serverTask({
          followerIds: followed ? [ME] : [],
          attachments: attached ? [{ id: ATT, name: "a.txt", sizeBytes: 4 }] : [],
        }),
      }),
      // Senza tickets.edit la PATCH è vietata: la rilettura non deve passare da lì.
      [`PATCH /api/tasks/${TICKET_ID}`]: { status: 403, body: { code: "forbidden", message: "x" } },
      [`PUT /api/tasks/${TICKET_ID}/follow`]: () => {
        followed = true;
        return { status: 204 };
      },
      [`POST /api/tickets/${TICKET_ID}/attachments`]: () => {
        attached = true;
        return { status: 201, body: {} };
      },
    });
    // Il codice della task lo conosce chi l'ha già letta (il pannello).
    await getTaskByCode("AUD-12");
    expect((await followTask(TICKET_ID, true)).followerIds).toEqual([ME]);
    const after = await addAttachment(TICKET_ID, { name: "a.txt", sizeBytes: 4, file: new Blob(["ciao"]) });
    expect(after.attachments.map((a) => a.name)).toEqual(["a.txt"]);
  });
});
