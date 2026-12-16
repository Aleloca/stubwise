import { beforeEach, describe, expect, it } from "vitest";
import { deleteMilestone, listActivity, projectSettings, resetApi, setLatency } from "../api";
import { setSessionPersonId } from "../session";
import { state } from "../store";
import { grantProjectRole } from "../viewer";
import { strangersTo } from "../../test/strangers";
import { CLAUDE_ID, PEOPLE } from "../seed/people";
import type { ProjectResult } from "./types";

// I valori dei campi sulle task nel finto (Sviluppo prodotti, fetta 1c, 14 dic 2026): gli stessi
// casi del server (`apps/server/src/routes/custom-field-values.test.ts`).

const MKX = "prj-mkx";
const LEAD = "p-laura";
const VIEWER = "p-marco";
const BRIEF_TASK = "t-mkx-1";
const SOCIAL = "cfo-mkx-social";
const PRINT = "cfo-mkx-print";

const as = (personId: string) => setSessionPersonId(personId);
function ok<T extends object>(r: ProjectResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r;
}
const snapshot = () => JSON.stringify({ v: state.customFieldValues, a: state.activity.length });
async function refused(p: Promise<ProjectResult<object>>, error: string, reason?: string) {
  const before = snapshot();
  expect(await p).toMatchObject({ ok: false, error, ...(reason ? { reason } : {}) });
  expect(snapshot()).toBe(before);
}
const values = async () => Object.fromEntries(ok(await projectSettings.listTaskFieldValues(BRIEF_TASK)).values.map((v) => [v.key, v.value]));
const task = () => state.tasks.find((t) => t.id === BRIEF_TASK)!;

beforeEach(() => {
  resetApi();
  setLatency(0);
  grantProjectRole(LEAD, MKX, "project_lead");
  grantProjectRole(VIEWER, MKX, "viewer");
  as(LEAD);
});

describe("valori dei campi: leggere", () => {
  it("il confermato e il segnale della bozza, nell'ordine dei campi; il contenuto della bozza a parte; li legge chi vede la task", async () => {
    as(VIEWER);
    const list = ok(await projectSettings.listTaskFieldValues(BRIEF_TASK)).values;
    expect(list.map((v) => [v.key, v.value, v.draft !== null])).toEqual([
      ["audience", null, true],
      ["budget", 12000, false],
      ["channel", SOCIAL, false],
      // Una tabella (Sviluppo prodotti, fetta 1e): `value` null, le righe in `rows`.
      ["competitors", null, true],
    ]);
    expect(list.find((v) => v.key === "competitors")!.rows!.map((r) => r.id)).toEqual(["cfr-mkx-1", "cfr-mkx-2"]);
    const drafts = ok(await projectSettings.listTaskFieldDrafts(BRIEF_TASK)).drafts;
    expect(drafts.map((d) => [d.key, d.meta.estimate, d.meta.sources.length])).toEqual([
      ["audience", true, 1],
      ["competitors", false, 1],
    ]);
  });

  it("D4: un altro tipo nasconde i valori, tornare al tipo li rimette", async () => {
    task().taskTypeId = "ptt-mkx-creative";
    expect(await values()).toEqual({});
    task().taskTypeId = "ptt-mkx-brief";
    expect(await values()).toMatchObject({ budget: 12000 });
  });
});

describe("valori dei campi: scrivere", () => {
  it("per chiave: scrive, toglie, la storia dice etichetta e opzione per nome", async () => {
    ok(await projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "channel", value: PRINT }, { key: "budget", value: null }]));
    expect(await values()).toMatchObject({ channel: PRINT });
    expect(await values()).not.toHaveProperty("budget");
    const changes = async () => (await listActivity(BRIEF_TASK)).filter((e) => e.field === "customField");
    expect((await changes()).map((e) => [e.fieldLabel, e.fieldType, e.from, e.to])).toEqual([
      ["Main channel", "choice", "Social", "Print"],
      ["Budget", "currency", "12000", null],
    ]);
    // K6 (review della #217): le opzioni si risolvono A LETTURA, come sul server.
    state.customFields.find((f) => f.id === "cf-mkx-channel")!.config.options!.find((o) => o.id === PRINT)!.label = "Press";
    expect((await changes())[0]).toMatchObject({ from: "Social", to: "Press" });
    expect((await changes())[0]).not.toHaveProperty("customValue");
  });

  it("tutto o niente; chiave sconosciuta, archiviata, valore e opzione sbagliati", async () => {
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "budget", value: 1 }, { key: "nope", value: 1 }]), "invalid", "unknown_field");
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "notes", value: "x" }]), "invalid", "field_archived");
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "budget", value: 1.234 }]), "invalid", "invalid_value");
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "channel", value: "cfo-mkx-tv" }]), "invalid", "unknown_option");
  });

  it("chi non ha tickets.edit non scrive, né conferma o scarta", async () => {
    as(VIEWER);
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "budget", value: 1 }]), "forbidden");
    await refused(projectSettings.confirmTaskFieldDrafts(BRIEF_TASK), "forbidden");
    await refused(projectSettings.discardTaskFieldDrafts(BRIEF_TASK), "forbidden");
  });

  it("D3: scrivere a mano un campo scarta la sua bozza", async () => {
    ok(await projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "audience", value: "Architects" }]));
    expect(ok(await projectSettings.listTaskFieldDrafts(BRIEF_TASK)).drafts.map((d) => d.key)).toEqual(["competitors"]);
    expect(await values()).toMatchObject({ audience: "Architects" });
  });
});

describe("bozze", () => {
  it("conferma: la bozza diventa il valore, segnata nella storia; una chiave senza bozza è no_draft", async () => {
    await refused(projectSettings.confirmTaskFieldDrafts(BRIEF_TASK, ["budget"]), "invalid", "no_draft");
    ok(await projectSettings.confirmTaskFieldDrafts(BRIEF_TASK, ["audience"]));
    expect(await values()).toMatchObject({ audience: "Families renovating a kitchen, 35–55, in northern Italy." });
    const last = (await listActivity(BRIEF_TASK)).filter((e) => e.field === "customField").at(-1)!;
    expect(last).toMatchObject({ fieldLabel: "Target audience", confirmedDraft: true, from: null });
  });

  it("scarto: il confermato resta, la bozza se ne va senza storia", async () => {
    const before = state.activity.length;
    ok(await projectSettings.discardTaskFieldDrafts(BRIEF_TASK, ["audience"]));
    expect(ok(await projectSettings.listTaskFieldDrafts(BRIEF_TASK)).drafts.map((d) => d.key)).toEqual(["competitors"]);
    expect(await values()).not.toHaveProperty("audience");
    expect(state.activity.length).toBe(before);
  });
});

// Sviluppo prodotti, fetta 1d (15 dic 2026): le stesse regole sui traguardi, gli stessi casi di
// `apps/server/src/routes/milestone-field-values.test.ts`.
describe("valori dei campi sui traguardi", () => {
  const SPRING = "ms-mkx-1";
  const mValues = async () => Object.fromEntries(ok(await projectSettings.listMilestoneFieldValues(SPRING)).values.map((v) => [v.key, v.value]));

  it("li legge chi vede il progetto: il confermato, il segnale della bozza, il contenuto a parte", async () => {
    as(VIEWER);
    const list = ok(await projectSettings.listMilestoneFieldValues(SPRING)).values;
    expect(list.map((v) => [v.key, v.value, v.draft !== null])).toEqual([
      ["owner", "Giulia", false],
      ["launch_date", null, true],
      ["approver", "p-elena", false],
    ]);
    expect(ok(await projectSettings.listMilestoneFieldDrafts(SPRING)).drafts.map((d) => [d.key, d.value])).toEqual([["launch_date", "2027-03-15"]]);
  });

  it("scrivere per chiave, tutto o niente; una chiave dei tipi di task è unknown_field; chi non ha tickets.edit no", async () => {
    await refused(projectSettings.setMilestoneFieldValues(SPRING, [{ key: "owner", value: "Anna" }, { key: "budget", value: 1 }]), "invalid", "unknown_field");
    ok(await projectSettings.setMilestoneFieldValues(SPRING, [{ key: "owner", value: "Anna" }]));
    expect(await mValues()).toMatchObject({ owner: "Anna" });
    as(VIEWER);
    await refused(projectSettings.setMilestoneFieldValues(SPRING, [{ key: "owner", value: "Marco" }]), "forbidden");
    await refused(projectSettings.confirmMilestoneFieldDrafts(SPRING), "forbidden");
  });

  it("conferma e scarto; la storia del traguardo dice etichetta, valori e la conferma; la task non la vede", async () => {
    const before = state.activity.length;
    ok(await projectSettings.setMilestoneFieldValues(SPRING, [{ key: "owner", value: "Anna" }]));
    ok(await projectSettings.confirmMilestoneFieldDrafts(SPRING, ["launch_date"]));
    expect(await mValues()).toMatchObject({ launch_date: "2027-03-15" });
    await refused(projectSettings.discardMilestoneFieldDrafts(SPRING, ["launch_date"]), "invalid", "no_draft");
    const entries = ok(await projectSettings.listMilestoneActivity(SPRING)).entries;
    expect(entries.map((e) => [e.fieldLabel, e.from, e.to, e.confirmedDraft ?? false])).toEqual([
      ["Owner", "Giulia", "Anna", false],
      ["Launch date", null, "2027-03-15", true],
    ]);
    expect(state.activity.length).toBe(before);
  });

  it("K6 (review della #218): eliminare il traguardo porta via i suoi valori e la sua storia, come la cascata del server", async () => {
    ok(await projectSettings.setMilestoneFieldValues(SPRING, [{ key: "owner", value: "Anna" }]));
    await deleteMilestone(SPRING);
    expect(state.customFieldValues.filter((r) => r.milestoneId === SPRING)).toEqual([]);
    expect(state.milestoneActivity.filter((a) => a.milestoneId === SPRING)).toEqual([]);
    // I valori delle task restano.
    expect(state.customFieldValues.some((r) => r.taskId === BRIEF_TASK)).toBe(true);
  });

  it("un traguardo di un progetto che non si vede è not_found", async () => {
    as("p-nobody");
    expect(await projectSettings.listMilestoneFieldValues(SPRING)).toMatchObject({ ok: false, error: "not_found" });
  });
});

// Sviluppo prodotti, fetta 1e (15 dic 2026): persona e tabella, gli stessi casi del server
// (`apps/server/src/routes/custom-field-person-table.test.ts`).
describe("persona e tabella (Sviluppo prodotti, fetta 1e)", () => {
  const SPRING = "ms-mkx-1";
  type Row = { id: string; cells: Record<string, unknown> };
  const rowsOf = async () => ok(await projectSettings.listTaskFieldValues(BRIEF_TASK)).values.find((v) => v.key === "competitors")!.rows as Row[];

  it("D1: un membro sì; chi non è nel progetto, Claude e un segnaposto no", async () => {
    ok(await projectSettings.setMilestoneFieldValues(SPRING, [{ key: "approver", value: "p-paolo" }]));
    await refused(projectSettings.setMilestoneFieldValues(SPRING, [{ key: "approver", value: "p-sara" }]), "invalid", "person_not_allowed");
    await refused(projectSettings.setMilestoneFieldValues(SPRING, [{ key: "approver", value: CLAUDE_ID }]), "invalid", "person_not_allowed");
    await refused(projectSettings.setMilestoneFieldValues(SPRING, [{ key: "approver", value: "hidden-1" }]), "invalid", "invalid_value");
  });

  it("D4: le righe in `rows`; una riga nuova prende un id, le altre tengono il loro; value su una tabella no", async () => {
    ok(await projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "competitors", rows: [{ id: "cfr-mkx-2", cells: { name: "Casa Legno" } }, { cells: { name: "Nuova", price: 10 } }] }]));
    const rows = await rowsOf();
    expect(rows.map((r) => r.cells.name)).toEqual(["Casa Legno", "Nuova"]);
    expect(rows[0]!.id).toBe("cfr-mkx-2");
    expect(rows[1]!.id).not.toBe("cfr-mkx-1");
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "competitors", value: null }]), "invalid", "invalid_value");
    await refused(projectSettings.setTaskFieldValues(BRIEF_TASK, [{ key: "competitors", rows: [{ id: "cfr-nope", cells: {} }] }]), "invalid", "invalid_value");
    // D6: la storia dice i conteggi.
    const last = (await listActivity(BRIEF_TASK)).filter((e) => e.field === "customField").at(-1)!;
    expect([last.fieldType, last.from, last.to]).toEqual(["table", "2", "2"]);
  });

  it("D5: la bozza di Claude aggiunge una riga; confermata, la riga tiene l'id della bozza", async () => {
    const draft = ok(await projectSettings.listTaskFieldDrafts(BRIEF_TASK)).drafts.find((d) => d.key === "competitors")!;
    expect(draft.value).toEqual([]);
    expect(draft.rows!.map((r) => r.id)).toEqual(["cfr-mkx-1", "cfr-mkx-2", "cfr-mkx-3"]);
    ok(await projectSettings.confirmTaskFieldDrafts(BRIEF_TASK, ["competitors"]));
    expect((await rowsOf()).map((r) => r.id)).toEqual(["cfr-mkx-1", "cfr-mkx-2", "cfr-mkx-3"]);
  });

  it("D2: chi guarda e non conosce la persona riceve il segnaposto, nel valore e nella storia", async () => {
    // Uno sconosciuto vero per chi guarda (`strangersTo`, come gli altri test r.1414).
    const reader = LEAD;
    const [ghostId] = strangersTo(reader);
    const ghost = PEOPLE.find((p) => p.id === ghostId);
    expect(ghost).toBeDefined();
    state.customFieldValues.find((r) => r.milestoneId === SPRING && r.fieldId === "cf-mkx-approver")!.value = ghost!.id;
    state.milestoneActivity.push({ id: "mact-ghost", milestoneId: SPRING, actorId: "p-giulia", at: "2026-12-15T09:00:00Z", fieldId: "cf-mkx-approver", fieldLabel: "Approver", fieldType: "person", confirmedDraft: false, from: null, to: ghost!.id });
    as(reader);
    const approver = ok(await projectSettings.listMilestoneFieldValues(SPRING)).values.find((v) => v.key === "approver")!;
    expect(approver.value).toBe("hidden-1");
    const entry = ok(await projectSettings.listMilestoneActivity(SPRING)).entries.find((e) => e.id === "mact-ghost")!;
    expect(entry.to).toBe("hidden-1");
  });
});

// Review della #219 (S1–S3), come il server.
describe("persona e tabella: la conferma (review della #219)", () => {
  it("S1: con una colonna archiviata dopo la bozza, la bozza si conferma e la cella archiviata viene dal confermato", async () => {
    const field = state.customFields.find((f) => f.id === "cf-mkx-competitors")!;
    field.config.columns = field.config.columns!.map((c) => (c.key === "price" ? { ...c, archived: true } : c));
    ok(await projectSettings.confirmTaskFieldDrafts(BRIEF_TASK, ["competitors"]));
    const rows = state.customFieldValues.find((r) => r.taskId === BRIEF_TASK && r.fieldId === "cf-mkx-competitors")!.value as { id: string; cells: Record<string, unknown> }[];
    expect(rows.map((r) => [r.id, r.cells.price ?? null])).toEqual([
      ["cfr-mkx-1", 8900],
      ["cfr-mkx-2", 7600],
      ["cfr-mkx-3", null],
    ]);
  });
});
