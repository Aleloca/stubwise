import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, dataEvents, projects, projectTaskTypes, ticketEvents, tickets } from "@stubwise/db";
import { seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { customFieldDraftsViewSchema, taskActivityEntryViewSchema, taskViewSchema, type TaskViewData } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { writeCustomFieldDrafts, writeCustomFieldValues } from "../services/custom-field-values.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// I valori dei campi personalizzati sulle task (Sviluppo prodotti, fetta 1c, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1c-valori-plan.md`, Task 3). Scrivere per
// chiave, tutto o niente (D3); i campi del tipo della task (D4); la vista col
// confermato e il segnale della bozza (D5); bozze confermate e scartate (D6);
// la storia (D8); i lock T → F (D10); il webhook solo sul confermato (D11).

let t: TestDb;
let app: ReturnType<typeof buildApp>;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let viewer: U;
let outsider: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  await seedUsers(app);
  lead = await createUserWithSession(app, "lead-cfv@example.com");
  viewer = await createUserWithSession(app, "viewer-cfv@example.com");
  outsider = await createUserWithSession(app, "outsider-cfv@example.com");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });

type Setup = {
  projectId: string;
  typeId: string;
  otherTypeId: string;
  groupId: string;
  budget: string;
  channel: string;
  social: string;
  tv: string;
  launch: string;
};
let seq = 0;
async function setup(): Promise<Setup> {
  const { projectId } = await seedRepository(t.db);
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, viewer.id, "viewer");
  const [type] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Budget ${++seq}`, position: 1 }).returning();
  const [other] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Analisi ${++seq}`, position: 2 }).returning();
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "Budget", appliesTo: "task_type", taskTypeId: type!.id, position: 1 }).returning();
  const social = randomUUID();
  const tv = randomUUID();
  const mk = async (key: string, type: "currency" | "choice" | "date", config: Record<string, unknown>, position: number) =>
    (await t.db.insert(customFields).values({ projectId, groupId: g!.id, key, label: key.toUpperCase(), type, config, position }).returning())[0]!.id;
  return {
    projectId,
    typeId: type!.id,
    otherTypeId: other!.id,
    groupId: g!.id,
    budget: await mk("budget", "currency", { currency: "EUR" }, 1),
    channel: await mk("channel", "choice", { options: [{ id: social, label: "Social", archived: false }, { id: tv, label: "TV", archived: false }] }, 2),
    launch: await mk("launch", "date", {}, 3),
    social,
    tv,
  };
}
let n = 1;
async function task(s: Setup, taskTypeId: string | null = s.typeId): Promise<{ id: string; code: string }> {
  const [row] = await t.db
    .insert(tickets)
    .values({ projectId: s.projectId, number: 10_000 + n++, title: "Fase", type: "task", taskTypeId, priority: "medium", source: "manual", requestedByUserId: lead.id })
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
const values = (v: TaskViewData) => Object.fromEntries(v.customFields.map((f) => [f.key, f.value]));
const rows = (ticketId: string) => t.db.select().from(customFieldValues).where(eq(customFieldValues.ticketId, ticketId));

describe("scrivere per chiave", () => {
  it("la patch scrive e toglie; la vista porta il confermato con chi e quando, nell'ordine dei campi", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await as(lead, "PATCH", url(tk.id), { values: [{ key: "channel", value: s.social }, { key: "budget", value: 1200.5 }] });
    expect(res.statusCode, res.body).toBe(200);
    const v = taskViewSchema.parse(res.json());
    expect(v.customFields.map((f) => [f.key, f.value, f.updatedById, f.draft])).toEqual([
      ["budget", 1200.5, lead.id, null],
      ["channel", s.social, lead.id, null],
    ]);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: null }] });
    expect(values(await view(lead, tk.code))).toEqual({ channel: s.social });
    // Lo legge chi vede la task, anche senza scrivere.
    expect(values(await view(viewer, tk.code))).toEqual({ channel: s.social });
  });

  it("tutto o niente: una voce sbagliata non scrive le altre; l'errore dice la chiave", async () => {
    const s = await setup();
    const tk = await task(s);
    for (const [entry, code] of [
      [{ key: "budget", value: 1.234 }, "invalid_value"],
      [{ key: "channel", value: randomUUID() }, "unknown_option"],
      [{ key: "nope", value: "x" }, "unknown_field"],
    ] as const) {
      const res = await as(lead, "PATCH", url(tk.id), { values: [{ key: "launch", value: "2026-12-20" }, entry] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code, message: expect.stringContaining(entry.key) });
    }
    expect(await rows(tk.id)).toEqual([]);
  });

  it("permessi: senza tickets.edit 403, fuori dal progetto 404; niente scritto", async () => {
    const s = await setup();
    const tk = await task(s);
    expect((await as(viewer, "PATCH", url(tk.id), { values: [{ key: "budget", value: 1 }] })).statusCode).toBe(403);
    expect((await as(outsider, "PATCH", url(tk.id), { values: [{ key: "budget", value: 1 }] })).statusCode).toBe(404);
    expect((await as(outsider, "GET", url(tk.id, "/drafts"))).statusCode).toBe(404);
    expect(await rows(tk.id)).toEqual([]);
  });

  it("D4: una task senza tipo non ha campi; un campo archiviato è field_archived", async () => {
    const s = await setup();
    const plain = await task(s, null);
    expect((await as(lead, "PATCH", url(plain.id), { values: [{ key: "budget", value: 1 }] })).json()).toMatchObject({ code: "unknown_field" });
    const tk = await task(s);
    await t.db.update(customFields).set({ archivedAt: new Date() }).where(eq(customFields.id, s.launch));
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "launch", value: "2026-12-20" }] })).json()).toMatchObject({ code: "field_archived" });
  });

  it("D4: cambiare tipo nasconde i valori (vista e niente cancellato); tornare al tipo li rimette", async () => {
    const s = await setup();
    const tk = await task(s);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 10 }] });
    expect((await as(lead, "PATCH", `/api/tasks/${tk.id}`, { taskTypeId: s.otherTypeId })).statusCode).toBe(200);
    expect((await view(lead, tk.code)).customFields).toEqual([]);
    expect(await rows(tk.id)).toHaveLength(1);
    await as(lead, "PATCH", `/api/tasks/${tk.id}`, { taskTypeId: s.typeId });
    expect(values(await view(lead, tk.code))).toEqual({ budget: 10 });
  });

  it("D2: un'opzione archiviata resta sul valore che già la ha, ma non si sceglie di nuovo", async () => {
    const s = await setup();
    const tk = await task(s);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "channel", value: s.tv }] });
    await t.db
      .update(customFields)
      .set({ config: { options: [{ id: s.social, label: "Social", archived: false }, { id: s.tv, label: "TV", archived: true }] } })
      .where(eq(customFields.id, s.channel));
    expect((await as(lead, "PATCH", url(tk.id), { values: [{ key: "channel", value: s.tv }] })).statusCode).toBe(200);
    const other = await task(s);
    expect((await as(lead, "PATCH", url(other.id), { values: [{ key: "channel", value: s.tv }] })).json()).toMatchObject({ code: "unknown_option" });
  });
});

describe("bozze", () => {
  it("una bozza non tocca il confermato; la vista ne porta solo il segnale, il contenuto sta in …/drafts", async () => {
    const s = await setup();
    const tk = await task(s);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 10 }] });
    await writeCustomFieldDrafts(t.db, null, tk.id, [
      { key: "budget", value: 99, meta: { sources: [{ url: "https://example.com/listino" }], estimate: true, note: "media dei listini" } },
      { key: "channel", value: s.social },
    ]);
    const v = await view(lead, tk.code);
    expect(v.customFields.map((f) => [f.key, f.value, f.draft !== null])).toEqual([
      ["budget", 10, true],
      ["channel", null, true],
    ]);
    expect(JSON.stringify(v)).not.toContain("listino");
    const drafts = customFieldDraftsViewSchema.parse((await as(viewer, "GET", url(tk.id, "/drafts"))).json()).drafts;
    expect(drafts.map((d) => [d.key, d.value, d.meta.estimate])).toEqual([
      ["budget", 99, true],
      ["channel", s.social, false],
    ]);
  });

  it("conferma (rivalidata) e scarto; una chiave senza bozza è no_draft; la conferma entra nella storia", async () => {
    const s = await setup();
    const tk = await task(s);
    await writeCustomFieldDrafts(t.db, null, tk.id, [
      { key: "budget", value: 99 },
      { key: "channel", value: s.tv },
      { key: "launch", value: "2027-01-10" },
    ]);
    expect((await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["budget", "nope"] })).json()).toMatchObject({ code: "unknown_field" });
    // L'opzione si archivia fra la bozza e la conferma: la conferma la rifiuta.
    await t.db
      .update(customFields)
      .set({ config: { options: [{ id: s.social, label: "Social", archived: false }, { id: s.tv, label: "TV", archived: true }] } })
      .where(eq(customFields.id, s.channel));
    expect((await as(lead, "POST", url(tk.id, "/confirm"), {})).json()).toMatchObject({ code: "unknown_option" });
    expect(await rows(tk.id).then((r) => r.filter((x) => x.value !== null))).toEqual([]);
    const res = await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["budget"] });
    expect(res.statusCode, res.body).toBe(200);
    expect(values(taskViewSchema.parse(res.json()))).toMatchObject({ budget: 99 });
    expect((await as(lead, "POST", url(tk.id, "/confirm"), { keys: ["budget"] })).json()).toMatchObject({ code: "no_draft" });
    expect((await as(lead, "POST", url(tk.id, "/discard"), {})).statusCode).toBe(200);
    expect(customFieldDraftsViewSchema.parse((await as(lead, "GET", url(tk.id, "/drafts"))).json()).drafts).toEqual([]);
    expect(values(await view(lead, tk.code))).toEqual({ budget: 99 });
    expect((await as(viewer, "POST", url(tk.id, "/discard"), {})).statusCode).toBe(403);
    const actRes = await as(lead, "GET", `/api/tasks/${tk.id}/activity`);
    expect(actRes.statusCode, actRes.body).toBe(200);
    const activity = actRes.json() as unknown[];
    const changes = activity.map((e) => taskActivityEntryViewSchema.parse(e)).filter((e) => e.field === "customField");
    expect(changes.map((e) => [e.fieldLabel, e.fieldType, e.from, e.to, e.confirmedDraft])).toEqual([["BUDGET", "currency", null, "99", true]]);
  });

  it("D3: scrivere a mano un campo scarta la sua bozza", async () => {
    const s = await setup();
    const tk = await task(s);
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "budget", value: 99 }]);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 50 }] });
    const [row] = await rows(tk.id);
    expect(row).toMatchObject({ value: 50, draftValue: null });
  });
});

describe("storia e webhook", () => {
  it("la storia rende le opzioni per etichetta; il webhook esce sul confermato, non sulla bozza; `data` porta customFields", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated"] });
    const s = await setup();
    const tk = await task(s);
    await t.db.delete(dataEvents).where(eq(dataEvents.objectId, tk.id));
    await writeCustomFieldDrafts(t.db, null, tk.id, [{ key: "budget", value: 99 }]);
    await as(lead, "POST", url(tk.id, "/discard"), {});
    expect(await t.db.select().from(dataEvents).where(eq(dataEvents.objectId, tk.id))).toEqual([]);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "channel", value: s.social }] });
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "channel", value: s.tv }] });
    const events = await t.db.select({ payload: dataEvents.payload }).from(dataEvents).where(eq(dataEvents.objectId, tk.id));
    expect(events.map((e) => e.payload["changes"])).toEqual([["customFields"], ["customFields"]]);
    const activity = ((await as(lead, "GET", `/api/tasks/${tk.id}/activity`)).json() as unknown[]).map((e) => taskActivityEntryViewSchema.parse(e));
    expect(activity.filter((e) => e.field === "customField").map((e) => [e.from, e.to])).toEqual([
      [null, "Social"],
      ["Social", "TV"],
    ]);
    const stored = await t.db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, tk.id), eq(ticketEvents.kind, "custom_field_changed")));
    expect(stored[0]!.payload).toMatchObject({ key: "channel", label: "CHANNEL", type: "choice", from: null, to: s.social });
  });
});

describe("ordine della storia (review della #218, B2)", () => {
  it("le voci di una patch hanno date DISTINTE, nell'ordine delle chiavi", async () => {
    const s = await setup();
    const tk = await task(s);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "launch", value: "2027-01-01" }, { key: "channel", value: s.social }, { key: "budget", value: 3 }] });
    const stored = await t.db
      .select({ key: sql<string>`${ticketEvents.payload} ->> 'key'`, at: ticketEvents.createdAt })
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, tk.id), eq(ticketEvents.kind, "custom_field_changed")))
      .orderBy(ticketEvents.createdAt);
    expect(stored.map((e) => e.key)).toEqual(["launch", "channel", "budget"]);
    expect(new Set(stored.map((e) => e.at.getTime())).size).toBe(3);
  });
});

describe("istante della storia (review della #218, R1)", () => {
  it("una transazione aperta prima ma arrivata al lock dopo ha le voci dopo", async () => {
    const s = await setup();
    const tk = await task(s);
    await t.db.transaction(async (tx2) => {
      await tx2.execute(sql`select now()`);
      await new Promise((r) => setTimeout(r, 20));
      await writeCustomFieldValues(t.db, lead.id, tk.id, [{ key: "launch", value: "2027-01-01" }, { key: "budget", value: 1 }]);
      await writeCustomFieldValues(tx2 as unknown as typeof t.db, lead.id, tk.id, [{ key: "launch", value: "2027-02-02" }, { key: "budget", value: 2 }]);
    });
    const stored = await t.db
      .select({ to: sql<string>`${ticketEvents.payload} ->> 'to'` })
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, tk.id), eq(ticketEvents.kind, "custom_field_changed")))
      .orderBy(ticketEvents.createdAt, ticketEvents.id);
    expect(stored.map((e) => e.to)).toEqual(["2027-01-01", "1", "2027-02-02", "2"]);
  });
});

describe("concorrenza (D10)", () => {
  /** Una transazione del test tiene una riga con `hold` mentre parte la richiesta; poi rilascia. */
  async function race(hold: (tx: Parameters<Parameters<TestDb["db"]["transaction"]>[0]>[0]) => Promise<void>, request: () => Promise<{ statusCode: number; body: string }>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const locked = new Promise<void>((r) => (held = r));
    const holding = t.db.transaction(async (tx) => {
      await hold(tx);
      held();
      await gate;
    });
    await locked;
    const pending = request();
    await new Promise((r) => setTimeout(r, 300));
    release();
    await holding;
    return pending;
  }

  it("un'opzione archiviata mentre si scrive il valore: chi scrive aspetta e riceve unknown_option", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await race(
      async (tx) => {
        await tx
          .update(customFields)
          .set({ config: { options: [{ id: s.social, label: "Social", archived: false }, { id: s.tv, label: "TV", archived: true }] } })
          .where(eq(customFields.id, s.channel));
      },
      () => as(lead, "PATCH", url(tk.id), { values: [{ key: "channel", value: s.tv }] }),
    );
    expect(res.statusCode, res.body).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({ code: "unknown_option" });
    expect(await rows(tk.id)).toEqual([]);
  });

  it("il gruppo archiviato (coi suoi campi) mentre si scrive: field_archived", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await race(
      async (tx) => {
        await tx.update(customFields).set({ archivedAt: new Date() }).where(eq(customFields.groupId, s.groupId));
      },
      () => as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 5 }] }),
    );
    expect(res.statusCode, res.body).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({ code: "field_archived" });
  });

  it("il tipo della task cambia mentre si scrive: chi scrive aspetta la task e non trova più il campo", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await race(
      async (tx) => {
        await tx.update(tickets).set({ type: "bug" }).where(eq(tickets.id, tk.id));
      },
      () => as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 5 }] }),
    );
    expect(JSON.parse(res.body)).toMatchObject({ code: "unknown_field" });
    expect(await rows(tk.id)).toEqual([]);
  });
  it("B1: le righe dei campi si bloccano in ordine di id (non di creazione): niente deadlock contro chi le prende così", async () => {
    const s = await setup();
    const tk = await task(s);
    // H nasce prima di L ma ha l'id più grande: l'ordine di creazione e quello degli id divergono.
    const tail = () => randomUUID().slice(24);
    const high = `ffffffff-ffff-4fff-bfff-${tail()}`;
    const low = `00000000-0000-4000-8000-${tail()}`;
    await t.db.insert(customFields).values({ id: high, projectId: s.projectId, groupId: s.groupId, key: "alto", label: "Alto", type: "text", position: 10 });
    await t.db.insert(customFields).values({ id: low, projectId: s.projectId, groupId: s.groupId, key: "basso", label: "Basso", type: "text", position: 11 });
    // Chi tiene L e poi vuole H (come il riordino e l'archivio, in ordine di id).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const locked = new Promise<void>((r) => (held = r));
    const holding = t.db.transaction(async (tx) => {
      await tx.select().from(customFields).where(eq(customFields.id, low)).for("update");
      held();
      await gate;
      await tx.select().from(customFields).where(eq(customFields.id, high)).for("update");
    });
    await locked;
    const pending = as(lead, "PATCH", url(tk.id), { values: [{ key: "alto", value: "a" }, { key: "basso", value: "b" }] });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await expect(holding).resolves.toBeUndefined();
    const res = await pending;
    expect(res.statusCode, res.body).toBe(200);
  });

  it("B4: la task eliminata mentre si scrive è 404, non 500", async () => {
    const s = await setup();
    const tk = await task(s);
    const res = await race(
      async (tx) => {
        await tx.delete(tickets).where(eq(tickets.id, tk.id));
      },
      () => as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 5 }] }),
    );
    expect(res.statusCode, res.body).toBe(404);
  });

  it("B2: una patch di più chiavi fa UN task.updated", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated"] });
    const s = await setup();
    const tk = await task(s);
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 1 }, { key: "channel", value: s.social }, { key: "launch", value: "2027-01-01" }] });
    await as(lead, "PATCH", url(tk.id), { values: [{ key: "budget", value: 2 }, { key: "launch", value: null }] });
    expect(await t.db.select().from(dataEvents).where(eq(dataEvents.objectId, tk.id))).toHaveLength(2);
  });
});
