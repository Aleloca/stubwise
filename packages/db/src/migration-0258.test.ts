import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backlogItems, driveFolders, projectClientContacts, projectClients, projects, tickets } from "./schema.js";
import { startTestDb, type TestDb } from "./testing.js";

/**
 * Migrazione 0258 (clienti di progetto, fetta 2 di clienti e cartelle del
 * Drive, 4 dic 2026): `project_clients`, `project_client_contacts`, la FK di
 * `drive_folders.client_id`, `client_id` su `tickets` e `backlog_items` con
 * la FK COMPOSTA sul progetto (un cliente di un altro progetto non entra).
 */
let t: TestDb;
let projectId: string;
let otherId: string;
beforeAll(async () => {
  t = await startTestDb();
  const mk = async (name: string) =>
    (await t.db.insert(projects).values({ name, slug: `${name.toLowerCase()}-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning())[0]!.id;
  projectId = await mk("Clienti");
  otherId = await mk("Altro");
}, 120_000);
afterAll(async () => {
  await t?.stop();
});

const pgCode = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code;
  }
};
const folder = async (project: string) => (await t.db.insert(driveFolders).values({ projectId: project, name: `C ${randomUUID().slice(0, 8)}` }).returning())[0]!.id;
const client = async (name: string, project = projectId) =>
  (await t.db.insert(projectClients).values({ projectId: project, name, rootFolderId: await folder(project) }).returning())[0]!.id;
let n = 1;
const ticket = (project: string, clientId: string | null) =>
  t.db.insert(tickets).values({ projectId: project, number: n++, title: "T", type: "task", priority: "medium", source: "manual", clientId }).returning();

describe("migrazione 0258", () => {
  it("due clienti vivi «Acme»/«acme» violano l'unicità; archiviato il primo, il secondo entra", async () => {
    const first = await client("Acme");
    expect(await pgCode(client("acme"))).toBe("23505");
    await t.db.update(projectClients).set({ archivedAt: new Date() }).where(eq(projectClients.id, first));
    await expect(client("acme")).resolves.toBeTruthy();
    // In un altro progetto lo stesso nome entra comunque.
    await expect(client("ACME", otherId)).resolves.toBeTruthy();
  });

  it("una task o una richiesta col cliente di un ALTRO progetto viola la FK composta", async () => {
    const foreign = await client(`Estero ${n}`, otherId);
    expect(await pgCode(ticket(projectId, foreign))).toBe("23503");
    expect(await pgCode(t.db.insert(backlogItems).values({ projectId, title: "R", document: "", source: "manual", clientId: foreign }))).toBe("23503");
    const own = await client(`Nostro ${n}`);
    await expect(ticket(projectId, own)).resolves.toBeTruthy();
  });

  it("un contatto non normalizzato viola il CHECK; un doppione l'unicità; kind chiuso", async () => {
    const c = await client(`Contatti ${n++}`);
    expect(await pgCode(t.db.insert(projectClientContacts).values({ clientId: c, kind: "domain", value: "Acme.it" }))).toBe("23514");
    expect(await pgCode(t.db.insert(projectClientContacts).values({ clientId: c, kind: "domain", value: " acme.it" }))).toBe("23514");
    await t.db.insert(projectClientContacts).values({ clientId: c, kind: "domain", value: "acme.it" });
    expect(await pgCode(t.db.insert(projectClientContacts).values({ clientId: c, kind: "domain", value: "acme.it" }))).toBe("23505");
    await expect(t.db.insert(projectClientContacts).values({ clientId: c, kind: "email", value: "acme.it" })).resolves.toBeTruthy();
    expect(await pgCode(t.db.insert(projectClientContacts).values({ clientId: c, kind: "phone" as "email", value: "1" }))).toBe("23514");
  });

  it("cancellare un cliente mette null su task, richiesta e cartella, senza toccare il progetto; i contatti se ne vanno", async () => {
    const c = await client(`Via ${n++}`);
    const [tk] = await ticket(projectId, c);
    const [bi] = await t.db.insert(backlogItems).values({ projectId, title: "R", document: "", source: "manual", clientId: c }).returning();
    const f = await folder(projectId);
    await t.db.update(driveFolders).set({ clientId: c }).where(eq(driveFolders.id, f));
    await t.db.insert(projectClientContacts).values({ clientId: c, kind: "email", value: "x@acme.it" });
    await t.db.delete(projectClients).where(eq(projectClients.id, c));
    const [tk2] = await t.db.select().from(tickets).where(eq(tickets.id, tk!.id));
    expect(tk2).toMatchObject({ clientId: null, projectId });
    const [bi2] = await t.db.select().from(backlogItems).where(eq(backlogItems.id, bi!.id));
    expect(bi2).toMatchObject({ clientId: null, projectId });
    expect((await t.db.select().from(driveFolders).where(eq(driveFolders.id, f)))[0]!.clientId).toBeNull();
    expect(await t.db.select().from(projectClientContacts).where(eq(projectClientContacts.clientId, c))).toEqual([]);
  });

  it("`drive_folders.client_id` deve puntare a un cliente che esiste", async () => {
    const f = await folder(projectId);
    expect(await pgCode(t.db.update(driveFolders).set({ clientId: randomUUID() }).where(eq(driveFolders.id, f)))).toBe("23503");
  });

  it("cancellare un progetto con un cliente (e la sua cartella, task e richiesta) va: le cascate non si bloccano su root_folder_id (review #193)", async () => {
    const [p] = await t.db.insert(projects).values({ name: "Via", slug: `via-${randomUUID().slice(0, 6)}`, ingestionKey: randomUUID() }).returning();
    const c = await client("Da cancellare", p!.id);
    await t.db.update(driveFolders).set({ clientId: c }).where(eq(driveFolders.id, (await t.db.select().from(projectClients).where(eq(projectClients.id, c)))[0]!.rootFolderId));
    await t.db.insert(projectClientContacts).values({ clientId: c, kind: "email", value: "x@via.example" });
    await ticket(p!.id, c);
    await t.db.insert(backlogItems).values({ projectId: p!.id, title: "R", document: "", source: "manual", clientId: c });
    await t.db.delete(projects).where(eq(projects.id, p!.id));
    expect(await t.db.select().from(projectClients).where(eq(projectClients.projectId, p!.id))).toEqual([]);
    expect(await t.db.select().from(driveFolders).where(eq(driveFolders.projectId, p!.id))).toEqual([]);
  });
});
