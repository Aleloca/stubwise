import { describe, expect, it } from "vitest";
import { clientRefSchema } from "./client-ref.js";
import {
  addProjectClientContactBodySchema,
  createProjectClientBodySchema,
  projectClientSchema,
  updateProjectClientBodySchema,
} from "./project-clients.js";
import { projectRequestSummarySchema, projectRequestViewSchema, requestPatchBodySchema } from "./project-request.js";
import { filterCriteriaSchema, parseCriteria } from "./task-filter.js";
import { newTaskBodySchema, taskListQuerySchema, taskPatchSchema, taskViewSchema } from "./task-view.js";

// I clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026):
// gli schemi nuovi e i campi additivi su task e richieste.

const P = "7f1c2a1e-0000-4000-8000-0000000000b1";
const ID = "7f1c2a1e-0000-4000-8000-0000000000d1";
const ID2 = "7f1c2a1e-0000-4000-8000-0000000000d2";
const NOW = "2026-12-04T10:00:00.000Z";

const task = {
  id: ID,
  ticketId: ID,
  number: 1,
  code: "AUD-1",
  projectId: P,
  title: "T",
  description: "",
  statusId: ID,
  departmentId: ID,
  assigneeId: null,
  createdById: null,
  size: null,
  milestoneId: null,
  type: "feature",
  priority: "medium",
  createdAt: NOW,
  closedAt: null,
  lastActivityAt: NOW,
};
const request = {
  id: ID,
  code: "AUD-R1",
  number: 1,
  projectId: P,
  title: "R",
  description: "",
  status: "new",
  urgency: null,
  createdAt: NOW,
};

describe("schemi dei clienti di progetto", () => {
  it("una vista di task SENZA `client` (un server di prima) si legge con null", () => {
    expect(taskViewSchema.parse(task).client).toBeNull();
    expect(taskViewSchema.parse({ ...task, client: { id: ID2, name: "Acme", archived: true } }).client).toEqual({ id: ID2, name: "Acme", archived: true, roles: ["client"] });
  });

  it("una richiesta SENZA `client` si legge con null, nella vista e nell'elenco", () => {
    const view = projectRequestViewSchema.safeParse(request);
    expect(view.success, JSON.stringify(view.error?.issues)).toBe(true);
    expect(view.data!.client).toBeNull();
    expect(projectRequestSummarySchema.parse(request).client).toBeNull();
  });

  it("`clientRefSchema` senza `archived` dice false", () => {
    expect(clientRefSchema.parse({ id: ID, name: "Acme" })).toEqual({ id: ID, name: "Acme", archived: false, roles: ["client"] });
  });

  it("un cliente senza contatti (chi non gestisce il progetto) li ha `null`", () => {
    const c = projectClientSchema.parse({ id: ID, projectId: P, name: "Acme", responsibleUserId: null, rootFolderId: ID2, archivedAt: null, createdAt: NOW, contacts: null });
    expect(c.contacts).toBeNull();
  });

  it("i corpi: nome 1–120, al più 50 contatti, kind chiuso", () => {
    expect(createProjectClientBodySchema.safeParse({ name: " " }).success).toBe(false);
    expect(createProjectClientBodySchema.safeParse({ name: "x".repeat(121) }).success).toBe(false);
    expect(createProjectClientBodySchema.parse({ name: " Acme " })).toMatchObject({ name: "Acme" });
    const many = Array.from({ length: 51 }, (_, i) => ({ kind: "email", value: `a${i}@acme.it` }));
    expect(createProjectClientBodySchema.safeParse({ name: "Acme", contacts: many }).success).toBe(false);
    expect(addProjectClientContactBodySchema.safeParse({ kind: "phone", value: "1" }).success).toBe(false);
    expect(updateProjectClientBodySchema.safeParse({ responsibleUserId: null }).success).toBe(true);
  });

  it("task: `clientId` nella patch (anche null), nella nuova task, e `clientIds` nella query (con `none`)", () => {
    expect(taskPatchSchema.parse({ clientId: null })).toEqual({ clientId: null });
    expect(taskPatchSchema.parse({ clientId: ID })).toEqual({ clientId: ID });
    expect(newTaskBodySchema.parse({ projectId: P, title: "T", type: "feature", clientId: ID }).clientId).toBe(ID);
    expect(taskListQuerySchema.parse({ clientIds: `${ID},none` }).clientIds).toEqual([ID, "none"]);
    expect(taskListQuerySchema.safeParse({ clientIds: "acme" }).success).toBe(false);
  });

  it("il criterio salvato `clientIds` si tiene, anche `none`", () => {
    expect(filterCriteriaSchema.parse({ clientIds: [ID, "none"] }).clientIds).toEqual([ID, "none"]);
    expect(parseCriteria({ clientIds: [ID, 3, "none"] })).toEqual({ clientIds: [ID, "none"] });
  });

  it("richiesta: `clientId` nella patch, anche null", () => {
    expect(requestPatchBodySchema.parse({ clientId: null })).toEqual({ clientId: null });
    expect(requestPatchBodySchema.parse({ clientId: ID })).toEqual({ clientId: ID });
  });
});
