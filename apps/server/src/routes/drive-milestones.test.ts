import { generateKeyPairSync, randomUUID } from "node:crypto";
import { changeLog, encrypt, instanceSettings, projects, type Db } from "@stubwise/db";
import { startTestDb, type TestDb } from "@stubwise/db/testing";
import type { FetchImpl } from "@stubwise/google";
import { resetServiceAccountTokenCache } from "@stubwise/notifications";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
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
const google: FetchImpl = async (input) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "at-sa", expires_in: 3600 });
  const id = decodeURIComponent(url.pathname.split("/").pop()!);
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
