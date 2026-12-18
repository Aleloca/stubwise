import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, isNull } from "drizzle-orm";
import { changeLog, driveFolders, projectClientContacts, projectClients, projectMembers, projects } from "@stubwise/db";
import { seedRepository, startTestDb, type TestDb } from "@stubwise/db/testing";
import { buildApp } from "../app.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

// I clienti di progetto (fetta 2 di clienti e cartelle del Drive, 4 dic 2026;
// piano `docs/plans/2026-12-04-clienti-e-cartelle-drive-piano-2-clienti.md`,
// Task 3): la sezione «Clienti» delle impostazioni, la cartella del cliente
// sotto «Clienti» nella stessa transazione, i contatti visibili solo a chi
// gestisce il progetto e mai nel registro delle modifiche.

let t: TestDb;
let app: ReturnType<typeof buildApp>;
let projectId: string;
let otherProjectId: string;
type U = Awaited<ReturnType<typeof createUserWithSession>>;
let lead: U;
let dev: U;
let outsider: U;
let otherLead: U;
let adminCookie: string;

beforeAll(async () => {
  t = await startTestDb();
  app = buildApp({ db: t.db, sessionSecret: "x".repeat(40), publicUrl: "https://stubwise.example", encryptionKey: randomBytes(32).toString("base64") });
  ({ adminCookie } = await seedUsers(app));
  ({ projectId } = await seedRepository(t.db));
  const [other] = await t.db.insert(projects).values({ name: "Altro", slug: `altro-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
  otherProjectId = other!.id;
  lead = await createUserWithSession(app, "lead-pc@example.com");
  dev = await createUserWithSession(app, "dev-pc@example.com");
  outsider = await createUserWithSession(app, "outsider-pc@example.com");
  otherLead = await createUserWithSession(app, "other-lead-pc@example.com");
  await addMember(app, projectId, lead.id, "project_lead");
  await addMember(app, projectId, dev.id, "developer");
  await addMember(app, otherProjectId, lead.id, "project_lead");
  await addMember(app, otherProjectId, otherLead.id, "project_lead");
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.stop();
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";
const call = (cookie: string, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const as = (u: U, method: Method, url: string, payload?: unknown) => call(u.headers.cookie, method, url, payload);
const base = (p = projectId) => `/api/projects/${p}/clients`;

type Client = { id: string; name: string; rootFolderId: string; roles: string[]; responsibleUserId: string | null; archivedAt: string | null; contacts: { id: string; kind: string; value: string }[] | null };
let seq = 0;
const unique = (name: string) => `${name} ${++seq}`;
async function create(u: U, body: Record<string, unknown>, p = projectId): Promise<Client> {
  const res = await as(u, "POST", base(p), body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Client;
}
const list = async (u: U, query = "", p = projectId) => ((await as(u, "GET", `${base(p)}${query}`)).json() as { items: Client[] }).items;
const logOf = async (clientId: string) =>
  (await t.db.select({ type: changeLog.type, data: changeLog.data }).from(changeLog).where(eq(changeLog.subjectId, clientId)).orderBy(asc(changeLog.at), asc(changeLog.id))).map((r) => r as { type: string; data: Record<string, unknown> });

describe("creare un cliente", () => {
  it("crea il cliente e la sua cartella «Clienti/<nome>», segnata col cliente e con l'autore", async () => {
    const name = unique("Acme");
    const c = await create(lead, { name, contacts: [{ kind: "domain", value: " @Acme.IT " }, { kind: "email", value: "Anna@Gmail.com" }] });
    expect(c).toMatchObject({ name, responsibleUserId: null, archivedAt: null });
    expect(c.contacts!.map((x) => [x.kind, x.value]).sort()).toEqual([
      ["domain", "acme.it"],
      ["email", "anna@gmail.com"],
    ]);
    const [folder] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId));
    expect(folder).toMatchObject({ name, clientId: c.id, createdBy: lead.id, projectId });
    const [parent] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, folder!.parentId!));
    expect(parent).toMatchObject({ name: "Clienti", parentId: null, projectId });
    expect((await logOf(c.id)).map((e) => e.type)).toEqual(["project.client_created"]);
  });

  it("creazioni insieme in un progetto senza «Clienti»: passano TUTTE, con UNA sola cartella «Clienti»", async () => {
    // Senza il lock prima della ricerca di «Clienti», due la cercano insieme, non la trovano, e la seconda prende 409.
    for (let round = 0; round < 3; round++) {
      const [p] = await t.db.insert(projects).values({ name: "Gara", slug: `gara-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
      await addMember(app, p!.id, lead.id, "project_lead");
      const names = ["Uno", "Due", "Tre", "Quattro", "Cinque", "Sei"];
      const res = await Promise.all(names.map((name) => as(lead, "POST", base(p!.id), { name })));
      expect(res.map((r) => r.statusCode), res.map((r) => r.body).join("\n")).toEqual(names.map(() => 201));
      const roots = await t.db
        .select()
        .from(driveFolders)
        .where(and(eq(driveFolders.projectId, p!.id), isNull(driveFolders.parentId), isNull(driveFolders.deletedAt)));
      expect(roots.map((r) => r.name)).toEqual(["Clienti"]);
    }
  });

  it("una cartella «clienti» già viva alla radice si riusa; un nome già preso fra le sue figlie diventa «(2)»", async () => {
    const [p] = await t.db.insert(projects).values({ name: "Riuso", slug: `riuso-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    await addMember(app, p!.id, lead.id, "project_lead");
    const existing = await as(lead, "POST", `/api/projects/${p!.id}/drive/folders`, { parentId: null, name: "clienti" });
    expect(existing.statusCode).toBe(201);
    const folderId = (existing.json() as { id: string }).id;
    expect((await as(lead, "POST", `/api/projects/${p!.id}/drive/folders`, { parentId: folderId, name: "Beta" })).statusCode).toBe(201);
    const c = await create(lead, { name: "Beta" }, p!.id);
    const [folder] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId));
    expect(folder).toMatchObject({ parentId: folderId, name: "Beta (2)", clientId: c.id });
  });

  it("nome doppio fra i vivi: 409 `name_taken`, e nessuna cartella nuova", async () => {
    const name = unique("Doppio");
    await create(lead, { name });
    const folders = (await t.db.select().from(driveFolders).where(eq(driveFolders.projectId, projectId))).length;
    const res = await as(lead, "POST", base(), { name: name.toUpperCase() });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "name_taken" });
    expect((await t.db.select().from(driveFolders).where(eq(driveFolders.projectId, projectId))).length).toBe(folders);
  });

  it("responsabile non membro: 400 `responsible_not_member`; un membro va", async () => {
    const res = await as(lead, "POST", base(), { name: unique("Resp"), responsibleUserId: outsider.id });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "responsible_not_member" });
    expect((await create(lead, { name: unique("Resp"), responsibleUserId: dev.id })).responsibleUserId).toBe(dev.id);
  });

  it("un dominio pubblico: 400 `public_domain`; un contatto malformato: 400 `invalid_contact`; nulla scritto", async () => {
    const name = unique("Pubblico");
    const res = await as(lead, "POST", base(), { name, contacts: [{ kind: "domain", value: "gmail.com" }] });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "public_domain" });
    const bad = await as(lead, "POST", base(), { name, contacts: [{ kind: "domain", value: "https://acme.it/" }] });
    expect(bad.json()).toMatchObject({ code: "invalid_contact" });
    expect(await t.db.select().from(projectClients).where(eq(projectClients.name, name))).toEqual([]);
  });

  it("un Developer che crea: 403 e nessuna riga", async () => {
    const name = unique("Vietato");
    const res = await as(dev, "POST", base(), { name });
    expect(res.statusCode).toBe(403);
    expect(await t.db.select().from(projectClients).where(eq(projectClients.name, name))).toEqual([]);
  });
});

describe("leggere", () => {
  it("un Developer legge l'elenco con `contacts: null`; il Project Lead coi contatti; un estraneo 404", async () => {
    const c = await create(lead, { name: unique("Letto"), contacts: [{ kind: "email", value: "mario@acme.it" }] });
    const forDev = (await list(dev)).find((x) => x.id === c.id)!;
    expect(forDev.contacts).toBeNull();
    expect(JSON.stringify(await list(dev))).not.toContain("mario@acme.it");
    expect((await list(lead)).find((x) => x.id === c.id)!.contacts).toHaveLength(1);
    expect((await as(outsider, "GET", base())).statusCode).toBe(404);
  });
});

describe("modificare, archiviare, contatti", () => {
  it("un cliente di un altro progetto nell'URL: 404 su modifica, archivia, contatti", async () => {
    const foreign = await create(lead, { name: unique("Estero") }, otherProjectId);
    for (const [method, url, body] of [
      ["PATCH", `${base()}/${foreign.id}`, { name: "Preso" }],
      ["POST", `${base()}/${foreign.id}/archive`, undefined],
      ["POST", `${base()}/${foreign.id}/contacts`, { kind: "email", value: "x@acme.it" }],
    ] as const) {
      const res = await as(lead, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
    const [contact] = await t.db.insert(projectClientContacts).values({ clientId: foreign.id, kind: "email", value: "y@acme.it" }).returning();
    expect((await as(lead, "DELETE", `${base()}/${foreign.id}/contacts/${contact!.id}`)).statusCode).toBe(404);
    expect((await t.db.select().from(projectClients).where(eq(projectClients.id, foreign.id)))[0]!.name).toBe(foreign.name);
  });

  it("rinomina e responsabile, con la voce `project.client_updated`; il nome di un altro vivo: 409", async () => {
    const c = await create(lead, { name: unique("Prima") });
    const other = await create(lead, { name: unique("Altro") });
    const res = await as(lead, "PATCH", `${base()}/${c.id}`, { name: unique("Dopo"), responsibleUserId: lead.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ responsibleUserId: lead.id });
    expect((await logOf(c.id)).map((e) => e.type)).toEqual(["project.client_created", "project.client_updated"]);
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { name: other.name })).statusCode).toBe(409);
    expect((await as(dev, "PATCH", `${base()}/${c.id}`, { name: "No" })).statusCode).toBe(403);
  });

  it("rinominare il cliente rinomina la sua cartella (decisione del maintainer): anche un nome dato a mano, con «(2)» se preso", async () => {
    const c = await create(lead, { name: unique("Vecchio") });
    const [folder] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId));
    // Un nome dato a mano alla cartella viene sovrascritto.
    await t.db.update(driveFolders).set({ name: "Scelto a mano" }).where(eq(driveFolders.id, c.rootFolderId));
    const fresh = unique("Nuovo");
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { name: fresh })).statusCode).toBe(200);
    expect((await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId)))[0]!.name).toBe(fresh);
    // Una sorella con quel nome (non di un cliente): la cartella prende «(2)».
    const taken = unique("Preso");
    await t.db.insert(driveFolders).values({ projectId, parentId: folder!.parentId, name: taken });
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { name: taken })).statusCode).toBe(200);
    expect((await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId)))[0]!.name).toBe(`${taken} (2)`);
    // Cambiare solo il responsabile non tocca la cartella.
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { responsibleUserId: dev.id })).statusCode).toBe(200);
    expect((await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId)))[0]!.name).toBe(`${taken} (2)`);
  });

  it("rinominare un cliente il cui responsabile ha lasciato il progetto: il responsabile rimandato uguale non si rivalida (review #193)", async () => {
    const leaving = await createUserWithSession(app, `uscente-${randomUUID().slice(0, 6)}@example.com`);
    await addMember(app, projectId, leaving.id, "developer");
    const c = await create(lead, { name: unique("Orfano"), responsibleUserId: leaving.id });
    await t.db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, leaving.id)));
    const res = await as(lead, "PATCH", `${base()}/${c.id}`, { name: unique("Orfano rinominato"), responsibleUserId: leaving.id });
    expect(res.statusCode, res.body).toBe(200);
    // Cambiarlo con un altro non membro resta 400.
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { responsibleUserId: outsider.id })).json()).toMatchObject({ code: "responsible_not_member" });
  });

  it("il nome della cartella passa dalla stessa normalizzazione di una cartella fatta a mano, in creazione e in rinomina (review #193)", async () => {
    const name = `Acme/Italia ${++seq}`;
    const c = await create(lead, { name });
    expect(c.name).toBe(name);
    const folderName = async () => (await t.db.select({ name: driveFolders.name }).from(driveFolders).where(eq(driveFolders.id, c.rootFolderId)))[0]!.name;
    expect(await folderName()).not.toContain("/");
    expect(await folderName()).toBe(`Italia ${seq}`);
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { name: `Beta\\Gamma ${seq}` })).statusCode).toBe(200);
    expect(await folderName()).toBe(`Gamma ${seq}`);
  });

  it("contatti: aggiunge e toglie, le voci dicono il tipo e MAI il valore; un doppione è 409", async () => {
    const c = await create(lead, { name: unique("Contatti") });
    const added = await as(lead, "POST", `${base()}/${c.id}/contacts`, { kind: "email", value: "Segreta@Acme.it" });
    expect(added.statusCode, added.body).toBe(201);
    const contact = (added.json() as Client).contacts!.find((x) => x.value === "segreta@acme.it")!;
    expect((await as(lead, "POST", `${base()}/${c.id}/contacts`, { kind: "email", value: "segreta@acme.it " })).statusCode).toBe(409);
    expect((await as(lead, "POST", `${base()}/${c.id}/contacts`, { kind: "domain", value: "outlook.com" })).json()).toMatchObject({ code: "public_domain" });
    expect((await as(lead, "DELETE", `${base()}/${c.id}/contacts/${contact.id}`)).statusCode).toBe(204);
    expect((await as(lead, "DELETE", `${base()}/${c.id}/contacts/${contact.id}`)).statusCode).toBe(404);
    const entries = await logOf(c.id);
    expect(entries.map((e) => e.type)).toEqual(["project.client_created", "project.client_contact_added", "project.client_contact_removed"]);
    expect(entries.find((e) => e.type === "project.client_contact_added")!.data).toMatchObject({ params: { contactKind: "email" } });
    // Il valore di un contatto non è da nessuna parte nel registro.
    const all = await t.db.select({ data: changeLog.data }).from(changeLog).where(eq(changeLog.projectId, projectId));
    expect(JSON.stringify(all)).not.toContain("segreta@acme.it");
    expect(JSON.stringify(all)).not.toContain("acme.it\"");
  });

  it("archiviare: sparisce dall'elenco salvo `archived=include`; cartella e contatti restano; il nome torna libero", async () => {
    const name = unique("Archivio");
    const c = await create(lead, { name, contacts: [{ kind: "domain", value: "archivio.example" }] });
    const res = await as(lead, "POST", `${base()}/${c.id}/archive`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: c.id });
    expect((res.json() as Client).archivedAt).not.toBeNull();
    expect((await list(lead)).map((x) => x.id)).not.toContain(c.id);
    const withArchived = (await list(lead, "?archived=include")).find((x) => x.id === c.id)!;
    expect(withArchived.contacts).toHaveLength(1);
    const [folder] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, c.rootFolderId));
    expect(folder).toMatchObject({ clientId: c.id, deletedAt: null });
    expect((await logOf(c.id)).map((e) => e.type)).toEqual(["project.client_created", "project.client_archived"]);
    // Archiviato due volte: 400 `client_archived`.
    expect((await as(lead, "POST", `${base()}/${c.id}/archive`)).json()).toMatchObject({ code: "client_archived" });
    await create(lead, { name });
  });

  it("un admin d'istanza (membro implicito) legge i contatti e gestisce", async () => {
    const c = await create(otherLead, { name: unique("Admin") , contacts: [{ kind: "email", value: "a@admin.example" }] }, otherProjectId);
    const res = await call(adminCookie, "GET", base(otherProjectId));
    expect((res.json() as { items: Client[] }).items.find((x) => x.id === c.id)!.contacts).toHaveLength(1);
  });
});

// Sviluppo prodotti, fetta 3 (15 dic 2026, piano `docs/plans/2026-12-15-sviluppo-prodotti-3-aziende-plan.md`):
// le AZIENDE del progetto con i ruoli (D1–D5).
describe("Sviluppo prodotti, fetta 3: le aziende con i ruoli", () => {
  const rootOf = async (folderId: string) => {
    const [folder] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, folderId));
    const [parent] = await t.db.select().from(driveFolders).where(eq(driveFolders.id, folder!.parentId!));
    return parent!;
  };
  const freshProject = async () => {
    const [p] = await t.db.insert(projects).values({ name: "Aziende", slug: `aziende-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    await addMember(app, p!.id, lead.id, "project_lead");
    return p!.id;
  };

  it("senza ruoli un'azienda nasce cliente, sotto «Clienti» (come prima)", async () => {
    const c = await create(lead, { name: unique("Senza ruoli") });
    expect(c.roles).toEqual(["client"]);
    expect((await rootOf(c.rootFolderId)).name).toBe("Clienti");
  });

  it("i ruoli in ordine canonico; la cartella sotto il PRIMO («Fornitori» per fornitore e partner, «Partner» per un partner)", async () => {
    const p = await freshProject();
    const both = await create(lead, { name: "Vetreria", roles: ["partner", "supplier"] }, p);
    expect(both.roles).toEqual(["supplier", "partner"]);
    expect(await rootOf(both.rootFolderId)).toMatchObject({ name: "Fornitori", parentId: null });
    const partner = await create(lead, { name: "Agenzia", roles: ["partner"] }, p);
    expect((await rootOf(partner.rootFolderId)).name).toBe("Partner");
    expect((await logOf(both.id))[0]!.data).toMatchObject({ params: { roles: "supplier,partner" } });
  });

  it("un fornitore e un partner creati insieme a più riprese: una sola «Fornitori» e una sola «Partner»", async () => {
    const p = await freshProject();
    const bodies = [
      { name: "F1", roles: ["supplier"] },
      { name: "F2", roles: ["supplier"] },
      { name: "P1", roles: ["partner"] },
      { name: "P2", roles: ["partner"] },
    ];
    const res = await Promise.all(bodies.map((b) => as(lead, "POST", base(p), b)));
    expect(res.map((r) => r.statusCode), res.map((r) => r.body).join("\n")).toEqual([201, 201, 201, 201]);
    const roots = await t.db.select().from(driveFolders).where(and(eq(driveFolders.projectId, p), isNull(driveFolders.parentId), isNull(driveFolders.deletedAt)));
    expect(roots.map((r) => r.name).sort()).toEqual(["Fornitori", "Partner"]);
  });

  it("ruoli vuoti, ignoti, ripetuti o più di tre: 400 `invalid_roles` (review della #221, D2); nulla scritto", async () => {
    const name = unique("Ruoli sbagliati");
    for (const roles of [[], ["vendor"], ["supplier", "supplier"], ["client", "supplier", "partner", "client"]]) {
      const res = await as(lead, "POST", base(), { name, roles });
      expect(res.statusCode, JSON.stringify(roles)).toBe(400);
      expect((res.json() as { code: string }).code, JSON.stringify(roles)).toBe("invalid_roles");
    }
    expect((await list(lead)).some((c) => c.name === name)).toBe(false);
  });

  it("cambiare i ruoli: l'insieme intero, una voce coi ruoli di prima e di dopo, e la cartella NON si sposta (D3)", async () => {
    const c = await create(lead, { name: unique("Diventa fornitore") });
    const before = await rootOf(c.rootFolderId);
    const res = await as(lead, "PATCH", `${base()}/${c.id}`, { roles: ["supplier", "client"] });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Client).roles).toEqual(["client", "supplier"]);
    expect((await rootOf(c.rootFolderId)).id).toBe(before.id);
    const updated = (await logOf(c.id)).filter((e) => e.type === "project.client_updated");
    expect(updated.at(-1)!.data).toMatchObject({ params: { rolesBefore: "client", rolesAfter: "client,supplier" } });
    // Gli stessi ruoli in un altro ordine: nessun cambio, nessuna voce.
    expect((await as(lead, "PATCH", `${base()}/${c.id}`, { roles: ["supplier", "client"] })).statusCode).toBe(200);
    expect((await logOf(c.id)).filter((e) => e.type === "project.client_updated")).toHaveLength(updated.length);
    const empty = await as(lead, "PATCH", `${base()}/${c.id}`, { roles: [] });
    expect(empty.statusCode).toBe(400);
    expect((empty.json() as { code: string }).code).toBe("invalid_roles");
  });

  it("review della #221, B1: due PATCH dei ruoli insieme si mettono in fila: il registro fa una catena, e l'ultima vince", async () => {
    for (let round = 0; round < 5; round++) {
      const c = await create(lead, { name: unique("Corsa") });
      const res = await Promise.all([
        as(lead, "PATCH", `${base()}/${c.id}`, { roles: ["supplier"] }),
        as(lead, "PATCH", `${base()}/${c.id}`, { roles: ["partner"] }),
      ]);
      expect(res.map((r) => r.statusCode)).toEqual([200, 200]);
      const updates = (await logOf(c.id)).filter((e) => e.type === "project.client_updated").map((e) => e.data.params as { rolesBefore: string; rolesAfter: string });
      expect(updates).toHaveLength(2);
      expect(updates[0]!.rolesBefore).toBe("client");
      expect(updates[1]!.rolesBefore, `giro ${round}`).toBe(updates[0]!.rolesAfter);
      expect((await list(lead)).find((x) => x.id === c.id)!.roles.join(",")).toBe(updates[1]!.rolesAfter);
    }
  });

  it("un Developer non cambia i ruoli: 403, e restano", async () => {
    const c = await create(lead, { name: unique("Fissa") });
    expect((await as(dev, "PATCH", `${base()}/${c.id}`, { roles: ["partner"] })).statusCode).toBe(403);
    expect((await list(lead)).find((x) => x.id === c.id)!.roles).toEqual(["client"]);
  });
});

// Sviluppo prodotti, fetta 7: un'azienda per id (la resa dei webhook `company.*`).
describe("un'azienda per id", () => {
  it("archiviata compresa; i contatti solo a chi gestisce; di un altro progetto o inesistente 404", async () => {
    const c = await create(lead, { name: unique("Fornitrice"), roles: ["supplier"], contacts: [{ kind: "domain", value: "fornitrice.it" }] });
    expect((await as(lead, "POST", `${base()}/${c.id}/archive`)).statusCode).toBe(200);
    const byLead = await as(lead, "GET", `${base()}/${c.id}`);
    expect(byLead.statusCode, byLead.body).toBe(200);
    expect(byLead.json()).toMatchObject({ id: c.id, roles: ["supplier"] });
    expect((byLead.json() as Client).archivedAt).not.toBeNull();
    expect((byLead.json() as Client).contacts).toHaveLength(1);
    const byDev = await as(dev, "GET", `${base()}/${c.id}`);
    expect(byDev.statusCode, byDev.body).toBe(200);
    expect((byDev.json() as Client).contacts).toBeNull();
    expect((await as(outsider, "GET", `${base()}/${c.id}`)).statusCode).toBe(404);
    expect((await as(lead, "GET", `${base(otherProjectId)}/${c.id}`)).statusCode).toBe(404);
    expect((await as(lead, "GET", `${base()}/${randomUUID()}`)).statusCode).toBe(404);
  });
});
