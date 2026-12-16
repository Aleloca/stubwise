import { beforeEach, describe, expect, it } from "vitest";
import { listTasks, projectSettings, resetApi, setLatency } from "../api";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { grantProjectRole } from "../viewer";
import type { CustomFieldRecord } from "../model";
import type { ProjectResult } from "./types";

// Le aziende del progetto con i ruoli nel finto (Sviluppo prodotti, fetta 3, 15 dic 2026; piano
// `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`): gli stessi casi del server
// (`project-clients.test.ts`, `custom-field-company.test.ts`,
// `tasks.filter-parity.test.ts`).

const AUD = "prj-aud";
const MKX = "prj-mkx";
const LEAD = "p-laura";
const VETRERIA = "pcl-mkx-vetreria"; // fornitore
const LUMEN = "pcl-mkx-lumen"; // fornitore e partner
const BRIEF_TASK = "t-mkx-1";

const as = (personId: string) => setSessionPersonId(personId);
function ok<T extends object>(r: ProjectResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}
const snapshot = () => JSON.stringify({ c: state.projectClients, f: state.driveFolders, v: state.customFieldValues });
async function refused(p: Promise<ProjectResult<object>>, error: string, reason?: string) {
  const before = snapshot();
  expect(await p).toMatchObject({ ok: false, error, ...(reason ? { reason } : {}) });
  expect(snapshot()).toBe(before);
}
const rootNameOf = (folderId: string) => {
  const folder = state.driveFolders.find((f) => f.id === folderId)!;
  return state.driveFolders.find((f) => f.id === folder.parentId)!.name;
};
const company = (projectId: string, roles: ("client" | "supplier" | "partner")[], archived = false) => {
  const id = `pcl-t-${Math.random().toString(36).slice(2, 8)}`;
  state.projectClients.push({ id, projectId, name: id, responsibleUserId: null, rootFolderId: "dfo-x", roles, archivedAt: archived ? "2026-12-01T09:00:00Z" : null, createdAt: "2026-12-01T09:00:00Z", createdById: null, contacts: [] });
  return id;
};

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LEAD, AUD, "project_lead");
  grantProjectRole(LEAD, MKX, "project_lead");
  as(LEAD);
});

describe("le aziende con i ruoli", () => {
  it("senza ruoli nasce cliente sotto «Clienti»; i ruoli in ordine canonico, la cartella sotto il PRIMO", async () => {
    const plain = ok(await projectSettings.createProjectClient(AUD, { name: "Senza ruoli" })).client;
    expect(plain.roles).toEqual(["client"]);
    expect(rootNameOf(plain.rootFolderId)).toBe("Clienti");
    const both = ok(await projectSettings.createProjectClient(AUD, { name: "Vetro e Partner", roles: ["partner", "supplier"] })).client;
    expect(both.roles).toEqual(["supplier", "partner"]);
    expect(rootNameOf(both.rootFolderId)).toBe("Fornitori");
    const partner = ok(await projectSettings.createProjectClient(AUD, { name: "Agenzia", roles: ["partner"] })).client;
    expect(rootNameOf(partner.rootFolderId)).toBe("Partner");
    // Una sola «Fornitori» anche con un secondo fornitore.
    ok(await projectSettings.createProjectClient(AUD, { name: "Altro fornitore", roles: ["supplier"] }));
    expect(state.driveFolders.filter((f) => f.projectId === AUD && f.parentId === null && f.name === "Fornitori")).toHaveLength(1);
  });

  it("ruoli vuoti, ignoti o ripetuti: `invalid_roles`, e nulla scritto", async () => {
    // Gli stessi casi del server (review della #221, D2): vuoti, ignoti, ripetuti, più di tre.
    for (const roles of [[], ["vendor"], ["supplier", "supplier"], ["client", "supplier", "partner", "client"]]) {
      await refused(projectSettings.createProjectClient(AUD, { name: "X", roles: roles as never }), "invalid", "invalid_roles");
    }
    await refused(projectSettings.updateProjectClient(MKX, VETRERIA, { roles: [] }), "invalid", "invalid_roles");
  });

  it("cambiare i ruoli: la cartella NON si sposta, e il registro dice prima e dopo", async () => {
    const folder = state.projectClients.find((c) => c.id === VETRERIA)!.rootFolderId;
    const before = state.driveFolders.find((f) => f.id === folder)!.parentId;
    const changed = ok(await projectSettings.updateProjectClient(MKX, VETRERIA, { roles: ["partner", "client"] })).client;
    expect(changed.roles).toEqual(["client", "partner"]);
    expect(state.driveFolders.find((f) => f.id === folder)!.parentId).toBe(before);
    expect(state.changelog.at(-1)).toMatchObject({ kind: "project.client_updated", params: { rolesBefore: "supplier", rolesAfter: "client,partner" } });
  });
});

describe("il filtro per ruolo (D6)", () => {
  it("le task la cui azienda ha almeno uno dei ruoli; in AND con le aziende", async () => {
    const supplierTask = state.tasks.find((t) => t.projectId === MKX)!;
    supplierTask.clientId = VETRERIA;
    const partnerTask = state.tasks.filter((t) => t.projectId === MKX)[1]!;
    partnerTask.clientId = LUMEN;
    const ids = async (c: Parameters<typeof listTasks>[0]) => (await listTasks(c)).map((t) => t.id).sort();
    expect(await ids({ projectIds: [MKX], clientRoles: ["supplier"] })).toEqual([supplierTask.id, partnerTask.id].sort());
    expect(await ids({ projectIds: [MKX], clientRoles: ["partner"] })).toEqual([partnerTask.id]);
    expect(await ids({ projectIds: [MKX], clientRoles: ["client"] })).toEqual([]);
    expect(await ids({ projectIds: [MKX], clientRoles: ["supplier"], clientIds: [VETRERIA] })).toEqual([supplierTask.id]);
  });
});

describe("il campo «azienda» (D7, D8)", () => {
  const milestone = () => state.milestones.find((m) => m.projectId === MKX)!.id;

  it("un fornitore vivo del progetto sì; un cliente, un archiviato, uno di un altro progetto no", async () => {
    ok(await projectSettings.setMilestoneFieldValues(milestone(), [{ key: "print_supplier", value: LUMEN }]));
    for (const bad of [company(MKX, ["client"]), company(MKX, ["supplier"], true), company(AUD, ["supplier"]), "pcl-nessuna"]) {
      await refused(projectSettings.setMilestoneFieldValues(milestone(), [{ key: "print_supplier", value: bad }]), "invalid", "invalid_value");
    }
  });

  it("review della #221, D11: l'ordine degli errori del server: prima le forme, poi TUTTE le persone, poi le aziende", async () => {
    // A: un cliente nel campo dei fornitori; B: una persona che non è nel progetto. Vince la persona.
    const outsider = "p-nessuno-in-mkx";
    await refused(
      projectSettings.setMilestoneFieldValues(milestone(), [
        { key: "print_supplier", value: company(MKX, ["client"]) },
        { key: "approver", value: outsider },
      ]),
      "invalid",
      "invalid_value",
    );
    const nonMember = (await import("../seed/people")).PEOPLE.find((p) => !p.isClaude && !state.projects.find((x) => x.id === MKX)!.memberIds.includes(p.id))!;
    await refused(
      projectSettings.setMilestoneFieldValues(milestone(), [
        { key: "print_supplier", value: company(MKX, ["client"]) },
        { key: "approver", value: nonMember.id },
      ]),
      "invalid",
      "person_not_allowed",
    );
  });

  it("il valore che c'era non si riverifica, anche se l'azienda perde il ruolo", async () => {
    ok(await projectSettings.setMilestoneFieldValues(milestone(), [{ key: "print_supplier", value: VETRERIA }]));
    state.projectClients.find((c) => c.id === VETRERIA)!.roles = ["client"];
    ok(await projectSettings.setMilestoneFieldValues(milestone(), [{ key: "print_supplier", value: VETRERIA }]));
  });

  describe("le colonne «azienda» di una tabella", () => {
    const addSheet = (archivedSupplier = false) => {
      const field: CustomFieldRecord = {
        id: "cf-mkx-sheet",
        projectId: MKX,
        groupId: "cfg-mkx-brief",
        key: "sheet",
        label: "Sheet",
        type: "table",
        required: false,
        config: {
          columns: [
            { id: "cfc-item", key: "item", label: "Item", type: "text", config: {}, archived: false },
            { id: "cfc-supplier", key: "supplier", label: "Supplier", type: "company", config: { role: "supplier" }, archived: archivedSupplier },
            { id: "cfc-any", key: "any", label: "Any", type: "company", config: {}, archived: false },
          ],
        },
        position: 9,
        archivedAt: null,
        createdAt: "2026-12-15T10:00:00Z",
        createdById: LEAD,
      };
      state.customFields.push(field);
      return field;
    };

    it("cella per cella, col ruolo della SUA colonna; una sbagliata ferma tutto", async () => {
      addSheet();
      const client = company(MKX, ["client"]);
      ok(await projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "sheet", rows: [{ cells: { item: "Vetro", supplier: VETRERIA, any: client } }] }]));
      await refused(
        projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "sheet", rows: [{ cells: { item: "A", supplier: LUMEN } }, { cells: { item: "B", supplier: client } }] }]),
        "invalid",
        "invalid_value",
      );
      await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "sheet", rows: [{ cells: { item: "C", any: company(AUD, ["client"]) } }] }]), "invalid", "invalid_value");
    });

    it("le celle di una colonna ARCHIVIATA restano e non si riverificano (regola della 1e)", async () => {
      const field = addSheet();
      const first = ok(await projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "sheet", rows: [{ cells: { item: "Vetro", supplier: VETRERIA } }] }]));
      const rowId = first.values.find((v) => v.key === "sheet")!.rows![0]!.id;
      field.config.columns = field.config.columns!.map((c) => (c.key === "supplier" ? { ...c, archived: true } : c));
      state.projectClients.find((c) => c.id === VETRERIA)!.roles = ["client"];
      ok(await projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "sheet", rows: [{ id: rowId, cells: { item: "Vetro 2" } }] }]));
      const stored = state.customFieldValues.find((v) => v.fieldId === field.id && v.taskId === BRIEF_TASK)!;
      expect((stored.value as { cells: Record<string, unknown> }[])[0]!.cells).toEqual({ item: "Vetro 2", supplier: VETRERIA });
    });
  });
});
