import { beforeEach, describe, expect, it } from "vitest";
import { projectSettings, resetApi, setLatency } from "../api";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { grantProjectRole } from "../viewer";
import type { ProjectResult } from "./types";

// I campi personalizzati nel finto (Sviluppo prodotti, fetta 1b, 14 dic 2026): gli stessi casi
// del server (`apps/server/src/routes/custom-fields.test.ts`).

const MKX = "prj-mkx";
const AUD = "prj-aud";
const LEAD = "p-laura";
const DEV = "p-marco";
const BRIEF_TYPE = "ptt-mkx-brief";
const PRINT_TYPE = "ptt-mkx-print";
const CAMPAIGN = "cfg-mkx-campaign";
const BRIEF = "cfg-mkx-brief";
const CHANNEL = "cf-mkx-channel";

const as = (personId: string) => setSessionPersonId(personId);
let seeded = 0;
const entries = (kind?: string) => state.changelog.slice(seeded).filter((e) => !kind || e.kind === kind);
const snapshot = () => JSON.stringify({ g: state.customFieldGroups, f: state.customFields, l: state.changelog.length });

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
  for (const p of [MKX, AUD]) {
    grantProjectRole(LEAD, p, "project_lead");
    grantProjectRole(DEV, p, "developer");
  }
  as(LEAD);
  seeded = state.changelog.length;
});

describe("campi personalizzati: leggere", () => {
  it("prima i traguardi, poi i tipi; i campi vivi in ordine; gli archiviati con includeArchived; li legge anche chi non gestisce", async () => {
    as(DEV);
    const groups = ok(await projectSettings.listCustomFields(MKX)).groups;
    expect(groups.map((g) => [g.name, g.appliesTo, g.fields.map((f) => f.key)])).toEqual([
      ["Campaign", "milestone", ["owner", "launch_date", "approver", "print_supplier"]],
      ["Brief", "task_type", ["audience", "budget", "channel", "competitors"]],
    ]);
    const all = ok(await projectSettings.listCustomFields(MKX, { includeArchived: true })).groups;
    expect(all.find((g) => g.id === BRIEF)!.fields.map((f) => f.key)).toContain("notes");
  });
});

describe("campi personalizzati: gruppi", () => {
  it("crea sui traguardi e su un tipo; il nome è unico per bersaglio; un tipo archiviato o di un altro progetto no", async () => {
    const g = ok(await projectSettings.createCustomFieldGroup(MKX, { name: "Media", appliesTo: "task_type", taskTypeId: BRIEF_TYPE })).group;
    expect(g).toMatchObject({ position: 2, fields: [] });
    expect(entries("project.field_group_created")).toHaveLength(1);
    await refused(projectSettings.createCustomFieldGroup(MKX, { name: "brief", appliesTo: "task_type", taskTypeId: BRIEF_TYPE }), "invalid", "name_taken");
    ok(await projectSettings.createCustomFieldGroup(MKX, { name: "Brief", appliesTo: "milestone" }));
    await refused(projectSettings.createCustomFieldGroup(MKX, { name: "X", appliesTo: "task_type", taskTypeId: PRINT_TYPE }), "invalid", "task_type_archived");
    await refused(projectSettings.createCustomFieldGroup(AUD, { name: "X", appliesTo: "task_type", taskTypeId: BRIEF_TYPE }), "invalid", "invalid_task_type");
  });

  it("chi non gestisce non scrive; un gruppo di un altro progetto è not_found", async () => {
    as(DEV);
    await refused(projectSettings.createCustomFieldGroup(MKX, { name: "No", appliesTo: "milestone" }), "forbidden");
    as(LEAD);
    await refused(projectSettings.updateCustomFieldGroup(AUD, CAMPAIGN, { name: "X" }), "not_found");
  });

  it("archiviare un gruppo archivia i suoi campi e ne libera le chiavi (review della #216)", async () => {
    const media = ok(await projectSettings.createCustomFieldGroup(MKX, { name: "Media", appliesTo: "task_type", taskTypeId: BRIEF_TYPE })).group;
    const archived = ok(await projectSettings.archiveCustomFieldGroup(MKX, BRIEF)).group;
    // Nella risposta i campi appena archiviati (come il server), non «notes» che lo era già.
    expect(archived.fields.map((f) => [f.key, f.archivedAt !== null])).toEqual([
      ["audience", true],
      ["budget", true],
      ["channel", true],
      ["competitors", true],
    ]);
    expect(ok(await projectSettings.createCustomField(MKX, { groupId: media.id, key: "budget", label: "Budget", type: "currency" })).field.key).toBe("budget");
  });

  it("rinomina, archivia (niente riattiva), riordina coi vivi esatti", async () => {
    ok(await projectSettings.updateCustomFieldGroup(MKX, CAMPAIGN, { name: "Product" }));
    expect(entries("project.field_group_updated")[0]).toMatchObject({ before: "Campaign", after: "Product" });
    const other = ok(await projectSettings.createCustomFieldGroup(MKX, { name: "Dates", appliesTo: "milestone" })).group;
    const res = ok(await projectSettings.reorderCustomFieldGroups(MKX, { appliesTo: "milestone", ids: [other.id, CAMPAIGN] })).groups;
    expect(res.filter((g) => g.appliesTo === "milestone").map((g) => g.name)).toEqual(["Dates", "Product"]);
    await refused(projectSettings.reorderCustomFieldGroups(MKX, { appliesTo: "milestone", ids: [CAMPAIGN] }), "invalid", "invalid_order");
    ok(await projectSettings.archiveCustomFieldGroup(MKX, other.id));
    await refused(projectSettings.archiveCustomFieldGroup(MKX, other.id), "invalid", "group_archived");
    await refused(projectSettings.updateCustomFieldGroup(MKX, other.id, { name: "Again" }), "invalid", "group_archived");
  });
});

describe("campi personalizzati: campi", () => {
  it("la chiave: proposta (con _2 nello stesso bersaglio), esplicita presa è key_taken, su un altro bersaglio passa", async () => {
    const media = ok(await projectSettings.createCustomFieldGroup(MKX, { name: "Media", appliesTo: "task_type", taskTypeId: BRIEF_TYPE })).group;
    expect(ok(await projectSettings.createCustomField(MKX, { groupId: media.id, label: "Budget", type: "number" })).field.key).toBe("budget_2");
    await refused(projectSettings.createCustomField(MKX, { groupId: media.id, key: "audience", label: "X", type: "text" }), "invalid", "key_taken");
    expect(ok(await projectSettings.createCustomField(MKX, { groupId: CAMPAIGN, key: "audience", label: "Audience", type: "text" })).field.key).toBe("audience");
    // Il campo archiviato ha liberato la sua chiave.
    expect(ok(await projectSettings.createCustomField(MKX, { groupId: BRIEF, key: "notes", label: "Notes", type: "long_text" })).field.key).toBe("notes");
  });

  it("tipo e chiave restano; le opzioni tengono gli id, le omesse si archiviano, un id sconosciuto o archiviato è unknown_option", async () => {
    const channel = state.customFields.find((f) => f.id === CHANNEL)!;
    const [social, print] = channel.config.options!;
    const updated = ok(
      await projectSettings.updateCustomField(MKX, CHANNEL, { label: "Channel", config: { options: [{ id: print!.id, label: "Press" }, { label: "Radio" }] } }),
    ).field;
    expect(updated).toMatchObject({ key: "channel", type: "choice", label: "Channel" });
    expect(updated.config.options!.map((o) => [o.label, o.archived])).toEqual([
      ["Press", false],
      ["Radio", false],
      ["Social", true],
      ["TV", true],
    ]);
    expect(updated.config.options!.find((o) => o.label === "Social")!.id).toBe(social!.id);
    await refused(projectSettings.updateCustomField(MKX, CHANNEL, { config: { options: [{ id: "cfo-nope", label: "X" }] } }), "invalid", "unknown_option");
    await refused(projectSettings.updateCustomField(MKX, CHANNEL, { config: { options: [{ id: "cfo-mkx-tv", label: "TV" }] } }), "invalid", "unknown_option");
    await refused(projectSettings.updateCustomField(MKX, CHANNEL, { config: { decimals: 2 } }), "invalid", "invalid_config");
  });

  it("archivia un campo (niente riattiva) e riordina i vivi di un gruppo", async () => {
    ok(await projectSettings.archiveCustomField(MKX, "cf-mkx-launch"));
    await refused(projectSettings.archiveCustomField(MKX, "cf-mkx-launch"), "invalid", "field_archived");
    await refused(projectSettings.updateCustomField(MKX, "cf-mkx-launch", { label: "X" }), "invalid", "field_archived");
    const extra = ok(await projectSettings.createCustomField(MKX, { groupId: CAMPAIGN, label: "Priority", type: "choice", config: { options: [{ label: "High" }] } })).field;
    const group = ok(await projectSettings.reorderCustomFields(MKX, { groupId: CAMPAIGN, ids: [extra.id, "cf-mkx-approver", "cf-mkx-owner", "cf-mkx-supplier"] })).group;
    expect(group.fields.map((f) => f.key)).toEqual(["priority", "approver", "owner", "print_supplier"]);
    await refused(projectSettings.reorderCustomFields(MKX, { groupId: CAMPAIGN, ids: [extra.id] }), "invalid", "invalid_order");
  });
});
