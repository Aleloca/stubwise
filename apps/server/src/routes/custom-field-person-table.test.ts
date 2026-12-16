import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, milestones, projectMembers, projects, projectTaskTypes, ticketEvents, tickets, users } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { customFieldDraftsViewSchema, milestoneWithCountsSchema, taskActivityEntryViewSchema, taskViewSchema, type TaskViewData } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { agentUserId } from "../services/claude-assign.js";
import { writeCustomFieldDrafts } from "../services/custom-field-values.js";
import { customFieldChangeReader } from "../services/custom-field-history.js";
import { taskActivity } from "../services/task-activity.js";
import { addMember, createApiKey, createUserWithSession, seedUsers } from "../test/fixtures.js";

// Sviluppo prodotti, fetta 1e (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-1e-tabella-persona-plan.md`):
// i campi «persona» e «tabella» su task e traguardi. Chi può stare in un campo
// persona (D1); un segnaposto non si scrive (D3); le righe di una tabella (D4);
// le bozze rivalidate alla conferma (D5); la storia con le persone mascherate e i
// conteggi delle righe (D6); le viste mascherate per chi guarda, anche una chiave (D2).

let t: TestDb;
let app: ReturnType<typeof buildApp>;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let member: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  await seedUsers(app);
  lead = await createUserWithSession(app, "lead-cpt@example.com");
  member = await createUserWithSession(app, "member-cpt@example.com");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });

const NAME = randomUUID();
const PRICE = randomUUID();
const WHO = randomUUID();
const REVIEWER = randomUUID();
const FORMAT = randomUUID();
const BIG = randomUUID();
const SMALL = randomUUID();
const columns = [
  { id: NAME, key: "nome", label: "Nome", type: "text", config: {}, archived: false },
  { id: PRICE, key: "prezzo", label: "Prezzo", type: "currency", config: { currency: "EUR" }, archived: false },
  { id: WHO, key: "chi", label: "Chi", type: "person", config: {}, archived: false },
  { id: REVIEWER, key: "revisore", label: "Revisore", type: "person", config: {}, archived: false },
  {
    id: FORMAT,
    key: "formato",
    label: "Formato",
    type: "choice",
    config: { options: [{ id: BIG, label: "Grande", archived: false }, { id: SMALL, label: "Piccolo", archived: false }] },
    archived: false,
  },
];

type Setup = { projectId: string; typeId: string; tableId: string };
let seq = 0;
async function setup(): Promise<Setup> {
  const { projectId } = await seedRepository(t.db);
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, member.id, "developer");
  const [type] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Analisi ${++seq}`, position: 1 }).returning();
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "Mercato", appliesTo: "task_type", taskTypeId: type!.id, position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "owner", label: "Owner", type: "person", config: {}, position: 1 });
  const [table] = await t.db.insert(customFields).values({ projectId, groupId: g!.id, key: "concorrenti", label: "Concorrenti", type: "table", config: { columns }, position: 2 }).returning();
  const [mg] = await t.db.insert(customFieldGroups).values({ projectId, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: mg!.id, key: "approver", label: "Approver", type: "person", config: {}, position: 1 });
  return { projectId, typeId: type!.id, tableId: table!.id };
}
let n = 1;
async function task(s: Setup): Promise<{ id: string; code: string }> {
  const [row] = await t.db
    .insert(tickets)
    .values({ projectId: s.projectId, number: 20_000 + n++, title: "Analisi", type: "task", taskTypeId: s.typeId, priority: "medium", source: "manual", requestedByUserId: lead.id })
    .returning();
  const [p] = await t.db.select({ code: projects.code }).from(projects).where(eq(projects.id, s.projectId));
  return { id: row!.id, code: `${p!.code}-${row!.number}` };
}
const url = (id: string, rest = "") => `/api/tasks/${id}/fields${rest}`;
const view = async (u: U, code: string): Promise<TaskViewData> => {
  const res = await as(u, "GET", `/api/tasks/by-code/${code}`);
  expect(res.statusCode, res.body).toBe(200);
  return taskViewSchema.parse(res.json());
};
const valueOf = (v: TaskViewData, key: string) => v.customFields.find((f) => f.key === key)?.value ?? null;
type Row = { id: string; cells: Record<string, unknown> };
const rowsOf = (v: TaskViewData, key: string) => (v.customFields.find((f) => f.key === key)?.rows ?? null) as Row[] | null;
const stranger = async () =>
  (await t.db.insert(users).values({ email: `stranger-cpt-${randomUUID().slice(0, 6)}@x.it`, passwordHash: "x", role: "member" }).returning({ id: users.id }))[0]!.id;
const code400 = (res: { statusCode: number; body: string; json: () => unknown }) => {
  expect(res.statusCode, res.body).toBe(400);
  return (res.json() as { code: string }).code;
};

describe("D1: chi può stare in un campo persona", () => {
  it("un membro sì; uno senza accesso, un disattivato, Claude, una chiave e un segnaposto no", async () => {
    const s = await setup();
    const tk = await task(s);
    const ok = await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: member.id }] });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(valueOf(taskViewSchema.parse(ok.json()), "owner")).toBe(member.id);

    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: await stranger() }] }))).toBe("person_not_allowed");
    const gone = await createUserWithSession(app, `gone-cpt-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, s.projectId, gone.id, "developer");
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone.id));
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: gone.id }] }))).toBe("person_not_allowed");
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: (await agentUserId(t.db))! }] }))).toBe("person_not_allowed");
    const key = await createApiKey(app, { createdBy: lead.id, projectIds: [s.projectId] });
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: key.serviceUserId }] }))).toBe("person_not_allowed");
    // D3: un segnaposto non è un id.
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: "hidden-1" }] }))).toBe("invalid_value");
    // Tutto o niente: il valore di prima resta.
    expect(valueOf(await view(lead, tk.code), "owner")).toBe(member.id);
  });

  it("chi il campo ha già resta valido anche fuori dal progetto: si rimanda, e si toglie", async () => {
    const s = await setup();
    const tk = await task(s);
    const leaving = await createUserWithSession(app, `leaving-cpt-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, s.projectId, leaving.id, "developer");
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: leaving.id }] })).statusCode).toBe(200);
    await t.db.delete(projectMembers).where(eq(projectMembers.userId, leaving.id));
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: leaving.id }] })).statusCode).toBe(200);
    // Review della #219, S4: anche DISATTIVATA, chi il campo ha già si rimanda.
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, leaving.id));
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: leaving.id }] })).statusCode).toBe(200);
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", value: null }] })).statusCode).toBe(200);
    expect(valueOf(await view(lead, tk.code), "owner")).toBeNull();
  });

  it("sul traguardo, lo stesso", async () => {
    const s = await setup();
    const [m] = await t.db.insert(milestones).values({ projectId: s.projectId, name: `M ${randomUUID().slice(0, 4)}` }).returning();
    const res = await as(lead, "PATCH", `/api/milestones/${m!.id}/fields`, { values: [{ key: "approver", value: member.id }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(milestoneWithCountsSchema.parse(res.json()).customFields[0]!.value).toBe(member.id);
    expect(code400(await as(lead, "PATCH", `/api/milestones/${m!.id}/fields`, { values: [{ key: "approver", value: await stranger() }] }))).toBe("person_not_allowed");
  });
});

describe("D4: la tabella", () => {
  it("righe nuove con un id, riscritte per id e riordinate; id sconosciuto e cella sbagliata: 400", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await as(lead, "PATCH", url(tk.id), {
      values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", prezzo: 12.5, chi: member.id } }, { cells: { nome: "Beta" } }] }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const rows = rowsOf(taskViewSchema.parse(res.json()), "concorrenti")!;
    expect(rows.map((r) => r.cells)).toEqual([{ nome: "Alfa", prezzo: 12.5, chi: member.id }, { nome: "Beta" }]);
    const again = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ id: rows[1]!.id, cells: { nome: "Beta 2" } }, rows[0]] }] });
    expect(again.statusCode, again.body).toBe(200);
    expect(rowsOf(taskViewSchema.parse(again.json()), "concorrenti")).toEqual([{ id: rows[1]!.id, cells: { nome: "Beta 2" } }, rows[0]]);
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ id: randomUUID(), cells: {} }] }] }))).toBe("invalid_value");
    // D4 scelta B: le righe solo in `rows`, e `rows` solo su una tabella.
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", value: null }] }))).toBe("invalid_value");
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "owner", rows: null }] }))).toBe("invalid_value");
    // Una tabella senza righe: `rows` e `value` null.
    const cleared = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [] }] });
    const empty = taskViewSchema.parse(cleared.json()).customFields.find((f) => f.key === "concorrenti");
    expect(empty).toBeUndefined();
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { prezzo: 1.234 } }] }] }))).toBe("invalid_value");
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { chi: await stranger() } }] }] }))).toBe("person_not_allowed");
  });

  it("una colonna archiviata: le sue celle restano nel DB, fuori dalla vista, e una riscrittura non le perde", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", prezzo: 3 } }] }] });
    const [row] = rowsOf(taskViewSchema.parse(res.json()), "concorrenti")!;
    await t.db.update(customFields).set({ config: { columns: columns.map((c) => (c.key === "prezzo" ? { ...c, archived: true } : c)) } }).where(eq(customFields.id, s.tableId));
    expect(rowsOf(await view(lead, tk.code), "concorrenti")).toEqual([{ id: row!.id, cells: { nome: "Alfa" } }]);
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ id: row!.id, cells: { nome: "Alfa 2" } }] }] })).statusCode).toBe(200);
    const [stored] = await t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, tk.id));
    expect(stored!.value).toEqual([{ id: row!.id, cells: { nome: "Alfa 2", prezzo: 3 } }]);
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ id: row!.id, cells: { prezzo: 4 } }] }] }))).toBe("invalid_value");
  });

  it("D6: la storia porta i conteggi delle righe, non le righe", async () => {
    const s = await setup();
    const tk = await task(s);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa" } }, { cells: { nome: "Beta" } }] }] });
    const [ev] = await t.db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, tk.id));
    expect(ev!.payload).toMatchObject({ type: "table", fromRows: 0, toRows: 2 });
    expect(JSON.stringify(ev!.payload)).not.toContain("Alfa");
    const activity = await as(lead, "GET", `/api/tasks/${tk.id}/activity`);
    const entry = taskActivityEntryViewSchema.array().parse(activity.json()).find((e) => e.fieldType === "table");
    expect([entry!.from, entry!.to]).toEqual(["0", "2"]);
  });
});

describe("review della #219: le persone già presenti (S3), con una disattivata", () => {
  async function withGone() {
    const s = await setup();
    const tk = await task(s);
    const gone = await createUserWithSession(app, `gone3-cpt-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, s.projectId, gone.id, "developer");
    const first = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", chi: gone.id } }] }] });
    expect(first.statusCode, first.body).toBe(200);
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone.id));
    const [r1] = rowsOf(taskViewSchema.parse(first.json()), "concorrenti")!;
    return { tk, gone: gone.id, r1: r1! };
  }

  it("scrittura: nella STESSA colonna, anche in un'altra riga, vale senza riverifica; in un'altra colonna no", async () => {
    const { tk, gone, r1 } = await withGone();
    const same = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [r1, { cells: { nome: "Beta", chi: gone } }] }] });
    expect(same.statusCode, same.body).toBe(200);
    const rows = rowsOf(taskViewSchema.parse(same.json()), "concorrenti")!;
    expect(code400(await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [...rows, { cells: { nome: "Gamma", revisore: gone } }] }] }))).toBe("person_not_allowed");
  });

  it("conferma: la stessa regola, ristretta a ciò che il CONFERMATO ha già", async () => {
    const { tk, gone, r1 } = await withGone();
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [r1, { cells: { nome: "Beta", chi: gone } }] }]);
    const ok = await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] });
    expect(ok.statusCode, ok.body).toBe(200);
    // Nella colonna «revisore» il confermato non l'ha: la bozza (scritta quando era attiva) non si conferma.
    await t.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, gone));
    const rows = rowsOf(await view(lead, tk.code), "concorrenti")!;
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [...rows, { cells: { nome: "Gamma", revisore: gone } }] }]);
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone));
    expect(code400(await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] }))).toBe("person_not_allowed");
  });
});

describe("review della #219: bozze e colonne", () => {
  it("S1: una bozza che riscrive una riga con una cella archiviata si conferma, e la cella resta", async () => {
    const s = await setup();
    const tk = await task(s);
    const first = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", prezzo: 3 } }] }] });
    const [r1] = rowsOf(taskViewSchema.parse(first.json()), "concorrenti")!;
    await t.db.update(customFields).set({ config: { columns: columns.map((c) => (c.key === "prezzo" ? { ...c, archived: true } : c)) } }).where(eq(customFields.id, s.tableId));
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [{ id: r1!.id, cells: { nome: "Alfa 2" } }] }]);
    const ok = await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] });
    expect(ok.statusCode, ok.body).toBe(200);
    const [stored] = await t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, tk.id));
    expect(stored!.value).toEqual([{ id: r1!.id, cells: { nome: "Alfa 2", prezzo: 3 } }]);
  });

  it("review della #219, R1: la bozza scritta su una riga con una cella archiviata NON porta quella cella (draft_value)", async () => {
    const s = await setup();
    const tk = await task(s);
    const first = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", prezzo: 3 } }] }] });
    const [r1] = rowsOf(taskViewSchema.parse(first.json()), "concorrenti")!;
    await t.db.update(customFields).set({ config: { columns: columns.map((c) => (c.key === "prezzo" ? { ...c, archived: true } : c)) } }).where(eq(customFields.id, s.tableId));
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [{ id: r1!.id, cells: { nome: "Alfa 2" } }] }]);
    const [stored] = await t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, tk.id));
    expect(stored!.draftValue).toEqual([{ id: r1!.id, cells: { nome: "Alfa 2" } }]);
    // Il confermato la tiene.
    expect(stored!.value).toEqual([{ id: r1!.id, cells: { nome: "Alfa", prezzo: 3 } }]);
  });

  it("S1, l'altro ordine: una bozza scritta PRIMA che la colonna si archivi si conferma, la cella archiviata dal confermato", async () => {
    const s = await setup();
    const tk = await task(s);
    const first = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", prezzo: 3 } }] }] });
    const [r1] = rowsOf(taskViewSchema.parse(first.json()), "concorrenti")!;
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [{ id: r1!.id, cells: { nome: "Alfa 2", prezzo: 9 } }] }]);
    await t.db.update(customFields).set({ config: { columns: columns.map((c) => (c.key === "prezzo" ? { ...c, archived: true } : c)) } }).where(eq(customFields.id, s.tableId));
    const ok = await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] });
    expect(ok.statusCode, ok.body).toBe(200);
    const [stored] = await t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, tk.id));
    expect(stored!.value).toEqual([{ id: r1!.id, cells: { nome: "Alfa 2", prezzo: 3 } }]);
  });

  it("S2: un'opzione archiviata in una riga NUOVA della bozza non passa la conferma", async () => {
    const s = await setup();
    const tk = await task(s);
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa", formato: SMALL } }] }]);
    const archived = columns.map((c) => (c.key === "formato" ? { ...c, config: { options: [{ id: BIG, label: "Grande", archived: false }, { id: SMALL, label: "Piccolo", archived: true }] } } : c));
    await t.db.update(customFields).set({ config: { columns: archived } }).where(eq(customFields.id, s.tableId));
    expect(code400(await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] }))).toBe("unknown_option");
  });
});

describe("review della #219, S6: chi guarda è obbligatorio nel tipo", () => {
  it("la storia (lettore dei campi e registro della task) non si legge senza chi guarda", () => {
    // Le due chiamate sotto NON devono compilare: è il typecheck a provarlo (un `@ts-expect-error` inutile è un errore).
    // @ts-expect-error -- senza chi guarda
    const reader = () => customFieldChangeReader(t.db, []);
    // @ts-expect-error -- senza chi guarda
    const activity = () => taskActivity(t.db, randomUUID());
    expect([typeof reader, typeof activity]).toEqual(["function", "function"]);
  });
});

describe("D5: le bozze", () => {
  it("una bozza di tabella con una riga nuova e una persona: alla conferma le righe tengono gli id e la persona si riverifica", async () => {
    const s = await setup();
    const tk = await task(s);
    const first = await as(lead, "PATCH", url(tk.id), { values: [{ key: "concorrenti", rows: [{ cells: { nome: "Alfa" } }] }] });
    const [alfa] = rowsOf(taskViewSchema.parse(first.json()), "concorrenti")!;
    const joining = await createUserWithSession(app, `join-cpt-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, s.projectId, joining.id, "developer");
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "concorrenti", rows: [alfa!, { cells: { nome: "Gamma", chi: joining.id } }] }]);
    const drafts = customFieldDraftsViewSchema.parse((await as(lead, "GET", url(tk.id, "/drafts"))).json()).drafts;
    // Una bozza di tabella: `value` resta `[]` (obbligatorio da prima), le righe in `rows`.
    expect(drafts[0]!.value).toEqual([]);
    const draftRows = drafts[0]!.rows!;
    expect(draftRows).toHaveLength(2);
    // La persona esce dal progetto prima della conferma: la conferma la rifiuta (D1 adesso).
    await t.db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, joining.id));
    expect(code400(await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] }))).toBe("person_not_allowed");
    await t.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, joining.id));
    const ok = await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["concorrenti"] });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(rowsOf(await view(lead, tk.code), "concorrenti")!.map((r) => r.id)).toEqual(draftRows.map((r) => r.id));
  });
});

describe("D2: chi non conosce la persona riceve il segnaposto", () => {
  it("nella vista, nelle bozze, nella storia, e con una chiave; la numerazione è quella della risposta", async () => {
    const s = await setup();
    const tk = await task(s);
    const ghost = await stranger();
    // Messo a mano nel DB: chi guarda non lo conosce (nessun progetto in comune).
    await t.db.insert(customFieldValues).values([
      { projectId: s.projectId, ticketId: tk.id, fieldId: (await fieldId(s, "owner"))!, value: ghost, updatedByUserId: ghost, updatedAt: new Date() },
      {
        projectId: s.projectId,
        ticketId: tk.id,
        fieldId: s.tableId,
        value: [{ id: randomUUID(), cells: { nome: "Alfa", chi: ghost } }],
        updatedByUserId: lead.id,
        updatedAt: new Date(),
        draftValue: [{ id: randomUUID(), cells: { chi: ghost } }],
        draftMeta: { sources: [], estimate: false, note: null },
        draftAt: new Date(),
      },
    ]);
    await t.db.insert(ticketEvents).values({ ticketId: tk.id, kind: "custom_field_changed", actorId: lead.id, payload: { fieldId: randomUUID(), key: "owner", label: "Owner", type: "person", from: null, to: ghost } });

    const res = await as(member, "GET", `/api/tasks/by-code/${tk.code}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(ghost);
    const v = taskViewSchema.parse(res.json());
    const owner = v.customFields.find((f) => f.key === "owner")!;
    // Lo stesso segnaposto nel valore e in chi l'ha scritto: una numerazione per risposta.
    expect(owner.value).toBe(owner.updatedById);
    expect(owner.value).toMatch(/^hidden-\d+$/);
    expect(rowsOf(v, "concorrenti")![0]!.cells.chi).toBe(owner.value);

    const drafts = await as(member, "GET", url(tk.id, "/drafts"));
    expect(drafts.body).not.toContain(ghost);
    expect(customFieldDraftsViewSchema.parse(drafts.json()).drafts[0]!.rows![0]!.cells.chi).toBe("hidden-1");

    const activity = await as(member, "GET", `/api/tasks/${tk.id}/activity`);
    expect(activity.body).not.toContain(ghost);
    expect(taskActivityEntryViewSchema.array().parse(activity.json()).find((e) => e.fieldType === "person")!.to).toBe("hidden-1");

    // Una chiave (il `data` dei webhook passa dalla stessa vista, D8).
    const key = await createApiKey(app, { createdBy: lead.id, projectIds: [s.projectId] });
    const byKey = await app.inject({ method: "GET", url: `/api/tasks/by-code/${tk.code}`, headers: { authorization: `Bearer ${key.token}` } });
    expect(byKey.statusCode, byKey.body).toBe(200);
    expect(byKey.body).not.toContain(ghost);
  });
});

async function fieldId(s: Setup, key: string) {
  const [f] = await t.db.select({ id: customFields.id }).from(customFields).where(and(eq(customFields.key, key), eq(customFields.projectId, s.projectId)));
  return f?.id;
}
