import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { changeLog, customFieldGroups, customFields, projects, projectTaskTypes } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// Le definizioni dei campi personalizzati (Sviluppo prodotti, fetta 1b, 14 dic 2026; piano
// `docs/plans/2026-12-14-sviluppo-prodotti-1b-campi-plan.md`, Task 3). Leggere: ogni
// membro; scrivere: `project.settings.manage`; bersaglio, tipo e chiave fissi;
// chiave unica per bersaglio sotto un lock; niente DELETE né riattiva.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let projectId: string;
let otherProjectId: string;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let dev: U;
let outsider: U;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  await seedUsers(app);
  ({ projectId } = await seedRepository(t.db));
  const [other] = await t.db.insert(projects).values({ name: "Altro", slug: `altro-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  otherProjectId = other!.id;
  lead = await createUserWithSession(app, "lead-cf@example.com");
  dev = await createUserWithSession(app, "dev-cf@example.com");
  outsider = await createUserWithSession(app, "outsider-cf@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, dev.id, "developer");
  await addMember(app, otherProjectId, lead.id, "project_lead");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH" | "PUT";
const as = (u: U, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie: u.headers.cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const base = (p = projectId) => `/api/projects/${p}/fields`;

type Option = { id: string; label: string; archived: boolean };
type Field = { id: string; groupId: string; key: string; label: string; type: string; required: boolean; config: { options?: Option[]; decimals?: number; currency?: string }; archivedAt: string | null };
type Group = { id: string; name: string; appliesTo: string; taskTypeId: string | null; position: number; archivedAt: string | null; fields: Field[] };

let seq = 0;
const unique = (s: string) => `${s} ${++seq}`;
async function freshProject(): Promise<string> {
  const [p] = await t.db.insert(projects).values({ name: "Brevia", slug: `brevia-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  await addMember(app, p!.id, lead.id, "project_lead");
  await addMember(app, p!.id, dev.id, "developer");
  return p!.id;
}
async function taskType(p: string, name: string, position = 1, archived = false): Promise<string> {
  const [row] = await t.db.insert(projectTaskTypes).values({ projectId: p, name, position, ...(archived ? { archivedAt: new Date() } : {}) }).returning();
  return row!.id;
}
async function group(p: string, body: Record<string, unknown>): Promise<Group> {
  const res = await as(lead, "POST", `${base(p)}/groups`, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Group;
}
async function field(p: string, body: Record<string, unknown>): Promise<Field> {
  const res = await as(lead, "POST", base(p), body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Field;
}
const list = async (u: U, p: string, query = "") => ((await as(u, "GET", `${base(p)}${query}`)).json() as { groups: Group[] }).groups;
const logTypes = async (p: string) => (await t.db.select({ type: changeLog.type }).from(changeLog).where(eq(changeLog.projectId, p))).map((r) => r.type);

describe("gruppi", () => {
  it("l'elenco: prima i traguardi, poi i tipi nel loro ordine; dentro, per posizione; lo legge anche chi non gestisce", async () => {
    const p = await freshProject();
    const second = await taskType(p, "Approvazione", 2);
    const first = await taskType(p, "Budget", 1);
    await group(p, { name: "Approvazione", appliesTo: "task_type", taskTypeId: second });
    await group(p, { name: "Fornitori", appliesTo: "task_type", taskTypeId: first });
    await group(p, { name: "Budget", appliesTo: "task_type", taskTypeId: first });
    await group(p, { name: "Prodotto", appliesTo: "milestone" });
    const groups = await list(dev, p);
    expect(groups.map((g) => [g.name, g.position])).toEqual([
      ["Prodotto", 1],
      ["Fornitori", 1],
      ["Budget", 2],
      ["Approvazione", 1],
    ]);
    expect(await logTypes(p)).toContain("project.field_group_created");
  });

  it("il bersaglio: un tipo di un altro progetto è invalid_task_type, uno archiviato task_type_archived; il nome è unico per bersaglio", async () => {
    const p = await freshProject();
    const foreign = await taskType(otherProjectId, unique("Estero"));
    const archived = await taskType(p, "Vecchio", 1, true);
    const live = await taskType(p, "Budget", 2);
    expect((await as(lead, "POST", `${base(p)}/groups`, { name: "X", appliesTo: "task_type", taskTypeId: foreign })).json()).toMatchObject({ code: "invalid_task_type" });
    expect((await as(lead, "POST", `${base(p)}/groups`, { name: "X", appliesTo: "task_type", taskTypeId: archived })).json()).toMatchObject({ code: "task_type_archived" });
    await group(p, { name: "Budget", appliesTo: "task_type", taskTypeId: live });
    const dup = await as(lead, "POST", `${base(p)}/groups`, { name: "budget", appliesTo: "task_type", taskTypeId: live });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ code: "name_taken" });
    // Su un altro bersaglio lo stesso nome passa.
    await group(p, { name: "Budget", appliesTo: "milestone" });
  });

  it("chi non gestisce prende 403 sulle scritture; chi non è membro 404 anche in lettura; un gruppo di un altro progetto è 404", async () => {
    const p = await freshProject();
    const g = await group(p, { name: "Prodotto", appliesTo: "milestone" });
    expect((await as(dev, "POST", `${base(p)}/groups`, { name: "No", appliesTo: "milestone" })).statusCode).toBe(403);
    expect((await as(dev, "POST", base(p), { groupId: g.id, label: "No", type: "text" })).statusCode).toBe(403);
    expect((await as(dev, "PATCH", `${base(p)}/groups/${g.id}`, { name: "No" })).statusCode).toBe(403);
    expect((await as(outsider, "GET", base(p))).statusCode).toBe(404);
    expect((await as(lead, "PATCH", `${base(otherProjectId)}/groups/${g.id}`, { name: "X" })).statusCode).toBe(404);
  });

  it("rinominare scrive prima e dopo; archiviare nasconde il gruppo coi campi, che tornano con archived=include; niente riattiva", async () => {
    const p = await freshProject();
    const g = await group(p, { name: "Prodotto", appliesTo: "milestone" });
    await field(p, { groupId: g.id, label: "Owner", type: "text" });
    expect((await as(lead, "PATCH", `${base(p)}/groups/${g.id}`, { name: "Scheda" })).json()).toMatchObject({ name: "Scheda" });
    expect((await as(lead, "POST", `${base(p)}/groups/${g.id}/archive`)).statusCode).toBe(200);
    expect(await list(lead, p)).toEqual([]);
    const all = await list(lead, p, "?archived=include");
    expect(all[0]).toMatchObject({ name: "Scheda", fields: [{ key: "owner" }] });
    expect(all[0]!.archivedAt).not.toBeNull();
    expect((await as(lead, "POST", `${base(p)}/groups/${g.id}/archive`)).json()).toMatchObject({ code: "group_archived" });
    expect((await as(lead, "PATCH", `${base(p)}/groups/${g.id}`, { name: "Di nuovo" })).json()).toMatchObject({ code: "group_archived" });
    expect((await as(lead, "POST", base(p), { groupId: g.id, label: "No", type: "text" })).json()).toMatchObject({ code: "group_archived" });
  });

  it("riordinare i gruppi di un bersaglio: esattamente i vivi, o invalid_order", async () => {
    const p = await freshProject();
    const [a, b] = [await group(p, { name: "A", appliesTo: "milestone" }), await group(p, { name: "B", appliesTo: "milestone" })];
    const res = await as(lead, "PUT", `${base(p)}/groups/order`, { appliesTo: "milestone", ids: [b.id, a.id] });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { groups: Group[] }).groups.map((g) => g.name)).toEqual(["B", "A"]);
    for (const ids of [[a.id], [a.id, a.id], [a.id, b.id, randomUUID()]]) {
      expect((await as(lead, "PUT", `${base(p)}/groups/order`, { appliesTo: "milestone", ids })).json(), JSON.stringify(ids)).toMatchObject({ code: "invalid_order" });
    }
  });
});

describe("campi", () => {
  it("la chiave: proposta dall'etichetta (con _2 se presa), esplicita presa è key_taken; su un altro bersaglio la stessa chiave passa", async () => {
    const p = await freshProject();
    const tt = await taskType(p, "Budget");
    const g1 = await group(p, { name: "Fornitore", appliesTo: "task_type", taskTypeId: tt });
    const g2 = await group(p, { name: "Riepilogo", appliesTo: "task_type", taskTypeId: tt });
    const m = await group(p, { name: "Prodotto", appliesTo: "milestone" });
    expect((await field(p, { groupId: g1.id, label: "Prezzo di vendita (€)", type: "currency" })).key).toBe("prezzo_di_vendita");
    // Stesso bersaglio, altro gruppo: la chiave proposta va a _2.
    expect((await field(p, { groupId: g2.id, label: "Prezzo di vendita", type: "number" })).key).toBe("prezzo_di_vendita_2");
    const taken = await as(lead, "POST", base(p), { groupId: g2.id, key: "prezzo_di_vendita", label: "X", type: "text" });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ code: "key_taken" });
    expect((await field(p, { groupId: m.id, key: "prezzo_di_vendita", label: "Prezzo", type: "currency" })).key).toBe("prezzo_di_vendita");
  });

  it("CONCORRENZA: due creazioni con la stessa chiave sullo stesso bersaglio, insieme: ne passa una sola, l'altra 409 (il lock È il vincolo)", async () => {
    for (let round = 0; round < 3; round++) {
      const p = await freshProject();
      const tt = await taskType(p, "Analisi");
      const [ga, gb] = [await group(p, { name: "A", appliesTo: "task_type", taskTypeId: tt }), await group(p, { name: "B", appliesTo: "task_type", taskTypeId: tt })];
      const res = await Promise.all([
        as(lead, "POST", base(p), { groupId: ga.id, key: "esito", label: "Esito", type: "text" }),
        as(lead, "POST", base(p), { groupId: gb.id, key: "esito", label: "Esito", type: "text" }),
      ]);
      expect(res.map((r) => r.statusCode).sort(), res.map((r) => r.body).join("\n")).toEqual([201, 409]);
      const rows = await t.db.select({ key: customFields.key }).from(customFields).where(and(eq(customFields.projectId, p), eq(customFields.key, "esito")));
      expect(rows).toHaveLength(1);
    }
  });

  it("tipo, chiave e gruppo non cambiano; etichetta, obbligatorio e decimali sì; un archiviato libera la chiave e non si tocca più", async () => {
    const p = await freshProject();
    const g = await group(p, { name: "Budget", appliesTo: "milestone" });
    const f = await field(p, { groupId: g.id, label: "Quantità", type: "number", config: { decimals: 1 } });
    const res = await as(lead, "PATCH", `${base(p)}/${f.id}`, { label: "Pezzi", required: true, config: { decimals: 0 }, type: "text", key: "altro", groupId: randomUUID() });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ label: "Pezzi", required: true, type: "number", key: "quantita", groupId: g.id, config: { decimals: 0 } });
    expect((await as(lead, "PATCH", `${base(p)}/${f.id}`, { config: { options: [{ label: "A" }] } })).json()).toMatchObject({ code: "invalid_config" });
    expect((await as(lead, "POST", `${base(p)}/${f.id}/archive`)).statusCode).toBe(200);
    expect((await as(lead, "PATCH", `${base(p)}/${f.id}`, { label: "Di nuovo" })).json()).toMatchObject({ code: "field_archived" });
    // La chiave si è liberata; l'id del campo nuovo è un altro.
    const again = await field(p, { groupId: g.id, key: "quantita", label: "Quantità", type: "number" });
    expect(again.id).not.toBe(f.id);
    expect(await logTypes(p)).toEqual(expect.arrayContaining(["project.field_created", "project.field_updated", "project.field_archived"]));
  });

  it("le opzioni: id stabili, le omesse si archiviano e restano, un id sconosciuto è unknown_option", async () => {
    const p = await freshProject();
    const g = await group(p, { name: "Analisi", appliesTo: "milestone" });
    const f = await field(p, { groupId: g.id, label: "Esito", type: "choice", config: { options: [{ label: "Procedere" }, { label: "Approfondire" }, { label: "Fermarsi" }] } });
    const [go, deeper, stop] = f.config.options!;
    const res = await as(lead, "PATCH", `${base(p)}/${f.id}`, { config: { options: [{ id: stop!.id, label: "Stop" }, { id: go!.id, label: "Procedere" }, { label: "Rinviare" }] } });
    expect(res.statusCode, res.body).toBe(200);
    const options = (res.json() as Field).config.options!;
    expect(options.map((o) => [o.label, o.archived])).toEqual([
      ["Stop", false],
      ["Procedere", false],
      ["Rinviare", false],
      ["Approfondire", true],
    ]);
    expect(options.find((o) => o.label === "Stop")!.id).toBe(stop!.id);
    expect(options.find((o) => o.label === "Approfondire")!.id).toBe(deeper!.id);
    expect((await as(lead, "PATCH", `${base(p)}/${f.id}`, { config: { options: [{ id: randomUUID(), label: "X" }] } })).json()).toMatchObject({ code: "unknown_option" });
    // Un'archiviata non torna.
    expect((await as(lead, "PATCH", `${base(p)}/${f.id}`, { config: { options: [{ id: deeper!.id, label: "Approfondire" }] } })).json()).toMatchObject({ code: "unknown_option" });
  });

  it("un gruppo di un altro progetto nel corpo è invalid_group; la configurazione di un altro tipo è invalid_config; la valuta è EUR", async () => {
    const p = await freshProject();
    const foreign = await group(otherProjectId, { name: unique("Estero"), appliesTo: "milestone" });
    expect((await as(lead, "POST", base(p), { groupId: foreign.id, label: "X", type: "text" })).json()).toMatchObject({ code: "invalid_group" });
    const g = await group(p, { name: "Budget", appliesTo: "milestone" });
    expect((await as(lead, "POST", base(p), { groupId: g.id, label: "X", type: "text", config: { decimals: 2 } })).json()).toMatchObject({ code: "invalid_config" });
    expect((await field(p, { groupId: g.id, label: "Costo", type: "currency" })).config).toEqual({ currency: "EUR" });
    expect((await as(lead, "POST", base(p), { groupId: g.id, label: "X", type: "currency", config: { currency: "USD" } })).statusCode).toBe(400);
  });

  it("riordinare i campi di un gruppo: esattamente i vivi, o invalid_order", async () => {
    const p = await freshProject();
    const g = await group(p, { name: "Budget", appliesTo: "milestone" });
    const [a, b] = [await field(p, { groupId: g.id, label: "A", type: "text" }), await field(p, { groupId: g.id, label: "B", type: "text" })];
    const res = await as(lead, "PUT", `${base(p)}/order`, { groupId: g.id, ids: [b.id, a.id] });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Group).fields.map((f) => f.label)).toEqual(["B", "A"]);
    expect((await as(lead, "PUT", `${base(p)}/order`, { groupId: g.id, ids: [a.id] })).json()).toMatchObject({ code: "invalid_order" });
  });

  it("CONCORRENZA (review della #216): due PATCH delle opzioni insieme non perdono nessun id (vivo o archiviato)", async () => {
    for (let round = 0; round < 3; round++) {
      const p = await freshProject();
      const g = await group(p, { name: "Analisi", appliesTo: "milestone" });
      const f = await field(p, { groupId: g.id, label: "Esito", type: "choice", config: { options: [{ label: "Procedere" }, { label: "Fermarsi" }] } });
      const [go, stop] = f.config.options!;
      // Una transazione del test tiene la riga del campo bloccata mentre partono le due PATCH:
      // senza il lock del servizio leggerebbero entrambe la config di prima e l'ultima vincerebbe.
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const locked = new Promise<void>((r) => (held = r));
      const holding = t.db.transaction(async (tx) => {
        await tx.select().from(customFields).where(eq(customFields.id, f.id)).for("update");
        held();
        await gate;
      });
      await locked;
      const both = Promise.all([
        as(lead, "PATCH", `${base(p)}/${f.id}`, { config: { options: [{ id: go!.id, label: "Procedere" }, { id: stop!.id, label: "Fermarsi" }, { label: "Rinviare" }] } }),
        // B rinomina E aggiunge: ognuna delle due crea un id, così senza il lock l'ultima perde quello dell'altra, in entrambi gli ordini.
        as(lead, "PATCH", `${base(p)}/${f.id}`, { config: { options: [{ id: go!.id, label: "Avanti" }, { id: stop!.id, label: "Fermarsi" }, { label: "Sospendere" }] } }),
      ]);
      await new Promise((r) => setTimeout(r, 300));
      release();
      await holding;
      const [a, b] = await both;
      expect([a.statusCode, b.statusCode], a.body + b.body).toEqual([200, 200]);
      const created = [...((a.json() as Field).config.options ?? []), ...((b.json() as Field).config.options ?? [])].map((o) => o.id);
      const [row] = await t.db.select({ config: customFields.config }).from(customFields).where(eq(customFields.id, f.id));
      const stored = ((row!.config as { options: Option[] }).options ?? []).map((o) => o.id);
      // Ogni id mai creato c'è ancora, vivo o archiviato; ed entrambe le PATCH si vedono, in qualunque
      // ordine abbiano vinto il lock: «Rinviare» c'è (vivo o archiviato) e «Avanti» è applicata.
      for (const id of new Set([go!.id, stop!.id, ...created])) expect(stored, `round ${round}`).toContain(id);
      const labels = (row!.config as { options: Option[] }).options.map((o) => o.label);
      expect(labels, `round ${round}`).toEqual(expect.arrayContaining(["Rinviare", "Sospendere"]));
      // La rinomina di B è stata applicata: la sua risposta la porta.
      expect((b.json() as Field).config.options!.find((o) => o.id === go!.id)!.label, `round ${round}`).toBe("Avanti");
    }
  });

  it("archiviare un gruppo archivia i suoi campi vivi e ne libera le chiavi: la stessa key su un altro gruppo del bersaglio è 201 (review della #216)", async () => {
    const p = await freshProject();
    const tt = await taskType(p, "Budget");
    const [old, other] = [await group(p, { name: "Vecchio", appliesTo: "task_type", taskTypeId: tt }), await group(p, { name: "Nuovo", appliesTo: "task_type", taskTypeId: tt })];
    const f = await field(p, { groupId: old.id, key: "prezzo", label: "Prezzo", type: "currency" });
    const res = await as(lead, "POST", `${base(p)}/groups/${old.id}/archive`);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Group).fields.map((x) => [x.id, x.archivedAt !== null])).toEqual([[f.id, true]]);
    const again = await as(lead, "POST", base(p), { groupId: other.id, key: "prezzo", label: "Prezzo", type: "currency" });
    expect(again.statusCode, again.body).toBe(201);
  });

  it("un campo non nasce vivo in un gruppo che si archivia in quel momento: la lettura del gruppo aspetta (review della #216)", async () => {
    const p = await freshProject();
    const g = await group(p, { name: "Budget", appliesTo: "milestone" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const locked = new Promise<void>((r) => (held = r));
    const archiving = t.db.transaction(async (tx) => {
      await tx.update(customFieldGroups).set({ archivedAt: new Date() }).where(eq(customFieldGroups.id, g.id));
      held();
      await gate;
    });
    await locked;
    const creating = as(lead, "POST", base(p), { groupId: g.id, label: "Prezzo", type: "currency" });
    await new Promise((r) => setTimeout(r, 300));
    release();
    await archiving;
    const res = await creating;
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ code: "group_archived" });
  });

  /**
   * L'ordine dei lock è G (riga del gruppo) → A (lock del bersaglio) → F
   * (review della #216). Una transazione del test fa ciò che fanno creazione
   * (FOR SHARE) e archiviazione (FOR UPDATE): prende G, lascia partire una
   * rinomina dello stesso gruppo, POI chiede A. Con la rinomina in ordine
   * inverso (A, poi G) è un deadlock: Postgres ne uccide una (40P01, un 500).
   */
  for (const mode of ["share", "update"] as const) {
    it(`una rinomina contro una scrittura che tiene il gruppo (FOR ${mode.toUpperCase()}) e poi il bersaglio: nessun deadlock, nessun 500`, async () => {
      const p = await freshProject();
      const g = await group(p, { name: "Budget", appliesTo: "milestone" });
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const locked = new Promise<void>((r) => (held = r));
      const other = t.db.transaction(async (tx) => {
        await tx.select().from(customFieldGroups).where(eq(customFieldGroups.id, g.id)).for(mode);
        held();
        await gate;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stubwise-fields:${p}:milestone:`}, 0))`);
      });
      await locked;
      const renaming = as(lead, "PATCH", `${base(p)}/groups/${g.id}`, { name: "Costi" });
      await new Promise((r) => setTimeout(r, 300));
      release();
      await other;
      const res = await renaming;
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({ name: "Costi" });
    });
  }
});

describe("ordine canonico delle righe dei campi (review della #217, B1)", () => {
  /**
   * Due campi di un gruppo con id «basso» e «alto», l'alto davanti (posizione e
   * creazione). Chi tiene il basso e poi vuole l'alto (l'ordine per id, come i
   * valori della 1c) non va in deadlock contro riordino e archivio del gruppo.
   */
  async function lowHigh() {
    const p = await freshProject();
    const g = await group(p, { name: unique("Ordine"), appliesTo: "milestone" });
    const tail = () => randomUUID().slice(24);
    const high = `ffffffff-ffff-4fff-bfff-${tail()}`;
    const low = `00000000-0000-4000-8000-${tail()}`;
    await t.db.insert(customFields).values({ id: high, projectId: p, groupId: g.id, key: "alto", label: "Alto", type: "text", position: 1 });
    await t.db.insert(customFields).values({ id: low, projectId: p, groupId: g.id, key: "basso", label: "Basso", type: "text", position: 2 });
    return { p, g, high, low };
  }
  async function holdingLowThenHigh(low: string, high: string, request: () => Promise<{ statusCode: number; body: string }>) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const locked = new Promise<void>((r) => (held = r));
    const holding = t.db.transaction(async (tx) => {
      await tx.select().from(customFields).where(eq(customFields.id, low)).for("share");
      held();
      await gate;
      await tx.select().from(customFields).where(eq(customFields.id, high)).for("share");
    });
    await locked;
    const pending = request();
    await new Promise((r) => setTimeout(r, 300));
    release();
    await expect(holding).resolves.toBeUndefined();
    return pending;
  }

  it("il riordino blocca in ordine di id", async () => {
    const { p, g, high, low } = await lowHigh();
    const res = await holdingLowThenHigh(low, high, () => as(lead, "PUT", `${base(p)}/order`, { groupId: g.id, ids: [low, high] }));
    expect(res.statusCode, res.body).toBe(200);
  });

  it("l'archivio del gruppo blocca i campi in ordine di id prima dell'UPDATE", async () => {
    const { p, g, high, low } = await lowHigh();
    const res = await holdingLowThenHigh(low, high, () => as(lead, "POST", `${base(p)}/groups/${g.id}/archive`));
    expect(res.statusCode, res.body).toBe(200);
  });
});
