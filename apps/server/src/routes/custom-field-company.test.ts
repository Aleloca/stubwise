import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { customFieldGroups, customFields, driveFolders, milestones, projects, projectClients, projectTaskTypes, tickets } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { milestoneWithCountsSchema, taskViewSchema, type ProjectCompanyRole, type TaskViewData } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { writeCustomFieldDrafts } from "../services/custom-field-values.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// Sviluppo prodotti, fetta 3 (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`):
// il campo «azienda» (`company`) su task e traguardi, e come colonna di una
// tabella. Un'azienda NUOVA nel valore è viva, dello stesso progetto e col
// ruolo del campo o della colonna, cella per cella (D8); quella che il valore
// aveva già non si riverifica (D4), e le celle delle colonne archiviate
// restano (regola della 1e).

let t: TestDb;
let app: ReturnType<typeof buildApp>;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  await seedUsers(app);
  lead = await createUserWithSession(app, "lead-cco@example.com");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });

const NAME = randomUUID();
const SUPPLIER_COL = randomUUID();
const ANY_COL = randomUUID();
const columns = [
  { id: NAME, key: "voce", label: "Voce", type: "text", config: {}, archived: false },
  { id: SUPPLIER_COL, key: "fornitore", label: "Fornitore", type: "company", config: { role: "supplier" }, archived: false },
  { id: ANY_COL, key: "azienda", label: "Azienda", type: "company", config: {}, archived: false },
];

type Setup = { projectId: string; otherProjectId: string; typeId: string; tableId: string };
let seq = 0;
async function setup(): Promise<Setup> {
  const { projectId } = await seedRepository(t.db);
  await addMember(app, projectId, lead.id, "project_lead");
  const { projectId: otherProjectId } = await seedRepository(t.db);
  const [type] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Budget ${++seq}`, position: 1 }).returning();
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "Budget", appliesTo: "task_type", taskTypeId: type!.id, position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "scelto", label: "Fornitore scelto", type: "company", config: { role: "supplier" }, position: 1 });
  await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "qualunque", label: "Azienda", type: "company", config: {}, position: 2 });
  const [table] = await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "foglio", label: "Foglio", type: "table", config: { columns }, position: 3 }).returning();
  const [mg] = await t.db.insert(customFieldGroups).values({ projectId, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: mg!.id, key: "fornitore", label: "Fornitore", type: "company", config: { role: "supplier" }, position: 1 });
  return { projectId, otherProjectId, typeId: type!.id, tableId: table!.id };
}
async function company(projectId: string, roles: ProjectCompanyRole[], archived = false): Promise<string> {
  const [folder] = await t.db.insert(driveFolders).values({ projectId, name: `F ${randomUUID().slice(0, 6)}` }).returning();
  const [c] = await t.db
    .insert(projectClients)
    .values({ projectId, name: `Azienda ${randomUUID().slice(0, 6)}`, roles, rootFolderId: folder!.id, ...(archived ? { archivedAt: new Date() } : {}) })
    .returning();
  return c!.id;
}
let n = 1;
async function task(s: Setup): Promise<{ id: string; code: string }> {
  const [row] = await t.db
    .insert(tickets)
    .values({ projectId: s.projectId, number: 30_000 + n++, title: "Budget", type: "task", taskTypeId: s.typeId, priority: "medium", source: "manual", requestedByUserId: lead.id })
    .returning();
  const [p] = await t.db.select({ code: projects.code }).from(projects).where(eq(projects.id, s.projectId));
  return { id: row!.id, code: `${p!.code}-${row!.number}` };
}
const url = (id: string, rest = "") => `/api/tasks/${id}/fields${rest}`;
const view = async (code: string): Promise<TaskViewData> => {
  const res = await as(lead, "GET", `/api/tasks/by-code/${code}`);
  expect(res.statusCode, res.body).toBe(200);
  return taskViewSchema.parse(res.json());
};
const valueOf = (v: TaskViewData, key: string) => v.customFields.find((f) => f.key === key)?.value ?? null;
type Row = { id: string; cells: Record<string, unknown> };
const rowsOf = (v: TaskViewData, key: string) => (v.customFields.find((f) => f.key === key)?.rows ?? null) as Row[] | null;
const code400 = (res: { statusCode: number; body: string; json: () => unknown }) => {
  expect(res.statusCode, res.body).toBe(400);
  return (res.json() as { code: string }).code;
};
const write = (id: string, values: unknown[]) => as(lead, "PATCH", url(id), { values });

describe("D8: chi può stare in un campo «azienda»", () => {
  it("un fornitore vivo del progetto sì; un cliente, un archiviato, uno di un altro progetto, un id inventato no", async () => {
    const s = await setup();
    const tk = await task(s);
    const supplier = await company(s.projectId, ["supplier"]);
    const ok = await write(tk.id, [{ key: "scelto", value: supplier }]);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(valueOf(taskViewSchema.parse(ok.json()), "scelto")).toBe(supplier);
    for (const bad of [
      await company(s.projectId, ["client"]),
      await company(s.projectId, ["supplier"], true),
      await company(s.otherProjectId, ["supplier"]),
      randomUUID(),
    ]) {
      expect(code400(await write(tk.id, [{ key: "scelto", value: bad }]))).toBe("invalid_value");
    }
    expect(code400(await write(tk.id, [{ key: "scelto", value: "Acme" }]))).toBe("invalid_value");
    expect(valueOf(await view(tk.code), "scelto")).toBe(supplier);
  });

  it("senza ruolo nel campo, qualunque azienda viva del progetto", async () => {
    const s = await setup();
    const tk = await task(s);
    const partner = await company(s.projectId, ["partner"]);
    expect((await write(tk.id, [{ key: "qualunque", value: partner }])).statusCode).toBe(200);
  });

  it("D4: il valore che c'era resta e non si riverifica, anche se l'azienda perde il ruolo o è archiviata", async () => {
    const s = await setup();
    const tk = await task(s);
    const supplier = await company(s.projectId, ["supplier"]);
    expect((await write(tk.id, [{ key: "scelto", value: supplier }])).statusCode).toBe(200);
    await t.db.update(projectClients).set({ roles: ["client"], archivedAt: new Date() }).where(eq(projectClients.id, supplier));
    const again = await write(tk.id, [{ key: "scelto", value: supplier }]);
    expect(again.statusCode, again.body).toBe(200);
    expect(valueOf(await view(tk.code), "scelto")).toBe(supplier);
  });

  it("sul traguardo, lo stesso", async () => {
    const s = await setup();
    const [m] = await t.db.insert(milestones).values({ projectId: s.projectId, name: `M ${randomUUID().slice(0, 4)}` }).returning();
    const supplier = await company(s.projectId, ["supplier", "partner"]);
    const res = await as(lead, "PATCH", `/api/milestones/${m!.id}/fields`, { values: [{ key: "fornitore", value: supplier }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(milestoneWithCountsSchema.parse(res.json()).customFields[0]!.value).toBe(supplier);
    const client = await company(s.projectId, ["client"]);
    expect(code400(await as(lead, "PATCH", `/api/milestones/${m!.id}/fields`, { values: [{ key: "fornitore", value: client }] }))).toBe("invalid_value");
  });
});

describe("review della #221, B3: la storia dice il nome dell'azienda", () => {
  it("sul traguardo, da → a coi nomi (non gli id), anche di un'azienda poi archiviata", async () => {
    const s = await setup();
    const [m] = await t.db.insert(milestones).values({ projectId: s.projectId, name: `M ${randomUUID().slice(0, 4)}` }).returning();
    const first = await company(s.projectId, ["supplier"]);
    const second = await company(s.projectId, ["supplier"]);
    const names = new Map((await t.db.select({ id: projectClients.id, name: projectClients.name }).from(projectClients)).map((r) => [r.id, r.name]));
    for (const value of [first, second]) {
      expect((await as(lead, "PATCH", `/api/milestones/${m!.id}/fields`, { values: [{ key: "fornitore", value }] })).statusCode).toBe(200);
    }
    await t.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, first));
    const res = await as(lead, "GET", `/api/milestones/${m!.id}/activity`);
    expect(res.statusCode, res.body).toBe(200);
    const entries = (res.json() as { entries: { from: string | null; to: string | null }[] }).entries;
    expect(entries.map((e) => [e.from, e.to])).toEqual(
      expect.arrayContaining([
        [null, names.get(first)],
        [names.get(first), names.get(second)],
      ]),
    );
    expect(JSON.stringify(entries)).not.toContain(first);
  });
});

describe("D7/D8: le colonne «azienda» di una tabella, cella per cella", () => {
  it("ogni cella col ruolo della SUA colonna; una cella sbagliata ferma tutta la scrittura", async () => {
    const s = await setup();
    const tk = await task(s);
    const supplier = await company(s.projectId, ["supplier"]);
    const client = await company(s.projectId, ["client"]);
    const ok = await write(tk.id, [{ key: "foglio", rows: [{ cells: { voce: "Vetro", fornitore: supplier, azienda: client } }] }]);
    expect(ok.statusCode, ok.body).toBe(200);
    // Un cliente nella colonna dei fornitori: no, anche se un'altra riga è giusta.
    expect(code400(await write(tk.id, [{ key: "foglio", rows: [{ cells: { voce: "A", fornitore: supplier } }, { cells: { voce: "B", fornitore: client } }] }]))).toBe("invalid_value");
    // Un'azienda di un altro progetto nella colonna senza ruolo: no.
    expect(code400(await write(tk.id, [{ key: "foglio", rows: [{ cells: { voce: "C", azienda: await company(s.otherProjectId, ["client"]) } }] }]))).toBe("invalid_value");
    expect(rowsOf(await view(tk.code), "foglio")!.map((r) => r.cells)).toEqual([{ voce: "Vetro", fornitore: supplier, azienda: client }]);
  });

  it("un'azienda già nella colonna non si riverifica, anche in una riga nuova (come le persone)", async () => {
    const s = await setup();
    const tk = await task(s);
    const supplier = await company(s.projectId, ["supplier"]);
    expect((await write(tk.id, [{ key: "foglio", rows: [{ cells: { voce: "Vetro", fornitore: supplier } }] }])).statusCode).toBe(200);
    await t.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, supplier));
    const rows = rowsOf(await view(tk.code), "foglio")!;
    const again = await write(tk.id, [{ key: "foglio", rows: [...rows, { cells: { voce: "Tappo", fornitore: supplier } }] }]);
    expect(again.statusCode, again.body).toBe(200);
  });

  it("le celle di una colonna ARCHIVIATA restano e non si riverificano (regola della 1e)", async () => {
    const s = await setup();
    const tk = await task(s);
    const supplier = await company(s.projectId, ["supplier"]);
    const first = await write(tk.id, [{ key: "foglio", rows: [{ cells: { voce: "Vetro", fornitore: supplier } }] }]);
    const [r1] = rowsOf(taskViewSchema.parse(first.json()), "foglio")!;
    // La colonna si archivia, e l'azienda perde il ruolo.
    await t.db.update(customFields).set({ config: { columns: columns.map((c) => (c.key === "fornitore" ? { ...c, archived: true } : c)) } }).where(eq(customFields.id, s.tableId));
    await t.db.update(projectClients).set({ roles: ["client"] }).where(eq(projectClients.id, supplier));
    const res = await write(tk.id, [{ key: "foglio", rows: [{ id: r1!.id, cells: { voce: "Vetro 2" } }] }]);
    expect(res.statusCode, res.body).toBe(200);
    // Nella vista la colonna archiviata non esce; nel valore salvato la cella resta.
    expect(rowsOf(await view(tk.code), "foglio")!.map((r) => r.cells)).toEqual([{ voce: "Vetro 2" }]);
    const saved = (await t.db.execute<{ value: { cells: Record<string, unknown> }[] }>(sql`select value from custom_field_values where ticket_id = ${tk.id} and field_id = ${s.tableId}`))[0]!.value;
    expect(saved[0]!.cells).toEqual({ voce: "Vetro 2", fornitore: supplier });
  });
});

describe("D8: le bozze e la conferma", () => {
  it("una bozza con un'azienda col ruolo sbagliato non si scrive; una giusta, archiviata prima della conferma, non si conferma", async () => {
    const s = await setup();
    const tk = await task(s);
    const client = await company(s.projectId, ["client"]);
    await expect(writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "scelto", value: client }])).rejects.toMatchObject({ code: "invalid_value" });
    const supplier = await company(s.projectId, ["supplier"]);
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "scelto", value: supplier }]);
    await t.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, supplier));
    expect(code400(await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["scelto"] }))).toBe("invalid_value");
  });
});

describe("D7: la definizione", () => {
  it("un campo e una colonna «azienda» col ruolo; il ruolo si cambia e si toglie; il tipo no", async () => {
    const s = await setup();
    const [g] = await t.db.select().from(customFieldGroups).where(eq(customFieldGroups.projectId, s.projectId));
    const created = await as(lead, "POST", `/api/projects/${s.projectId}/fields`, { groupId: g!.id, label: "Partner tecnico", type: "company", config: { role: "partner" } });
    expect(created.statusCode, created.body).toBe(201);
    const field = created.json() as { id: string; config: { role?: string } };
    expect(field.config).toEqual({ role: "partner" });
    const changed = await as(lead, "PATCH", `/api/projects/${s.projectId}/fields/${field.id}`, { config: { role: "supplier" } });
    expect((changed.json() as { config: unknown }).config).toEqual({ role: "supplier" });
    const cleared = await as(lead, "PATCH", `/api/projects/${s.projectId}/fields/${field.id}`, { config: { role: null } });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((cleared.json() as { config: unknown }).config).toEqual({});
    expect((await as(lead, "POST", `/api/projects/${s.projectId}/fields`, { groupId: g!.id, label: "Sbagliato", type: "text", config: { role: "partner" } })).statusCode).toBe(400);
    const table = await as(lead, "POST", `/api/projects/${s.projectId}/fields`, {
      groupId: g!.id,
      label: "Fornitori",
      type: "table",
      config: { columns: [{ label: "Fornitore", type: "company", config: { role: "supplier" } }] },
    });
    expect(table.statusCode, table.body).toBe(201);
    expect((table.json() as { config: { columns: { type: string; config: unknown }[] } }).config.columns[0]).toMatchObject({ type: "company", config: { role: "supplier" } });
  });
});
