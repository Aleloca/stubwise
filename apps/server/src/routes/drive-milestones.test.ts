import { generateKeyPairSync, randomUUID } from "node:crypto";
import { changeLog, driveFiles, driveFolderLinks, encrypt, insertDriveReference, instanceSettings, milestones, projects, type Db } from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { resetServiceAccountTokenCache } from "@stubwise/notifications";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { viaOf } from "../drive/milestone-folders.js";
import { addMember, createUserWithSession, seedUsers } from "../test/fixtures.js";

/**
 * Sviluppo prodotti, fetta 5: il Drive per traguardo. La madre e il modello
 * del progetto (task 5); le cartelle dei traguardi (task 7).
 */

const KEY = Buffer.alloc(32, 31);
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const SA = JSON.stringify({ type: "service_account", client_email: "sa@prodotti.iam.gserviceaccount.com", private_key: PEM });
const PARENT = "1PaReNtFoLdErIdXyZ0123";

let testDb: TestDb;
let db: Db;
let app: FastifyInstance;
let adminCookie: string;

/** Google finto: il token, e i metadati delle cartelle (`folders`), per id. */
type FolderMeta = { name?: string; mimeType?: string; trashed?: boolean; driveId?: string; capabilities?: { canAddChildren?: boolean } };
let folders: Record<string, FolderMeta | number> = {};
let created: { name: string; parent: string }[] = [];
const google: FetchImpl = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "at-sa", expires_in: 3600 });
  if (init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as { name: string; parents: string[] };
    created.push({ name: body.name, parent: body.parents[0]! });
    return json({ id: `g-${created.length}-${randomUUID().slice(0, 4)}`, name: body.name });
  }
  const id = decodeURIComponent(url.pathname.split("/").pop()!);
  if (id === "files") return json({ files: [] });
  const f = folders[id];
  if (f === undefined) return json({ error: { code: 404, message: "File not found" } }, 404);
  if (typeof f === "number") return json({ error: { code: f, message: "no" } }, f);
  return json({ id, name: "Prodotti", mimeType: "application/vnd.google-apps.folder", driveId: "drive-1", capabilities: { canAddChildren: true }, ...f });
};

beforeAll(async () => {
  testDb = await startTestDb();
  db = testDb.db;
  app = buildApp({ db, sessionSecret: "segreto-di-test-lungo-almeno-32-caratteri!!", encryptionKey: KEY.toString("base64"), googleFetch: google });
  ({ adminCookie } = await seedUsers(app));
}, 120_000);
afterAll(async () => {
  await app.close();
  await testDb.stop();
});
beforeEach(async () => {
  folders = { [PARENT]: {} };
  created = [];
  resetServiceAccountTokenCache();
  await configureServiceAccount(true);
});

async function configureServiceAccount(on: boolean) {
  const values = on
    ? { googleSaKeyEncrypted: encrypt(SA, KEY), googleSaEmail: "sa@prodotti.iam.gserviceaccount.com", googleSaConfiguredAt: new Date() }
    : { googleSaKeyEncrypted: null, googleSaEmail: null, googleSaConfiguredAt: null };
  await db.insert(instanceSettings).values({ id: 1, ...values }).onConflictDoUpdate({ target: instanceSettings.id, set: values });
}
async function project() {
  const code = Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
  const [p] = await db.insert(projects).values({ name: `P ${code}`, code, slug: `p-${randomUUID()}`, ingestionKey: randomUUID() }).returning();
  return { id: p!.id, code };
}
async function personIn(projectId: string, preset: string) {
  const u = await createUserWithSession(app, `p-${randomUUID().slice(0, 8)}@x.test`);
  await addMember(app, projectId, u.id, preset);
  return u;
}
const call = (cookie: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api${url}`, headers: { cookie }, ...(payload ? { payload } : {}) });

describe("le impostazioni Drive del progetto (task 5)", () => {
  it("nascono vuote, e dicono se l'istanza ha il service account (l'email, mai la chiave)", async () => {
    const p = await project();
    const res = await call(adminCookie, "GET", `/projects/${p.id}/drive/settings`);
    expect(res.json()).toEqual({ parentFolder: null, subfolders: [], serviceAccount: { configured: true, email: "sa@prodotti.iam.gserviceaccount.com" } });
    expect(res.body).not.toContain("PRIVATE");
  });

  it("la madre si incolla come link, si verifica col service account, prende il nome da Google; il modello si salva; nel registro", async () => {
    const p = await project();
    const res = await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, {
      parentFolder: `https://drive.google.com/drive/u/0/folders/${PARENT}?usp=sharing`,
      subfolders: [" Analisi", "Documenti", "Offerte "],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ parentFolder: { id: PARENT, name: "Prodotti", url: `https://drive.google.com/drive/folders/${PARENT}` }, subfolders: ["Analisi", "Documenti", "Offerte"] });
    const [entry] = await db.select().from(changeLog).where(and(eq(changeLog.projectId, p.id), eq(changeLog.type, "project.drive_settings_changed")));
    expect(entry).toBeDefined();
    // Togliere la madre: null.
    expect((await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { parentFolder: null })).json()).toMatchObject({ parentFolder: null, subfolders: ["Analisi", "Documenti", "Offerte"] });
  });

  it.each([
    ["un link che non è una cartella", { parentFolder: "https://docs.google.com/document/d/abc/edit" }, 400, "invalid_folder_link"],
    ["un modello con un doppione", { subfolders: ["Offerte", "offerte"] }, 400, "invalid_subfolders"],
    ["più di 20 sottocartelle", { subfolders: Array.from({ length: 21 }, (_, i) => `C${i}`) }, 400, "invalid_subfolders"],
  ] as const)("%s → %i %s, niente salvato", async (_, body, status, code) => {
    const p = await project();
    const res = await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, body);
    expect(res.statusCode).toBe(status);
    expect(res.json()).toMatchObject({ code });
    expect((await db.select().from(projects).where(eq(projects.id, p.id)))[0]).toMatchObject({ driveParentFolderId: null, driveSubfolderTemplate: [] });
  });

  it.each([
    ["sparita", undefined, "parent_missing"],
    ["nel cestino", { trashed: true }, "parent_missing"],
    ["un file, non una cartella", { mimeType: "application/pdf" }, "parent_not_folder"],
    ["in un «Il mio Drive»", { driveId: undefined as unknown as string }, "parent_not_shared_drive"],
    ["senza permesso di aggiungere", { capabilities: { canAddChildren: false } }, "parent_unreachable"],
    ["negata (403)", 403, "parent_unreachable"],
  ] as const)("la madre %s → 409 %s (D9)", async (_, meta, code) => {
    const p = await project();
    if (meta === undefined) delete folders[PARENT];
    else folders[PARENT] = meta as FolderMeta | number;
    if (meta && typeof meta === "object" && "driveId" in meta) folders[PARENT] = { driveId: undefined } as unknown as FolderMeta;
    const res = await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { parentFolder: PARENT });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code });
  });

  it("senza service account: 409 `service_account_missing`", async () => {
    await configureServiceAccount(false);
    const p = await project();
    const res = await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { parentFolder: PARENT });
    expect(res.json()).toMatchObject({ code: "service_account_missing" });
  });

  it("permessi (D7): legge chi vede il progetto, cambia chi ha `project.settings.manage`", async () => {
    const p = await project();
    const dev = await personIn(p.id, "developer");
    expect((await call(dev.headers.cookie, "GET", `/projects/${p.id}/drive/settings`)).statusCode).toBe(200);
    expect((await call(dev.headers.cookie, "PUT", `/projects/${p.id}/drive/settings`, { subfolders: ["A"] })).statusCode).toBe(403);
    const lead = await personIn(p.id, "project_lead");
    expect((await call(lead.headers.cookie, "PUT", `/projects/${p.id}/drive/settings`, { subfolders: ["A"] })).statusCode).toBe(200);
    const outsider = await createUserWithSession(app, `o-${randomUUID().slice(0, 8)}@x.test`);
    expect((await call(outsider.headers.cookie, "GET", `/projects/${p.id}/drive/settings`)).statusCode).toBe(404);
  });
});

describe("la cartella del traguardo (task 7)", () => {
  async function withParent() {
    const p = await project();
    // Una madre per progetto (indice unico, review della #228), che il Google finto conosce.
    const parent = `1Wp${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    folders[parent] = {};
    await db.update(projects).set({ driveParentFolderId: parent, driveParentFolderName: "Prodotti", driveSubfolderTemplate: ["Analisi", "Offerte"] }).where(eq(projects.id, p.id));
    return p;
  }
  const milestone = async (projectId: string, name = `Lancio ${randomUUID().slice(0, 4)}`) => (await db.insert(milestones).values({ projectId, name }).returning())[0]!;
  const manualLink = async (projectId: string, name = "A mano") =>
    (await db.insert(driveFolderLinks).values({ projectId, googleFolderId: `m-${randomUUID()}`, name }).returning())[0]!;

  it("il bottone crea la cartella col service account, il traguardo la porta, il registro dice «dal traguardo»; rifarlo la restituisce", async () => {
    const p = await withParent();
    const m = await milestone(p.id, "Lancio primavera");
    const res = await call(adminCookie, "POST", `/projects/${p.id}/milestones/${m.id}/drive-folder`);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ existing: false, folder: { name: "Lancio primavera", viaServiceAccount: true } });
    expect(created.map((c) => c.name)).toEqual(["Lancio primavera", "Analisi", "Offerte"]);
    const detail = await call(adminCookie, "GET", `/milestones/${m.id}`);
    expect(detail.json()).toMatchObject({ driveFolder: { name: "Lancio primavera", viaServiceAccount: true } });
    const list = await call(adminCookie, "GET", `/milestones?projectId=${p.id}`);
    expect((list.json() as { id: string; driveFolder: unknown }[]).find((x) => x.id === m.id)!.driveFolder).toMatchObject({ name: "Lancio primavera" });
    const [entry] = await db.select().from(changeLog).where(and(eq(changeLog.projectId, p.id), eq(changeLog.type, "drive.folder_created")));
    expect(entry!.data).toMatchObject({ params: { via: "button", milestone: "Lancio primavera" } });
    const again = await call(adminCookie, "POST", `/projects/${p.id}/milestones/${m.id}/drive-folder`);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ existing: true });
    expect(created).toHaveLength(3);
  });

  it("un traguardo senza cartella ha `driveFolder: null`", async () => {
    const p = await withParent();
    const m = await milestone(p.id);
    expect((await call(adminCookie, "GET", `/milestones/${m.id}`)).json()).toMatchObject({ driveFolder: null });
  });

  it("`via`: una chiave API o un PAT a mano sono l'API; la sessione e le app il bottone (D12)", () => {
    expect(viaOf({ apiKeyId: "k" })).toBe("api");
    expect(viaOf({ patKind: "manual" })).toBe("api");
    expect(viaOf({ patKind: "desktop" })).toBe("button");
    expect(viaOf({ patKind: "mobile" })).toBe("button");
    expect(viaOf({})).toBe("button");
  });

  it("senza madre: 409 `parent_not_set`, niente su Google", async () => {
    const p = await project();
    const m = await milestone(p.id);
    const res = await call(adminCookie, "POST", `/projects/${p.id}/milestones/${m.id}/drive-folder`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "parent_not_set" });
    expect(created).toEqual([]);
  });

  it("permessi (D7): `drive.manage` nel progetto; un traguardo di un altro progetto è 404", async () => {
    const p = await withParent();
    const m = await milestone(p.id);
    const dev = await personIn(p.id, "developer");
    expect((await call(dev.headers.cookie, "POST", `/projects/${p.id}/milestones/${m.id}/drive-folder`)).statusCode).toBe(403);
    const lead = await personIn(p.id, "project_lead");
    const other = await withParent();
    const foreign = await milestone(other.id);
    expect((await call(lead.headers.cookie, "POST", `/projects/${p.id}/milestones/${foreign.id}/drive-folder`)).statusCode).toBe(404);
    expect((await call(lead.headers.cookie, "POST", `/projects/${p.id}/milestones/${m.id}/drive-folder`)).statusCode).toBe(201);
    expect(created.length).toBeGreaterThan(0);
  });

  it("legare, spostare, slegare una cartella collegata a mano (D10); una per traguardo", async () => {
    const p = await withParent();
    const [m1, m2] = [await milestone(p.id, "Uno"), await milestone(p.id, "Due")];
    const l1 = await manualLink(p.id, "Brief");
    const l2 = await manualLink(p.id, "Altro");
    const set = await call(adminCookie, "PUT", `/projects/${p.id}/milestones/${m1.id}/drive-folder`, { folderLinkId: l1.id });
    expect(set.json()).toMatchObject({ linkId: l1.id, name: "Brief", viaServiceAccount: false });
    // Spostarla su un altro traguardo la toglie dal primo.
    expect((await call(adminCookie, "PUT", `/projects/${p.id}/milestones/${m2.id}/drive-folder`, { folderLinkId: l1.id })).statusCode).toBe(200);
    expect((await call(adminCookie, "GET", `/milestones/${m1.id}`)).json()).toMatchObject({ driveFolder: null });
    // Il secondo ne ha già una.
    const taken = await call(adminCookie, "PUT", `/projects/${p.id}/milestones/${m2.id}/drive-folder`, { folderLinkId: l2.id });
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toMatchObject({ code: "milestone_has_folder" });
    // Slegarla: resta collegata al progetto.
    expect((await call(adminCookie, "DELETE", `/projects/${p.id}/milestones/${m2.id}/drive-folder`)).statusCode).toBe(204);
    expect((await db.select().from(driveFolderLinks).where(eq(driveFolderLinks.id, l1.id)))[0]).toMatchObject({ projectId: p.id, milestoneId: null });
    const kinds = (await db.select({ type: changeLog.type }).from(changeLog).where(eq(changeLog.projectId, p.id))).map((x) => x.type);
    expect(kinds.filter((k) => k.startsWith("drive.folder_milestone")).sort()).toEqual(["drive.folder_milestone_set", "drive.folder_milestone_set", "drive.folder_milestone_unset"]);
  });

  it("una cartella di un altro progetto non si lega: 404", async () => {
    const p = await withParent();
    const other = await withParent();
    const m = await milestone(p.id);
    const foreign = await manualLink(other.id);
    expect((await call(adminCookie, "PUT", `/projects/${p.id}/milestones/${m.id}/drive-folder`, { folderLinkId: foreign.id })).statusCode).toBe(404);
  });
});

describe("i file di una cartella del service account nel Drive (task 8, S6/S7)", () => {
  it("si vedono con la loro sottocartella, senza casella, e non scadono per chi li ha chiesti; senza service account sono «accesso perso»", async () => {
    const p = await project();
    const [link] = await db.insert(driveFolderLinks).values({ projectId: p.id, googleFolderId: `sa-${randomUUID()}`, name: "Lancio", viaServiceAccount: true }).returning();
    const file = { id: `g-${randomUUID()}`, name: "Analisi mercato", mimeType: "application/pdf", sizeBytes: 10, owner: null, modifiedAt: new Date() };
    const id = await insertDriveReference(db, { projectId: p.id, addedBy: null, googleAccountId: null, folderLinkId: link!.id, googleSubfolderName: "Analisi", file, type: "pdf", extractable: false });
    const item = () => call(adminCookie, "GET", `/projects/${p.id}/drive/files`).then((r) => (r.json() as { items: { id: string; folder: unknown; unavailable: unknown }[] }).items.find((f) => f.id === id)!);
    expect(await item()).toMatchObject({ folder: { name: "Lancio", status: "ok", subfolder: "Analisi" }, unavailable: null });
    await configureServiceAccount(false);
    expect(await item()).toMatchObject({ folder: { status: "expired" } });
    expect((await db.select().from(driveFiles).where(eq(driveFiles.id, id)))[0]!.googleAccountId).toBeNull();
  });
});

describe("review della #228 (server)", () => {
  /** Una madre nuova per ogni test: gli altri test hanno già usato `PARENT` come madre di altri progetti. */
  const freshParent = () => {
    const id = `1Fr${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    folders[id] = {};
    return id;
  };

  it("4: la madre non può essere una cartella collegata a un qualunque progetto, né la madre di un altro: 409 `parent_in_use`", async () => {
    const [a, b] = [await project(), await project()];
    const linkedId = "1LiNkEdFoLdErIdXyZ0123";
    await db.insert(driveFolderLinks).values({ projectId: b.id, googleFolderId: linkedId, name: "Di B" });
    folders[linkedId] = {};
    const res = await call(adminCookie, "PUT", `/projects/${a.id}/drive/settings`, { parentFolder: linkedId });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "parent_in_use" });
    const parentB = freshParent();
    expect((await call(adminCookie, "PUT", `/projects/${b.id}/drive/settings`, { parentFolder: parentB })).statusCode).toBe(200);
    const taken = await call(adminCookie, "PUT", `/projects/${a.id}/drive/settings`, { parentFolder: parentB });
    expect(taken.json()).toMatchObject({ code: "parent_in_use" });
    // La propria madre si può riscrivere (è la stessa).
    expect((await call(adminCookie, "PUT", `/projects/${b.id}/drive/settings`, { parentFolder: parentB })).statusCode).toBe(200);
  });

  it("14: una patch identica non riverifica la madre e non scrive il registro", async () => {
    const p = await project();
    const parent = freshParent();
    expect((await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { parentFolder: parent, subfolders: ["Analisi"] })).statusCode).toBe(200);
    const count = async () => (await db.select().from(changeLog).where(and(eq(changeLog.projectId, p.id), eq(changeLog.type, "project.drive_settings_changed")))).length;
    expect(await count()).toBe(1);
    delete folders[parent]; // se la riverificasse, risponderebbe 409
    const same = await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { parentFolder: `https://drive.google.com/drive/folders/${parent}`, subfolders: [" Analisi "] });
    expect(same.statusCode).toBe(200);
    expect(await count()).toBe(1);
    expect((await call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { subfolders: ["Analisi", "Offerte"] })).statusCode).toBe(200);
    expect(await count()).toBe(2);
  });

  it("15: una cartella collegata a mano già sul traguardo esce con `viaServiceAccount: false` (200, existing)", async () => {
    const p = await project();
    await db.update(projects).set({ driveParentFolderId: freshParent() }).where(eq(projects.id, p.id));
    const [m] = await db.insert(milestones).values({ projectId: p.id, name: "Brief" }).returning();
    await db.insert(driveFolderLinks).values({ projectId: p.id, googleFolderId: `m-${randomUUID()}`, name: "A mano", milestoneId: m!.id });
    const res = await call(adminCookie, "POST", `/projects/${p.id}/milestones/${m!.id}/drive-folder`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ existing: true, folder: { viaServiceAccount: false } });
  });

  it("6: il prossimo traguardo del polso porta la sua cartella", async () => {
    const p = await project();
    const [m] = await db.insert(milestones).values({ projectId: p.id, name: "Prossimo", dueDate: new Date(Date.now() + 86_400_000) }).returning();
    await db.insert(driveFolderLinks).values({ projectId: p.id, googleFolderId: `m-${randomUUID()}`, name: "Cartella", milestoneId: m!.id });
    const res = await call(adminCookie, "GET", `/projects/pulses?projectIds=${p.id}`);
    const item = (res.json() as { items: { nextMilestone: { id: string; driveFolder: unknown } | null }[] }).items[0]!;
    expect(item.nextMilestone).toMatchObject({ id: m!.id, driveFolder: { name: "Cartella" } });
  });

  it("1 (verifica): due PUT insieme sulla stessa madre per due progetti: uno solo la prende, l'altro 409 `parent_in_use`", async () => {
    const [a, b] = [await project(), await project()];
    const parent = freshParent();
    const results = await Promise.all([a, b].map((p) => call(adminCookie, "PUT", `/projects/${p.id}/drive/settings`, { parentFolder: parent })));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json()).toMatchObject({ code: "parent_in_use" });
  });
});

