import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { customFieldGroups, customFields, customFieldValues, dataEvents, milestoneEvents, milestones, projects, projectTaskTypes, tickets } from "@stubwise/db";
import { seedKeyWebhook, seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { customFieldDraftsViewSchema, milestoneActivityViewSchema, milestoneWithCountsSchema, type MilestoneWithCounts } from "@stubwise/shared";
import { buildApp } from "../app.js";
import { writeFieldDrafts, writeFieldValues } from "../services/custom-field-values.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// I valori dei campi personalizzati sui traguardi (Sviluppo prodotti, fetta 1d, 15 dic 2026;
// piano `docs/plans/2026-12-14-sviluppo-prodotti-1d-traguardi-plan.md`). Le regole della
// 1c su un altro bersaglio: i campi dei gruppi `milestone` (D2), lock M → F
// (D4), storia propria (D5), nessun webhook (D6), lettura col traguardo (D7),
// permessi del traguardo (D8).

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
  lead = await createUserWithSession(app, "lead-mfv@example.com");
  viewer = await createUserWithSession(app, "viewer-mfv@example.com");
  outsider = await createUserWithSession(app, "outsider-mfv@example.com");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });

type Setup = { projectId: string; milestoneId: string; groupId: string; budget: string; channel: string; owner: string; social: string; tv: string; taskTypeId: string };
let seq = 0;
async function setup(): Promise<Setup> {
  const { projectId } = await seedRepository(t.db);
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, viewer.id, "viewer");
  const [g] = await t.db.insert(customFieldGroups).values({ projectId, name: "Prodotto", appliesTo: "milestone", position: 1 }).returning();
  // Un gruppo di un tipo di task con una chiave che i traguardi NON hanno.
  const [type] = await t.db.insert(projectTaskTypes).values({ projectId, name: `Fase ${++seq}`, position: 1 }).returning();
  const [tg] = await t.db.insert(customFieldGroups).values({ projectId, name: "Fase", appliesTo: "task_type", taskTypeId: type!.id, position: 2 }).returning();
  await t.db.insert(customFields).values({ projectId, groupId: tg!.id, key: "giorni", label: "Giorni", type: "number", config: { decimals: 0 }, position: 1 });
  const social = randomUUID();
  const tv = randomUUID();
  const mk = async (key: string, type: "currency" | "choice" | "text", config: Record<string, unknown>, position: number) =>
    (await t.db.insert(customFields).values({ projectId, groupId: g!.id, key, label: key.toUpperCase(), type, config, position }).returning())[0]!.id;
  const [m] = await t.db.insert(milestones).values({ projectId, name: `Prodotto ${++seq}` }).returning();
  return {
    projectId,
    milestoneId: m!.id,
    groupId: g!.id,
    taskTypeId: type!.id,
    budget: await mk("budget", "currency", { currency: "EUR" }, 1),
    channel: await mk("channel", "choice", { options: [{ id: social, label: "Social", archived: false }, { id: tv, label: "TV", archived: false }] }, 2),
    owner: await mk("owner", "text", {}, 3),
    social,
    tv,
  };
}
const url = (id: string, rest = "") => `/api/milestones/${id}/fields${rest}`;
const detail = async (u: U, id: string): Promise<MilestoneWithCounts> => {
  const res = await as(u, "GET", `/api/milestones/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return milestoneWithCountsSchema.parse(res.json());
};
const values = (m: MilestoneWithCounts) => Object.fromEntries(m.customFields.map((f) => [f.key, f.value]));
const rows = (milestoneId: string) => t.db.select().from(customFieldValues).where(eq(customFieldValues.milestoneId, milestoneId));
const activity = async (u: U, id: string) => {
  const res = await as(u, "GET", `/api/milestones/${id}/activity`);
  expect(res.statusCode, res.body).toBe(200);
  return milestoneActivityViewSchema.parse(res.json()).entries;
};

describe("scrivere per chiave", () => {
  it("la patch scrive e toglie; il traguardo porta il confermato nell'ordine dei campi, nel dettaglio e nell'elenco", async () => {
    const s = await setup();
    const res = await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "channel", value: s.social }, { key: "budget", value: 1200.5 }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(milestoneWithCountsSchema.parse(res.json()).customFields.map((f) => [f.key, f.value, f.updatedById, f.draft])).toEqual([
      ["budget", 1200.5, lead.id, null],
      ["channel", s.social, lead.id, null],
    ]);
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: null }] });
    // Lo legge ogni membro del progetto (decisione del maintainer), anche senza scrivere.
    expect(values(await detail(viewer, s.milestoneId))).toEqual({ channel: s.social });
    const list = await as(viewer, "GET", `/api/milestones?projectId=${s.projectId}`);
    expect(list.statusCode, list.body).toBe(200);
    const listed = (list.json() as unknown[]).map((m) => milestoneWithCountsSchema.parse(m));
    expect(listed.map((m) => [m.id, values(m)])).toEqual([[s.milestoneId, { channel: s.social }]]);
  });

  it("D7: un traguardo appena creato ha `customFields` vuoto", async () => {
    const s = await setup();
    const res = await as(lead, "POST", "/api/milestones", { projectId: s.projectId, name: "Nuovo" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ customFields: [] });
  });

  it("Sviluppo prodotti, fetta 4.1 (P1): la creazione coi valori li scrive nella stessa transazione, con la storia; un valore che non va: niente traguardo", async () => {
    const s = await setup();
    const res = await as(lead, "POST", "/api/milestones", { projectId: s.projectId, name: "Con valori", customFields: [{ key: "owner", value: "Olga" }, { key: "budget", value: 300 }] });
    expect(res.statusCode, res.body).toBe(201);
    const created = milestoneWithCountsSchema.omit({ counts: true }).parse(res.json());
    expect(Object.fromEntries(created.customFields.map((f) => [f.key, f.value]))).toEqual({ budget: 300, owner: "Olga" });
    expect((await activity(lead, created.id)).length).toBeGreaterThan(0);
    const bad = await as(lead, "POST", "/api/milestones", { projectId: s.projectId, name: "Sbagliato", customFields: [{ key: "budget", value: 1.234 }] });
    expect(bad.statusCode, bad.body).toBe(400);
    expect(bad.json()).toMatchObject({ code: "invalid_value" });
    expect(await t.db.select().from(milestones).where(eq(milestones.name, "Sbagliato"))).toEqual([]);
    // Una chiave dei tipi di task non è di un traguardo.
    expect((await as(lead, "POST", "/api/milestones", { projectId: s.projectId, name: "Altro", customFields: [{ key: "giorni", value: 3 }] })).json()).toMatchObject({ code: "unknown_field" });
  });

  it("tutto o niente; D2: la chiave di un gruppo di un tipo di task è unknown_field; un campo archiviato è field_archived", async () => {
    const s = await setup();
    for (const [entry, code] of [
      [{ key: "budget", value: 1.234 }, "invalid_value"],
      [{ key: "channel", value: randomUUID() }, "unknown_option"],
      [{ key: "giorni", value: 7 }, "unknown_field"],
    ] as const) {
      const res = await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "owner", value: "Anna" }, entry] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code, message: expect.stringContaining(entry.key) });
    }
    expect(await rows(s.milestoneId)).toEqual([]);
    await t.db.update(customFields).set({ archivedAt: new Date() }).where(eq(customFields.id, s.owner));
    expect((await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "owner", value: "Anna" }] })).json()).toMatchObject({ code: "field_archived" });
  });

  it("D2: archiviare il gruppo nasconde i valori, non li cancella", async () => {
    const s = await setup();
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 10 }] });
    await t.db.update(customFieldGroups).set({ archivedAt: new Date() }).where(eq(customFieldGroups.id, s.groupId));
    expect((await detail(lead, s.milestoneId)).customFields).toEqual([]);
    expect(await rows(s.milestoneId)).toHaveLength(1);
  });

  it("D8: senza tickets.edit 403, fuori dal progetto 404 (anche bozze e storia); niente scritto", async () => {
    const s = await setup();
    expect((await as(viewer, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 1 }] })).statusCode).toBe(403);
    expect((await as(viewer, "POST", url(s.milestoneId, "/confirm"), {})).statusCode).toBe(403);
    expect((await as(viewer, "POST", url(s.milestoneId, "/discard"), {})).statusCode).toBe(403);
    expect((await as(outsider, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 1 }] })).statusCode).toBe(404);
    expect((await as(outsider, "GET", url(s.milestoneId, "/drafts"))).statusCode).toBe(404);
    expect((await as(outsider, "GET", `/api/milestones/${s.milestoneId}/activity`)).statusCode).toBe(404);
    expect(await rows(s.milestoneId)).toEqual([]);
  });
});

describe("bozze", () => {
  it("una bozza non tocca il confermato; il traguardo ne porta solo il segnale, il contenuto sta in …/drafts", async () => {
    const s = await setup();
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 10 }] });
    await writeFieldDrafts(t.db, null, { kind: "milestone", id: s.milestoneId }, [
      { key: "budget", value: 99, meta: { sources: [{ url: "https://example.com/listino" }], estimate: true, note: "media dei listini" } },
      { key: "channel", value: s.social },
    ]);
    const m = await detail(lead, s.milestoneId);
    expect(m.customFields.map((f) => [f.key, f.value, f.draft !== null])).toEqual([
      ["budget", 10, true],
      ["channel", null, true],
    ]);
    expect(JSON.stringify(m)).not.toContain("listino");
    const drafts = customFieldDraftsViewSchema.parse((await as(viewer, "GET", url(s.milestoneId, "/drafts"))).json()).drafts;
    expect(drafts.map((d) => [d.key, d.value, d.meta.estimate])).toEqual([
      ["budget", 99, true],
      ["channel", s.social, false],
    ]);
  });

  it("conferma (rivalidata) e scarto; no_draft; scrivere a mano scarta la bozza", async () => {
    const s = await setup();
    const target = { kind: "milestone" as const, id: s.milestoneId };
    await writeFieldDrafts(t.db, null, target, [
      { key: "budget", value: 99 },
      { key: "channel", value: s.tv },
    ]);
    await t.db
      .update(customFields)
      .set({ config: { options: [{ id: s.social, label: "Social", archived: false }, { id: s.tv, label: "TV", archived: true }] } })
      .where(eq(customFields.id, s.channel));
    expect((await as(lead, "POST", url(s.milestoneId, "/confirm"), {})).json()).toMatchObject({ code: "unknown_option" });
    const res = await as(lead, "POST", url(s.milestoneId, "/confirm"), { keys: ["budget"] });
    expect(res.statusCode, res.body).toBe(200);
    expect(values(milestoneWithCountsSchema.parse(res.json()))).toMatchObject({ budget: 99 });
    expect((await as(lead, "POST", url(s.milestoneId, "/confirm"), { keys: ["budget"] })).json()).toMatchObject({ code: "no_draft" });
    expect((await as(lead, "POST", url(s.milestoneId, "/discard"), {})).statusCode).toBe(200);
    expect(customFieldDraftsViewSchema.parse((await as(lead, "GET", url(s.milestoneId, "/drafts"))).json()).drafts).toEqual([]);
    await writeFieldDrafts(t.db, null, target, [{ key: "owner", value: "Claude" }]);
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "owner", value: "Anna" }] });
    expect((await rows(s.milestoneId)).find((r) => r.fieldId === s.owner)).toMatchObject({ value: "Anna", draftValue: null });
  });
});

describe("storia e webhook", () => {
  it("D5: la storia del traguardo rende etichetta, tipo, opzioni per nome e la conferma; bozze e scarti non entrano", async () => {
    const s = await setup();
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "channel", value: s.social }] });
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "channel", value: s.tv }, { key: "budget", value: 5 }] });
    await writeFieldDrafts(t.db, null, { kind: "milestone", id: s.milestoneId }, [{ key: "budget", value: 7 }, { key: "owner", value: "x" }]);
    await as(lead, "POST", url(s.milestoneId, "/confirm"), { keys: ["budget"] });
    await as(lead, "POST", url(s.milestoneId, "/discard"), {});
    // Le etichette delle opzioni si leggono A LETTURA, dalla config di oggi.
    await t.db
      .update(customFields)
      .set({ config: { options: [{ id: s.social, label: "Social media", archived: false }, { id: s.tv, label: "TV", archived: false }] } })
      .where(eq(customFields.id, s.channel));
    const entries = await activity(viewer, s.milestoneId);
    expect(entries.map((e) => [e.field, e.fieldLabel, e.fieldType, e.from, e.to, e.confirmedDraft ?? false, e.authorId])).toEqual([
      ["customField", "CHANNEL", "choice", null, "Social media", false, lead.id],
      ["customField", "CHANNEL", "choice", "Social media", "TV", false, lead.id],
      ["customField", "BUDGET", "currency", null, "5", false, lead.id],
      ["customField", "BUDGET", "currency", "5", "7", true, lead.id],
    ]);
  });

  it("B2 (review della #218): le voci di una patch hanno date DISTINTE, nell'ordine delle chiavi", async () => {
    const s = await setup();
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "owner", value: "Anna" }, { key: "channel", value: s.social }, { key: "budget", value: 3 }] });
    const stored = await t.db
      .select({ key: sql<string>`${milestoneEvents.payload} ->> 'key'`, at: milestoneEvents.createdAt })
      .from(milestoneEvents)
      .where(eq(milestoneEvents.milestoneId, s.milestoneId))
      .orderBy(milestoneEvents.createdAt);
    expect(stored.map((e) => e.key)).toEqual(["owner", "channel", "budget"]);
    expect(new Set(stored.map((e) => e.at.getTime())).size).toBe(3);
    expect((await activity(lead, s.milestoneId)).map((e) => e.fieldLabel)).toEqual(["OWNER", "CHANNEL", "BUDGET"]);
  });

  it("R1 (review della #218): l'istante della storia è DOPO il lock — una transazione aperta prima ma arrivata dopo ha le voci dopo", async () => {
    const s = await setup();
    const target = { kind: "milestone" as const, id: s.milestoneId };
    // T2 apre la transazione e fissa il suo `now()` PRIMA che T1 scriva; poi aspetta.
    await t.db.transaction(async (tx2) => {
      await tx2.execute(sql`select now()`);
      await new Promise((r) => setTimeout(r, 20));
      // T1 prende il lock, scrive e chiude tutta prima di T2.
      await writeFieldValues(t.db, lead.id, target, [{ key: "owner", value: "Anna" }, { key: "budget", value: 1 }]);
      // T2 arriva al lock dopo (un savepoint dentro la sua transazione).
      await writeFieldValues(tx2 as unknown as typeof t.db, lead.id, target, [{ key: "owner", value: "Bruno" }, { key: "budget", value: 2 }]);
    });
    const stored = await t.db
      .select({ to: sql<string>`${milestoneEvents.payload} ->> 'to'` })
      .from(milestoneEvents)
      .where(eq(milestoneEvents.milestoneId, s.milestoneId))
      .orderBy(milestoneEvents.createdAt, milestoneEvents.id);
    expect(stored.map((e) => e.to)).toEqual(["Anna", "1", "Bruno", "2"]);
  });

  it("D5: la storia segue il traguardo eliminato; una task non scrive nella storia dei traguardi", async () => {
    const s = await setup();
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 1 }] });
    expect(await t.db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, s.milestoneId))).toHaveLength(1);
    expect((await as(lead, "DELETE", `/api/milestones/${s.milestoneId}`)).statusCode).toBe(204);
    expect(await t.db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, s.milestoneId))).toEqual([]);
    expect(await rows(s.milestoneId)).toEqual([]);
  });

  it("D6: scrivere, confermare e togliere i valori di un traguardo non fa nascere data_events", async () => {
    await seedKeyWebhook(t.db, { events: ["task.updated", "task.created", "task.deleted"] });
    const s = await setup();
    await t.db.delete(dataEvents).where(eq(dataEvents.projectId, s.projectId));
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 1 }, { key: "owner", value: "Anna" }] });
    await writeFieldDrafts(t.db, null, { kind: "milestone", id: s.milestoneId }, [{ key: "budget", value: 2 }]);
    await as(lead, "POST", url(s.milestoneId, "/confirm"), {});
    await as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: null }] });
    expect(await t.db.select().from(dataEvents).where(eq(dataEvents.projectId, s.projectId))).toEqual([]);
  });
});

describe("concorrenza (D4)", () => {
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
    // B4 (review della #218): la richiesta ASPETTA davvero il lock della transazione del test,
    // non arriva dopo per caso. Lo dice `pg_stat_activity` prima del rilascio.
    expect(await waitingOnLock()).toBe(true);
    release();
    await holding;
    return pending;
  }

  /** Un'altra connessione ferma su un lock (`wait_event_type = 'Lock'`), entro 3 secondi. */
  async function waitingOnLock(): Promise<boolean> {
    for (let i = 0; i < 60; i++) {
      const rows = await t.db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
      );
      if ((rows[0]?.n ?? 0) > 0) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  }

  it("il traguardo eliminato mentre si scrive è 404, non 500, e nessuna riga resta", async () => {
    const s = await setup();
    const res = await race(
      async (tx) => {
        await tx.delete(milestones).where(eq(milestones.id, s.milestoneId));
      },
      () => as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 5 }] }),
    );
    expect(res.statusCode, res.body).toBe(404);
    expect(await rows(s.milestoneId)).toEqual([]);
  });

  it("il gruppo archiviato mentre si scrive: field_archived", async () => {
    const s = await setup();
    const res = await race(
      async (tx) => {
        await tx.update(customFields).set({ archivedAt: new Date() }).where(eq(customFields.groupId, s.groupId));
      },
      () => as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 5 }] }),
    );
    expect(JSON.parse(res.body)).toMatchObject({ code: "field_archived" });
  });

  it("M è FOR NO KEY UPDATE: mentre si scrivono i valori, una task si crea sul traguardo senza aspettare", async () => {
    const s = await setup();
    const [p] = await t.db.select({ id: projects.id }).from(projects).where(eq(projects.id, s.projectId));
    // La scrittura dei valori tiene M aperta (un campo bloccato FOR UPDATE la ferma dopo aver preso M).
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const locked = new Promise<void>((r) => (held = r));
    const holding = t.db.transaction(async (tx) => {
      await tx.select().from(customFields).where(eq(customFields.id, s.budget)).for("update");
      held();
      await gate;
    });
    await locked;
    const writing = as(lead, "PATCH", url(s.milestoneId), { values: [{ key: "budget", value: 5 }] });
    await new Promise((r) => setTimeout(r, 300));
    // La FK della task prende FOR KEY SHARE sul traguardo: con FOR UPDATE aspetterebbe.
    const inserted = await Promise.race([
      t.db
        .insert(tickets)
        .values({ projectId: p!.id, number: 50_000 + ++seq, title: "Fase", type: "task", taskTypeId: s.taskTypeId, priority: "medium", source: "manual", milestoneId: s.milestoneId })
        .returning()
        .then(() => "inserted"),
      new Promise((r) => setTimeout(() => r("waiting"), 1500)),
    ]);
    release();
    await holding;
    expect((await writing).statusCode).toBe(200);
    expect(inserted).toBe("inserted");
  });
});
