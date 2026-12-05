import { beforeEach, describe, expect, it } from "vitest";
import { convertRequest, createRequest, createTask, projectSettings, resetApi, setLatency } from "../api";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { grantProjectRole } from "../viewer";
import type { ProjectResult } from "./types";

// I clienti di progetto nel finto (fetta 2 di clienti e cartelle del Drive,
// 4 dic 2026): gli stessi casi del server (Task 3 del piano 2).

const AUD = "prj-aud";
const MKX = "prj-mkx";
const LEAD = "p-laura";
const DEV = "p-marco";
const ACME = "pcl-aud-acme";
const BORSA = "pcl-aud-borsa";

const as = (personId: string) => setSessionPersonId(personId);
let seeded = 0;
const entries = (kind?: string) => state.changelog.slice(seeded).filter((e) => !kind || e.kind === kind);
const snapshot = () => JSON.stringify({ c: state.projectClients, f: state.driveFolders, l: state.changelog.length });

function ok<T extends object>(r: ProjectResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}

async function refused(p: Promise<ProjectResult<object>>, error: string, reason?: string) {
  const before = snapshot();
  const r = await p;
  expect(r).toMatchObject({ ok: false, error, ...(reason ? { reason } : {}) });
  expect(snapshot()).toBe(before);
}

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LEAD, AUD, "project_lead");
  grantProjectRole(DEV, AUD, "developer");
  as(LEAD);
  seeded = state.changelog.length;
});

describe("clienti di progetto: leggere", () => {
  it("i vivi in ordine di nome; gli archiviati solo con includeArchived", async () => {
    expect(ok(await projectSettings.listProjectClients(AUD)).items.map((c) => c.name)).toEqual(["Acme Srl"]);
    const all = ok(await projectSettings.listProjectClients(AUD, { includeArchived: true })).items;
    expect(all.map((c) => [c.name, c.archivedAt !== null])).toEqual([
      ["Acme Srl", false],
      ["Borsa Spa", true],
    ]);
  });

  it("un Developer legge l'elenco senza i contatti; il Project Lead con", async () => {
    const lead = ok(await projectSettings.listProjectClients(AUD)).items[0]!;
    expect(lead.contacts?.map((c) => c.value)).toEqual(["acme.example", "mario.rossi@acme.example"]);
    as(DEV);
    const dev = ok(await projectSettings.listProjectClients(AUD)).items[0]!;
    expect(dev.contacts).toBeNull();
    expect(dev.name).toBe("Acme Srl");
  });

  it("un progetto che non vedo: not_found", async () => {
    as("p-sara");
    expect(state.projectsById.get(AUD)!.memberIds).not.toContain("p-sara");
    expect(await projectSettings.listProjectClients(AUD)).toMatchObject({ ok: false, error: "not_found" });
  });
});

describe("clienti di progetto: scrivere", () => {
  it("crea un cliente: la cartella «Clienti/<nome>» col segno del cliente e l'autore; la voce del registro", async () => {
    const { client } = ok(
      await projectSettings.createProjectClient(AUD, {
        name: "  Ciano Spa ",
        responsibleUserId: DEV,
        contacts: [{ kind: "domain", value: " @Ciano.IT " }],
      }),
    );
    expect(client).toMatchObject({ name: "Ciano Spa", responsibleUserId: DEV, archivedAt: null });
    expect(client.contacts?.map((c) => [c.kind, c.value])).toEqual([["domain", "ciano.it"]]);
    const folder = state.driveFolders.find((f) => f.id === client.rootFolderId)!;
    expect(folder).toMatchObject({ name: "Ciano Spa", clientId: client.id, createdById: LEAD, parentId: "dfo-aud-clienti" });
    expect(entries("project.client_created")).toHaveLength(1);
  });

  it("senza «Clienti» alla radice la crea, una volta sola anche per due clienti", async () => {
    grantProjectRole(LEAD, MKX, "project_lead");
    await projectSettings.createProjectClient(MKX, { name: "Uno" });
    await projectSettings.createProjectClient(MKX, { name: "Due" });
    const roots = state.driveFolders.filter((f) => f.projectId === MKX && f.parentId === null && f.name === "Clienti");
    expect(roots).toHaveLength(1);
    expect(state.driveFolders.filter((f) => f.parentId === roots[0]!.id).map((f) => f.name).sort()).toEqual(["Due", "Uno"]);
  });

  it("una cartella già occupata dal nome prende «(2)»", async () => {
    state.driveFolders.push({
      id: "dfo-aud-ciano",
      projectId: AUD,
      parentId: "dfo-aud-clienti",
      name: "Ciano",
      clientId: null,
      createdById: LEAD,
      createdAt: "2026-12-01T09:00:00Z",
    });
    const { client } = ok(await projectSettings.createProjectClient(AUD, { name: "Ciano" }));
    expect(state.driveFolders.find((f) => f.id === client.rootFolderId)?.name).toBe("Ciano (2)");
  });

  it("i rifiuti: nome doppio, vuoto, responsabile non membro, dominio pubblico, contatto malformato — niente scritto", async () => {
    await refused(projectSettings.createProjectClient(AUD, { name: "acme srl" }), "invalid", "name_taken");
    await refused(projectSettings.createProjectClient(AUD, { name: "  " }), "invalid", "name");
    await refused(projectSettings.createProjectClient(AUD, { name: "Ciano", responsibleUserId: "p-sara" }), "invalid", "responsible_not_member");
    await refused(
      projectSettings.createProjectClient(AUD, { name: "Ciano", contacts: [{ kind: "domain", value: "gmail.com" }] }),
      "invalid",
      "public_domain",
    );
    await refused(
      projectSettings.createProjectClient(AUD, { name: "Ciano", contacts: [{ kind: "domain", value: "https://ciano.it/x" }] }),
      "invalid",
      "invalid_contact",
    );
    // Un'email su un dominio pubblico è una persona sola: ammessa.
    ok(await projectSettings.createProjectClient(AUD, { name: "Ciano", contacts: [{ kind: "email", value: "Mario@Gmail.com" }] }));
  });

  it("un nome di un cliente archiviato si riusa", async () => {
    ok(await projectSettings.createProjectClient(AUD, { name: "Borsa Spa" }));
  });

  it("un Developer non crea, non modifica, non archivia, non tocca i contatti: forbidden e niente scritto", async () => {
    as(DEV);
    await refused(projectSettings.createProjectClient(AUD, { name: "Ciano" }), "forbidden");
    await refused(projectSettings.updateProjectClient(AUD, ACME, { name: "X" }), "forbidden");
    await refused(projectSettings.archiveProjectClient(AUD, ACME), "forbidden");
    await refused(projectSettings.addProjectClientContact(AUD, ACME, { kind: "domain", value: "x.it" }), "forbidden");
    await refused(projectSettings.removeProjectClientContact(AUD, ACME, "pcc-acme-1"), "forbidden");
  });

  it("un cliente di un altro progetto nell'indirizzo è not_found", async () => {
    await refused(projectSettings.updateProjectClient(MKX, ACME, { name: "X" }), "not_found");
    await refused(projectSettings.archiveProjectClient(MKX, ACME), "not_found");
  });

  it("modifica nome e responsabile; archivia: sparisce dall'elenco, cartella e contatti restano", async () => {
    ok(await projectSettings.updateProjectClient(AUD, ACME, { name: "Acme Group", responsibleUserId: null }));
    expect(entries("project.client_updated")).toHaveLength(1);
    const { client } = ok(await projectSettings.archiveProjectClient(AUD, ACME));
    expect(client.archivedAt).not.toBeNull();
    expect(entries("project.client_archived")).toHaveLength(1);
    expect(ok(await projectSettings.listProjectClients(AUD)).items).toEqual([]);
    expect(state.driveFolders.some((f) => f.id === "dfo-aud-cl-acme")).toBe(true);
    expect(state.projectClients.find((c) => c.id === ACME)!.contacts).toHaveLength(2);
  });

  it("rinominare un cliente rinomina la sua cartella, anche se era stata rinominata a mano; «(2)» se il nome c'è già (decisione del maintainer)", async () => {
    const folder = () => state.driveFolders.find((f) => f.id === "dfo-aud-cl-acme")!;
    folder().name = "Acme vecchia";
    ok(await projectSettings.updateProjectClient(AUD, ACME, { name: "Acme Group" }));
    expect(folder().name).toBe("Acme Group");
    // Una sorella con quel nome sotto «Clienti»: la cartella prende «(2)».
    state.driveFolders.push({
      id: "dfo-aud-occupata",
      projectId: AUD,
      parentId: "dfo-aud-clienti",
      name: "Acme Italia",
      clientId: null,
      createdById: LEAD,
      createdAt: "2026-12-01T09:00:00Z",
    });
    ok(await projectSettings.updateProjectClient(AUD, ACME, { name: "acme italia" }));
    expect(folder().name).toBe("acme italia (2)");
    // Cambiare solo il responsabile non tocca la cartella.
    ok(await projectSettings.updateProjectClient(AUD, ACME, { responsibleUserId: null }));
    expect(folder().name).toBe("acme italia (2)");
  });

  it("i contatti: aggiunge e toglie; la voce dice il tipo, mai il valore", async () => {
    const { client } = ok(await projectSettings.addProjectClientContact(AUD, ACME, { kind: "email", value: " Anna@ACME.example " }));
    const added = client.contacts!.find((c) => c.value === "anna@acme.example")!;
    expect(added.kind).toBe("email");
    await refused(projectSettings.addProjectClientContact(AUD, ACME, { kind: "email", value: "anna@acme.example" }), "invalid", "contact_exists");
    ok(await projectSettings.removeProjectClientContact(AUD, ACME, added.id));
    const [a] = entries("project.client_contact_added");
    const [r] = entries("project.client_contact_removed");
    expect(a!.params).toEqual({ contactKind: "email" });
    expect(r!.params).toEqual({ contactKind: "email" });
    expect(JSON.stringify(entries())).not.toContain("anna@acme.example");
    await refused(projectSettings.removeProjectClientContact(AUD, ACME, "pcc-nope"), "not_found");
  });

  it("archiviare due volte è client_archived; un archiviato si modifica ancora (come il server)", async () => {
    await refused(projectSettings.archiveProjectClient(AUD, BORSA), "invalid", "client_archived");
    ok(await projectSettings.updateProjectClient(AUD, BORSA, { name: "Borsa Group" }));
  });
});

describe("clienti di progetto: richiesta → task", () => {
  // Decisione del maintainer (5 dic 2026), la stessa del server: la task
  // eredita il cliente vivo della richiesta; un archiviato non passa; un
  // `clientId` esplicito (anche null) vince.
  async function requestWith(clientId: string | null) {
    const request = await createRequest({ projectId: AUD, title: "Da convertire" });
    state.requests.find((r) => r.id === request.id)!.clientId = clientId;
    return request.id;
  }

  it("eredita il cliente vivo della richiesta", async () => {
    const task = await convertRequest(await requestWith(ACME), { title: "T" });
    expect(task.clientId).toBe(ACME);
  });

  it("un cliente archiviato non passa: la task nasce senza cliente", async () => {
    const task = await convertRequest(await requestWith(BORSA), { title: "T" });
    expect(task.clientId ?? null).toBeNull();
  });

  it("un clientId esplicito vince, anche null", async () => {
    const ciano = ok(await projectSettings.createProjectClient(AUD, { name: "Ciano Spa", responsibleUserId: null, contacts: [] }));
    const other = await convertRequest(await requestWith(ACME), { title: "T", clientId: ciano.client.id });
    expect(other.clientId).toBe(ciano.client.id);
    const none = await convertRequest(await requestWith(ACME), { title: "T", clientId: null });
    expect(none.clientId ?? null).toBeNull();
  });

  it("anche createTask con requestId eredita, con la stessa regola (come POST /api/tasks del server)", async () => {
    const live = await createTask({ projectId: AUD, title: "T", requestId: await requestWith(ACME) });
    expect(live.clientId).toBe(ACME);
    const archived = await createTask({ projectId: AUD, title: "T", requestId: await requestWith(BORSA) });
    expect(archived.clientId ?? null).toBeNull();
    const none = await createTask({ projectId: AUD, title: "T", requestId: await requestWith(ACME), clientId: null });
    expect(none.clientId ?? null).toBeNull();
  });
});
