import { describe, expect, it, vi } from "vitest";
import { StubwiseApiError, type StubwiseClient } from "../client.js";
import { taskTools } from "./tasks.js";
import type { ToolContext, ToolDef, ToolResult } from "./types.js";

// Lotto 7, voce 4: stati, reparti, taglie, codici e filtri della nuova app.

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ST_TODO = "11111111-1111-4111-8111-111111111111";
const ST_REVIEW = "22222222-2222-4222-8222-222222222222";
const DEP = "33333333-3333-4333-8333-333333333333";
const project = { id: PROJECT_ID, slug: "acq", name: "Acquisti" };
const statuses = [
  { id: ST_REVIEW, name: "In review", family: "active", position: 2 },
  { id: ST_TODO, name: "Da fare", family: "todo", position: 1 },
];
const departments = [{ id: DEP, name: "Design", isDefault: false }];
const CL_ACME = "44444444-4444-4444-8444-444444444444";
const CL_OLD = "55555555-5555-4555-8555-555555555555";
const clients = [
  { id: CL_ACME, name: "Acme", archivedAt: null },
  { id: CL_OLD, name: "Borsa", archivedAt: "2026-12-01T00:00:00.000Z" },
];
const TT_BUDGET = "77777777-7777-4777-8777-777777777777";
const TT_OLD = "88888888-8888-4888-8888-888888888888";
const taskTypes = [
  { id: TT_BUDGET, name: "Fase · Budget", archivedAt: null },
  { id: TT_OLD, name: "Fase · Vecchia", archivedAt: "2026-12-01T00:00:00.000Z" },
];
const task = { id: "t-1", code: "ACQ-12", projectId: PROJECT_ID, title: "Il bottone", description: "Corpo", statusId: ST_REVIEW, departmentId: DEP, size: "M", priority: "high", type: "task", assigneeId: null };

// Il doppio del client: OGNI metodo che i tool chiamano (regola del CLAUDE.md sui doppi parziali).
function makeClient() {
  return {
    listProjects: vi.fn().mockResolvedValue([project]),
    getProjectBySlug: vi.fn().mockResolvedValue(project),
    listProjectStatuses: vi.fn().mockResolvedValue(statuses),
    listDepartments: vi.fn().mockResolvedValue(departments),
    listTasks: vi.fn().mockResolvedValue({ items: [task], truncated: false }),
    getTaskByCode: vi.fn().mockResolvedValue(task),
    getRequestByCode: vi.fn(),
    listProjectClients: vi.fn().mockResolvedValue(clients),
    listProjectTaskTypes: vi.fn().mockResolvedValue(taskTypes),
  };
}
const ctxOf = (client: ReturnType<typeof makeClient>): ToolContext => ({
  client: client as unknown as StubwiseClient,
  config: { baseUrl: "https://s.example.com", token: "stw_pat_x", projectSlug: null },
});
const tool = (name: string): ToolDef => taskTools.find((t) => t.name === name)!;
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

describe("list_task_fields", () => {
  it("gli stati nell'ordine del progetto con la famiglia, i reparti e le taglie", async () => {
    const res = await tool("list_task_fields").handler({ project: "acq" }, ctxOf(makeClient()));
    expect(res.isError).toBeFalsy();
    expect(text(res)).toContain("- Da fare (todo)\n- In review (active)");
    expect(text(res)).toContain("- Design");
    expect(text(res)).toContain("XS, S, M, L, XL");
  });
});

describe("list_tasks", () => {
  it("i nomi si risolvono in id (senza maiuscole) e i filtri arrivano al server; la riga dice stato, reparto e taglia", async () => {
    const client = makeClient();
    const res = await tool("list_tasks").handler({ project: "acq", statuses: "in review", departments: ["DESIGN"], sizes: "m,none", families: ["Active"], assignee: "me", stalled: false }, ctxOf(client));
    expect(client.listTasks).toHaveBeenCalledWith({
      projectIds: [PROJECT_ID],
      statusIds: [ST_REVIEW],
      families: ["active"],
      departmentIds: [DEP],
      sizes: ["M", "none"],
      assigneeIds: ["me"],
      stalled: false,
    });
    expect(text(res)).toContain("- ACQ-12 Il bottone [stato: In review (active), reparto: Design, taglia: M, priorità: high]");
  });

  it("un nome sconosciuto è un errore che elenca i validi, e non si chiama la lista", async () => {
    const client = makeClient();
    const res = await tool("list_tasks").handler({ project: "acq", statuses: "Fatto", sizes: "XXL" }, ctxOf(client));
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("stati sconosciuti: Fatto (validi: In review, Da fare)");
    expect(text(res)).toContain("taglie sconosciute: XXL");
    expect(client.listTasks).not.toHaveBeenCalled();
  });

  it("una lista troncata dal server lo dice", async () => {
    const client = makeClient();
    client.listTasks.mockResolvedValue({ items: [task], truncated: true });
    expect(text(await tool("list_tasks").handler({ project: "acq" }, ctxOf(client)))).toContain("troncate");
  });
});

describe("get_by_code", () => {
  it("ACQ-12 è una task: stato, reparto, taglia e descrizione", async () => {
    const client = makeClient();
    const res = await tool("get_by_code").handler({ code: "acq-12" }, ctxOf(client));
    expect(client.getTaskByCode).toHaveBeenCalledWith("ACQ-12");
    expect(text(res)).toContain("Task ACQ-12 Il bottone [stato: In review (active), reparto: Design, taglia: M");
    expect(text(res)).toContain("Corpo");
  });

  it("ACQ-R3 è una richiesta (R<n>), anche unita in un'altra", async () => {
    const client = makeClient();
    client.getRequestByCode.mockResolvedValue({ id: "r-3", code: "ACQ-R3", projectId: PROJECT_ID, title: "Esporta", description: "", status: "merged", urgency: "high", size: null, taskIds: [], mergedIntoCode: "ACQ-R1" });
    const res = await tool("get_by_code").handler({ code: "ACQ-R3" }, ctxOf(client));
    expect(client.getTaskByCode).not.toHaveBeenCalled();
    expect(text(res)).toContain("Richiesta ACQ-R3: Esporta\nstato: merged, unita in ACQ-R1, urgenza: high");
  });

  it("un codice malformato non chiama il server; un 404 diventa un errore leggibile", async () => {
    const client = makeClient();
    expect((await tool("get_by_code").handler({ code: "12-ACQ" }, ctxOf(client))).isError).toBe(true);
    // Il prefisso va da 2 a 6 caratteri, come sul server.
    expect((await tool("get_by_code").handler({ code: "A-12" }, ctxOf(client))).isError).toBe(true);
    expect((await tool("get_by_code").handler({ code: "ACQUIST-12" }, ctxOf(client))).isError).toBe(true);
    expect(client.getTaskByCode).not.toHaveBeenCalled();
    client.getTaskByCode.mockRejectedValue(new StubwiseApiError("Task not found", 404, "not_found"));
    expect((await tool("get_by_code").handler({ code: "ACQ-99" }, ctxOf(client))).isError).toBe(true);
  });
});

// I clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026).
describe("il cliente di progetto", () => {
  it("list_task_fields elenca i clienti VIVI del progetto, con l'id", async () => {
    const out = text(await tool("list_task_fields").handler({ project: "acq" }, ctxOf(makeClient())));
    expect(out).toContain(`Aziende (cliente, fornitore, partner):\n- Acme (cliente; id: ${CL_ACME})`);
    expect(out).not.toContain("Borsa");
  });

  it("list_tasks filtra per cliente (nome, anche archiviato, o `none`) e la riga lo mostra", async () => {
    const client = makeClient();
    client.listTasks.mockResolvedValue({ items: [{ ...task, client: { id: CL_ACME, name: "Acme", archived: false } }], truncated: false });
    const res = await tool("list_tasks").handler({ project: "acq", clients: "acme,none" }, ctxOf(client));
    expect(client.listTasks).toHaveBeenCalledWith({ projectIds: [PROJECT_ID], clientIds: [CL_ACME, "none"] });
    expect(text(res)).toContain("azienda: Acme (cliente)");
    await tool("list_tasks").handler({ project: "acq", clients: ["Borsa"] }, ctxOf(client));
    expect(client.listTasks).toHaveBeenLastCalledWith({ projectIds: [PROJECT_ID], clientIds: [CL_OLD] });
  });

  it("un cliente sconosciuto è un errore che elenca i validi", async () => {
    const client = makeClient();
    const res = await tool("list_tasks").handler({ project: "acq", clients: "Zeta" }, ctxOf(client));
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("aziende sconosciute: Zeta (valide: ");
    expect(client.listTasks).not.toHaveBeenCalled();
  });
});

// Sviluppo prodotti, fetta 3: le aziende coi ruoli.
describe("le aziende coi ruoli (Sviluppo prodotti, fetta 3)", () => {
  it("la riga e list_task_fields dicono i ruoli; un server di prima (senza `roles`) vuol dire cliente", async () => {
    const client = makeClient();
    client.listProjectClients.mockResolvedValue([{ id: CL_ACME, name: "Acme", archivedAt: null, roles: ["supplier", "partner"] }]);
    expect(text(await tool("list_task_fields").handler({ project: "acq" }, ctxOf(client)))).toContain("- Acme (fornitore, partner; id:");
    client.listTasks.mockResolvedValue({ items: [{ ...task, client: { id: CL_ACME, name: "Acme", archived: true, roles: ["supplier"] } }], truncated: false });
    expect(text(await tool("list_tasks").handler({ project: "acq" }, ctxOf(client)))).toContain("azienda: Acme (fornitore) (archiviata)");
  });

  it("list_tasks filtra per ruolo, in italiano o coi codici; un ruolo ignoto è un errore", async () => {
    const client = makeClient();
    client.listTasks.mockResolvedValue({ items: [], truncated: false });
    await tool("list_tasks").handler({ project: "acq", companyRoles: "Fornitore,partner" }, ctxOf(client));
    expect(client.listTasks).toHaveBeenCalledWith({ projectIds: [PROJECT_ID], clientRoles: ["supplier", "partner"] });
    const bad = await tool("list_tasks").handler({ project: "acq", companyRoles: "venditore" }, ctxOf(client));
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain("ruoli sconosciuti: venditore");
  });
});

// Review della #193: un server senza la rotta dei clienti, e due clienti con lo stesso nome.
describe("il cliente di progetto: review della #193", () => {
  it("list_task_fields contro un server senza la rotta dei clienti (404): il resto c'è, i clienti «non disponibili»", async () => {
    const client = makeClient();
    client.listProjectClients.mockRejectedValue(new StubwiseApiError("Not found", 404, "not_found"));
    const res = await tool("list_task_fields").handler({ project: "acq" }, ctxOf(client));
    expect(res.isError).toBeFalsy();
    expect(text(res)).toContain("- Da fare (todo)");
    expect(text(res)).toContain("Aziende: non disponibili");
  });

  it("list_tasks: un nome che corrisponde a più clienti (uno archiviato) li prende TUTTI e lo dice", async () => {
    const client = makeClient();
    const ACME_OLD = "66666666-6666-4666-8666-666666666666";
    client.listProjectClients.mockResolvedValue([...clients, { id: ACME_OLD, name: "acme", archivedAt: "2026-11-01T00:00:00.000Z" }]);
    const res = await tool("list_tasks").handler({ project: "acq", clients: "Acme" }, ctxOf(client));
    expect(client.listTasks).toHaveBeenCalledWith({ projectIds: [PROJECT_ID], clientIds: [CL_ACME, ACME_OLD] });
    expect(text(res)).toContain("«Acme» corrisponde a 2 aziende, di cui 1 archiviata: le prendo tutte");
  });
});

// Sviluppo prodotti, fetta 1a: i tipi di task del progetto.
describe("i tipi di task del progetto", () => {
  it("list_task_fields elenca i tipi ATTIVI con l'id; un server senza la rotta li dice «non disponibili»", async () => {
    const client = makeClient();
    const res = await tool("list_task_fields").handler({ project: "acq" }, ctxOf(client));
    expect(text(res)).toContain(`- Fase · Budget (id: ${TT_BUDGET})`);
    expect(text(res)).not.toContain("Fase · Vecchia");
    client.listProjectTaskTypes.mockRejectedValue(new StubwiseApiError("Not found", 404, "not_found"));
    const old = await tool("list_task_fields").handler({ project: "acq" }, ctxOf(client));
    expect(old.isError).toBeFalsy();
    expect(text(old)).toContain("- Da fare (todo)");
    expect(text(old)).toContain("Tipi di task: non disponibili");
  });

  it("list_tasks: i tipi per nome o id (archiviati compresi) e `none` arrivano al server; la riga dice il tipo", async () => {
    const client = makeClient();
    client.listTasks.mockResolvedValue({ items: [{ ...task, taskType: { id: TT_OLD, name: "Fase · Vecchia", archived: true } }], truncated: false });
    const res = await tool("list_tasks").handler({ project: "acq", taskTypes: ["fase · budget", TT_OLD, "none"] }, ctxOf(client));
    expect(client.listTasks).toHaveBeenCalledWith({ projectIds: [PROJECT_ID], taskTypeIds: [TT_BUDGET, TT_OLD, "none"] });
    expect(text(res)).toContain("tipo: Fase · Vecchia (archiviato)");
  });

  it("list_tasks: un tipo sconosciuto è un errore che elenca i validi, e non chiede le task", async () => {
    const client = makeClient();
    const res = await tool("list_tasks").handler({ project: "acq", taskTypes: "Zeta" }, ctxOf(client));
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("tipi di task sconosciuti: Zeta");
    expect(client.listTasks).not.toHaveBeenCalled();
  });
});
