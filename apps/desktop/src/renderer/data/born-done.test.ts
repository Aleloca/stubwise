import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convertRequest, createRequest, createTask, mail, resetApi, setLatency } from "./api";
import { createRequestAs } from "./api-mutations";
import { publishChatEvent } from "./chat/events";
import { noteProductSource } from "./productDocs/sourceEvents";
import { MAIL_CASES } from "./seed/mail";
import { setSessionPersonId } from "./session";
import { onAutomationSignal, state, type AutomationSignal } from "./store";
import type { MailProposal, ProposedAction } from "./types";
import { grantProjectRole } from "./viewer";

// Ciò che NASCE già fatto non è un evento (1 dic 2026, decisione del
// maintainer; sul server la 0256, `docs/invariants/automations.md`): una task
// nata in uno stato «closed», da QUALUNQUE porta, non segnala `task_created`
// né l'avviso «Nuova task», e non segnala le chiusure (né `task_closed` né il
// messaggio della Chat): non ENTRA in «closed». Una richiesta nata archiviata
// non segnala `request_created` né `request_new`. La doc di prodotto la
// aggiorna esplicitamente solo «Già fatta». La tabella rispecchia quella del
// server (`me-mail-proposals-already-done.test.ts`, «automazioni, Chat e doc
// di prodotto»).

vi.mock("./chat/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat/events")>();
  return { ...actual, publishChatEvent: vi.fn(actual.publishChatEvent) };
});
vi.mock("./productDocs/sourceEvents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./productDocs/sourceEvents")>();
  return { ...actual, noteProductSource: vi.fn(actual.noteProductSource) };
});

const AUD = "prj-aud";
const MATTEO = "p-matteo";
const ELENA = "p-elena";
const chatSpy = vi.mocked(publishChatEvent);
const docSpy = vi.mocked(noteProductSource);

let signals: AutomationSignal[] = [];
let stop: () => void = () => {};
let alertsBefore = 0;

const statusOf = (family: "todo" | "closed") =>
  state.statuses
    .filter((s) => s.projectId === AUD && s.family === family)
    .sort((a, b) => a.order - b.order)[0]!.id;
const newAlertKinds = () => state.notifications.slice(alertsBefore).map((n) => n.kind);
const chatKinds = () => chatSpy.mock.calls.map((c) => c[1]);
const docTasks = () =>
  docSpy.mock.calls.flatMap(([ref]) => (ref.kind === "task" ? [ref.id] : []));

/** Ciò che il prototipo ha emesso dal `beforeEach`: la riga della tabella. */
const emitted = () => ({
  signals: signals.map((s) => s.kind),
  alerts: newAlertKinds().filter((k) => k === "task.created" || k === "task.created_by_automation"),
  chat: chatKinds(),
  productDocTasks: docTasks(),
});

function addProposal(actions: ProposedAction[]): string {
  const id = `mp-born-${state.mailProposals.length}`;
  const message = state.mailMessages.find((m) => m.id === MAIL_CASES.shared)!;
  state.mailProposals.push({
    id,
    source: "email",
    sourceId: message.messageId,
    projectId: AUD,
    actions,
    excerpt: "Already sorted on our side.",
    createdAt: "2026-10-25T10:00:00Z",
    status: "open",
    decidedById: null,
    decidedAt: null,
    resultCodes: [],
    error: null,
    handedAt: null,
    handedById: null,
  } satisfies MailProposal);
  return id;
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  setSessionPersonId(MATTEO);
  signals = [];
  stop = onAutomationSignal((s) => signals.push(s));
  alertsBefore = state.notifications.length;
  chatSpy.mockClear();
  docSpy.mockClear();
});
afterEach(() => {
  stop();
});

describe("ciò che nasce già fatto non è un evento (prototipo, come la 0256)", () => {
  it("task normale: `task_created` e l'avviso «Nuova task»; nessuna chiusura", async () => {
    const task = await createTask({ projectId: AUD, title: "Open one", statusId: statusOf("todo") });
    expect(emitted()).toEqual({ signals: ["task_created"], alerts: ["task.created"], chat: [], productDocTasks: [] });
    expect(task.closedAt).toBeNull();
  });

  it("task creata GIÀ CHIUSA, da una porta qualunque: niente `task_created`, avviso, chiusure, Chat, doc", async () => {
    const task = await createTask({ projectId: AUD, title: "Born done", statusId: statusOf("closed") });
    expect(task.closedAt).not.toBeNull();
    expect(emitted()).toEqual({ signals: [], alerts: [], chat: [], productDocTasks: [] });
  });

  it("richiesta convertita in una task chiusa: `request_converted` sì, `task_created` no", async () => {
    const request = await createRequest({ projectId: AUD, title: "Convert me" });
    signals = [];
    await convertRequest(request.id, { title: "Converted done", statusId: statusOf("closed") });
    expect(signals.map((s) => s.kind)).toEqual(["request_converted"]);
  });

  // Sul server la creazione non pubblica `task.assigned` (solo `applyTaskPatch`,
  // sull'UPDATE, in `apps/server/src/services/task-writes.ts`): una task nata
  // chiusa e data a un altro non arriva come lavoro da fare.
  it("task creata GIÀ CHIUSA e assegnata a un altro: nessun `task.assigned`; aperta sì", async () => {
    await createTask({ projectId: AUD, title: "Done for Elena", statusId: statusOf("closed"), assigneeId: ELENA });
    expect(newAlertKinds()).not.toContain("task.assigned");
    await createTask({ projectId: AUD, title: "Open for Elena", statusId: statusOf("todo"), assigneeId: ELENA });
    expect(newAlertKinds().filter((k) => k === "task.assigned")).toHaveLength(1);
  });

  it("richiesta convertita in una task chiusa e assegnata a un altro: nessun `task.assigned`", async () => {
    const request = await createRequest({ projectId: AUD, title: "Convert for Elena" });
    await convertRequest(request.id, { title: "Converted for Elena", statusId: statusOf("closed"), assigneeId: ELENA });
    expect(newAlertKinds()).not.toContain("task.assigned");
  });

  it("richiesta normale: `request_created` e il messaggio `request_new`", async () => {
    const request = await createRequest({ projectId: AUD, title: "Fresh request" });
    expect(request.status).toBe("new");
    expect(emitted()).toEqual({ signals: ["request_created"], alerts: [], chat: ["request_new"], productDocTasks: [] });
  });

  it("richiesta creata archiviata, direttamente: né `request_created` né `request_new`, e nessuna somiglianza", () => {
    const request = createRequestAs(MATTEO, { projectId: AUD, title: "Fresh request" }, { archived: true });
    expect(request).toMatchObject({ status: "archived", similarToId: null });
    expect(emitted()).toEqual({ signals: [], alerts: [], chat: [], productDocTasks: [] });
  });

  it("NEGATIVO: archiviata alla nascita chiede `backlog.edit` — con solo `backlog.create` forbidden, niente nato", () => {
    setSessionPersonId("p-giulia");
    grantProjectRole("p-giulia", AUD, "contributor");
    const before = state.requests.length;
    expect(() => createRequestAs("p-giulia", { projectId: AUD, title: "No way" }, { archived: true })).toThrow("forbidden");
    expect(state.requests).toHaveLength(before);
    expect(createRequestAs("p-giulia", { projectId: AUD, title: "Fine" }).status).toBe("new");
  });

  it("«Già fatta»: task chiusa, richiesta archiviata, traguardo completato — nessun evento; la doc di prodotto SOLO per la task nata", async () => {
    const existing = state.tasks.find((t) => t.projectId === AUD)!;
    const id = addProposal([
      { fn: "createTask", args: { projectId: AUD, title: "Done by mail" }, summary: "Task" },
      { fn: "updateTask", args: { id: existing.id, patch: { title: `${existing.title}!` } }, summary: "Edit" },
      { fn: "createRequest", args: { projectId: AUD, title: "Archived by mail" }, summary: "Request" },
      { fn: "createMilestone", args: { projectId: AUD, name: "Done milestone", dueDate: null }, summary: "Milestone" },
    ]);
    await mail.alreadyDoneMailProposal(id);
    const task = state.tasks.find((t) => t.title === "Done by mail")!;
    expect(state.statusById.get(task.statusId)?.family).toBe("closed");
    expect(state.requests.find((r) => r.title === "Archived by mail")?.status).toBe("archived");
    expect(state.milestones.find((m) => m.name === "Done milestone")?.closed).toBe(true);
    expect(emitted()).toEqual({ signals: [], alerts: [], chat: [], productDocTasks: [task.id] });
  });

  it("la conferma resta la conferma: task e richiesta nascono aperte e segnalano, nessuna doc di prodotto", async () => {
    const id = addProposal([
      { fn: "createTask", args: { projectId: AUD, title: "Confirmed by mail" }, summary: "Task" },
      { fn: "createRequest", args: { projectId: AUD, title: "Requested by mail" }, summary: "Request" },
    ]);
    await mail.confirmMailProposal(id);
    expect(emitted()).toEqual({
      signals: ["task_created", "request_created"],
      alerts: ["task.created"],
      chat: ["request_new"],
      productDocTasks: [],
    });
  });
});
